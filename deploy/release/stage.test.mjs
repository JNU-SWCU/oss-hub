import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { backendDockerfile } from './stage.mjs';

const app = readFileSync('apps/backend/Dockerfile', 'utf8');
const railway = readFileSync('deploy/railway/Dockerfile', 'utf8');

for (const [service, last] of [
  ['api', 'CMD ["node", "--require", "./runtime.cjs", "dist/src/main.js"]'],
  ['worker', 'ENTRYPOINT ["/usr/local/bin/railway-worker"]'],
]) {
  test(`${service}는 같은 소스에서 버전을 고정해 빌드한다`, () => {
    const dockerfile = backendDockerfile(app, railway, service, 'v1.2.3');
    assert.match(dockerfile, /^ARG APP_VERSION=v1\.2\.3$/m);
    assert.match(dockerfile, /^FROM runtime AS backend$/m);
    assert.doesNotMatch(dockerfile, /BASE_IMAGE|mount=type=cache/);
    assert.equal(dockerfile.trim().split('\n').at(-1), last);
  });
}

test('바뀐 Dockerfile 구조는 거부한다', () => {
  assert.throws(
    () => backendDockerfile(app, 'FROM scratch\n', 'api', 'v1.2.3'),
    /구조/,
  );
});
