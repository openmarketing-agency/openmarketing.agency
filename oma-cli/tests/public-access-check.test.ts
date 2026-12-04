import { expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attemptPublicAccess, runPublicAccessVerification, verifyPublicTargets, type PublicAccessTarget } from '../src/public-access-check';
import { createPublicAccessVerifier } from '../src/public-access-verifier';

const verifier = { origin: 'https://verifier.example.test', token: '1'.repeat(64) };
const identity = 'a'.repeat(64);
const origin = 'https://public.example.test';

function target(overrides: Partial<PublicAccessTarget> = {}): PublicAccessTarget {
  return { origin, kind: 'console', identity, async accept() {}, ...overrides };
}

test('only the remote verifier receives credentials and must return matching identity and a fresh nonce', async () => {
  let previous: string | undefined;
  for (const variant of ['correct', 'wrong identity', 'replay', 'redirect', 'oversized']) {
    let accepted = 0;
    const fetchProbe = async (url: string, init: RequestInit) => {
      expect(url).toBe(`${verifier.origin}/v1/check`);
      expect(init.method).toBe('POST');
      expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${verifier.token}`);
      expect(init.redirect).toBe('error');
      const body = JSON.parse(String(init.body));
      expect(body).toEqual({ origin, kind: 'console', nonce: expect.stringMatching(/^[a-f0-9]{32}$/) });
      expect(body.nonce).not.toBe(previous);
      const nonce = variant === 'replay' ? previous : body.nonce;
      previous = body.nonce;
      if (variant === 'redirect') return Response.redirect('https://other.example.test');
      if (variant === 'oversized') return new Response(' '.repeat(4096) + JSON.stringify({ nonce, identity }));
      return Response.json({ nonce, identity: variant === 'wrong identity' ? 'b'.repeat(64) : identity });
    };
    await attemptPublicAccess(verifier, target({ async accept() { accepted++; } }), new AbortController().signal, fetchProbe);
    expect(accepted).toBe(variant === 'correct' ? 1 : 0);
  }
});

test('a batch checks aliases independently with bounded concurrency and does not accept after shutdown', async () => {
  const stop = new AbortController();
  const accepted: string[] = [];
  let active = 0, peak = 0;
  await verifyPublicTargets(verifier, Array.from({ length: 9 }, (_, i) => {
    const origin = `https://app${i}.example.test`;
    return target({ kind: 'app', origin, async accept() { accepted.push(origin); } });
  }), stop.signal, async (_url, init) => {
    active++;
    peak = Math.max(peak, active);
    await Bun.sleep(5);
    active--;
    const { nonce, origin } = JSON.parse(String(init.body));
    if (origin.includes('app8.')) stop.abort();
    return Response.json({ nonce, identity: origin.includes('app1.') ? 'b'.repeat(64) : identity });
  });
  expect(peak).toBe(4);
  expect(accepted.sort()).toEqual([0, 2, 3, 4, 5, 6, 7].map(i => `https://app${i}.example.test`));
});

test('the supervisor sweep loads protected configuration, retries without a browser, and stops after abort', async () => {
  const oma = await mkdtemp(join(tmpdir(), 'oma-public-check-'));
  const file = join(oma, 'public-access-verifier.json');
  const stop = new AbortController();
  const noConfig = new AbortController();
  const deadline = setTimeout(() => stop.abort(), 1_000);
  let selections = 0, checks = 0, accepted = 0;
  try {
    await writeFile(file, JSON.stringify(verifier));
    await chmod(file, 0o644);
    const handler = createPublicAccessVerifier(verifier.token, {
      async resolve() { return ['1.1.1.1']; },
      async probe() { return { status: ++checks === 1 ? 502 : 200, identity }; },
    });
    const run = (signal: AbortSignal) => runPublicAccessVerification({ oma, signal, intervalMs: 5, async targets() {
      selections++;
      return [target({ async accept() { accepted++; stop.abort(); } })];
    }, fetchProbe: (url, init) => handler(new Request(url, init)) });
    // Keep a referenced timer while exercising the supervisor's unref'ed retry timer.
    setTimeout(() => noConfig.abort(), 30);
    await run(noConfig.signal);
    expect(selections).toBe(0);
    await chmod(file, 0o600);
    await run(stop.signal);
    expect({ checks, selections, accepted }).toEqual({ checks: 2, selections: 2, accepted: 1 });
  } finally { clearTimeout(deadline); await rm(oma, { recursive: true, force: true }); }
});
