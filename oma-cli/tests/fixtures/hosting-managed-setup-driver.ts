import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock, alive } from '../../src/app-manager/core/lock';
import { applyManagedSetup, runManagedSetupWorker } from '../../src/hosting-managed-setup';
import { resolveNativeSettings } from '../../src/native-compose';
import { readOperatorConfig } from '../../src/operator-config';

const directory = process.cwd(), oma = join(directory, '.oma');
const applied = () => resolveNativeSettings(readOperatorConfig(oma));
const pidFile = join(oma, 'launcher.pid');

if (process.argv[2] === 'launch') {
  writeFileSync(pidFile, String(process.pid));
  const release = await acquireLock(join(oma, 'managed-tunnel-operation'), {
    pid: process.pid, opId: crypto.randomUUID(), command: 'fixture', started_at: new Date().toISOString(),
  }, 0);
  const operation = join(oma, '.operation');
  mkdirSync(operation, { mode: 0o700 });
  try {
    const receipt = await applyManagedSetup(directory, {
      provisioningUrl: 'https://controller.example.test', installationId: 'install_42', enrollmentToken: process.env.FIXTURE_ENROLLMENT_TOKEN!,
    }, { applied, transport: (async (_url: string | URL | Request, _init?: RequestInit) => Response.json({
      installationId: 'install_42', installationToken: 'fixture-installation', connectorToken: 'Zml4dHVyZQ==',
    })) as typeof fetch });
    console.log(JSON.stringify(receipt));
  } finally { rmSync(operation, { recursive: true }); await release(); }
} else if (process.argv[2] === '_hosting-managed-apply') {
  const parent = Number(readFileSync(pidFile, 'utf8')), deadline = Date.now() + 3_000;
  for (; alive(parent) && Date.now() < deadline;) await Bun.sleep(10);
  const unexpected = async () => { throw new Error('unexpected fixture side effect'); };
  await runManagedSetupWorker(directory, {
    responseGraceMs: 0, applied, hasOwner: async () => true,
    async startConnector() {
      writeFileSync(join(oma, 'worker-report.json'), JSON.stringify({
        cwd: directory, argv: process.argv.slice(2), parentAlive: alive(parent),
        environmentAllowed: Object.keys(process.env).every(key => ['PATH', 'HOME', 'LC_ALL'].includes(key)),
      }));
      throw new Error('fixture connector stops before any Console changes');
    },
    request: unexpected, connector: unexpected, validate: unexpected, stop: unexpected, setup: unexpected, start: unexpected,
  });
} else throw new Error('unexpected fixture command');
