import { Context } from '../core/context';
import { docker, ensureVolume } from './index';
import { HELPER_IMAGE } from './images';
import { tar, untar } from '../core/tar';
export async function writeVolume(
  ctx: Context,
  volume: string,
  files: Record<string, string | Uint8Array>,
  clear = false,
) {
  await ensureVolume(ctx, volume);
  await docker(
    ctx,
    [
      'run',
      '--rm',
      '-i',
      '--network',
      'none',
      '-v',
      `${volume}:/target`,
      HELPER_IMAGE,
      'sh',
      '-c',
      `${clear ? 'find /target -mindepth 1 -maxdepth 1 -exec rm -rf {} +; ' : ''}tar -xf - -C /target`,
    ],
    { input: tar(files, 0o644) },
  );
}

/**
 * Replace a volume's contents with files that unprivileged services read through a read-only
 * mount, such as a theme or a brand bundle. Only use this for files that are not secret: unlike
 * writeVolume, it makes the volume and everything in it world-readable, including the host
 * directory behind a namespaced volume.
 */
export async function replaceSharedVolume(
  ctx: Context,
  volume: string,
  files: Record<string, string | Uint8Array>,
) {
  await ensureVolume(ctx, volume);
  await docker(
    ctx,
    [
      'run',
      '--rm',
      '-i',
      '--network',
      'none',
      '-v',
      `${volume}:/target`,
      HELPER_IMAGE,
      'sh',
      '-c',
      'set -e; find /target -mindepth 1 -maxdepth 1 -exec rm -rf {} +; tar -xf - -C /target; chmod -R u=rwX,go=rX /target',
    ],
    { input: tar(files, 0o644) },
  );
}

/** Read back every file of a volume written by replaceSharedVolume. */
export async function readSharedVolume(ctx: Context, volume: string): Promise<Record<string, Uint8Array>> {
  await ensureVolume(ctx, volume);
  const result = await docker(ctx, [
    'run', '--rm', '--network', 'none', '-v', `${volume}:/source:ro`, HELPER_IMAGE,
    'sh', '-c', 'set -e; tar -cf - -C /source . | base64',
  ]);
  return untar(Buffer.from(result.stdout.replace(/\s+/g, ''), 'base64'));
}

export async function syncRouteVolume(ctx: Context, files: Record<string, string>) {
  const volume = ctx.volume('traefik', 'dynamic');
  await ensureVolume(ctx, volume);
  await docker(
    ctx,
    [
      'run',
      '--rm',
      '-i',
      '--network',
      'none',
      '-v',
      `${volume}:/target`,
      HELPER_IMAGE,
      'sh',
      '-c',
      'mkdir -p /tmp/routes; tar -xf - -C /tmp/routes; for f in /tmp/routes/*.yml; do [ -f "$f" ] || continue; name=${f##*/}; cp "$f" "/target/$name.tmp"; mv "/target/$name.tmp" "/target/$name"; done; for f in /target/*.yml; do [ -f "$f" ] || continue; name=${f##*/}; [ -f "/tmp/routes/$name" ] || rm "$f"; done; true',
    ],
    { input: tar(files, 0o644) },
  );
}
