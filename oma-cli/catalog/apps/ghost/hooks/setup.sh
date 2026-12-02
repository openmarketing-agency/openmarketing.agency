#!/bin/sh
set -eu
node --input-type=module - <<'JS'
const url = new URL(process.env.PUBLIC_URL);
const endpoint = 'http://ghost:2368/ghost/api/admin/authentication/setup/';
const headers = { Host: url.host, 'X-Forwarded-Proto': url.protocol.slice(0, -1), 'Accept-Version': 'v6.0' };
const request = (options) => fetch(endpoint, {
  ...options, redirect: 'manual', signal: AbortSignal.timeout(20000),
});
async function configured() {
  const response = await request({ headers });
  if (!response.ok) throw new Error(`Ghost setup check failed (${response.status})`);
  const status = (await response.json()).setup?.[0]?.status;
  if (typeof status !== 'boolean') throw new Error('Unexpected Ghost setup response');
  return status;
}
if (await configured()) {
  console.log('Ghost owner is already configured.');
} else {
  const { GHOST_ADMIN_EMAIL: email, GHOST_ADMIN_PASSWORD: password, GHOST_SITE_TITLE: blogTitle } = process.env;
  if (!email || !password || !blogTitle) throw new Error('Missing Ghost owner setup configuration');
  const response = await request({
    method: 'POST',
    headers: { ...headers, Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ setup: [{ name: 'OMA Admin', email, password, blogTitle }] }),
  });
  if (response.status !== 201) throw new Error(`Ghost owner setup failed (${response.status})`);
  if (!await configured()) throw new Error('Ghost owner setup could not be verified');
  console.log('Ghost owner configured.');
}
JS
