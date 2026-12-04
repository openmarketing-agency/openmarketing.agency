import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HELPER_IMAGE, TRAEFIK_IMAGE } from '../../src/app-manager/docker/images';

/** A real app route on a disposable Docker network, with no public listener or DNS dependency. */
export function upgradeAppRoute(directory: string) {
  const name = `oma-upgrade-test-${randomUUID()}`, app = `${name}-app`, edge = `${name}-edge`, inactive = `${name}-inactive`;
  const hostname = 'upgrade-app.example.test';
  const docker = (args: string[], required = true) => {
    const result = Bun.spawnSync(['docker', ...args], { timeout: 10_000 });
    if (required && result.exitCode !== 0) throw new Error(`Docker fixture ${args[0]} failed: ${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  };
  const cleanup = () => {
    docker(['rm', '-f', edge, app, inactive], false);
    docker(['network', 'rm', name], false);
  };
  const route = join(directory, 'upgrade-route.json');
  writeFileSync(route, JSON.stringify({ http: { routers: { app: { rule: `Host(\`${hostname}\`)`, service: 'app' } },
    services: { app: { loadBalancer: { servers: [{ url: `http://${app}:8080` }] } } } } }));
  try {
    docker(['network', 'create', name]);
    docker(['create', '--pull', 'never', '--name', app, '--network', name, HELPER_IMAGE,
      'sh', '-ec', 'mkdir /www; printf "catalog app" >/www/index.html; exec httpd -f -p 8080 -h /www']);
    docker(['create', '--pull', 'never', '--name', inactive, '--network', name, HELPER_IMAGE, 'sleep', '600']);
    docker(['create', '--pull', 'never', '--name', edge, '--network', name, '-p', '127.0.0.1::8000',
      '-v', `${route}:/route.yml:ro`, TRAEFIK_IMAGE, '--entryPoints.web.address=:8000', '--providers.file.filename=/route.yml']);
    const identity = () => docker(['inspect', '--format', '{{.Id}} {{.State.StartedAt}}', edge, app, inactive]);
    return { hostname, identity, cleanup, action(action: 'start' | 'stop') {
      if (action === 'start') {
        docker(['start', app, edge]);
        const address = docker(['port', edge, '8000/tcp']);
        return new URL(`http://${address}`);
      }
      docker(['stop', '-t', '1', edge, app]);
    } };
  } catch (error) { cleanup(); throw error; }
}
