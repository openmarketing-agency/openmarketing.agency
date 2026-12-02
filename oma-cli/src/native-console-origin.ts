import { isIP } from 'node:net';

export function consoleOrigin(value: string): URL {
  const invalid = () => new Error('OMA_APP_URL must be an HTTP(S) origin with a valid hostname and no credentials, path, query, or fragment.');
  const authority = /^(?:https?):\/\/(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::[0-9]+)?\/?$/i.exec(value.trim());
  const url = authority && URL.parse(value.trim());
  if (!url || url.port === '0') throw invalid();
  const host = url.hostname;
  if (host.startsWith('[')) {
    if (isIP(host.slice(1, -1)) !== 6) throw invalid();
  } else {
    const labels = host.split('.');
    if (host !== authority[1].toLowerCase() || host.length > 253 || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw invalid();
  }
  return url;
}
