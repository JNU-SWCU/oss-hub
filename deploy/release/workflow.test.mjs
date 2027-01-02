import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const job = workflow.slice(workflow.indexOf('\n  production-deploy:\n'));

test('정식 릴리스에서만 잠금 하나로 순서대로 배포한다', () => {
  assert.match(
    job,
    /if: \$\{\{ github\.event_name == 'release' && !github\.event\.release\.draft && !github\.event\.release\.prerelease && vars\.PRODUCTION_DEPLOY_ENABLED == 'true' \}\}/,
  );
  assert.match(job, /group: production\n\s+cancel-in-progress: false/);
  assert.deepEqual(
    [...job.matchAll(/run\.mjs (verify|plan|deploy \w+)/g)].map(([, v]) => v),
    [
      'verify',
      'plan',
      'deploy api',
      'deploy worker',
      'deploy edge',
      'deploy frontend',
      'deploy backup',
      'deploy watch',
    ],
  );
});

test('운영 자격은 배포 작업에만 있고 커밋 확인 전에는 쓰지 않는다', () => {
  const secret = /secrets\.(?:RAILWAY|VERCEL)_/;
  assert.doesNotMatch(workflow.replace(job, ''), secret);
  assert.doesNotMatch(job.slice(0, job.indexOf('run.mjs verify')), secret);
});
