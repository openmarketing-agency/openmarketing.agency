#!/bin/sh
set -eu
bun - <<'JS'
import { unlink } from 'node:fs/promises';
const base = 'http://listmonk:9000';
const cookies = new Map();
async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  const signal = options.signal ?? AbortSignal.timeout(20000);
  headers.set('Cookie', [...cookies].map(([k,v]) => `${k}=${v}`).join('; '));
  if (cookies.has('_csrf')) headers.set('X-CSRF-Token', cookies.get('_csrf'));
  const response = await fetch(base + path, { ...options, headers, redirect: 'manual', signal });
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
// GET /api/settings masks every stored secret as bullets, and PUT stores whatever it gets, so
// blank masked values: Listmonk keeps the stored secret for an empty one.
const unmask = item => typeof item === 'string' ? (/^\u2022+$/.test(item) ? '' : item)
  : Array.isArray(item) ? item.map(unmask)
  : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).map(([key, child]) => [key, unmask(child)])) : item;
const save = body => api('/settings', 'PUT', unmask(body));
if (process.env.OMA_HOOK === 'configure') {
  // Apply the operator's SMTP settings to the first SMTP server, then read them back. Never print values.
  // A refusal prints one OMA_CONFIG_REASON line for the operator; it never contains a setting's value.
  const value = name => process.env['OMA_CONFIG_' + name] ?? '';
  const refuse = reason => { console.error('OMA_CONFIG_REASON: ' + reason); process.exit(1); };
  const port = Number(value('SMTP_PORT')), tls = value('SMTP_TLS') || 'STARTTLS';
  if (port === 465 && tls !== 'TLS') refuse('Port 465 needs Encryption set to TLS. For STARTTLS, use port 587.');
  if ((port === 587 || port === 2587) && tls === 'TLS') refuse(`Port ${port} needs Encryption set to STARTTLS. For TLS, use port 465.`);
  // Listmonk restarts its app after a settings change; wait for it, then sign in again.
  const reload = async () => {
    for (let attempt = 0; attempt < 30; attempt++) {
      await Bun.sleep(1000);
      try {
        cookies.clear();
        await request('/admin/login');
        const again = await request('/admin/login', { method: 'POST', body: new URLSearchParams({ username: process.env.LISTMONK_ADMIN_USER, password: process.env.LISTMONK_ADMIN_PASSWORD, next: '/admin' }) });
        if (again.status === 302) return await api('/settings');
      } catch { /* still restarting */ }
    }
    throw new Error('Listmonk did not come back after saving its settings');
  };
  try {
    let settings = await api('/settings');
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
    // "Test connection" email to the sender address. Its test sends From the saved sender, not the
    // one in the request, so a new sender is saved first and put back if the test fails.
    const sender = /<([^<>]+)>\s*$/.exec(value('FROM_EMAIL'))?.[1] ?? value('FROM_EMAIL');
    const previousSender = settings['app.from_email'];
    const setSender = async from => { await save({ ...settings, 'app.from_email': from }); settings = await reload(); };
    if (previousSender !== value('FROM_EMAIL')) await setSender(value('FROM_EMAIL'));
    const failed = async reason => {
      if (previousSender !== value('FROM_EMAIL')) await setSender(previousSender);
      refuse(reason);
    };
    let test;
    try {
      test = await request('/api/settings/smtp/test', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...smtp, email: sender }), signal: AbortSignal.timeout(45000) });
    } catch (error) {
      if (error?.name === 'TimeoutError') await failed('The SMTP server did not answer. Check the host, and that the port matches the encryption: 465 uses TLS, 587 uses STARTTLS.');
      throw error;
    }
    if (!test.ok) {
      // Listmonk relays the SMTP server's reply, for example "535 Authentication credentials invalid".
      const said = String((await test.json().catch(() => ({}))).message ?? '').replace(/[^\w .,:;'()\/@<>=+-]/g, ' ').slice(0, 200).trim();
      await failed(`The SMTP server refused the test email${said ? ': ' + said : '.'}`);
    }
    settings.smtp = [smtp, ...(settings.smtp ?? []).slice(1)];
    settings['app.from_email'] = value('FROM_EMAIL');
    await save(settings);
    const saved = await reload();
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
      await save(settings);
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
