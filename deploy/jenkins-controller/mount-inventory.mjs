import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export function missingMounts(required, mounts) {
  return [...new Set(required)].sort().filter(
    (source) =>
      !mounts.some((mount) => {
        if (
          mount.type !== 'bind' ||
          !isAbsolute(mount.source) ||
          mount.target !== mount.source
        )
          return false;
        const path = relative(mount.source, source);
        return (
          path === '' ||
          (path !== '..' && !path.startsWith('../') && !isAbsolute(path))
        );
      }),
  );
}

export function checkInventory(
  root = fileURLToPath(new URL('../..', import.meta.url)),
) {
  const appRoot = '/var/lib/oss-hub';
  const config = (file) =>
    JSON.parse(
      execFileSync(
        'docker',
        [
          'compose',
          '--env-file',
          '/dev/null',
          '-f',
          file,
          'config',
          '--format',
          'json',
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...Object.fromEntries(
              [
                ...readFileSync(join(root, file), 'utf8').matchAll(
                  /\$\{(\w+):\?/g,
                ),
              ].map(([, name]) => [name, 'fixture']),
            ),
            PATH: process.env.PATH,
            IMAGE_TAG: 'fixture',
            CONTROLLER_BRIDGE_IP: '172.17.0.1',
            GITHUB_COLLECTION_APP_PRIVATE_KEY_SOURCE: `${appRoot}/secrets/current/collection.pem`,
            GITHUB_OPERATIONS_APP_PRIVATE_KEY_SOURCE: `${appRoot}/secrets/current/operations.pem`,
          },
        },
      ),
    );
  const app = config('compose.yml');
  const controller = config('deploy/jenkins-controller/compose.yml');
  const required = Object.values(app.services).flatMap((service) =>
    (service.volumes ?? [])
      .filter((volume) => volume.type === 'bind')
      .map((volume) => volume.source),
  );
  for (const service of Object.values(app.services)) {
    for (const secret of service.secrets ?? [])
      required.push(app.secrets[secret.source].file);
  }
  const scripts = readdirSync(join(root, 'deploy/jenkins'))
    .filter((file) => file.endsWith('.sh'))
    .map((file) => `deploy/jenkins/${file}`);
  for (const file of [
    'Jenkinsfile',
    'Jenkinsfile.cleanup',
    'Jenkinsfile.edge-watch',
    'Jenkinsfile.edge-rollback',
    ...scripts,
  ]) {
    const text = readFileSync(join(root, file), 'utf8');
    required.push(
      ...(text.match(
        /\/(?:var\/lib\/oss-hub|etc\/oss-hub|etc\/machine-id)(?![A-Za-z0-9_-])(?:\/[\w.-]+)*/g,
      ) ?? []),
    );
  }
  const missing = missingMounts(required, controller.services.jenkins.volumes);
  if (missing.length)
    throw new Error(
      `Missing same-path controller binds: ${missing.join(', ')}`,
    );
  return [...new Set(required)].sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const covered = checkInventory();
  console.log(`MOUNT_INVENTORY=ok (${covered.length} app and pipeline paths)`);
}
