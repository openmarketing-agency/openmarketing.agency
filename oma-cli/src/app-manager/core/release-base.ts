import { r2ReleaseBase } from '../../release';

/** The default release origin, saved by init when no release URL is given. */
export const defaultAppReleaseUrl = 'https://release.openmarketing.agency';
/** Earlier app-manager installs saved this hostname as their default; it never resolved. */
const retiredDefault = 'https://releases.openmarketing.agency';
const trim = (url: string) => url.replace(/\/+$/, '');

/** What init saves: an explicit release URL, or the plain default (never an environment override). */
export const savedReleaseUrl = (explicit?: string | null) => explicit ? trim(explicit) : defaultAppReleaseUrl;

/**
 * The release origin for app-manager doctor probes and channel feeds. A missing value,
 * the saved default and the retired default all resolve at read time to the stack and
 * CLI release host, so `OMA_R2_PUBLIC_URL` follows the current environment. Any other
 * saved `release_url` is an explicit mirror and is kept.
 */
export function appReleaseUrl(saved?: string | null): string {
  const url = saved ? trim(saved) : '';
  return !url || url === retiredDefault || url === defaultAppReleaseUrl ? r2ReleaseBase() : url;
}
