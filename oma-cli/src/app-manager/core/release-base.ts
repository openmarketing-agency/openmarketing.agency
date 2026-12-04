import { r2ReleaseBase } from '../../release';

/** Earlier app-manager installs saved this hostname as their default; it never resolved. */
const retiredDefault = 'https://releases.openmarketing.agency';

/**
 * The release origin for app-manager doctor probes and channel feeds. It matches the
 * stack and CLI release host (including an `OMA_R2_PUBLIC_URL` override). A saved
 * `release_url` is kept unless it is missing or the retired default.
 */
export function appReleaseUrl(saved?: string | null): string {
  return !saved || saved.replace(/\/+$/, '') === retiredDefault ? r2ReleaseBase() : saved.replace(/\/+$/, '');
}
