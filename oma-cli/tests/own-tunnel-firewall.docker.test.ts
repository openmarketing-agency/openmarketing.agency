import { expect, test } from 'bun:test';
import { randomInt, randomUUID } from 'node:crypto';
import { stringify } from 'yaml';
import { HELPER_IMAGE, TRAEFIK_IMAGE } from '../src/app-manager/docker/images';
import { connectorPeerMatches, ownTunnelFirewallArgs } from '../src/managed-tunnel-connector';
import { enrolledTunnelEntry, enrolledTunnelRouter, isolatedTunnelOrigin } from '../src/managed-tunnel-peer';

const docker = (args: string[], required = true, input?: string) => {
  const result = Bun.spawnSync(['docker', ...args], { timeout: 10_000, ...(input !== undefined ? { stdin: Buffer.from(input) } : {}) });
  if (required && result.exitCode !== 0) throw new Error(`Docker fixture ${args[0]} failed: ${result.stderr.toString()}`);
  return result;
};

// Explicit opt-in: this starts only disposable Docker fixtures and makes no provider requests.
test.skipIf(process.env.OMA_TEST_DOCKER !== '1')('the kernel permits only the isolated origin and denies other private sockets', async () => {
  const prefix = `oma-tunnel-test-${randomUUID()}`;
  const origin = `${prefix}-origin`, egress = `${prefix}-egress`;
  const edge = `${prefix}-edge`, backend = `${prefix}-backend`, holder = `${prefix}-holder`;
  const run = docker;
  const probe = (url: string, user = '0:0') => run(['run', '--rm', '--pull', 'never', '--network', `container:${holder}`,
    '--user', user, '--cap-drop', 'ALL', HELPER_IMAGE, 'wget', '-q', '-T', '1', '-O', '/dev/null', url], false).exitCode;
  try {
    run(['network', 'create', '--internal', origin]);
    run(['network', 'create', egress]);
    run(['run', '-d', '--pull', 'never', '--name', edge, '--network', origin, '--network-alias', 'oma-tunnel-origin',
      HELPER_IMAGE, 'sh', '-ec', 'mkdir /www; printf ok >/www/index.html; for p in 80 8090 8091; do httpd -p "$p" -h /www; done; exec httpd -f -p 8093 -h /www']);
    run(['run', '-d', '--pull', 'never', '--name', backend, '--network', egress, '--network-alias', 'private-backend',
      HELPER_IMAGE, 'sh', '-ec', 'mkdir /www; printf ok >/www/index.html; exec httpd -f -p 13000 -h /www']);
    const namespace = run(['run', '-d', '--pull', 'never', '--name', holder,
      '--network', `name=${egress},gw-priority=1`, '--network', origin,
      HELPER_IMAGE, 'sh', '-ec', 'mkdir /www; printf ok >/www/index.html; exec httpd -f -p 127.0.0.1:49312 -h /www']).stdout.toString().trim();
    const ip = run(['inspect', '--format', `{{(index .NetworkSettings.Networks "${origin}").IPAddress}}`, edge]).stdout.toString().trim();
    const backendIp = run(['inspect', '--format', `{{(index .NetworkSettings.Networks "${egress}").IPAddress}}`, backend]).stdout.toString().trim();
    const forbidden = [80, 8090, 8091].map(port => `http://${ip}:${port}`);
    forbidden.push(`http://${backendIp}:13000`, 'http://127.0.0.1:49312');
    for (const url of forbidden) expect(probe(url)).toBe(0);
    expect(probe(`http://${ip}:8093`)).toBe(0);
    run(ownTunnelFirewallArgs(namespace));
    expect(probe(`http://${ip}:8093`, '65534:65534')).not.toBe(0);
    expect(probe(`http://${backendIp}:13000`, '65534:65534')).not.toBe(0);
    expect(probe('http://127.0.0.1:49312', '65534:65534')).toBe(0);
    run(ownTunnelFirewallArgs(namespace, ip));
    // Name resolution goes through Docker's NAT-translated DNS after policy is active.
    expect(probe('http://oma-tunnel-origin:8093')).toBe(0);
    expect(probe('http://127.0.0.1:49312', '65534:65534')).toBe(0);
    for (const url of forbidden) expect(probe(url)).not.toBe(0);
  } finally {
    for (const name of [holder, edge, backend]) run(['rm', '-f', name], false);
    for (const name of [origin, egress]) run(['network', 'rm', name], false);
  }
}, 30_000);

test.skipIf(process.env.OMA_TEST_DOCKER !== '1')('Traefik logs prove the actual reserved socket peer and only the selected Console host', () => {
  const prefix = `oma-tunnel-test-${randomUUID()}`;
  const network = `${prefix}-origin`, edge = `${prefix}-edge`, holder = `${prefix}-holder`;
  const backend = `${prefix}-backend`;
  const subnet = `10.243.${randomInt(256)}`, peer = `${subnet}.10`;
  const volume = `${prefix}-routes`, file = 'routes.yml';
  const console = 'console.example.test';
  try {
    docker(['run', '--rm', '--pull', 'never', '--network', 'none', '-i', '--mount', `type=volume,source=${volume},target=/fixtures`,
      HELPER_IMAGE, 'sh', '-ec', 'cat > /fixtures/routes.yml'], true, stringify({ http: { routers: {
      [enrolledTunnelRouter]: { rule: `Host(\`${console}\`) && ClientIP(\`${peer}\`)`, entryPoints: [enrolledTunnelEntry], service: 'fixture' },
      fixtureRecovery: { rule: 'Host(`localhost`)', entryPoints: ['recovery'], service: 'fixture' },
      fixtureApp: { rule: 'Host(`app.example.test`)', service: 'fixture' },
    }, services: { fixture: { loadBalancer: { servers: [{ url: 'http://fixture-backend:13000' }] } } } } }));
    docker(['network', 'create', '--internal', '--subnet', `${subnet}.0/28`, '--ip-range', `${subnet}.0/29`, network]);
    docker(['run', '-d', '--pull', 'never', '--name', edge, '--network', network, '--network-alias', 'oma-tunnel-origin',
      '--mount', `type=volume,source=${volume},target=/fixtures,readonly`, TRAEFIK_IMAGE,
      '--entrypoints.web.address=:80', '--entrypoints.web.asdefault=true', '--entrypoints.recovery.address=:8091',
      `--entrypoints.${enrolledTunnelEntry}.address=:8093`, `--providers.file.filename=/fixtures/${file}`, '--accesslog', '--accesslog.format=json']);
    docker(['run', '-d', '--pull', 'never', '--name', backend, '--network', network, '--network-alias', 'fixture-backend',
      HELPER_IMAGE, 'httpd', '-f', '-p', '13000']);
    const namespace = docker(['run', '-d', '--pull', 'never', '--name', holder, '--network', network, '--ip', peer,
      HELPER_IMAGE, 'sleep', '60']).stdout.toString().trim();
    const ip = docker(['inspect', '--format', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, edge]).stdout.toString().trim();
    docker(ownTunnelFirewallArgs(namespace, ip));
    const probes = [console, 'localhost', '127.0.0.1', 'app.example.test'].map((host, i) => ({
      host, routed: i === 0, path: `/.well-known/oma-tunnel-peer-${randomUUID()}`,
    }));
    const results = probes.map(({ host, path }) => docker(['run', '--rm', '--pull', 'never', '--network', `container:${namespace}`, '--user', '65534:65534',
      '--cap-drop', 'ALL', HELPER_IMAGE, 'wget', '-T', '1', '-O', '/dev/null', `--header=Host: ${host}`, `${isolatedTunnelOrigin}${path}`], false).stderr.toString());
    const logs = docker(['logs', edge]);
    const emitted = `${logs.stdout}\n${logs.stderr}`;
    for (const [i, { host, path, routed }] of probes.entries()) {
      if (!connectorPeerMatches(emitted, path, peer, { host, routed })) throw new Error(`Peer proof failed for ${host}: ${results[i]}\n${emitted}`);
    }
  } finally {
    for (const name of [holder, edge, backend]) docker(['rm', '-f', name], false);
    docker(['network', 'rm', network], false);
    docker(['volume', 'rm', volume], false);
  }
}, 25_000);