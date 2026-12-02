// Exercise the Server Action through Traefik without creating an account.
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const { buffer } = require('node:stream/consumers');
const url = new URL('/register', process.argv[2]);
const canonical = new URL(process.argv[3] || url.origin);
async function request(origin, form) {
  const client = url.protocol === 'https:' ? https : http;
  const headers = { Host: canonical.host, ...(origin ? { Origin: origin } : {}) };
  const method = form ? 'POST' : 'GET';
  const encoded = form && new Request(url, { method, body: form });
  const body = encoded && Buffer.from(await encoded.arrayBuffer());
  if (body) {
    headers['Content-Type'] = encoded.headers.get('content-type');
    headers['Content-Length'] = body.length;
  }
  const response = await new Promise((resolve, reject) => {
    const outgoing = client.request(url, { method, headers, signal: AbortSignal.timeout(75_000) }, resolve);
    outgoing.on('error', reject);
    outgoing.end(body || undefined);
  });
  return { status: response.statusCode, headers: response.headers, text: (await buffer(response)).toString() };
}
function decode(value) {
  const entities = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" };
  return value.replace(/&(#x[\da-f]+|#\d+|quot|amp|lt|gt|apos);/gi, (_, entity) => {
    if (entity.startsWith('#x')) return String.fromCodePoint(parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(Number(entity.slice(1)));
    return entities[entity];
  });
}
async function main() {
  const page = await request();
  assert.equal(page.status, 200);
  assert.equal(page.headers['x-oma-core'], 'console');
  const html = page.text;
  const payload = new FormData();
  for (const [input] of html.matchAll(/<input\b[^>]*>/g)) {
    const attrs = Object.fromEntries([...input.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, decode(value)]));
    if (attrs.type === 'hidden' && attrs.name?.startsWith('$ACTION_')) payload.append(attrs.name, attrs.value ?? '');
  }
  assert([...payload.keys()].some(key => /^\$ACTION_(REF|ID)_/.test(key)), 'Registration form action missing');
  for (const field of ['email', 'password', 'confirmPassword']) payload.append(field, '');
  const post = origin => request(origin, payload);
  const result = await post(canonical.origin);
  assert.equal(result.status, 200);
  assert.equal(result.headers['x-oma-core'], 'console');
  assert.match(result.text, /Enter both your email and password\./);
  const crossOrigin = await post('https://unconfigured.invalid');
  assert(crossOrigin.status >= 400, 'Unexpected cross-origin Server Action acceptance');
  assert.doesNotMatch(crossOrigin.text, /Enter both your email and password\./);
  console.log('Registration Server Action reached normal form validation through Traefik');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
