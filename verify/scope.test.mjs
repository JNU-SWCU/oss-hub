import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from './index.mjs';
import { ZERO, eventFile, tempRepo } from './test-support.mjs';
import { classifyFiles, resolveRanges, resolveScope } from './scope.mjs';
import { VerifyError, run } from './tools.mjs';

test('classifyFiles is the shared CI and pre-push scope policy', () => {
  const frontend = classifyFiles(['apps/frontend/src/app/page.tsx']);
  assert.equal(frontend.frontend, true);
  assert.equal(frontend.backend, true);
  assert.equal(frontend.rails, true);

  const backend = classifyFiles(['apps/backend/src/main.ts']);
  assert.equal(backend.frontend, false);
  assert.equal(backend.backend, true);
  assert.equal(backend.queryGates, true);
  assert.equal(backend.rails, true);

  for (const file of [
    'verify/api.mjs',
    '.githooks/pre-push',
    'package.json',
    'pnpm-lock.yaml',
    'compose.dev.yml',
    '.github/workflows/ci.yml',
  ]) {
    const scope = classifyFiles([file]);
    assert.equal(scope.both && scope.frontend && scope.backend, true, file);
    assert.equal(scope.api && scope.queryGates, true, file);
  }
  for (const file of [
    'pnpm-workspace.yaml',
    'eslint.shared.mjs',
    'knip.json',
  ]) {
    const scope = classifyFiles([file]);
    assert.equal(scope.frontend && scope.backend, true, file);
    assert.equal(scope.api, false, file);
    assert.equal(scope.queryGates, true, file);
  }
  const docs = classifyFiles(['docs/readme.md', 'apps/frontend-old/x.ts']);
  assert.equal(docs.frontend, false);
  assert.equal(docs.backend, false);
  assert.equal(docs.queryGates, false);
  assert.equal(docs.securityAlways, true);
});

test('classifyFiles owns the supporting CI lanes too', () => {
  assert.equal(classifyFiles(['deploy/nginx/nginx.conf']).nginx, true);
  assert.equal(classifyFiles(['deploy/jenkins/release.mjs']).jenkins, true);
  assert.equal(classifyFiles(['Jenkinsfile.cleanup']).jenkins, true);
  assert.equal(classifyFiles(['Jenkinsfile.edge-watch']).jenkins, true);
  assert.equal(classifyFiles(['deploy/edge/reload.sh']).jenkins, true);
  assert.equal(
    classifyFiles(['deploy/jenkins-controller/casc/jenkins.yaml']).jenkins,
    true,
  );
  assert.equal(classifyFiles(['deploy/edge/reload.sh']).nginx, true);
  assert.equal(
    classifyFiles(['deploy/railway/health-edge/nginx.conf']).nginx,
    true,
  );
  assert.equal(classifyFiles(['compose.yml']).nginx, true);
  assert.equal(
    classifyFiles(['deploy/jenkins-bridge/x.service']).jenkins,
    true,
  );
  assert.equal(classifyFiles(['deploy/checks/health-probe.mjs']).jenkins, true);
  assert.equal(classifyFiles(['deploy/checks/check.sh']).shellScripts, true);
  assert.equal(classifyFiles(['deploy/frontend/check.mjs']).nodeScripts, true);
  const workflow = classifyFiles(['.github/workflows/ci.yml']);
  assert.equal(
    workflow.nginx &&
      workflow.jenkins &&
      workflow.shellScripts &&
      workflow.nodeScripts &&
      workflow.rails,
    true,
  );
});

function branchedRepo(t) {
  const repo = tempRepo(t);
  const root = repo.commit('root', { 'docs/a.md': 'a\n' });
  repo.markRemoteMain(root);
  repo.git('checkout', '-q', '-b', 'feature');
  const feature = repo.commit('frontend change', {
    'apps/frontend/src/x.ts': 'x\n',
  });
  repo.git('checkout', '-q', '-b', 'other', root);
  const other = repo.commit('backend change', {
    'apps/backend/src/y.ts': 'y\n',
  });
  repo.git('checkout', '-q', 'feature');
  return { repo, root, feature, other };
}

test('pre-push reads every ref line, skips deletions, and merge-bases new branches from their own SHA', async (t) => {
  const { repo, root, feature, other } = branchedRepo(t);
  const stdin = [
    `refs/heads/feature ${feature} refs/heads/feature ${ZERO}`,
    `(delete) ${ZERO} refs/heads/gone ${root}`,
    `refs/heads/other ${other} refs/heads/other ${root}`,
    '',
  ].join('\n');
  const scope = await resolveScope({
    cwd: repo.dir,
    source: 'pre-push',
    stdin,
  });
  assert.deepEqual(
    scope.ranges.map(({ base, head }) => ({ base, head })),
    [
      { base: root, head: feature },
      { base: root, head: other },
    ],
  );
  assert.deepEqual(scope.files, [
    'apps/backend/src/y.ts',
    'apps/frontend/src/x.ts',
  ]);
  assert.equal(scope.frontend && scope.backend && !scope.both, true);
});

test('a new branch that is not HEAD uses the merge-base of its own SHA', async (t) => {
  const repo = tempRepo(t);
  const root = repo.commit('root', { 'docs/a.md': 'a\n' });
  repo.git('checkout', '-q', '-b', 'feature');
  repo.commit('feature', { 'docs/feature.md': 'f\n' });
  repo.git('checkout', '-q', 'main');
  const newerMain = repo.commit('main moves', { 'docs/main.md': 'm\n' });
  repo.markRemoteMain(newerMain);
  repo.git('checkout', '-q', '-b', 'other');
  const other = repo.commit('other', { 'docs/other.md': 'o\n' });
  repo.git('checkout', '-q', 'feature');
  const ranges = await resolveRanges({
    cwd: repo.dir,
    source: 'pre-push',
    stdin: `refs/heads/other ${other} refs/heads/other ${ZERO}\n`,
  });
  assert.notEqual(newerMain, root);
  assert.deepEqual(
    ranges.map(({ base, head }) => ({ base, head })),
    [{ base: newerMain, head: other }],
  );
});

test('pre-push with only a deletion line yields no ranges', async (t) => {
  const { repo, root } = branchedRepo(t);
  const ranges = await resolveRanges({
    cwd: repo.dir,
    source: 'pre-push',
    stdin: `(delete) ${ZERO} refs/heads/gone ${root}\n`,
  });
  assert.deepEqual(ranges, []);
});

test('pre-push fails closed on malformed stdin', async (t) => {
  const { repo } = branchedRepo(t);
  for (const stdin of [
    'garbage\n',
    'refs/heads/a 123 refs/heads/a 456\n',
    '\u0000\u0001 binary',
  ]) {
    await assert.rejects(
      resolveRanges({ cwd: repo.dir, source: 'pre-push', stdin }),
      (error) =>
        error instanceof VerifyError &&
        /malformed pre-push/.test(error.message),
    );
  }
});

test('pre-push fails closed when the remote SHA is unknown or no merge-base exists', async (t) => {
  const { repo, feature } = branchedRepo(t);
  await assert.rejects(
    resolveRanges({
      cwd: repo.dir,
      source: 'pre-push',
      stdin: `refs/heads/feature ${feature} refs/heads/feature ${'a'.repeat(40)}\n`,
    }),
    /not available locally/,
  );
  repo.git('checkout', '-q', '--orphan', 'island');
  const island = repo.commit('unrelated', { 'island.txt': 'i\n' });
  await assert.rejects(
    resolveRanges({
      cwd: repo.dir,
      source: 'pre-push',
      stdin: `refs/heads/island ${island} refs/heads/island ${ZERO}\n`,
    }),
    /no merge-base/,
  );
});

test('CI pull_request uses base.sha and push uses before', async (t) => {
  const { repo, root, feature } = branchedRepo(t);
  const pr = await resolveRanges({
    cwd: repo.dir,
    source: 'ci',
    env: {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: eventFile(t, {
        pull_request: { base: { sha: root } },
      }),
      GITHUB_SHA: feature,
    },
  });
  assert.deepEqual([pr[0].base, pr[0].head], [root, feature]);
  const push = await resolveRanges({
    cwd: repo.dir,
    source: 'ci',
    env: {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_EVENT_PATH: eventFile(t, { before: root, after: feature }),
      GITHUB_SHA: feature,
    },
  });
  assert.deepEqual([push[0].base, push[0].head], [root, feature]);
});

test('CI fails closed when the base is missing or not fetched', async (t) => {
  const { repo, feature } = branchedRepo(t);
  const env = (payload, name = 'pull_request') => ({
    GITHUB_EVENT_NAME: name,
    GITHUB_EVENT_PATH: eventFile(t, payload),
    GITHUB_SHA: feature,
  });
  await assert.rejects(
    resolveRanges({
      cwd: repo.dir,
      source: 'ci',
      env: env({ pull_request: {} }),
    }),
    /no base\.sha/,
  );
  await assert.rejects(
    resolveRanges({
      cwd: repo.dir,
      source: 'ci',
      env: env({ before: 'b'.repeat(40) }, 'push'),
    }),
    /not available locally/,
  );
  await assert.rejects(
    resolveRanges({ cwd: repo.dir, source: 'ci', env: env({}, 'schedule') }),
    /unsupported GitHub event/,
  );
});

test('CI push without a real, distinct before SHA fails closed even when origin/main is HEAD', async (t) => {
  const repo = tempRepo(t);
  const root = repo.commit('root', { 'README.md': 'x\n' });
  const head = repo.commit('feat: backend with token', {
    'apps/backend/src/config.ts': `export const token = '${['g', 'h', 'p', '_'].join('')}${'A'.repeat(36)}';\n`,
  });
  repo.markRemoteMain(head);
  const env = (payload, name = 'push') => ({
    GITHUB_EVENT_NAME: name,
    GITHUB_EVENT_PATH: eventFile(t, payload),
    GITHUB_SHA: head,
  });
  for (const payload of [{ before: ZERO, after: head }, { after: head }]) {
    await assert.rejects(
      resolveScope({ cwd: repo.dir, source: 'ci', env: env(payload) }),
      /no before SHA/,
    );
  }
  await assert.rejects(
    resolveScope({
      cwd: repo.dir,
      source: 'ci',
      env: env({ before: head, after: head }),
    }),
    /base equals HEAD/,
  );
  await assert.rejects(
    resolveScope({
      cwd: repo.dir,
      source: 'ci',
      env: env({ pull_request: { base: { sha: head } } }, 'pull_request'),
    }),
    /base equals HEAD/,
  );
  const scope = await resolveScope({
    cwd: repo.dir,
    source: 'ci',
    env: env({ before: root, after: head }),
  });
  assert.deepEqual(scope.ranges[0].base, root);
  assert.equal(scope.backend, true);
});

function bareRemote(t, repo, refspec) {
  const remote = mkdtempSync(join(tmpdir(), 'verify-test-remote-'));
  t.after(() => rmSync(remote, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare', remote]);
  if (refspec) repo.git('push', '-q', remote, refspec);
  return remote;
}

async function prePush(t, repo, remote, stdin) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const exit = await main(['scoped', '--pre-push', 'origin', remote], {
      cwd: repo.dir,
      stdin,
      env: {},
    });
    return { exit, out: lines.join('\n') };
  } finally {
    console.log = original;
  }
}

test('pre-push new branch whose merge-base is a forged origin/main at HEAD fails closed', async (t) => {
  const repo = tempRepo(t);
  repo.commit('root', { 'README.md': 'x\n' });
  const remote = bareRemote(t, repo, 'HEAD:refs/heads/main');
  const head = repo.commit('feat: backend with token', {
    'apps/backend/src/config.ts': `export const token = '${['g', 'h', 'p', '_'].join('')}${'A'.repeat(36)}';\n`,
  });
  repo.markRemoteMain(head);
  const stdin = `refs/heads/feature ${head} refs/heads/feature ${ZERO}\n`;
  const { exit } = await prePush(t, repo, remote, stdin);
  assert.equal(exit, 2);
  await assert.rejects(
    resolveRanges({ cwd: repo.dir, source: 'pre-push', stdin }),
    /no push URL was given/,
  );
});

test('pre-push of a commit the remote already has to a new branch passes with nothing to verify', async (t) => {
  const repo = tempRepo(t);
  const head = repo.commit('root', { 'README.md': 'x\n' });
  const remote = bareRemote(t, repo, 'HEAD:refs/heads/main');
  repo.markRemoteMain(head);
  const { exit, out } = await prePush(
    t,
    repo,
    remote,
    `refs/heads/copy ${head} refs/heads/copy ${ZERO}\n`,
  );
  assert.equal(exit, 0);
  assert.match(out, /nothing new to verify/);
});

test('run kills a hung command at its deadline', async () => {
  await assert.rejects(
    run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      timeoutMs: 300,
    }),
    /timed out after 300ms/,
  );
});

function scratchDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'verify-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fileAppears(dir, name) {
  return new Promise((resolvePromise) => {
    const watcher = watch(dir, () => {
      if (existsSync(join(dir, name))) {
        watcher.close();
        resolvePromise();
      }
    });
    if (existsSync(join(dir, name))) {
      watcher.close();
      resolvePromise();
    }
  });
}

const TRAPPED =
  'trap \'touch "$1"\' EXIT; "$3" -e "require(\'node:fs\').writeFileSync(process.argv[1], \'\'); setInterval(() => {}, 1000)" "$2"';
const BOUNDED = { timeout: 15_000 };

test(
  'stopping a command sends SIGTERM so its EXIT trap cleans up',
  BOUNDED,
  async (t) => {
    const dir = scratchDir(t);
    const marker = join(dir, 'cleaned');
    const deadline = new AbortController();
    const running = run(
      'bash',
      ['-c', TRAPPED, 'bash', marker, join(dir, 'ready'), process.execPath],
      { timeoutMs: 60_000, signal: deadline.signal },
    );
    await fileAppears(dir, 'ready');
    deadline.abort();
    await assert.rejects(running, /was aborted and was stopped/);
    assert.equal(existsSync(marker), true);
  },
);

test(
  'a command that ignores SIGTERM is killed after the grace period',
  BOUNDED,
  async (t) => {
    const dir = scratchDir(t);
    const deadline = new AbortController();
    const running = run(
      process.execPath,
      [
        '-e',
        `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'ready'))}, ''); setInterval(() => {}, 1000)`,
      ],
      { timeoutMs: 60_000, killGraceMs: 300, signal: deadline.signal },
    );
    await fileAppears(dir, 'ready');
    deadline.abort();
    await assert.rejects(running, /was aborted and was stopped/);
  },
);

test(
  'SIGINT stops the running command, lets callers clean up and exits 130',
  BOUNDED,
  async (t) => {
    const dir = scratchDir(t);
    const repo = tempRepo(t);
    repo.markRemoteMain(repo.commit('root', { 'docs/a.md': 'a\n' }));
    const at = (name) => JSON.stringify(join(dir, name));
    const index = JSON.stringify(new URL('./index.mjs', import.meta.url).href);
    const tools = JSON.stringify(new URL('./tools.mjs', import.meta.url).href);
    const script = [
      "import { writeFileSync } from 'node:fs';",
      `import { main } from ${index};`,
      `import { run } from ${tools};`,
      "const reached = (name, file) => async () => { writeFileSync(file, ''); return []; };",
      `process.exitCode = await main(['full'], { cwd: ${JSON.stringify(repo.dir)}, env: {}, checks: {`,
      `  secrets: async () => { try { await run('bash', ['-c', ${JSON.stringify(TRAPPED)}, 'bash', ${at('cleaned')}, ${at('ready')}, ${JSON.stringify(process.execPath)}], { timeoutMs: 60000 }); } finally { writeFileSync(${at('caller-cleaned')}, ''); } return []; },`,
      `  api: reached('api', ${at('later-check')}), 'query-gates': reached('query-gates', ${at('later-check')}), cwv: reached('cwv', ${at('later-check')}),`,
      '} });',
    ].join('\n');
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        stdio: 'ignore',
      },
    );
    t.after(() => child.exitCode === null && child.kill('SIGKILL'));
    const exited = new Promise((resolvePromise) =>
      child.on('exit', (code) => resolvePromise(code)),
    );
    await fileAppears(dir, 'ready');
    child.kill('SIGINT');
    assert.equal(await exited, 130);
    assert.equal(existsSync(join(dir, 'cleaned')), true);
    assert.equal(existsSync(join(dir, 'caller-cleaned')), true);
    assert.equal(existsSync(join(dir, 'later-check')), false);
  },
);
