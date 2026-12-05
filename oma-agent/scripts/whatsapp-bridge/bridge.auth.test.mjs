import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { bridgeAuthProof } from './bridge_auth.js';

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const CHAT = '15550001111@s.whatsapp.net';
// Every route bridge.js serves besides /auth-proof. A new route must be added here and stay behind the gate.
const ROUTES = [
  ['GET', '/messages'],
  ['GET', '/health'],
  ['GET', `/chat/${CHAT}`],
  ['POST', '/send', { chatId: CHAT, message: 'hi' }],
  ['POST', '/edit', { chatId: CHAT, messageId: 'M1', message: 'hi' }],
  ['POST', '/send-media', { chatId: CHAT, filePath: '/nonexistent' }],
  ['POST', '/send-poll', { chatId: CHAT, question: 'q', options: ['a', 'b'] }],
  ['POST', '/send-location', { chatId: CHAT, latitude: 1, longitude: 2 }],
  ['POST', '/typing', { chatId: CHAT }],
  ['POST', '/read', { chatId: CHAT, messageId: 'M1' }],
];

test('bridge.js serves /auth-proof openly and puts every other route behind the session bearer', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hermes-bridge-auth-'));
  const bridge = new URL('./bridge.js', import.meta.url);
  const baileys = import.meta.resolve('@whiskeysockets/baileys');
  const stub = path.join(dir, 'socket.mjs');
  const loader = path.join(dir, 'loader.mjs');
  const sentFile = path.join(dir, 'sent.log');
  const token = 'bridge-auth-test-token';
  let child;
  try {
    // Baileys stubbed as in bridge.passkey.test.mjs: a paired session that opens at once; sends are recorded, never sent.
    writeFileSync(stub, `
      export * from ${JSON.stringify(baileys)};
      import { initAuthCreds } from ${JSON.stringify(baileys)};
      import { EventEmitter } from 'node:events';
      import { appendFileSync } from 'node:fs';
      export async function useMultiFileAuthState() {
        const creds = initAuthCreds();
        creds.me = { id: '15551234567:1@s.whatsapp.net' };
        return { state: { creds }, saveCreds() {} };
      }
      export async function fetchLatestBaileysVersion() { return { version: [2, 3000, 1] }; }
      export function makeWASocket({ auth }) {
        const record = (event) => appendFileSync(${JSON.stringify(sentFile)}, JSON.stringify(event) + '\\n');
        const socket = {
          ev: new EventEmitter(), ws: new EventEmitter(), authState: auth,
          user: { id: '15551234567:1@s.whatsapp.net', lid: '67890123456789:1@lid' },
          async sendMessage(jid, payload) {
            record({ type: 'send', text: payload.text });
            return { key: { id: 'SENT-' + jid } };
          },
          async sendPresenceUpdate() { record({ type: 'presence' }); },
          async readMessages() { record({ type: 'read' }); },
          async groupMetadata() { record({ type: 'group' }); return { subject: 'g', participants: [] }; },
        };
        const message = (id, remoteJid, fromMe, text = 'approve') => ({
          key: { id, remoteJid, fromMe },
          message: { extendedTextMessage: { text, contextInfo: { stanzaId: 'OMA-ALERT' } } },
        });
        setImmediate(() => {
          socket.ev.emit('connection.update', { connection: 'open' });
          socket.ev.emit('messages.upsert', { type: 'append', messages: [
            message('PHONE', '15551234567@s.whatsapp.net', true),
            message('LID', '67890123456789@lid', true),
            message('LEGACY-ECHO', '15551234567@s.whatsapp.net', true, '☤ *Hermes Agent*\\n────────────\\nLegacy reply'),
            message('OMA-ECHO', '15551234567@s.whatsapp.net', true, '*OMA Agent*\\n────────────\\nNew reply'),
            message('BROADCAST', '15551234567@broadcast', true),
            message('STRANGER', '15550001111@s.whatsapp.net', false),
            message('CONTACT', '15550001111@s.whatsapp.net', true),
          ] });
        });
        return socket;
      }
    `);
    writeFileSync(loader, `
      export async function resolve(specifier, context, next) {
        if (specifier === '@whiskeysockets/baileys' && context.parentURL === ${JSON.stringify(bridge.href)}) {
          return { url: ${JSON.stringify(pathToFileURL(stub).href)}, shortCircuit: true };
        }
        return next(specifier, context);
      }
    `);
    const port = await freePort();
    child = spawn(process.execPath, ['--no-warnings', '--experimental-loader', pathToFileURL(loader).href,
      fileURLToPath(bridge), '--session', path.join(dir, 'session'), '--port', String(port)], {
      windowsHide: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir, HERMES_HOME: dir,
        HERMES_WHATSAPP_BRIDGE_TOKEN: token },
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
    const base = `http://127.0.0.1:${port}`;
    const request = (method, route, body, headers = {}) => fetch(base + route, {
      method,
      headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    const challenge = { 'x-hermes-bridge-challenge': 'nonce-1' };
    let proof;
    for (let attempt = 0; attempt < 100 && !proof; attempt++) {
      assert.equal(child.exitCode, null, output);
      proof = await request('GET', '/auth-proof', undefined, challenge).catch(() => null);
      if (!proof) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(proof, output);
    assert.equal(proof.status, 200, output);
    assert.deepEqual(await proof.json(), { authProof: bridgeAuthProof(token, 'nonce-1') });

    const rejected = [{}, { authorization: 'Bearer wrong' }, { authorization: token }, { authorization: `Basic ${token}` }];
    for (const headers of rejected) {
      for (const [method, route, body] of [...ROUTES, ['GET', '/not-a-route']]) {
        const response = await request(method, route, body, headers);
        assert.equal(response.status, 401, `${method} ${route} with ${JSON.stringify(headers)}`);
      }
    }
    // None of the rejected calls may have reached the socket.
    assert.throws(() => readFileSync(sentFile), { code: 'ENOENT' });

    const bearer = { authorization: `Bearer ${token}` };
    const health = await request('GET', '/health', undefined, bearer);
    assert.equal(health.status, 200);
    const { selfChatJid } = await health.json();
    assert.equal(selfChatJid, '15551234567@s.whatsapp.net');
    const inbox = [];
    for (let attempt = 0; attempt < 100 && !inbox.some(event => event.messageId === 'BROADCAST'); attempt++) {
      const response = await request('GET', '/messages', undefined, bearer);
      assert.equal(response.status, 200);
      inbox.push(...await response.json());
    }
    assert.deepEqual(inbox.map(({ messageId, selfChatJid, quotedMessageId }) => [messageId, selfChatJid, quotedMessageId]), [
      ['PHONE', selfChatJid, 'OMA-ALERT'],
      ['LID', selfChatJid, 'OMA-ALERT'],
      ['BROADCAST', undefined, 'OMA-ALERT'],
    ]);

    // If account linking changes between target resolution and delivery, the old
    // ID must never reach the WhatsApp socket as an ordinary contact.
    const filePath = path.join(dir, 'preview.png');
    writeFileSync(filePath, 'fixture image');
    for (const [route, payload] of [
      ['/send', { message: 'A post needs approval' }],
      ['/send-media', { filePath, mediaType: 'image' }],
    ]) {
      const refused = await request('POST', route, { ...payload, chatId: CHAT, selfChatOnly: true }, bearer);
      assert.equal(refused.status, 500);
      assert.equal((await refused.json()).error, 'The linked WhatsApp self-chat changed');
      const sent = await request('POST', route, { ...payload, chatId: selfChatJid, selfChatOnly: true }, bearer);
      assert.equal(sent.status, 200, output);
    }
    assert.equal((await request('POST', '/send', ROUTES[3][2], bearer)).status, 200, output);
    assert.deepEqual(readFileSync(sentFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [
      { type: 'send', text: '*OMA Agent*\n────────────\nA post needs approval' },
      { type: 'send' },
      { type: 'send', text: '*OMA Agent*\n────────────\nhi' },
    ]);
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    assert.equal(path.dirname(dir), tmpdir());
    rmSync(dir, { recursive: true, force: true });
  }
});
