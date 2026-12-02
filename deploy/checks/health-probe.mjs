#!/usr/bin/env node
// Fixed-schedule health probe for deploy windows.
// Every sample starts on a 500ms grid (drift-corrected). A sample fails on a non-2xx
// status, a timeout, a network error, or a gap since the previous sample start that
// exceeds maxGapMs. Basic auth comes from OSS_HUB_PROBE_BASIC_AUTH ("user:password")
// and is never written to output.
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export async function runProbe({
  url,
  headers = {},
  durationMs,
  intervalMs = 500,
  timeoutMs = 400,
  maxGapMs = 750,
  expectVersion,
  signal,
  onSample = () => {},
}) {
  const samples = [];
  const pending = [];
  const startedAt = performance.now();
  let previousStart;
  for (let n = 0; ; n += 1) {
    const due = startedAt + n * intervalMs;
    if (durationMs !== undefined && due - startedAt >= durationMs) break;
    if (signal?.aborted) break;
    const wait = due - performance.now();
    if (wait > 0) await delay(wait);
    const start = performance.now();
    const gapMs = previousStart === undefined ? 0 : start - previousStart;
    previousStart = start;
    pending.push(
      sample(url, headers, timeoutMs).then((result) => {
        const record = {
          seq: n,
          at: new Date(Date.now() - (performance.now() - start)).toISOString(),
          gapMs: Math.round(gapMs),
          ...result,
        };
        if (gapMs > maxGapMs) {
          record.ok = false;
          record.error = record.error ?? 'gap';
        }
        samples.push(record);
        onSample(record);
      }),
    );
  }
  await Promise.all(pending);
  samples.sort((a, b) => a.seq - b.seq);
  const failures = samples.filter((s) => !s.ok);
  const firstExpected = expectVersion
    ? samples.find((s) => s.ok && s.version === expectVersion)
    : undefined;
  return {
    total: samples.length,
    failures: failures.length,
    firstExpectedAt: firstExpected?.at,
    versions: [...new Set(samples.map((s) => s.version).filter(Boolean))],
    samples,
  };
}

async function sample(url, headers, timeoutMs) {
  const t0 = performance.now();
  try {
    const response = await fetch(url, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    const version =
      typeof body?.version === 'string' ? body.version : undefined;
    return {
      ok:
        response.status >= 200 &&
        response.status < 300 &&
        body?.status === 'ok' &&
        version !== undefined,
      status: response.status,
      ms: Math.round(performance.now() - t0),
      version,
      upstream: response.headers.get('x-oss-hub-upstream') ?? undefined,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      ms: Math.round(performance.now() - t0),
      error: error?.name === 'TimeoutError' ? 'timeout' : 'network',
    };
  }
}

function parseArgs(argv) {
  const options = { headers: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    i += 1;
    if (value === undefined || value.trim() === '' || value.startsWith('--')) {
      throw new Error(`${key} needs a value`);
    }
    if (key === '--url') options.url = value;
    else if (key === '--header') {
      const at = value.indexOf(':');
      if (at < 1) throw new Error(`invalid header: ${value}`);
      options.headers[value.slice(0, at).trim()] = value.slice(at + 1).trim();
    } else if (key === '--duration-seconds')
      options.durationMs = Number(value) * 1000;
    else if (key === '--expect-version') options.expectVersion = value;
    else if (key === '--out') options.out = value;
    else throw new Error(`unknown option: ${key}`);
  }
  if (!options.url) throw new Error('--url is required');
  return options;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { out, ...options } = parseArgs(process.argv.slice(2));
  const auth = process.env.OSS_HUB_PROBE_BASIC_AUTH;
  if (auth) {
    options.headers.Authorization = `Basic ${Buffer.from(auth).toString('base64')}`;
  }
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const result = await runProbe({
    ...options,
    signal: controller.signal,
    onSample: (record) => {
      if (out) appendFileSync(out, `${JSON.stringify(record)}\n`);
      if (!record.ok) console.error(`PROBE_FAIL ${JSON.stringify(record)}`);
    },
  });
  console.log(
    `PROBE_SUMMARY total=${result.total} failures=${result.failures} versions=${result.versions.join(',')}${
      result.firstExpectedAt
        ? ` first_expected_at=${result.firstExpectedAt}`
        : ''
    }`,
  );
  const expectedSeen =
    options.expectVersion === undefined || Boolean(result.firstExpectedAt);
  process.exitCode =
    result.failures === 0 && result.total > 0 && expectedSeen ? 0 : 1;
}
