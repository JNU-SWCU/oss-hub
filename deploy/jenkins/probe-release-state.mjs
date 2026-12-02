import { execFileSync } from 'node:child_process';
import {
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  lstatSync,
  writeFileSync,
} from 'node:fs';
import { join, isAbsolute, dirname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { parseDotenv } from './validate-production-env.mjs';

class StateError extends Error {}
const fail = (reason) => {
  throw new StateError(reason);
};
const run = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const docker = (...args) => run('docker', args);
const inspect = (...args) => {
  const values = JSON.parse(docker(...args));
  if (!Array.isArray(values) || values.length !== 1) fail('ambiguous inspect');
  return values[0];
};
const semver = (tag) => {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag))
    fail('invalid version');
  return tag.slice(1).split('.').map(BigInt);
};
const same = (a, b, reason) => {
  if (a !== b) fail(reason);
};
const verifyImage = (tag, sha, imageId) => {
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) fail('invalid image identity');
  const image = inspect('image', 'inspect', `oss-hub-backend:${tag}`);
  same(image.Id, imageId, 'moved previous image tag');
  same(
    image.Config?.Labels?.['org.opencontainers.image.version'],
    tag,
    'image version mismatch',
  );
  same(
    image.Config?.Labels?.['org.opencontainers.image.revision'],
    sha,
    'image revision mismatch',
  );
};
const hash = (file) =>
  createHash('sha256').update(readFileSync(file)).digest('hex');
const mount = (container, destination) => {
  const matches = container.Mounts.filter(
    (item) =>
      item.Destination === destination &&
      item.Type === 'bind' &&
      item.RW === false,
  );
  if (matches.length !== 1 || !isAbsolute(matches[0].Source))
    fail('unsupported bind mount');
  return realpathSync(matches[0].Source);
};

try {
  const [tag, sha, mode, source, secrets, keyIdentityFile] =
    process.argv.slice(2);
  const target = semver(tag);
  if (!/^[a-f0-9]{40}$/.test(sha)) fail('invalid revision');
  if (mode === '--verify-keys') {
    const metadata = lstatSync(source);
    if (!metadata.isFile() || (metadata.mode & 0o077) !== 0)
      fail('unprotected key identity');
    const identity = JSON.parse(readFileSync(source, 'utf8'));
    same(
      identity.generation,
      realpathSync(secrets),
      'previous key generation mismatch',
    );
    for (const role of ['collection', 'operations']) {
      if (!/^[a-f0-9]{64}$/.test(identity.hashes?.[role]))
        fail('invalid previous key identity');
      same(
        hash(join(identity.generation, `${role}.pem`)),
        identity.hashes[role],
        'previous key bytes changed',
      );
    }
    process.exit(0);
  }
  if (mode === '--verify-image') {
    if (process.argv.length !== 6) fail('invalid image verification arguments');
    verifyImage(tag, sha, source);
    process.stdout.write('ROLLBACK_PREFLIGHT=ok\n');
    process.exit(0);
  }
  const ids = docker(
    'ps',
    '--all',
    '--quiet',
    '--filter',
    'label=com.docker.compose.project=oss-hub',
  )
    .split(/\s+/)
    .filter(Boolean);
  if (!ids.length) fail('unsupported empty host');
  const services = {};
  for (const id of ids) {
    const container = inspect('inspect', id);
    const labels = container.Config.Labels;
    const service = labels['com.docker.compose.service'];
    if (
      labels['com.docker.compose.project'] !== 'oss-hub' ||
      !['postgres', 'backend', 'nginx', 'mail-worker', 'certbot'].includes(
        service,
      )
    )
      fail('invalid service inventory');
    if (services[service])
      fail(
        `SPLIT_STATE duplicate ${service}: ${services[service].Name || services[service].Id}, ${container.Name || id}`,
      );
    services[service] = container;
  }
  for (const container of Object.values(services)) {
    if (container === services.certbot) {
      if (
        !/^[a-f0-9]{64}$/.test(
          container.Config.Labels['com.docker.compose.config-hash'] ?? '',
        )
      )
        fail('missing certbot definition hash');
      continue; // Certificate freshness and health are not a release gate.
    }
    const state = container.State;
    if (
      !state.Running ||
      state.Paused ||
      state.Restarting ||
      state.Dead ||
      state.Status !== 'running' ||
      (container.Config.Healthcheck &&
        container.Config.Healthcheck.Test?.[0] !== 'NONE' &&
        state.Health?.Status !== 'healthy')
    )
      fail('service not healthy running');
  }
  const backend = services.backend;
  if (!backend || !services.nginx || !services.postgres)
    fail('missing required service');
  if (
    services['mail-worker'] &&
    services['mail-worker'].Image !== backend.Image
  )
    fail('mail worker image mismatch');
  const labels = backend.Config.Labels;
  const previousTag = labels['org.opencontainers.image.version'];
  const previousSha = labels['org.opencontainers.image.revision'];
  const current = semver(previousTag);
  if (
    !/^[a-f0-9]{40}$/.test(previousSha) ||
    !/^sha256:[a-f0-9]{64}$/.test(backend.Image)
  )
    fail('invalid image identity');
  if (
    backend.Config.Image !== `oss-hub-backend:${previousTag}` &&
    backend.Config.Image !== backend.Image
  )
    fail('image tag mismatch');
  verifyImage(previousTag, previousSha, backend.Image);
  if (tag === previousTag && sha !== previousSha)
    fail('same tag different revision');
  const comparison =
    target
      .map((value, index) =>
        value < current[index] ? -1 : value > current[index] ? 1 : 0,
      )
      .find((value) => value !== 0) ?? 0;
  const result = {
    decision: comparison <= 0 ? 'noop' : 'deploy',
    tag: previousTag,
    sha: previousSha,
    imageId: backend.Image,
    postgresId: services.postgres.Id,
  };
  if (mode === '--capture' || mode === '--verify') {
    const nginx = mount(services.nginx, '/etc/nginx/conf.d');
    const stableNginx =
      nginx ===
      (process.env.OSS_HUB_NGINX_CONF_DIR || '/var/lib/oss-hub/runtime/nginx');
    const paths = (stableNginx ? [backend] : [backend, services.nginx]).map(
      (container) => {
        const config =
          container.Config.Labels['com.docker.compose.project.config_files'];
        const directory =
          container.Config.Labels['com.docker.compose.project.working_dir'];
        const files = config?.split(',') ?? [];
        if (
          files.length < 1 ||
          files.length > 2 ||
          files.some((file) => !isAbsolute(file)) ||
          !directory ||
          !isAbsolute(directory)
        )
          fail('unsupported previous compose labels');
        const canonicalFiles = files.map((file) => realpathSync(file));
        if (files.length === 2) {
          same(config, canonicalFiles.join(','), 'noncanonical compose files');
          same(
            directory,
            realpathSync(directory),
            'noncanonical working directory',
          );
        }
        return {
          compose: canonicalFiles[0],
          overlay: canonicalFiles[1],
          directory: realpathSync(directory),
        };
      },
    );
    for (const path of paths) {
      same(path.compose, paths[0].compose, 'incoherent compose files');
      same(path.overlay, paths[0].overlay, 'incoherent compose files');
      same(path.directory, paths[0].directory, 'incoherent working directory');
    }
    if (!stableNginx)
      same(
        nginx,
        realpathSync(join(paths[0].directory, 'deploy/nginx')),
        'nginx mount mismatch',
      );
    same(
      paths[0].compose,
      join(paths[0].directory, 'compose.yml'),
      'unsupported compose path',
    );
    if (paths[0].overlay !== undefined) {
      const { directory, overlay } = paths[0];
      const target = basename(directory);
      if (!['candidate', 'previous'].includes(target))
        fail('unsupported image overlay path');
      same(
        overlay,
        join(dirname(directory), `${target}-image.json`),
        'unsupported image overlay path',
      );
      const metadata = lstatSync(overlay);
      if (
        !metadata.isFile() ||
        metadata.uid !== process.getuid() ||
        (metadata.mode & 0o022) !== 0
      )
        fail('untrusted image overlay');
      same(
        JSON.stringify(JSON.parse(readFileSync(overlay, 'utf8'))),
        JSON.stringify({ services: { backend: { image: backend.Image } } }),
        'unsupported image overlay',
      );
      result.imageOverlay = { path: overlay, hash: hash(overlay) };
    }
    const generation = realpathSync(join(secrets, 'current'));
    for (const role of ['collection', 'operations']) {
      same(
        mount(backend, `/run/secrets/github_${role}_app_private_key`),
        realpathSync(join(generation, `${role}.pem`)),
        'key mount mismatch',
      );
    }
    const inventory = readdirSync(nginx).sort();
    const upstream = 'upstream.conf';
    const files = inventory.filter((name) => name !== upstream);
    if (
      !files.length ||
      inventory.some((name) => !statSync(join(nginx, name)).isFile())
    )
      fail('unsupported nginx directory');
    if (stableNginx && inventory.includes(upstream)) {
      const name = backend.Name?.replace(/^\//, '');
      if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name))
        fail('invalid active backend name');
      same(
        readFileSync(join(nginx, upstream), 'utf8'),
        `upstream oss_hub_backend { server ${name}:4000; }\n`,
        'active nginx upstream mismatch',
      );
      result.nginxUpstream = true;
    }
    Object.assign(result, {
      compose: paths[0].compose,
      directory: paths[0].directory,
      nginx,
      generation,
      composeHash: hash(paths[0].compose),
      nginxHashes: Object.fromEntries(
        files.map((name) => [name, hash(join(nginx, name))]),
      ),
    });
    const hasCertbot = /^  certbot:\s*$/m.test(
      readFileSync(paths[0].compose, 'utf8'),
    );
    same(
      Boolean(services.certbot),
      hasCertbot,
      'certbot inventory differs from release compose',
    );
    if (mode === '--capture') {
      const expectedFiles = run('git', [
        '-C',
        source,
        'ls-tree',
        '--name-only',
        `${previousSha}:deploy/nginx`,
      ])
        .split('\n')
        .sort();
      same(
        JSON.stringify(files),
        JSON.stringify(expectedFiles.filter((name) => name !== upstream)),
        'previous nginx inventory differs from revision',
      );
      if (expectedFiles.includes(upstream) && !inventory.includes(upstream))
        fail('missing nginx upstream');
      for (const [relative, actual] of [
        ['compose.yml', paths[0].compose],
        ...(stableNginx ? files : inventory).map((name) => [
          `deploy/nginx/${name}`,
          join(nginx, name),
        ]),
      ]) {
        const expected = execFileSync(
          'git',
          ['-C', source, 'show', `${previousSha}:${relative}`],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        if (!expected.equals(readFileSync(actual)))
          fail('previous config differs from revision');
      }
      if (keyIdentityFile !== undefined) {
        writeFileSync(
          keyIdentityFile,
          JSON.stringify({
            generation,
            hashes: Object.fromEntries(
              ['collection', 'operations'].map((role) => [
                role,
                hash(join(generation, `${role}.pem`)),
              ]),
            ),
          }),
          { flag: 'wx', mode: 0o600 },
        );
      }
    } else {
      const previous = JSON.parse(readFileSync(source, 'utf8'));
      if (previous.nginxUpstream && !result.nginxUpstream)
        fail('missing active nginx upstream');
      for (const key of [
        'tag',
        'sha',
        'imageId',
        'compose',
        'directory',
        'generation',
        'composeHash',
      ])
        same(result[key], previous[key], `recovery ${key} mismatch`);
      if (
        !stableNginx ||
        previous.nginx !== join(previous.directory, 'deploy/nginx')
      )
        same(nginx, previous.nginx, 'recovery nginx mount mismatch');
      same(
        JSON.stringify(result.imageOverlay),
        JSON.stringify(previous.imageOverlay),
        'recovery image overlay mismatch',
      );
      same(
        JSON.stringify(result.nginxHashes),
        JSON.stringify(previous.nginxHashes),
        'recovery nginx bytes mismatch',
      );
    }
  } else if (mode === '--storage') {
    const values = parseDotenv(readFileSync(source, 'utf8'));
    const keys = [
      'SUBMISSION_FILE_STORAGE_MODE',
      'SUBMISSION_FILE_S3_ENDPOINT',
      'SUBMISSION_FILE_S3_REGION',
      'SUBMISSION_FILE_S3_BUCKET',
      'SUBMISSION_FILE_S3_FORCE_PATH_STYLE',
    ];
    const active = new Map(
      backend.Config.Env.map((entry) => {
        const index = entry.indexOf('=');
        return [entry.slice(0, index), entry.slice(index + 1)];
      }),
    );
    for (const key of keys) {
      if (!values.get(key)) fail('missing storage configuration');
      same(values.get(key), active.get(key), 'storage tuple mismatch');
    }
  } else if (mode !== undefined) fail('invalid mode');
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(
    `FAIL_CLOSED release_state: ${error instanceof StateError ? error.message : 'invalid input or external command failed'}`,
  );
  process.exitCode = 1;
}
