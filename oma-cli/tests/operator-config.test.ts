import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeDeploymentSettings, planConsoleIngress } from '../src/native-compose';

function fixture(work: (root: string, oma: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'oma-operator-config-'));
  const oma = join(root, '.oma');
  mkdirSync(oma);
  try { work(root, oma); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('native YAML settings supply typed operator choices; legacy dotenv is ignored', () => fixture((root, oma) => {
  writeFileSync(join(oma, '.env'), 'OMA_WORKSPACE_PORT=20000\n');
  writeFileSync(join(oma, 'config.yaml'), `console:\n  url: https://console.example.test\n  registrationEnabled: false\n  corsOrigins: [https://editor.example.test]\nmaintenance:\n  incidentMonitoring: false\nports:\n  gateway: 18652\ningress:\n  mode: direct\n  acmeEmail: ops@example.test\n`);
  const settings = nativeDeploymentSettings(root);
  expect(settings).toMatchObject({ ports: { gateway: 18652, workspace: 18643 }, incidentMonitoring: false,
    console: { OMA_APP_URL: 'https://console.example.test', OMA_COOKIE_SECURE: 'true', OMA_REGISTRATION_ENABLED: 'false',
      OMA_CORS_ORIGINS: '["https://editor.example.test"]' } });
  expect(planConsoleIngress(settings)).toMatchObject({ entrypoint: 'websecure', config: {
    http_port: 80, https_port: 443, bind_address: '0.0.0.0', acme_email: 'ops@example.test', tls: 'acme', console_port: 3000 } });
}));

test('invalid, duplicate, unknown and unsafe YAML are refused', () => fixture((root, oma) => {
  const file = join(oma, 'config.yaml');
  for (const yaml of ['ports: [', 'ports: {}\nports: {}\n', 'ports: {console: "3000"}', 'console: {apiToken: fixture}',
    'ingress: {mode: tunnel, trustedProxyIps: [127.0.0.1]}', 'console: {docsEnabled: &x false, registrationEnabled: *x}']) {
    writeFileSync(file, yaml);
    expect(() => nativeDeploymentSettings(root)).toThrow(/config\.yaml/);
  }
  rmSync(file);
  writeFileSync(join(root, 'external.yaml'), 'ports: {console: 3400}');
  symlinkSync('../external.yaml', file);
  expect(() => nativeDeploymentSettings(root)).toThrow(/config\.yaml/);
}));
