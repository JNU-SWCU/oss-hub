import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  cpSync,
  realpathSync,
  symlinkSync,
  statSync,
  chmodSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const helpers = dirname(fileURLToPath(import.meta.url));
const oldId = `sha256:${'1'.repeat(64)}`;
const newId = `sha256:${'2'.repeat(64)}`;
const composeFixture = 'services:\n  certbot:\n    image: synthetic\n';
const fakeDocker = String.raw`#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const a = process.argv.slice(2), root = process.env.FIXTURE;
const statePath = path.join(root, 'state.json');
const state = JSON.parse(fs.readFileSync(statePath));
fs.appendFileSync(path.join(root,'ledger.jsonl'), JSON.stringify({command:'docker', args:a})+'\n');
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
const output = value => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
const target = (id = 'nginx') => {
  const file = path.join(state.containers[id].Mounts[0].Source, 'upstream.conf');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').match(/server ([^:]+):4000/)?.[1] : undefined;
};
if (a[0] === 'ps') {
  const service = a.find(v => v.startsWith('label=com.docker.compose.service='))?.split('=').at(-1);
  if (service === 'backend' && state.injectInventory) { state.injectInventory = false; save(); process.exit(47); }
  output(Object.entries(state.containers).filter(([, c]) =>
    (!service || service === c.Config.Labels['com.docker.compose.service']) && (a.includes('--all') || a.includes('-aq') || c.State.Running)
  ).map(([id]) => service === 'nginx' && a.includes('--quiet') && !a.includes('--all') ? 'abcdef012345' : id).join('\n'));
}
else if (a[0] === 'run' && a.includes('curl')) {
  const netns = a[a.indexOf('--network')+1];
  const entry = a.indexOf('--entrypoint');
  if (!['container:nginx','container:abcdef012345'].includes(netns) || !state.images[a[entry+2]]) process.exit(53);
  const result = require('node:child_process').spawnSync('curl', a.slice(entry+3), {stdio:'inherit'});
  process.exit(result.status ?? 1);
}
else if (a[0] === 'inspect') {
  if (state.failure === 'inspect') process.exit(41);
  const c = state.containers[a.at(-1)];
  if (!c) process.exit(41);
  if (a[2]?.includes('com.docker.compose.config-hash')) output(c.Config.Labels['com.docker.compose.config-hash'] ?? '');
  else if (a[2] === '{{json .HostConfig.PortBindings}}') output('{}');
  else if (a[1] === '-f') output(c.State.Running + ':' + (c.State.Running ? 1 : 0));
  else output([c]);
  if (c.State.Health.Status === 'starting' && state.failure !== 'interrupted') { c.State.Health.Status = 'healthy'; save(); }
} else if (a[0] === 'exec') {
  const c = state.containers[a[1]];
  if (!c?.State.Running) process.exit(41);
  if (c.Config.Labels['com.docker.compose.service'] === 'nginx') {
    if (a[2] === 'sh') output(String(state.workerPid || 1));
    else if (a.at(-1) === '-t') {
      if (['nginx','diagnostic'].includes(state.failure) && target() === 'backend-new') process.exit(48);
    } else if (a.at(-1) === 'reload') {
      state.workerPid = (state.workerPid || 1) + 1;
      state.upstream = target();
      state.active = state.containers[state.upstream]?.Image === state.images['oss-hub-backend:v1.1.0'].Id ? 'candidate' : 'previous';
      save();
    }
  } else if (a.at(-1) === 'FRONTEND_URL') output('https://public.example.test/');
  else if (a[2] === 'node') {
    const role = a.at(-1).includes('collection') ? 'collection' : 'operations';
    const bytes = c.mountedKeys?.[role] ?? state.mountedKeys[role];
    if (a[1] === 'backend-new' && state.failure === 'key-digest') output('mismatch');
    else output(crypto.createHash('sha256').update(bytes).digest('hex'));
  } else process.exit(49);
} else if (a[0] === 'stop') {
  const id = a.at(-1);
  if (id === 'backend' && state.failure === 'stop-interrupted' && !state.stopInterrupted) {
    state.stopInterrupted = state.containers[id].State.Running;
    save();
    process.exit(130);
  }
  state.containers[id].State.Running = false;
  if (id === 'backend' && state.containers['backend-new']) {
    state.active = 'candidate';
    if (state.failure === 'recovery-overlay-drift') fs.appendFileSync(state.previousOverlay, '\n');
    if (state.failure === 'recovery-image-drift') state.images['oss-hub-backend:v1.0.0'].Id = state.images['oss-hub-backend:v1.1.0'].Id;
    if (state.failure === 'pruned-previous') fs.rmSync(state.previousDirectory, { recursive: true });
  }
  save();
} else if (a[0] === 'rm') {
  delete state.containers[a.at(-1)];
  save();
  if (a.at(-1) === 'backend' && ['recovery-overlay-drift','recovery-image-drift','recovery','recovery-key-drift','recovery-mounted-key-drift','pruned-previous'].includes(state.failure)) process.exit(46);
} else if (a[0] === 'image' && a[1] === 'inspect') {
  if (state.failure === 'image-inspect') process.exit(41);
  if (state.failure === 'image-empty-output') process.exit(0);
  if (state.failure === 'image-malformed-output') { output('{'); process.exit(0); }
  const image = state.images[a.at(-1)];
  if (!image) process.exit(42);
  if (a.includes('--format')) {
    const format = a[a.indexOf('--format')+1];
    output(format.includes('.Id') ? image.Id : image.Config.Labels[format.includes('version') ? 'org.opencontainers.image.version' : 'org.opencontainers.image.revision']);
  } else output([image]);
} else if (a[0] === 'compose') {
  if (a[1] !== '-p' || a[2] !== 'oss-hub' || a[3] !== '-f') process.exit(43);
  const files = [a[4]];
  let index = 5;
  if (a[index] === '-f') { files.push(a[index+1]); index += 2; }
  if (a[index] !== '--env-file') process.exit(43);
  const compose = files[0], op = a[index+2], tag = process.env.IMAGE_TAG, candidate = tag === 'v1.1.0';
  if (op === 'config') {
    if (a.includes('--hash')) output(a.at(-1) + ' ' + 'a'.repeat(64));
    else output({services:{nginx:{image:'synthetic-nginx'}}});
  } else if (op === 'up') {
    if (!a.includes('--no-deps')) process.exit(44);
    const service = a.at(-1);
    if (service === 'nginx' || service === 'certbot') process.exit(44);
    if (!candidate && state.failure === 'recovery') process.exit(45);
    if (!candidate && state.failure === 'recovery-key-drift') fs.writeFileSync(path.join(root,'secrets/old/collection.pem'), 'synthetic changed during recovery');
    const reference = files.length === 2 ? JSON.parse(fs.readFileSync(files[1])).services.backend.image : 'oss-hub-backend:'+tag;
    const image = state.images[reference] ?? Object.values(state.images).find(image => image.Id === reference);
    if (!image) process.exit(42);
    if (service === 'mail-worker') {
      state.containers['mail-worker'] = { ...structuredClone(state.containers.postgres), Id: 'mail-worker', Image: image.Id };
      state.containers['mail-worker'].Config.Labels['com.docker.compose.service'] = service;
      save();
      if (candidate && state.failure === 'worker') process.exit(46);
      process.exit(0);
    }
    const scaling = a.includes('--no-recreate') && a.includes('--scale') && a.includes('backend=2');
    if (service !== 'backend' || (!scaling && !a.includes('--force-recreate'))) process.exit(44);
    const id = scaling && candidate ? 'backend-new' : 'backend';
    const be = structuredClone(state.containers.backend ?? state.containers['backend-new']);
    be.Id = id;
    be.Name = '/' + id;
    be.NetworkSettings = { Networks: { default: { IPAddress: id === 'backend-new' ? '172.20.0.3' : '172.20.0.2' } } };
    be.Image = image.Id; be.Config.Image = reference;
    Object.assign(be.Config.Labels, image.Config.Labels);
    be.Config.Labels['com.docker.compose.project.config_files'] = files.join(',');
    be.Config.Labels['com.docker.compose.project.working_dir'] = path.dirname(compose);
    be.State.Running = true;
    be.State.Health.Status = scaling ? state.failure === 'unhealthy-new' ? 'unhealthy' : 'starting' : 'healthy';
    be.mountedKeys = {};
    for (const role of ['collection','operations']) {
      const source = process.env['GITHUB_'+role.toUpperCase()+'_APP_PRIVATE_KEY_SOURCE'];
      const m = be.Mounts.find(m => m.Destination.includes(role));
      m.Source = fs.realpathSync(source);
      be.mountedKeys[role] = fs.readFileSync(source,'utf8');
    }
    if (!candidate && state.failure === 'recovery-mounted-key-drift') be.mountedKeys.collection = 'synthetic incorrect mounted bytes';
    if (!scaling) { delete state.containers['backend-new']; state.active = candidate ? 'candidate' : 'previous'; }
    state.containers[id] = be;
    if (candidate && state.failure === 'inventory') state.injectInventory = true;
    save();
    if (candidate && state.failure === 'old-key-drift') { fs.writeFileSync(path.join(root,'secrets/old/collection.pem'), 'synthetic replaced old key'); process.exit(46); }
    if (candidate && state.failure === 'diagnostic-hang') { console.error('CANDIDATE_UP_FAILED'); process.exit(46); }
    if (candidate && state.failure === 'partial-up') process.exit(46);
  } else if (op === 'ps') {
    if (state.failure === 'diagnostic-hang') { console.error('SYNTHETIC_DIAGNOSTIC_HUNG'); setInterval(()=>{},10000); }
    if (state.failure === 'diagnostic') process.exit(47);
  } else if (op === 'exec') {
    if (a.includes('postgres')) {
      if (a.at(-1) === 'SELECT mode FROM "MailControl" WHERE id=1') output(state.mailMode);
      else if (a.at(-1).includes('PAUSED')) { state.mailMode = 'PAUSED'; save(); }
      else if (a.at(-1).includes('LEGACY')) { state.mailMode = 'LEGACY'; save(); }
      else if (a.at(-1).startsWith('SELECT count(*)')) output('0');
      else if (a.includes('-v') && a.at(-1).startsWith('host=')) { state.mailMode = 'JOBS'; save(); }
      else process.exit(49);
    } else if (a.at(-1) === '-t' && ['nginx','diagnostic'].includes(state.failure) && fs.readFileSync(path.join(state.containers.nginx.Mounts[0].Source, 'default.conf'), 'utf8').startsWith('candidate')) process.exit(48);
  } else if (op === 'run' && a.includes('mail-worker')) {
    output('a'.repeat(64));
  } else if (op === 'rm' && a.at(-1) === 'mail-worker') {
    delete state.containers['mail-worker']; save();
  } else process.exit(49);
} else if (a[0] === 'run' && a.at(-1) === '-t') {
  const bind = a.find(v => v.endsWith(',dst=/etc/nginx/conf.d,readonly'));
  if (!bind || a[a.indexOf(bind) - 1] !== '--mount') process.exit(49);
  const source = bind.slice('type=bind,src='.length, -',dst=/etc/nginx/conf.d,readonly'.length);
  if (path.dirname(source) !== path.join(process.env.OSS_HUB_RUNTIME_DIR, 'tmp')) process.exit(49);
  const config = fs.readFileSync(path.join(source, 'default.conf'), 'utf8');
  process.exit(config.includes('fixture_unknown_directive;') ? 48 : 0);
}
else process.exit(50);
`;
const fakeCurl = String.raw`#!/usr/bin/env node
const fs=require('node:fs'), path=require('node:path');
const a=process.argv.slice(2), root=process.env.FIXTURE, s=JSON.parse(fs.readFileSync(path.join(root,'state.json')));
const url=a.at(-1), method=a[a.indexOf('--request')+1];
const file=a.find(v=>v.startsWith('file=@'));
const bytes=file ? fs.readFileSync(0).length : null;
fs.appendFileSync(path.join(root,'ledger.jsonl'),JSON.stringify({command:'curl',url,method,bytes,args:a.filter(v=>!v.startsWith('file=@'))})+'\n');
if (a.includes('-D')) {
  const address = s.containers[s.upstream]?.NetworkSettings.Networks.default.IPAddress;
  if (address) process.stdout.write('X-Oss-Hub-Upstream: '+address+':4000\r\n');
  process.exit(0);
}
if (process.env.CURL_TRANSPORT_FAILURE === '1') process.exit(7);
if (process.env.CURL_BAD_STATUS === '1' || (s.active === 'candidate' && s.failure === 'smoke')) {process.stdout.write('503');process.exit(0);}
process.stdout.write(url.endsWith('/health') ? '200' : url.endsWith('/') ? (url.startsWith('https') ? '200' : '404') : method === 'POST' || url.endsWith('/1') ? '401' : '404');
`;
const fakeMv = String.raw`#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const a=process.argv.slice(2),root=process.env.FIXTURE,s=JSON.parse(fs.readFileSync(path.join(root,'state.json')));
if (a.length === 2) { fs.renameSync(a[0], a[1]); process.exit(0); }
if (a[0] === '-f' && a[1] === '--') { fs.renameSync(a[2], a[3]); process.exit(0); }
if (a[0] !== '-Tf') process.exit(51);
fs.renameSync(a[1],a[2]);
fs.appendFileSync(path.join(root,'ledger.jsonl'), JSON.stringify({command:'key-swap',target:fs.readlinkSync(a[2])})+'\n');
if (s.failure === 'key-swap' && fs.readlinkSync(a[2]).endsWith('/new')) process.exit(52);
`;
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'release-behavior-')));
  const source = join(root, 'source');
  const previous = join(root, 'legacy-workspace');
  const candidate = join(root, 'runtime', 'release.unique');
  const secrets = join(root, 'secrets');
  const bin = join(root, 'bin');
  for (const path of [
    source,
    previous,
    candidate,
    bin,
    join(secrets, 'old'),
    join(secrets, 'new'),
  ])
    mkdirSync(path, { recursive: true });
  const git = (...args) => {
    const r = spawnSync('git', ['-C', source, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
      },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '--quiet');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@example.test');
  mkdirSync(join(source, 'deploy/nginx'), { recursive: true });
  writeFileSync(join(source, 'compose.yml'), composeFixture);
  writeFileSync(
    join(source, 'deploy/nginx/default.conf'),
    'previous configuration\n',
  );
  git('add', '.');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'previous');
  const previousSha = git('rev-parse', 'HEAD');
  for (const path of ['compose.yml', 'deploy'])
    cpSync(join(source, path), join(previous, path), { recursive: true });
  writeFileSync(
    join(source, 'deploy/nginx/default.conf'),
    'candidate configuration\n',
  );
  git('add', '.');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'candidate');
  const candidateSha = git('rev-parse', 'HEAD');
  for (const path of ['compose.yml', 'deploy'])
    cpSync(join(source, path), join(candidate, path), { recursive: true });
  for (const role of ['collection', 'operations']) {
    writeFileSync(join(secrets, 'old', `${role}.pem`), `synthetic old ${role}`);
    writeFileSync(join(secrets, 'new', `${role}.pem`), `synthetic new ${role}`);
  }
  symlinkSync(join(secrets, 'old'), join(secrets, 'current'));
  const image = (tag, sha, id) => ({
    Id: id,
    Config: {
      Labels: {
        'org.opencontainers.image.version': tag,
        'org.opencontainers.image.revision': sha,
      },
    },
  });
  const images = {
    'oss-hub-backend:v1.0.0': image('v1.0.0', previousSha, oldId),
    'oss-hub-backend:v1.1.0': image('v1.1.0', candidateSha, newId),
  };
  const containers = Object.fromEntries(
    ['postgres', 'backend', 'nginx', 'certbot'].map((service) => [
      service,
      {
        Id: service,
        Name: '/' + service,
        NetworkSettings: { Networks: { default: { IPAddress: '172.20.0.2' } } },
        Image: oldId,
        Config: {
          Image: 'oss-hub-backend:v1.0.0',
          Healthcheck: { Test: ['CMD', 'synthetic'] },
          Labels: {
            'com.docker.compose.project': 'oss-hub',
            'com.docker.compose.service': service,
            'com.docker.compose.config-hash': 'a'.repeat(64),
            'com.docker.compose.project.config_files': join(
              previous,
              'compose.yml',
            ),
            'com.docker.compose.project.working_dir': previous,
            ...images['oss-hub-backend:v1.0.0'].Config.Labels,
          },
          Env: [
            'SUBMISSION_FILE_STORAGE_MODE=managed',
            'SUBMISSION_FILE_S3_ENDPOINT=https://synthetic.example.test',
            'SUBMISSION_FILE_S3_REGION=auto',
            'SUBMISSION_FILE_S3_BUCKET=synthetic',
            'SUBMISSION_FILE_S3_FORCE_PATH_STYLE=true',
          ],
        },
        State: {
          Running: true,
          Status: 'running',
          Paused: false,
          Restarting: false,
          Dead: false,
          Health: { Status: 'healthy' },
        },
        Mounts: [],
      },
    ]),
  );
  containers.backend.Mounts = ['collection', 'operations'].map((role) => ({
    Type: 'bind',
    RW: false,
    Source: join(secrets, 'current', `${role}.pem`),
    Destination: `/run/secrets/github_${role}_app_private_key`,
  }));
  containers.nginx.Mounts = [
    {
      Type: 'bind',
      RW: false,
      Source: join(previous, 'deploy/nginx'),
      Destination: '/etc/nginx/conf.d',
    },
  ];
  const statePath = join(root, 'state.json');
  writeFileSync(
    statePath,
    JSON.stringify({
      containers,
      images,
      active: 'previous',
      previousDirectory: previous,
      mountedKeys: {
        collection: 'synthetic old collection',
        operations: 'synthetic old operations',
      },
    }),
  );
  writeFileSync(join(root, 'ledger.jsonl'), '');
  const edge = join(root, 'edge');
  const live = join(edge, 'letsencrypt/live/origin.jnu-oss-hub.com');
  for (const path of [live, join(edge, 'bin'), join(edge, 'www')])
    mkdirSync(path, { recursive: true });
  writeFileSync(join(edge, 'origin-health.curl'), 'fixture', { mode: 0o600 });
  writeFileSync(join(edge, 'oss-hub-origin.htpasswd'), 'fixture');
  writeFileSync(join(edge, 'bin/edge-reload'), 'fixture', { mode: 0o755 });
  writeFileSync(join(live, 'fullchain.pem'), 'fixture');
  writeFileSync(join(live, 'privkey.pem'), 'fixture', { mode: 0o600 });
  for (const [name, content] of [
    ['docker', fakeDocker],
    ['curl', fakeCurl],
    ['mv', fakeMv],
    [
      'flock',
      '#!/bin/sh\nprintf \'{"command":"flock","args":["%s"]}\\n\' "$*" >> "$FIXTURE/ledger.jsonl"\n',
    ],
    [
      'stat',
      '#!/bin/sh\ncase "$2" in %u) echo 0;; %a) if [ "${3##*/}" = origin-health.curl ] || [ "${3##*/}" = privkey.pem ]; then echo 600; else echo 644; fi;; *) exit 1;; esac\n',
    ],
    [
      'openssl',
      '#!/bin/sh\ncase "$1" in s_client) [ "${EDGE_CERT_FIXTURE:-}" != expired ] || exit 1; echo fixture;; x509) if [ "$2" = -noout ]; then read -r _; fi; if [ "$2" = -in ] && [ "$3" != "" ] && [ "$4" = -checkend ] && [ "${EDGE_CERT_FIXTURE:-}" = short ]; then exit 1; fi; echo fixture-fingerprint;; *) exit 1;; esac\n',
    ],
  ])
    writeFileSync(join(bin, name), content, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FIXTURE: root,
    CANDIDATE_COMPOSE: join(candidate, 'compose.yml'),
    PREVIOUS_STATE: join(root, 'previous.json'),
    PREVIOUS_KEY_IDENTITY: join(root, 'previous-keys.json'),
    STAGED_KEY_GENERATION: join(secrets, 'new'),
    SECRETS_DIR: secrets,
    OSS_HUB_ENV_FILE: join(root, 'env'),
    OSS_HUB_NGINX_CONF_DIR: join(root, 'runtime', 'nginx'),
    OSS_HUB_RUNTIME_DIR: join(root, 'runtime'),
    OSS_HUB_EDGE_DIR: edge,
    RELEASE_TAG: 'v1.1.0',
    IMAGE_TAG: 'v1.1.0',
    RELEASE_SHA: candidateSha,
    RELEASE_SOURCE: source,
    R2_STORAGE_ACCESS_KEY_ID: 'synthetic-access',
    R2_STORAGE_SECRET_ACCESS_KEY: 'synthetic-secret',
  };
  writeFileSync(env.OSS_HUB_ENV_FILE, 'synthetic fixture\n');
  const invoke = (binary, args, extra = {}) => {
    const r = spawnSync(binary, args, {
      env: { ...env, ...extra },
      encoding: 'utf8',
    });
    writeFileSync(
      join(root, 'last-result.json'),
      JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }),
    );
    return r;
  };
  t.after(() => {
    if (process.env.RELEASE_BEHAVIOR_ARTIFACT_DIR) {
      const destination = join(
        process.env.RELEASE_BEHAVIOR_ARTIFACT_DIR,
        t.name.replace(/[^a-zA-Z0-9-]/g, '_'),
      );
      mkdirSync(destination, { recursive: true });
      writeFileSync(
        join(destination, 'ledger.json'),
        JSON.stringify(
          readFileSync(join(root, 'ledger.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map(JSON.parse),
          null,
          2,
        ),
      );
      writeFileSync(
        join(destination, 'filesystem.json'),
        JSON.stringify(
          {
            keyPointer: realpathSync(join(secrets, 'current')),
            previousNginx: readFileSync(
              join(previous, 'deploy/nginx/default.conf'),
              'utf8',
            ),
            candidateNginx: readFileSync(
              join(candidate, 'deploy/nginx/default.conf'),
              'utf8',
            ),
          },
          null,
          2,
        ),
      );
      for (const name of ['state.json', 'last-result.json'])
        cpSync(join(root, name), join(destination, name));
    }
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    source,
    previous,
    candidate,
    secrets,
    env,
    previousSha,
    candidateSha,
    invoke,
    state: () => JSON.parse(readFileSync(statePath, 'utf8')),
    change: (fn) => {
      const state = JSON.parse(readFileSync(statePath, 'utf8'));
      fn(state);
      writeFileSync(statePath, JSON.stringify(state));
    },
    ledger: () =>
      readFileSync(join(root, 'ledger.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(JSON.parse),
    probe: (tag = 'v1.1.0', sha = candidateSha, ...args) =>
      invoke(process.execPath, [
        join(helpers, 'probe-release-state.mjs'),
        tag,
        sha,
        ...args,
      ]),
    capture({ legacy = false } = {}) {
      if (
        !legacy &&
        this.state().containers.nginx.Mounts[0].Source !==
          env.OSS_HUB_NGINX_CONF_DIR
      )
        useStableNginx(this);
      const r = this.probe(
        'v1.1.0',
        candidateSha,
        '--capture',
        source,
        secrets,
        env.PREVIOUS_KEY_IDENTITY,
      );
      assert.equal(r.status, 0, r.stderr);
      writeFileSync(env.PREVIOUS_STATE, r.stdout);
      assert.equal(statSync(env.PREVIOUS_KEY_IDENTITY).mode & 0o777, 0o600);
      const privateIdentity = JSON.parse(
        readFileSync(env.PREVIOUS_KEY_IDENTITY, 'utf8'),
      );
      for (const fingerprint of Object.values(privateIdentity.hashes))
        assert.equal((r.stdout + r.stderr).includes(fingerprint), false);
    },
    activate: () => invoke('bash', [join(helpers, 'activate-release.sh')]),
  };
}

function pinPrevious(f, target = 'candidate') {
  const directory = join(f.root, 'run.unique', target);
  cpSync(f.previous, directory, { recursive: true });
  const compose = join(directory, 'compose.yml');
  const overlay = join(dirname(directory), `${target}-image.json`);
  writeFileSync(
    overlay,
    JSON.stringify({ services: { backend: { image: oldId } } }, null, 2),
    { mode: 0o600 },
  );
  f.change((s) => {
    s.containers.backend.Config.Image = oldId;
    for (const service of ['backend', 'nginx']) {
      const labels = s.containers[service].Config.Labels;
      labels['com.docker.compose.project.config_files'] =
        `${compose},${overlay}`;
      labels['com.docker.compose.project.working_dir'] = directory;
    }
    s.containers.nginx.Mounts[0].Source = join(directory, 'deploy/nginx');
    s.previousOverlay = overlay;
  });
  return { directory, compose, overlay };
}

test('pinned image returns noop after exact-image migration', (t) => {
  const f = fixture(t);
  pinPrevious(f);
  const r = f.probe('v1.0.0', f.previousSha);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).decision, 'noop');
  assert.equal(JSON.parse(r.stdout).imageId, oldId);
});

for (const target of ['candidate', 'previous'])
  test(`pinned ${target} configuration captures and verifies both compose files`, (t) => {
    const f = fixture(t);
    const pinned = pinPrevious(f, target);
    f.capture();
    const captured = JSON.parse(readFileSync(f.env.PREVIOUS_STATE, 'utf8'));
    assert.equal(captured.compose, pinned.compose);
    assert.deepEqual(captured.imageOverlay, {
      path: pinned.overlay,
      hash: createHash('sha256')
        .update(readFileSync(pinned.overlay))
        .digest('hex'),
    });
    const r = f.probe(
      'v1.0.0',
      f.previousSha,
      '--verify',
      f.env.PREVIOUS_STATE,
      f.secrets,
    );
    assert.equal(r.status, 0, r.stderr);
  });

const invalidPinnedConfigurations = {
  'different container reference': (f) =>
    f.change((s) => {
      s.containers.backend.Config.Image = newId;
    }),
  'moved tag': (f) =>
    f.change((s) => {
      s.images['oss-hub-backend:v1.0.0'].Id = newId;
    }),
  'changed tag labels': (f) =>
    f.change((s) => {
      s.images['oss-hub-backend:v1.0.0'].Config.Labels[
        'org.opencontainers.image.revision'
      ] = f.candidateSha;
    }),
  'different overlay image': (f, p) =>
    writeFileSync(
      p.overlay,
      JSON.stringify({
        services: { backend: { image: newId } },
      }),
    ),
  'tag instead of pinned image': (f, p) =>
    writeFileSync(
      p.overlay,
      JSON.stringify({
        services: { backend: { image: 'oss-hub-backend:v1.0.0' } },
      }),
    ),
  'environment override': (f, p) =>
    writeFileSync(
      p.overlay,
      JSON.stringify({
        services: {
          backend: { image: oldId, environment: { NODE_OPTIONS: '--inspect' } },
        },
      }),
    ),
  'service override': (f, p) =>
    writeFileSync(
      p.overlay,
      JSON.stringify({
        services: { backend: { image: oldId }, nginx: { image: 'unapproved' } },
      }),
    ),
  'extra compose options': (f, p) =>
    writeFileSync(
      p.overlay,
      JSON.stringify({
        services: { backend: { image: oldId } },
        include: ['unapproved.yml'],
      }),
    ),
  'mismatched service files': (f, p) =>
    f.change((s) => {
      s.containers.nginx.Config.Labels[
        'com.docker.compose.project.config_files'
      ] = p.compose;
    }),
  'reordered service files': (f, p) =>
    f.change((s) => {
      s.containers.nginx.Config.Labels[
        'com.docker.compose.project.config_files'
      ] = `${p.overlay},${p.compose}`;
    }),
  'extra overlay': (f, p) =>
    f.change((s) => {
      for (const service of ['backend', 'nginx'])
        s.containers[service].Config.Labels[
          'com.docker.compose.project.config_files'
        ] += `,${p.overlay}`;
    }),
  'noncanonical overlay path': (f, p) =>
    f.change((s) => {
      for (const service of ['backend', 'nginx'])
        s.containers[service].Config.Labels[
          'com.docker.compose.project.config_files'
        ] = `${p.compose},${dirname(p.overlay)}/./candidate-image.json`;
    }),
  'arbitrary overlay path': (f, p) => {
    const other = join(f.root, 'arbitrary.json');
    cpSync(p.overlay, other);
    f.change((s) => {
      for (const service of ['backend', 'nginx'])
        s.containers[service].Config.Labels[
          'com.docker.compose.project.config_files'
        ] = `${p.compose},${other}`;
    });
  },
  'symlink overlay': (f, p) => {
    const other = join(f.root, 'other.json');
    cpSync(p.overlay, other);
    rmSync(p.overlay);
    symlinkSync(other, p.overlay);
  },
  'changed base compose': (f, p) =>
    writeFileSync(p.compose, 'services: changed\n'),
  'changed nginx config': (f, p) =>
    writeFileSync(
      join(p.directory, 'deploy/nginx/default.conf'),
      'unapproved\n',
    ),
};
for (const [name, mutate] of Object.entries({
  'group-writable': (path) => chmodSync(path, 0o620),
  'world-writable': (path) => chmodSync(path, 0o602),
  directory: (path) => {
    rmSync(path);
    mkdirSync(path);
  },
}))
  test(`pinned capture rejects untrusted ${name} overlay`, (t) => {
    const f = fixture(t);
    const pinned = pinPrevious(f);
    mutate(pinned.overlay);
    const r = f.probe(
      'v1.1.0',
      f.candidateSha,
      '--capture',
      f.source,
      f.secrets,
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /untrusted image overlay/);
    assert.equal(r.stdout, '');
  });

test('pinned capture rejects untrusted foreign-owned overlay', (t) => {
  const f = fixture(t);
  const pinned = pinPrevious(f);
  // An unprivileged fixture cannot chown to another uid. Override only the
  // overlay's lstat uid; use real metadata and filesystem operations otherwise.
  const preload = join(f.root, 'foreign-owner.cjs');
  writeFileSync(
    preload,
    `const fs = require('node:fs');
const lstat = fs.lstatSync;
fs.lstatSync = (...args) => {
  const metadata = lstat(...args);
  if (args[0] === ${JSON.stringify(pinned.overlay)}) metadata.uid += 1;
  return metadata;
};
require('node:module').syncBuiltinESMExports();
`,
  );
  const r = f.invoke(process.execPath, [
    '--require',
    preload,
    join(helpers, 'probe-release-state.mjs'),
    'v1.1.0',
    f.candidateSha,
    '--capture',
    f.source,
    f.secrets,
  ]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /untrusted image overlay/);
  assert.equal(r.stdout, '');
});

for (const [name, mutate] of Object.entries(invalidPinnedConfigurations))
  test(`pinned capture rejects ${name}`, (t) => {
    const f = fixture(t);
    const pinned = pinPrevious(f);
    mutate(f, pinned);
    const r = f.probe(
      'v1.1.0',
      f.candidateSha,
      '--capture',
      f.source,
      f.secrets,
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FAIL_CLOSED/);
    assert.equal(r.stdout, '');
  });

for (const drift of ['hash', 'path'])
  test(`pinned verify rejects changed overlay ${drift}`, (t) => {
    const f = fixture(t);
    const pinned = pinPrevious(f);
    f.capture();
    if (drift === 'hash') {
      writeFileSync(
        pinned.overlay,
        JSON.stringify({ services: { backend: { image: oldId } } }),
      );
    } else {
      pinPrevious(f, 'previous');
      useStableNginx(f);
    }
    const r = f.probe(
      'v1.0.0',
      f.previousSha,
      '--verify',
      f.env.PREVIOUS_STATE,
      f.secrets,
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /recovery .* mismatch/);
  });

test('pinned previous configuration survives generic failed activation recovery', (t) => {
  const f = fixture(t);
  const pinned = pinPrevious(f);
  f.capture();
  f.change((s) => {
    s.failure = 'partial-up';
  });
  const r = f.activate();
  assert.equal(r.status, 46, r.stderr);
  assert.match(r.stderr, /RECOVERY=ok/);
  const s = f.state();
  assert.equal(s.containers.backend.Config.Image, oldId);
  assert.equal(s.containers.backend.Image, oldId);
  assert.equal(
    s.containers.backend.Config.Labels[
      'com.docker.compose.project.config_files'
    ],
    `${pinned.compose},${pinned.overlay}`,
  );
  assert.equal(
    realpathSync(join(f.secrets, 'current')),
    join(f.secrets, 'old'),
  );
  assert.equal(s.mountedKeys.collection, 'synthetic old collection');
  assert.equal(s.mountedKeys.operations, 'synthetic old operations');
  assert.equal(
    s.containers.nginx.Mounts[0].Source,
    f.env.OSS_HUB_NGINX_CONF_DIR,
  );
});

test('pinned recovery rejects overlay byte drift before previous compose up', (t) => {
  const f = fixture(t);
  pinPrevious(f);
  f.capture();
  f.change((s) => {
    s.failure = 'recovery-overlay-drift';
  });
  const r = f.activate();
  assert.equal(r.status, 46, r.stderr);
  assert.match(r.stderr, /RECOVERY_FAILED/);
  assert.doesNotMatch(r.stderr, /RECOVERY=ok/);
  assert.equal(f.ledger().filter(isBackendUp).length, 1);
});

for (const degraded of [false, true])
  test(`image-only preflight ignores ${degraded ? 'unhealthy and missing' : 'healthy'} containers`, (t) => {
    const f = fixture(t);
    if (degraded)
      f.change((s) => {
        s.containers.backend.State.Health.Status = 'unhealthy';
        delete s.containers.nginx;
      });
    const before = readFileSync(join(f.root, 'state.json'));
    const r = f.probe('v1.0.0', f.previousSha, '--verify-image', oldId);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'ROLLBACK_PREFLIGHT=ok\n');
    assert.equal(r.stderr, '');
    assert.deepEqual(f.ledger(), [
      {
        command: 'docker',
        args: ['image', 'inspect', 'oss-hub-backend:v1.0.0'],
      },
    ]);
    assert.deepEqual(readFileSync(join(f.root, 'state.json')), before);
  });

const invalidImages = {
  'missing image': (s) => {
    delete s.images['oss-hub-backend:v1.0.0'];
  },
  'inspect failure': (s) => {
    s.failure = 'image-inspect';
  },
  'empty inspect output': (s) => {
    s.failure = 'image-empty-output';
  },
  'malformed inspect output': (s) => {
    s.failure = 'image-malformed-output';
  },
  'changed image id': (s) => {
    s.images['oss-hub-backend:v1.0.0'].Id = newId;
  },
  'empty image id': (s) => {
    s.images['oss-hub-backend:v1.0.0'].Id = '';
  },
  'missing image id': (s) => {
    delete s.images['oss-hub-backend:v1.0.0'].Id;
  },
  'wrong version': (s) => {
    s.images['oss-hub-backend:v1.0.0'].Config.Labels[
      'org.opencontainers.image.version'
    ] = 'v9.9.8';
  },
  'wrong revision': (s) => {
    s.images['oss-hub-backend:v1.0.0'].Config.Labels[
      'org.opencontainers.image.revision'
    ] = 'a'.repeat(40);
  },
  'empty version': (s) => {
    s.images['oss-hub-backend:v1.0.0'].Config.Labels[
      'org.opencontainers.image.version'
    ] = '';
  },
  'empty revision': (s) => {
    s.images['oss-hub-backend:v1.0.0'].Config.Labels[
      'org.opencontainers.image.revision'
    ] = '';
  },
  'missing labels': (s) => {
    delete s.images['oss-hub-backend:v1.0.0'].Config.Labels;
  },
  'empty metadata': (s) => {
    s.images['oss-hub-backend:v1.0.0'] = {};
  },
};
for (const [name, mutate] of Object.entries(invalidImages))
  test(`image-only ${name} fails without container reads or mutations`, (t) => {
    const f = fixture(t);
    f.change(mutate);
    const before = readFileSync(join(f.root, 'state.json'));
    const r = f.probe('v1.0.0', f.previousSha, '--verify-image', oldId);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /FAIL_CLOSED/);
    assert.deepEqual(f.ledger(), [
      {
        command: 'docker',
        args: ['image', 'inspect', 'oss-hub-backend:v1.0.0'],
      },
    ]);
    assert.deepEqual(readFileSync(join(f.root, 'state.json')), before);
  });

for (const [name, tag, sha, args] of [
  ['empty tag', '', 'a'.repeat(40), [oldId]],
  ['malformed tag', 'v01.0.0', 'a'.repeat(40), [oldId]],
  ['empty revision', 'v1.0.0', '', [oldId]],
  ['malformed revision', 'v1.0.0', 'main', [oldId]],
  ['empty image id', 'v1.0.0', 'a'.repeat(40), ['']],
  ['missing image id', 'v1.0.0', 'a'.repeat(40), []],
  ['short image id', 'v1.0.0', 'a'.repeat(40), ['sha256:short']],
  [
    'uppercase image id',
    'v1.0.0',
    'a'.repeat(40),
    [`sha256:${'A'.repeat(64)}`],
  ],
  ['extra argument', 'v1.0.0', 'a'.repeat(40), [oldId, 'unexpected']],
])
  test(`image-only ${name} fails before Docker access`, (t) => {
    const f = fixture(t);
    const before = readFileSync(join(f.root, 'state.json'));
    const r = f.probe(tag, sha, '--verify-image', ...args);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /FAIL_CLOSED/);
    assert.deepEqual(f.ledger(), []);
    assert.deepEqual(readFileSync(join(f.root, 'state.json')), before);
  });

for (const [name, tag] of [
  ['same release', 'v1.0.0'],
  ['lower stable', 'v0.9.9'],
])
  test(`${name} returns noop with Docker reads only`, (t) => {
    const f = fixture(t),
      before = readFileSync(join(f.root, 'state.json'));
    const r = f.probe(tag, f.previousSha);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).decision, 'noop');
    assert.deepEqual(readFileSync(join(f.root, 'state.json')), before);
    assert.equal(
      realpathSync(join(f.secrets, 'current')),
      join(f.secrets, 'old'),
    );
    assert.ok(
      f
        .ledger()
        .every(
          (call) =>
            call.command === 'docker' &&
            (['ps', 'inspect'].includes(call.args[0]) ||
              call.args.slice(0, 2).join(' ') === 'image inspect'),
        ),
    );
  });
const invalidStates = {
  stopped: (s) => {
    s.containers.backend.State.Running = false;
  },
  paused: (s) => {
    s.containers.backend.State.Paused = true;
  },
  restarting: (s) => {
    s.containers.backend.State.Restarting = true;
  },
  dead: (s) => {
    s.containers.backend.State.Dead = true;
  },
  unhealthy: (s) => {
    s.containers.postgres.State.Health.Status = 'unhealthy';
  },
  'missing health': (s) => {
    delete s.containers.backend.State.Health;
  },
  duplicate: (s) => {
    s.containers.second = s.containers.backend;
  },
  partial: (s) => {
    delete s.containers.nginx;
  },
  empty: (s) => {
    s.containers = {};
  },
  inspect: (s) => {
    s.failure = 'inspect';
  },
  'invalid label': (s) => {
    s.containers.backend.Config.Labels['org.opencontainers.image.version'] =
      'v01.0.0';
  },
  'image mismatch': (s) => {
    s.containers.backend.Config.Image = 'unexpected:tag';
  },
  'moved tag': (s) => {
    s.images['oss-hub-backend:v1.0.0'].Id = newId;
  },
  'invalid revision': (s) => {
    s.containers.backend.Config.Labels['org.opencontainers.image.revision'] =
      'main';
  },
  'image label mismatch': (s) => {
    s.images['oss-hub-backend:v1.0.0'].Config.Labels[
      'org.opencontainers.image.revision'
    ] = 'a'.repeat(40);
  },
};
for (const [name, mutate] of Object.entries(invalidStates))
  test(`${name} fails preflight without mutation`, (t) => {
    const f = fixture(t);
    f.change(mutate);
    const r = f.probe();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /FAIL_CLOSED/);
    assert.ok(
      f
        .ledger()
        .every(
          (call) => call.command === 'docker' && call.args[0] !== 'compose',
        ),
    );
  });
test('same tag different SHA fails', (t) => {
  const f = fixture(t);
  const r = f.probe('v1.0.0', f.candidateSha);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /same tag/);
});
test('missing or drifted previous configuration blocks capture', (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.previous, 'deploy/nginx/default.conf'),
    'unapproved bytes',
  );
  const r = f.probe('v1.1.0', f.candidateSha, '--capture', f.source, f.secrets);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /differs from revision/);
  rmSync(join(f.previous, 'compose.yml'));
  assert.notEqual(
    f.probe('v1.1.0', f.candidateSha, '--capture', f.source, f.secrets).status,
    0,
  );
});
test('quoted CRLF storage uses strict parser and compares active tuple', (t) => {
  const f = fixture(t);
  writeFileSync(
    f.env.OSS_HUB_ENV_FILE,
    'SUBMISSION_FILE_STORAGE_MODE="managed"\r\nSUBMISSION_FILE_S3_ENDPOINT=https://synthetic.example.test\r\nSUBMISSION_FILE_S3_REGION=auto\r\nSUBMISSION_FILE_S3_BUCKET=synthetic\r\nSUBMISSION_FILE_S3_FORCE_PATH_STYLE=true\r\n',
  );
  assert.equal(
    f.probe('v1.1.0', f.candidateSha, '--storage', f.env.OSS_HUB_ENV_FILE)
      .status,
    0,
  );
  f.change((s) => {
    s.containers.backend.Config.Env[0] = 'SUBMISSION_FILE_STORAGE_MODE=local';
  });
  assert.notEqual(
    f.probe('v1.1.0', f.candidateSha, '--storage', f.env.OSS_HUB_ENV_FILE)
      .status,
    0,
  );
});
test('activation proves nginx netns health before retiring the old backend and smokes the public origin', (t) => {
  const f = fixture(t);
  f.capture();
  const r = f.activate();
  assert.equal(r.status, 0, r.stderr);
  const ledger = f.ledger();
  const stop = ledger.findIndex(
    (c) =>
      c.command === 'docker' &&
      c.args[0] === 'stop' &&
      c.args.at(-1) === 'backend',
  );
  assert.ok(stop > 0);
  assert.ok(
    ledger
      .slice(0, stop)
      .some(
        ({ command, args }) =>
          command === 'docker' &&
          args[0] === 'run' &&
          args.includes('container:nginx') &&
          args.includes('oss-hub-backend:v1.1.0') &&
          args.includes('-D') &&
          args.at(-1) === 'http://127.0.0.1:8081/api/v1/health',
      ),
  );
  assert.ok(
    ledger.some((c) => c.url === 'https://public.example.test/api/v1/health'),
  );
});

for (const failure of [null, 'smoke']) {
  test(`valid certificate near expiry does not block ${failure ? 'recovery' : 'activation'}`, (t) => {
    const f = fixture(t);
    f.capture();
    if (failure)
      f.change((state) => {
        state.failure = failure;
      });
    const result = f.invoke('bash', [join(helpers, 'activate-release.sh')], {
      EDGE_CERT_FIXTURE: 'short',
    });
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    assert.match(result.stderr, /CERT_EXPIRY_WARNING/);
    if (failure) assert.match(result.stderr, /RECOVERY=ok/);
    else assert.match(result.stdout, /ACTIVATION=ok/);
  });
}

test('release smoke rejects an expired serving certificate before issuing HTTP probes', (t) => {
  const f = fixture(t);
  const result = f.invoke('bash', [join(helpers, 'smoke-release.sh')], {
    EDGE_CERT_FIXTURE: 'expired',
    CHECK_EDGE_CERTIFICATE: '1',
    PUBLIC_ORIGIN: 'https://public.example.test',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid or mismatched serving certificate/);
  assert.deepEqual(f.ledger(), []);
});

const isBackendUp = ({ args = [] }) =>
  args.includes('up') && args.at(-1) === 'backend';
const isNginxUp = ({ args = [] }) =>
  args.includes('up') && args.at(-1) === 'nginx';

function useStableNginx(f) {
  cpSync(join(f.previous, 'deploy/nginx'), f.env.OSS_HUB_NGINX_CONF_DIR, {
    recursive: true,
  });
  writeFileSync(
    join(f.env.OSS_HUB_NGINX_CONF_DIR, 'upstream.conf'),
    'upstream oss_hub_backend { server backend:4000; }\n',
  );
  f.change((s) => {
    s.containers.nginx.Mounts[0].Source = f.env.OSS_HUB_NGINX_CONF_DIR;
    s.containers.nginx.Config.Labels[
      'com.docker.compose.project.config_files'
    ] = join(f.root, 'pruned', 'compose.yml');
  });
}

test('edge activation cannot replace a nonstable nginx mount', (t) => {
  const f = fixture(t);
  f.capture({ legacy: true });
  const r = f.activate();
  assert.equal(r.status, 1);
  assert.match(
    r.stderr,
    /EDGE_DEFINITION_CHANGE_UNAPPROVED.*stable runtime path/,
  );
  assert.ok(!f.ledger().some(isNginxUp));
  assert.ok(!f.ledger().some(isBackendUp));
});

for (const defect of ['nginx hash drift', 'missing certbot']) {
  test(`edge preflight rejects ${defect} without touching serving containers`, (t) => {
    const f = fixture(t);
    f.capture();
    f.change((s) => {
      if (defect === 'missing certbot') delete s.containers.certbot;
      else
        s.containers.nginx.Config.Labels['com.docker.compose.config-hash'] =
          'b'.repeat(64);
    });
    const previous = f.state();
    const r = f.activate();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /EDGE_DEFINITION_CHANGE_UNAPPROVED/);
    assert.deepEqual(f.state(), previous);
    assert.ok(!f.ledger().some(isNginxUp));
    assert.ok(!f.ledger().some(isBackendUp));
  });
}

for (const invalid of [false, true]) {
  test(`isolated preflight leaves the stable mount intact when nginx -t ${invalid ? 'fails' : 'passes'}`, (t) => {
    const f = fixture(t);
    f.capture();
    if (invalid)
      writeFileSync(
        join(f.candidate, 'deploy/nginx/default.conf'),
        'fixture_unknown_directive;\n',
      );
    const config = join(f.env.OSS_HUB_NGINX_CONF_DIR, 'default.conf');
    const before = {
      bytes: readFileSync(config),
      mtime: statSync(config).mtimeMs,
      state: f.state(),
    };
    const r = f.invoke('bash', [
      join(helpers, 'activate-release.sh'),
      '--preflight',
    ]);
    assert.equal(r.status, invalid ? 48 : 0, r.stderr);
    const run = f.ledger().find(({ args }) => args?.[0] === 'run');
    const prefix = `type=bind,src=${f.env.OSS_HUB_RUNTIME_DIR}/tmp/`;
    const suffix = ',dst=/etc/nginx/conf.d,readonly';
    const bind = run.args.find(
      (arg) => arg.startsWith(prefix) && arg.endsWith(suffix),
    );
    assert.ok(bind);
    assert.ok(!existsSync(bind.slice('type=bind,src='.length, -suffix.length)));
    assert.ok(!f.ledger().some(isNginxUp));
    assert.ok(!f.ledger().some(isBackendUp));
    assert.deepEqual(
      {
        bytes: readFileSync(config),
        mtime: statSync(config).mtimeMs,
        state: f.state(),
      },
      before,
    );
  });
}

test('controller denies legacy edge mutation before touching receipt, lock or live state', (t) => {
  const f = fixture(t);
  const edge = join(helpers, '../edge');
  const runtime = f.env.OSS_HUB_RUNTIME_DIR;
  const receipt = join(runtime, 'edge-handoff-active');
  const lock = join(runtime, 'locks/edge.lock');
  writeFileSync(receipt, 'active recovery record\n');
  const live = f.state();
  const ledger = f.ledger();
  for (const args of [
    ['edge-handoff.sh', '--protect', f.candidate],
    ['edge-handoff.sh', '--run', receipt],
    ['edge-handoff.sh', '--transfer', receipt],
    ['edge-rollback.sh', receipt],
  ]) {
    const r = f.invoke('bash', [join(edge, args[0]), ...args.slice(1)], {
      OSS_HUB_CONTAINER_CONTROLLER: '1',
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /REQUIRES_HOST_EDGE/);
    assert.equal(readFileSync(receipt, 'utf8'), 'active recovery record\n');
    assert.ok(!existsSync(lock));
    assert.deepEqual(f.state(), live);
    assert.deepEqual(f.ledger(), ledger);
  }
});

test('failed candidate inventory invokes exactly one recovery', (t) => {
  const f = fixture(t);
  useStableNginx(f);
  f.capture();
  f.change((s) => {
    s.failure = 'inventory';
  });
  const r = f.activate();
  assert.equal(r.status, 47, r.stderr);
  assert.equal(r.stderr.match(/ACTIVATION_FAILED/g)?.length, 1);
  assert.equal(r.stderr.match(/RECOVERY=ok/g)?.length, 1);
  assert.equal(f.state().containers.backend.Image, oldId);
  assert.equal(f.state().containers['backend-new'], undefined);
});

test('split state names both backend containers', (t) => {
  const f = fixture(t);
  f.change((s) => {
    s.containers.other = {
      ...structuredClone(s.containers.backend),
      Name: '/other',
    };
  });
  const r = f.probe();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /SPLIT_STATE.*\/backend.*\/other/);
});

test('stable rollout verifies the new backend before draining the old one and never recreates nginx', (t) => {
  const f = fixture(t);
  useStableNginx(f);
  f.capture();
  const r = f.activate();
  assert.equal(r.status, 0, r.stderr);
  const calls = f.ledger();
  assert.equal(calls.filter(isNginxUp).length, 0);
  assert.ok(
    !calls.some(
      ({ args }) => args?.includes('up') && args.at(-1) === 'certbot',
    ),
  );
  const scale = calls.findIndex(isBackendUp);
  assert.ok(calls[scale].args.includes('--no-recreate'));
  assert.ok(calls[scale].args.includes('backend=2'));
  const health = calls.flatMap((c, i) =>
    c.args?.join(' ') === 'inspect backend-new' ? [i] : [],
  );
  const keys = calls.findIndex(
    (c) =>
      c.args?.[1] === 'backend-new' && c.args.at(-1).includes('operations'),
  );
  const reload = calls.findIndex(
    (c) => c.args?.join(' ') === 'exec nginx nginx -s reload',
  );
  const stop = calls.findIndex(
    (c) => c.args?.join(' ') === 'stop -t 30 backend',
  );
  const remove = calls.findIndex((c) => c.args?.join(' ') === 'rm backend');
  const probe = calls.findIndex(
    (c) => c.command === 'curl' && c.args.includes('-D'),
  );
  const smoke = calls.findIndex(
    (c) => c.command === 'curl' && !c.args.includes('-D'),
  );
  const locks = calls.flatMap((c, i) =>
    c.command === 'flock' ? [{ args: c.args[0], i }] : [],
  );
  assert.deepEqual(
    locks.map(({ args }) => args),
    ['-w 600 9', '-u 9'],
  );
  assert.ok(health[1] < locks[0].i && locks[0].i < reload);
  assert.ok(probe < locks[1].i && locks[1].i < stop);
  assert.ok(
    scale < health[0] &&
      health[0] < health[1] &&
      health[1] < keys &&
      keys < reload &&
      reload < probe &&
      probe < stop &&
      stop < remove &&
      remove < smoke,
  );
  assert.equal(f.state().containers.backend, undefined);
});

for (const [mode, failure] of [
  ['JOBS', undefined],
  ['JOBS', 'worker'],
  ['LEGACY', undefined],
])
  test(`mail mode ${mode} ${failure ?? 'success'} preserves its cutover contract`, (t) => {
    const f = fixture(t);
    useStableNginx(f);
    const migration = join(
      f.source,
      'apps/backend/prisma/migrations/20261123000000_mail_job_cutover/migration.sql',
    );
    mkdirSync(dirname(migration), { recursive: true });
    writeFileSync(migration, '');
    f.change((s) => {
      s.mailMode = mode;
      s.failure = failure;
      if (mode === 'JOBS') {
        const worker = structuredClone(s.containers.backend);
        worker.Id = 'mail-worker';
        worker.Config.Labels['com.docker.compose.service'] = 'mail-worker';
        s.containers['mail-worker'] = worker;
      }
    });
    f.capture();
    const r = f.activate();
    assert.equal(r.status, failure ? 46 : 0, r.stderr);
    assert.equal(f.state().mailMode, 'JOBS');
    assert.equal(
      f.state().containers['mail-worker'].Image,
      failure ? oldId : newId,
    );
    const calls = f.ledger();
    const scale = calls.findIndex(isBackendUp);
    const stop = calls.findIndex(
      (c) => c.args?.[0] === 'stop' && c.args.at(-1) === 'backend',
    );
    const worker = calls.findIndex(
      (c) => c.args?.includes('up') && c.args.at(-1) === 'mail-worker',
    );
    const pause = calls.findIndex((c) =>
      c.args?.at(-1).includes("mode='PAUSED'"),
    );
    if (mode === 'JOBS') {
      assert.equal(pause, -1);
      assert.ok(scale < stop && stop < worker);
      const workerStops = calls.flatMap((c, i) =>
        c.args?.join(' ') === 'stop -t 300 mail-worker' ? [i] : [],
      );
      const workerUps = calls.flatMap((c, i) =>
        c.args?.includes('up') && c.args.at(-1) === 'mail-worker' ? [i] : [],
      );
      assert.equal(workerStops.length, workerUps.length);
      workerUps.forEach((up, i) => {
        assert.ok(workerStops[i] < up);
        assert.ok(
          calls
            .slice(workerStops[i] + 1, up)
            .some(
              (c) =>
                c.args?.join(' ') ===
                'inspect -f {{.State.Running}}:{{.State.Pid}} mail-worker',
            ),
        );
      });
      if (failure) assert.match(r.stderr, /RECOVERY=ok/);
    } else {
      assert.ok(0 <= pause && pause < stop && stop < scale && scale < worker);
    }
    assert.equal(calls.filter(isNginxUp).length, 0);
  });

test('post-stop recovery restores a pruned previous compose snapshot without recreating nginx', (t) => {
  const f = fixture(t);
  useStableNginx(f);
  f.capture();
  f.change((s) => {
    s.failure = 'pruned-previous';
  });
  const r = f.activate();
  assert.equal(r.status, 46, r.stderr);
  assert.match(r.stderr, /RECOVERY=ok/);
  assert.equal(f.state().containers.backend.Image, oldId);
  assert.equal(
    readFileSync(join(f.previous, 'compose.yml'), 'utf8'),
    composeFixture,
  );
  assert.equal(
    readFileSync(join(f.env.OSS_HUB_NGINX_CONF_DIR, 'default.conf'), 'utf8'),
    'previous configuration\n',
  );
  assert.equal(f.ledger().filter(isNginxUp).length, 0);
  const calls = f.ledger();
  const backendUps = calls.filter(isBackendUp);
  assert.equal(backendUps.length, 2);
  assert.ok(backendUps[1].args.includes('--no-recreate'));
  const rollbackKeys = calls.findIndex(
    (c, i) =>
      i > calls.indexOf(backendUps[1]) &&
      c.args?.[1] === 'backend' &&
      c.args.at(-1).includes('operations'),
  );
  const rollbackReload = calls.findIndex(
    (c, i) =>
      i > rollbackKeys && c.args?.join(' ') === 'exec nginx nginx -s reload',
  );
  const candidateStop = calls.findIndex(
    (c) => c.args?.join(' ') === 'stop -t 30 backend-new',
  );
  assert.ok(
    calls.indexOf(backendUps[1]) < rollbackKeys &&
      rollbackKeys < rollbackReload &&
      rollbackReload < candidateStop,
  );
});

test('interrupted stop leaves A running but recovery retires it before starting a fresh predecessor', (t) => {
  const f = fixture(t);
  useStableNginx(f);
  f.capture();
  f.change((s) => {
    s.failure = 'stop-interrupted';
  });
  const r = f.activate();
  assert.equal(r.status, 130, r.stderr);
  assert.match(r.stderr, /RECOVERY=ok/);
  assert.equal(f.state().stopInterrupted, true);
  const calls = f.ledger();
  const stops = calls.flatMap((c, i) =>
    c.args?.join(' ') === 'stop -t 30 backend' ? [i] : [],
  );
  assert.equal(stops.length, 2);
  const stoppedCheck = calls.findIndex(
    (c, i) =>
      i > stops[1] &&
      c.args?.join(' ') ===
        'inspect -f {{.State.Running}}:{{.State.Pid}} backend',
  );
  const removed = calls.findIndex((c) => c.args?.join(' ') === 'rm backend');
  const fresh = calls.findLastIndex(isBackendUp);
  const retireB = calls.findIndex(
    (c) => c.args?.join(' ') === 'stop -t 30 backend-new',
  );
  assert.ok(
    stops[1] < stoppedCheck &&
      stoppedCheck < removed &&
      removed < fresh &&
      fresh < retireB,
  );
  assert.ok(calls[fresh].args.includes('--no-recreate'));
  assert.equal(f.state().containers.backend.Image, oldId);
});

for (const failure of [
  'key-swap',
  'partial-up',
  'unhealthy-new',
  'key-digest',
  'nginx',
  'smoke',
  'diagnostic',
])
  test(`${failure} restores previous image config keys and still fails`, (t) => {
    const f = fixture(t);
    f.capture();
    f.change((s) => {
      s.failure = failure;
    });
    const r = f.activate();
    assert.notEqual(r.status, 0);
    assert.equal(r.stderr.match(/ACTIVATION_FAILED/g)?.length, 1);
    assert.equal(r.stderr.match(/RECOVERY=ok/g)?.length, 1);
    assert.equal(
      r.status,
      {
        'key-swap': 52,
        'partial-up': 46,
        'unhealthy-new': 1,
        'key-digest': 1,
        nginx: 48,
        smoke: 1,
        diagnostic: 48,
      }[failure],
    );
    const s = f.state();
    assert.equal(s.containers.backend.Image, oldId);
    assert.equal(
      s.containers.nginx.Mounts[0].Source,
      f.env.OSS_HUB_NGINX_CONF_DIR,
    );
    assert.equal(
      readFileSync(join(f.previous, 'deploy/nginx/default.conf'), 'utf8'),
      'previous configuration\n',
    );
    assert.equal(
      realpathSync(join(f.secrets, 'current')),
      join(f.secrets, 'old'),
    );
    assert.equal(s.mountedKeys.collection, 'synthetic old collection');
    assert.equal(s.mountedKeys.operations, 'synthetic old operations');
    const calls = f.ledger();
    const swap = calls.findIndex(
      (c) => c.command === 'key-swap' && c.target === join(f.secrets, 'old'),
    );
    const backendUps = calls.filter(isBackendUp);
    if (failure === 'smoke') {
      const verifyImage = calls.findIndex(
        (c, i) =>
          i > swap &&
          c.args?.join(' ') === 'image inspect oss-hub-backend:v1.0.0',
      );
      assert.equal(backendUps.length, 2);
      assert.ok(
        verifyImage > swap && calls.indexOf(backendUps[1]) > verifyImage,
      );
    } else {
      assert.equal(backendUps.length, failure === 'key-swap' ? 0 : 1);
      assert.ok(!calls.some((c) => c.args?.join(' ') === 'stop -t 30 backend'));
      assert.ok(!s.containers['backend-new']);
    }
    const serving = calls.findIndex(
      (c, index) => index > swap && c.command === 'curl',
    );
    assert.ok(serving > swap);
    assert.ok(
      f.ledger().some((c) => c.command === 'curl' && c.bytes === 4718592),
    );
    assert.ok(
      !f
        .ledger()
        .some((c) => c.command === 'docker' && c.args.includes('prune')),
    );
  });
test('recovery rejects a moved previous image before compose up and retains artifacts', (t) => {
  const f = fixture(t);
  f.capture();
  f.change((s) => {
    s.failure = 'recovery-image-drift';
  });
  const r = f.activate();
  assert.equal(r.status, 46);
  assert.match(r.stderr, /FAIL_CLOSED.*moved previous image tag/);
  assert.match(r.stderr, /RECOVERY_FAILED/);
  assert.doesNotMatch(r.stderr, /RECOVERY=ok/);
  assert.equal(f.ledger().filter(isBackendUp).length, 1);
  assert.equal(
    realpathSync(join(f.secrets, 'current')),
    join(f.secrets, 'old'),
  );
  assert.ok(readFileSync(f.env.PREVIOUS_STATE).length);
  assert.ok(readFileSync(f.env.CANDIDATE_COMPOSE).length);
  assert.ok(!f.ledger().some((c) => c.args?.includes('prune')));
});
test('double failure preserves both artifacts and reports recovery failure', (t) => {
  const f = fixture(t);
  f.capture();
  f.change((s) => {
    s.failure = 'recovery';
  });
  const r = f.activate();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ACTIVATION_FAILED/);
  assert.match(r.stderr, /RECOVERY_FAILED/);
  assert.doesNotMatch(r.stderr, /RECOVERY=ok/);
  assert.ok(readFileSync(f.env.PREVIOUS_STATE).length);
  assert.ok(readFileSync(f.env.CANDIDATE_COMPOSE).length);
  assert.equal(
    readFileSync(join(f.previous, 'deploy/nginx/default.conf'), 'utf8'),
    'previous configuration\n',
  );
  assert.ok(!f.ledger().some((c) => c.args?.includes('prune')));
});
for (const mode of ['ok', 'status', 'transport'])
  test(`shared HTTP smoke ${mode}`, (t) => {
    const f = fixture(t);
    const r = f.invoke('bash', [join(helpers, 'smoke-release.sh')], {
      PUBLIC_ORIGIN: 'https://public.example.test',
      CURL_BAD_STATUS: mode === 'status' ? '1' : '0',
      CURL_TRANSPORT_FAILURE: mode === 'transport' ? '1' : '0',
    });
    assert.equal(r.status === 0, mode === 'ok');
    if (mode === 'ok') {
      const calls = f.ledger().filter((c) => c.command === 'curl');
      assert.equal(calls.length, 16);
      assert.ok(calls.some((c) => c.url === 'https://public.example.test/'));
      assert.ok(
        calls.some(
          (c) =>
            c.url.endsWith('/Submission-Files/checks') && c.method === 'POST',
        ),
      );
      for (const upload of calls.filter((c) => c.bytes)) {
        assert.ok(upload.url.endsWith('/milestone-document-files'));
        assert.ok(upload.args.includes('milestoneId=smoke'));
        assert.ok(upload.args.includes('documentId=smoke'));
        assert.ok(
          !upload.args.some((arg) => /^(applicationId|teamId)=/.test(arg)),
        );
      }
      assert.deepEqual(
        calls.filter((c) => c.bytes).map((c) => c.bytes),
        [4194304, 4718592],
      );
    }
  });

for (const suffix of [
  'GITHUB_APP_ORG=secret-sentinel\n',
  'malformed secret-sentinel\n',
])
  test(`strict identity CLI rejects ${suffix.startsWith('GITHUB') ? 'duplicate' : 'malformed'} dotenv`, (t) => {
    const f = fixture(t);
    writeFileSync(
      f.env.OSS_HUB_ENV_FILE,
      'GITHUB_APP_ORG=synthetic-org\nGITHUB_COLLECTION_APP_ID=12345\nGITHUB_OPERATIONS_APP_ID=67890\n' +
        suffix,
    );
    const r = f.invoke(process.execPath, [
      join(helpers, 'validate-github-app-credentials.mjs'),
      f.env.OSS_HUB_ENV_FILE,
      join(f.secrets, 'new/collection.pem'),
      join(f.secrets, 'new/operations.pem'),
    ]);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stderr, /secret-sentinel/);
    assert.deepEqual(f.ledger(), []);
    const storage = f.probe(
      'v1.1.0',
      f.candidateSha,
      '--storage',
      f.env.OSS_HUB_ENV_FILE,
    );
    assert.notEqual(storage.status, 0);
    assert.doesNotMatch(storage.stderr, /secret-sentinel/);
  });

function invokeBounded(
  f,
  binary,
  args,
  extra = {},
  deadlineMs = 20000,
  signal,
) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      env: { ...f.env, ...extra },
      detached: true,
    });
    let stdout = '',
      stderr = '',
      timedOut = false;
    const guard = setTimeout(() => {
      timedOut = true;
      process.kill(-child.pid, 'SIGKILL');
    }, deadlineMs);
    const interrupt =
      signal &&
      setInterval(() => {
        if (f.state().containers['backend-new']) {
          clearInterval(interrupt);
          child.kill(signal);
        }
      }, 100);
    child.stdout.on('data', (data) => {
      stdout += data;
    });
    child.stderr.on('data', (data) => {
      stderr += data;
    });
    child.on('error', (error) => {
      clearTimeout(guard);
      clearInterval(interrupt);
      reject(error);
    });
    child.on('close', (status, signal) => {
      clearTimeout(guard);
      clearInterval(interrupt);
      const result = { status, signal, stdout, stderr, timedOut };
      writeFileSync(join(f.root, 'last-result.json'), JSON.stringify(result));
      resolve(result);
    });
  });
}

for (const [signal, status] of [
  ['SIGTERM', 143],
  ['SIGINT', 130],
])
  test(`${signal} after scaling recovers exactly once without stopping the predecessor`, async (t) => {
    const f = fixture(t);
    useStableNginx(f);
    f.capture();
    f.change((s) => {
      s.failure = 'interrupted';
    });
    const r = await invokeBounded(
      f,
      'bash',
      [join(helpers, 'activate-release.sh')],
      {},
      15000,
      signal,
    );
    assert.equal(r.status, status, r.stderr);
    assert.equal(r.stderr.match(/ACTIVATION_FAILED/g)?.length, 1);
    assert.equal(r.stderr.match(/RECOVERY=ok/g)?.length, 1);
    assert.equal(f.state().containers.backend.Image, oldId);
    assert.equal(f.state().containers['backend-new'], undefined);
  });

test('unresponsive diagnostic cannot delay single recovery', async (t) => {
  const f = fixture(t);
  f.capture();
  f.change((s) => {
    s.failure = 'diagnostic-hang';
  });
  const r = await invokeBounded(f, 'bash', [
    join(helpers, 'activate-release.sh'),
  ]);
  assert.match(r.stderr, /CANDIDATE_UP_FAILED/);
  assert.equal(
    r.timedOut,
    false,
    'recovery must complete without waiting for diagnostics',
  );
  assert.equal(r.status, 46);
  assert.match(r.stderr, /RECOVERY=ok/);
  assert.equal(f.ledger().filter(isBackendUp).length, 1);
  assert.equal(
    f
      .ledger()
      .filter((c) => c.args?.[0] === 'compose' && c.args?.includes('ps'))
      .length,
    0,
  );
  assert.equal(
    realpathSync(join(f.secrets, 'current')),
    join(f.secrets, 'old'),
  );
});

test('original previous key drift never certifies recovery', (t) => {
  const f = fixture(t);
  f.capture();
  f.change((s) => {
    s.failure = 'old-key-drift';
  });
  const r = f.activate();
  assert.equal(r.status, 46);
  assert.match(r.stderr, /RECOVERY_FAILED/);
  assert.doesNotMatch(r.stderr, /RECOVERY=ok/);
  assert.equal(f.ledger().filter(isBackendUp).length, 1);
  assert.equal(
    realpathSync(join(f.secrets, 'current')),
    join(f.secrets, 'new'),
  );
});

test('every smoke request including uploads has finite curl deadlines', (t) => {
  const f = fixture(t);
  const r = f.invoke('bash', [join(helpers, 'smoke-release.sh')], {
    PUBLIC_ORIGIN: 'https://public.example.test',
  });
  assert.equal(r.status, 0, r.stderr);
  const calls = f.ledger().filter((c) => c.command === 'curl');
  assert.equal(calls.length, 16);
  const networkCalls = f
    .ledger()
    .filter((c) => c.command === 'docker' && c.args[0] === 'run');
  assert.equal(networkCalls.length, 8);
  assert.ok(
    networkCalls.every(
      ({ args }) =>
        args.includes('container:abcdef012345') &&
        args.includes('oss-hub-backend:v1.1.0') &&
        args.at(-1).startsWith('http://127.0.0.1:8081/'),
    ),
  );
  for (const call of calls) {
    for (const option of [
      '--connect-timeout',
      '--max-time',
      '--retry-max-time',
    ]) {
      const index = call.args.indexOf(option);
      assert.ok(index >= 0, `missing ${option}`);
      const bound = Number(call.args[index + 1]);
      assert.ok(Number.isFinite(bound) && bound > 0 && bound <= 60);
    }
  }
});

for (const failure of ['recovery-key-drift', 'recovery-mounted-key-drift'])
  test(`${failure} fails against captured original identity`, (t) => {
    const f = fixture(t);
    f.capture();
    f.change((s) => {
      s.failure = failure;
    });
    const r = f.activate();
    assert.equal(r.status, 46);
    assert.match(r.stderr, /RECOVERY_FAILED/);
    assert.doesNotMatch(r.stderr, /RECOVERY=ok/);
    assert.equal(f.ledger().filter(isBackendUp).length, 2);
    const identity = JSON.parse(
      readFileSync(f.env.PREVIOUS_KEY_IDENTITY, 'utf8'),
    );
    for (const fingerprint of Object.values(identity.hashes))
      assert.equal((r.stdout + r.stderr).includes(fingerprint), false);
  });

test('real curl terminates an accepted stalled loopback request', async (t) => {
  const realCurl = spawnSync('which', ['curl'], { encoding: 'utf8' });
  assert.equal(realCurl.status, 0);
  const f = fixture(t);
  let accepted = 0;
  const server = createServer(() => {
    accepted += 1;
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  writeFileSync(
    join(f.root, 'bin/curl'),
    `#!/usr/bin/env node
const {spawnSync}=require('node:child_process');
const args=process.argv.slice(2);
args[args.length-1]=process.env.LOOPBACK_URL;
const result=spawnSync(process.env.REAL_CURL,args,{stdio:'inherit'});
process.exit(result.status ?? 1);
`,
    { mode: 0o755 },
  );
  const r = await invokeBounded(
    f,
    'bash',
    [join(helpers, 'smoke-release.sh')],
    {
      PUBLIC_ORIGIN: 'https://public.example.test',
      REAL_CURL: realCurl.stdout.trim(),
      LOOPBACK_URL: `http://127.0.0.1:${server.address().port}/`,
      NO_PROXY: '127.0.0.1',
      no_proxy: '127.0.0.1',
    },
    60000,
  );
  assert.ok(
    accepted > 0,
    'the local server must accept the actual curl request',
  );
  assert.equal(r.timedOut, false, 'curl must expire before the harness guard');
  assert.equal(r.status, 28);
  assert.doesNotMatch(r.stdout, /RELEASE_SMOKE=ok/);
});
