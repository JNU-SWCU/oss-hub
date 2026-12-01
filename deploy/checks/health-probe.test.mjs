import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { runProbe } from './health-probe.mjs';

async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/v1/health`;
}

test('healthy backend yields zero failures and the first sample of the new version', async (t) => {
  let hits = 0;
  const url = await serve(t, (req, res) => {
    hits += 1;
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({ status: 'ok', version: hits > 3 ? 'v1.1.0' : 'v1.0.0' }),
    );
  });
  const result = await runProbe({
    url,
    durationMs: 1600,
    intervalMs: 100,
    expectVersion: 'v1.1.0',
  });
  assert.equal(result.failures, 0);
  assert.equal(result.total, 16);
  assert.deepEqual(result.versions, ['v1.0.0', 'v1.1.0']);
  assert.ok(result.firstExpectedAt);
  assert.equal(
    result.samples.find((s) => s.version === 'v1.1.0').at,
    result.firstExpectedAt,
  );
});

test('a single 502 counts as a failure', async (t) => {
  let hits = 0;
  const url = await serve(t, (req, res) => {
    hits += 1;
    res.statusCode = hits === 2 ? 502 : 200;
    res.end('{"status":"ok","version":"v1.0.0"}');
  });
  const result = await runProbe({ url, durationMs: 500, intervalMs: 100 });
  assert.equal(result.failures, 1);
  assert.equal(result.samples.find((s) => !s.ok).status, 502);
});

test('a response slower than the timeout fails without delaying the next sample', async (t) => {
  let hits = 0;
  const url = await serve(t, (req, res) => {
    hits += 1;
    setTimeout(
      () => res.end('{"status":"ok","version":"v1.0.0"}'),
      hits === 1 ? 300 : 0,
    );
  });
  const result = await runProbe({
    url,
    durationMs: 500,
    intervalMs: 100,
    timeoutMs: 150,
    maxGapMs: 150,
  });
  assert.equal(result.failures, 1);
  assert.equal(result.samples[0].error, 'timeout');
  assert.ok(result.samples.slice(1).every((s) => s.ok));
});

test('a stalled schedule counts as a gap failure', async (t) => {
  const url = await serve(t, (req, res) =>
    res.end('{"status":"ok","version":"v1.0.0"}'),
  );
  const stall = setTimeout(() => {
    const until = Date.now() + 250;
    while (Date.now() < until) {
      // block the event loop so the next sample starts late
    }
  }, 120);
  t.after(() => clearTimeout(stall));
  const result = await runProbe({
    url,
    durationMs: 600,
    intervalMs: 100,
    maxGapMs: 150,
  });
  assert.ok(result.samples.some((s) => s.error === 'gap'));
});

test('connection refused counts as a failure and the CLI exits non-zero without printing credentials', async () => {
  const cli = fileURLToPath(new URL('./health-probe.mjs', import.meta.url));
  const child = spawn(
    process.execPath,
    [
      cli,
      '--url',
      'http://127.0.0.1:9/api/v1/health',
      '--duration-seconds',
      '0.3',
    ],
    {
      env: {
        ...process.env,
        OSS_HUB_PROBE_BASIC_AUTH: 'probe-user:probe-secret',
      },
    },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 1);
  assert.match(output, /PROBE_SUMMARY total=1 failures=1/);
  assert.doesNotMatch(output, /probe-secret|cHJvYmUt/);
});

test('a 2xx response that is not the backend health body counts as a failure', async (t) => {
  let hits = 0;
  const url = await serve(t, (req, res) => {
    hits += 1;
    if (hits === 2) {
      res.end('<html>login</html>');
    } else if (hits === 3) {
      res.statusCode = 302;
      res.setHeader('location', '/login');
      res.end();
    } else {
      res.end('{"status":"ok","version":"v1.0.0"}');
    }
  });
  const result = await runProbe({ url, durationMs: 500, intervalMs: 100 });
  assert.equal(result.failures, 2);
});

test('the CLI fails when the expected version never appears', async (t) => {
  const url = await serve(t, (req, res) =>
    res.end('{"status":"ok","version":"v1.0.0"}'),
  );
  const cli = fileURLToPath(new URL('./health-probe.mjs', import.meta.url));
  const child = spawn(process.execPath, [
    cli,
    '--url',
    url,
    '--duration-seconds',
    '0.3',
    '--expect-version',
    'v1.1.0',
  ]);
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 1);
});

test('the CLI rejects a missing or blank --expect-version', async (t) => {
  const url = await serve(t, (req, res) =>
    res.end('{"status":"ok","version":"v1.0.0"}'),
  );
  const cli = fileURLToPath(new URL('./health-probe.mjs', import.meta.url));
  for (const tail of [[], ['']]) {
    const child = spawn(
      process.execPath,
      [
        cli,
        '--url',
        url,
        '--duration-seconds',
        '0.3',
        '--expect-version',
        ...tail,
      ],
      { timeout: 5000 },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.notEqual(code, 0);
    assert.match(stderr, /--expect-version needs a value/);
  }
});
