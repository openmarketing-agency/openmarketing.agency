import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

export const publicIdentityHeader = 'X-OMA-Public-Identity';
export const publicIdentity = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const verifierSchema = z.strictObject({ origin: z.string().max(512).refine(value =>
  value.startsWith('https://') && URL.parse(value)?.origin === value), token: digest });
const proof = z.strictObject({ nonce: z.string(), identity: digest });
export type PublicAccessVerifier = z.infer<typeof verifierSchema>;
export type PublicAccessTarget = { origin: string; kind: 'console' | 'app'; identity: string; accept(signal: AbortSignal): Promise<void> };
type FetchProbe = (url: string, options: RequestInit) => Promise<Response>;

/** Optional, owner-only trust configuration; never passed to child services or returned by a bridge. */
export function readPublicAccessVerifier(oma: string): PublicAccessVerifier | undefined {
  let fd: number | undefined;
  try {
    const directory = lstatSync(oma);
    if (!directory.isDirectory() || directory.uid !== process.geteuid?.() || directory.mode & 0o022) return;
    fd = openSync(join(oma, 'public-access-verifier.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== directory.uid || file.nlink !== 1 || (file.mode & 0o7777) !== 0o600 || file.size > 1024) return;
    const data = Buffer.alloc(file.size + 1);
    if (readSync(fd, data, 0, data.length, 0) !== file.size) return;
    return verifierSchema.safeParse(JSON.parse(data.subarray(0, file.size).toString('utf8'))).data;
  } catch { /* Missing or unreadable verifier configuration leaves manual checks available. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

async function readProof(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return;
  const bytes = Buffer.alloc(512);
  let length = 0;
  try {
    if (response.status !== 200) return;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) return;
      bytes.set(value, length);
      length += value.length;
    }
    return proof.safeParse(JSON.parse(bytes.subarray(0, length).toString('utf8'))).data;
  } finally { await reader.cancel().catch(() => {}); }
}

export async function attemptPublicAccess(verifier: PublicAccessVerifier, target: PublicAccessTarget,
  signal: AbortSignal, fetchProbe: FetchProbe = fetch) {
  if (signal.aborted) return;
  const nonce = randomBytes(16).toString('hex');
  try {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
    const response = await fetchProbe(`${verifier.origin}/v1/check`, {
      method: 'POST', redirect: 'error', signal: timeout,
      headers: { authorization: `Bearer ${verifier.token}`, 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: JSON.stringify({ origin: target.origin, kind: target.kind, nonce }),
    });
    const result = await readProof(response);
    if (!timeout.aborted && result?.nonce === nonce && result.identity === target.identity) await target.accept(timeout);
  } catch { /* Unreachable, unverified, or changed; the next sweep can retry. */ }
}

export async function verifyPublicTargets(verifier: PublicAccessVerifier, targets: PublicAccessTarget[],
  signal: AbortSignal, fetchProbe?: FetchProbe) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(targets.length, 4) }, async () => {
    while (!signal.aborted && next < targets.length) await attemptPublicAccess(verifier, targets[next++], signal, fetchProbe);
  }));
}

export async function runPublicAccessVerification({ oma, signal, targets, intervalMs = 30_000, fetchProbe }: {
  oma: string; signal: AbortSignal; targets: () => Promise<PublicAccessTarget[]>;
  intervalMs?: number; fetchProbe?: FetchProbe;
}) {
  while (!signal.aborted) {
    try {
      const verifier = readPublicAccessVerifier(oma);
      if (verifier) await verifyPublicTargets(verifier, await targets(), signal, fetchProbe);
    } catch { /* Stack startup, a routing change, or optional verifier failure must not stop OMA. */ }
    await delay(intervalMs, undefined, { signal, ref: false }).catch(() => {});
  }
}
