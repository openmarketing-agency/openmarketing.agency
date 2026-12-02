#!/bin/sh
set -eu
bun - <<'JS'
import { unlink } from 'node:fs/promises';
const base = 'http://listmonk:9000';
const cookies = new Map();
async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  headers.set('Cookie', [...cookies].map(([k,v]) => `${k}=${v}`).join('; '));
  if (cookies.has('_csrf')) headers.set('X-CSRF-Token', cookies.get('_csrf'));
  const response = await fetch(base + path, { ...options, headers, redirect: 'manual', signal: AbortSignal.timeout(20000) });
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';')[0], at = pair.indexOf('=');
    cookies.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return response;
}
async function api(path, method = 'GET', body) {
  const response = await request('/api' + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(`Listmonk ${method} ${path} failed (${response.status})`);
  return (await response.json()).data;
}
await request('/admin/login');
const login = await request('/admin/login', { method: 'POST', body: new URLSearchParams({ username: process.env.LISTMONK_ADMIN_USER, password: process.env.LISTMONK_ADMIN_PASSWORD, next: '/admin' }) });
if (login.status !== 302) throw new Error('Listmonk administrator login failed');
if (process.env.OMA_HOOK === 'configure') {
  // Apply the operator's SMTP settings to the first SMTP server, then read them back. Never print values.
  const value = name => process.env['OMA_CONFIG_' + name] ?? '';
  try {
    const settings = await api('/settings');
    const current = settings.smtp?.[0] ?? {};
    const username = value('SMTP_USERNAME');
    const smtp = {
      ...current, enabled: true, host: value('SMTP_HOST'), port: Number(value('SMTP_PORT')),
      tls_type: value('SMTP_TLS') || 'STARTTLS', tls_skip_verify: false,
      auth_protocol: username ? ({ LOGIN: 'login', PLAIN: 'plain', 'CRAM-MD5': 'cram' }[value('SMTP_AUTH')] ?? 'login') : 'none',
      username, password: value('SMTP_PASSWORD'),
      max_conns: current.max_conns || 10, idle_timeout: current.idle_timeout || '15s', wait_timeout: current.wait_timeout || '5s',
      max_msg_retries: current.max_msg_retries ?? 2, email_headers: current.email_headers ?? [], hello_hostname: current.hello_hostname ?? '',
    };
    // Prove the server accepts these settings before replacing working ones: Listmonk sends a
    // "Test connection" email to the sender address. A failure leaves Listmonk unchanged.
    const sender = /<([^<>]+)>\s*$/.exec(value('FROM_EMAIL'))?.[1] ?? value('FROM_EMAIL');
    const test = await request('/api/settings/smtp/test', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...smtp, email: sender }) });
    if (!test.ok) throw new Error(`The SMTP server did not accept a test email (Listmonk returned ${test.status})`);
    settings.smtp = [smtp, ...(settings.smtp ?? []).slice(1)];
    settings['app.from_email'] = value('FROM_EMAIL');
    await api('/settings', 'PUT', settings);
    // Listmonk restarts its app after a settings change; wait for it, then sign in again and compare.
    let saved;
    for (let attempt = 0; attempt < 30 && !saved; attempt++) {
      await Bun.sleep(1000);
      try {
        cookies.clear();
        await request('/admin/login');
        const again = await request('/admin/login', { method: 'POST', body: new URLSearchParams({ username: process.env.LISTMONK_ADMIN_USER, password: process.env.LISTMONK_ADMIN_PASSWORD, next: '/admin' }) });
        if (again.status === 302) saved = await api('/settings');
      } catch { /* still restarting */ }
    }
    if (!saved) throw new Error('Listmonk did not come back after saving its settings');
    const first = saved.smtp?.[0] ?? {};
    if (saved['app.from_email'] !== value('FROM_EMAIL') || first.host !== smtp.host || first.port !== smtp.port
        || first.tls_type !== smtp.tls_type || first.username !== smtp.username || first.auth_protocol !== smtp.auth_protocol
        || first.enabled !== true)
      throw new Error('Listmonk did not keep the SMTP settings');
  } finally {
    await request('/admin/logout').catch(() => {});
  }
  console.log('Listmonk SMTP settings applied.');
  process.exit(0);
}
if (['setup', 'on_public_url'].includes(process.env.OMA_HOOK)) {
  try {
    const settings = await api('/settings');
    if (process.env.OMA_HOOK === 'on_public_url' || settings['app.root_url'] === 'http://localhost:9000') {
      settings['app.root_url'] = process.env.PUBLIC_URL;
      await api('/settings', 'PUT', settings);
    }
  } finally {
    await request('/admin/logout');
  }
  console.log('Listmonk settings initialized.');
  process.exit(0);
}
const marker = 'omactl-verify-' + crypto.randomUUID();
const file = '/listmonk/uploads/' + marker + '.txt';
let list, subscriber;
try {
  list = await api('/lists', 'POST', { name: marker, type: 'private', optin: 'single', tags: ['omactl-verify'] });
  if ((await api('/lists/' + list.id)).name !== marker) throw new Error('List readback mismatch');
  subscriber = await api('/subscribers', 'POST', { email: marker + '@example.invalid', name: marker, status: 'enabled', lists: [list.id], preconfirm_subscriptions: true });
  if ((await api('/subscribers/' + subscriber.id)).name !== marker) throw new Error('Subscriber readback mismatch');
  await Bun.write(file, marker);
  if (await Bun.file(file).text() !== marker) throw new Error('Upload volume readback mismatch');
} finally {
  try {
    if (subscriber) await api('/subscribers/' + subscriber.id, 'DELETE');
  } finally {
    try {
      if (list) await api('/lists/' + list.id, 'DELETE');
    } finally {
      await unlink(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
      await request('/admin/logout');
    }
  }
}
console.log('Listmonk login, list/subscriber API and upload volume checks passed.');
JS
