const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const env = process.env;
assert.equal(env.RAILWAY_REPLICA_REGION, 'asia-southeast1-eqsg3a');
const worker = env.RAILWAY_SERVICE_NAME === 'mail-worker';
assert(worker || env.RAILWAY_SERVICE_NAME === 'origin-sg');
let config;
let database;
try {
  config = JSON.parse(env.SG_CONFIG);
  database = new URL(config.DATABASE_URL);
} catch {
  // 원래 오류에는 접속 정보가 들어 있을 수 있다.
  throw new Error('SG_CONFIG 형식이 잘못됐습니다');
}
delete env.SG_CONFIG;
assert(env.DATABASE_HOST);
assert.equal(database.hostname, env.DATABASE_HOST);
if (env.OSS_HUB_MAINTENANCE === '1') {
  assert.equal(database.username, 'sg_verify');
  assert(!worker);
} else {
  assert.equal(env.OSS_HUB_MAINTENANCE, '0');
  assert.equal(database.username, 'sg_runtime');
  assert.match(database.pathname, /^\/oss_hub_[0-9]{6}$/);
}
assert.equal(env.MAIL_MODE, worker ? 'send' : 'dry-run');
if (!worker) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oss-'));
  for (const key of [
    'GITHUB_COLLECTION_APP_PRIVATE_KEY_FILE',
    'GITHUB_OPERATIONS_APP_PRIVATE_KEY_FILE',
  ]) {
    const file = `${directory}/${key}`;
    fs.writeFileSync(file, config[key], { mode: 0o400 });
    config[key] = file;
  }
}
for (const [key, value] of Object.entries(config)) {
  assert(
    key === 'DATABASE_URL' ||
      (worker
        ? /^GMAIL_/.test(key)
        : /^(GITHUB_|SUBMISSION_FILE_|SESSION_SECRET$)/.test(key)),
  );
  env[key] = value;
}
