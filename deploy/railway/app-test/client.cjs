// 중계 서버를 통해서만 실제 앱을 사용한다.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');

const ORIGIN = 'https://jnu-oss-hub.com';
const DAY = 86_400_000;
const agent = new http.Agent({ keepAlive: true, maxSockets: 200 });
const ok = (name) => console.log(`통과: ${name}`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const day = (offset) => new Date(Date.now() + offset * DAY).toISOString();
const person = (number, ip) => ({ number, ip, jar: new Map() });
const pdf = (bytes) =>
  Buffer.concat([
    Buffer.from('%PDF-1.4\n'),
    crypto.randomBytes(bytes),
    Buffer.from('\n%%EOF\n'),
  ]);

async function encode({ json, form }) {
  if (json) {
    return {
      type: 'application/json',
      body: Buffer.from(JSON.stringify(json)),
    };
  }
  if (!form) return null;
  const data = new FormData();
  for (const [key, value] of Object.entries(form)) {
    if (Buffer.isBuffer(value)) {
      data.append(
        key,
        new Blob([value], { type: 'application/pdf' }),
        'synthetic.pdf',
      );
    } else {
      data.append(key, value);
    }
  }
  const encoded = new Response(data);
  return {
    type: encoded.headers.get('content-type'),
    body: Buffer.from(await encoded.arrayBuffer()),
  };
}

async function call(user, method, path, payload = {}) {
  const encoded = await encode(payload);
  const headers = {
    host: 'origin-sg.jnu-oss-hub.com',
    authorization: `Basic ${Buffer.from('edge:synthetic-password').toString('base64')}`,
    origin: ORIGIN,
    'idempotency-key': crypto.randomUUID(),
    'x-vercel-forwarded-for': user.ip,
    cookie: [...user.jar].map((pair) => pair.join('=')).join('; '),
    ...(encoded && {
      'content-type': encoded.type,
      'content-length': encoded.body.length,
    }),
  };
  const response = await new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: 'edge',
        port: 8080,
        method,
        path: `/api/v1${path}`,
        headers,
        agent,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ res, data: Buffer.concat(chunks) }));
      },
    );
    request.on('error', reject);
    request.end(encoded?.body);
  });
  for (const line of response.res.headers['set-cookie'] ?? []) {
    const [pair] = line.split(';');
    const at = pair.indexOf('=');
    if (/max-age=0/i.test(line)) user.jar.delete(pair.slice(0, at));
    else user.jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return {
    status: response.res.statusCode,
    location: response.res.headers.location,
    data: response.data,
  };
}

async function must(status, user, method, path, payload) {
  const response = await call(user, method, path, payload);
  const detail = response.data.toString().slice(0, 400);
  assert.equal(
    response.status,
    status,
    `${method} ${path} → ${response.status} ${detail}`,
  );
  return response;
}
const value = async (...args) => JSON.parse((await must(...args)).data);

async function login(user) {
  const start = await call(user, 'GET', '/auth/github');
  if (start.status !== 302) return start;
  const state = new URL(start.location).searchParams.get('state');
  const query = new URLSearchParams({ code: String(user.number), state });
  return call(user, 'GET', `/auth/github/callback?${query}`);
}

async function signup(user, fields) {
  assert.equal((await login(user)).location, `${ORIGIN}/signup`);
  const context = await value(200, user, 'GET', '/auth/signup');
  await must(201, user, 'POST', '/auth/signup', {
    json: {
      flowId: context.flowId,
      name: '합성 사용자',
      department: '소프트웨어공학과',
      phone: '010'.padEnd(11, '0'),
      policyVersion: context.policy.version,
      acceptedItems: context.policy.items.map((item) => item.key),
      ...fields,
    },
  });
}

const received = async () => {
  const response = await fetch('http://external:8025');
  const mails = await response.json();
  return mails.filter((mail) => mail.includes('learner@example.test')).length;
};

const steps = {
  async staff() {
    await signup(person(1, '192.0.2.1'), {
      memberKind: 'STAFF',
      departmentType: 'PROGRAM_OFFICE',
      staffNumber: '900001',
    });
    ok('로그인과 운영팀 가입');
  },

  async flow() {
    const staff = person(1, '192.0.2.1');
    assert.equal((await login(staff)).location, ORIGIN);
    const learner = person(2, '192.0.2.2');
    await signup(learner, { memberKind: 'STUDENT', studentId: '100002' });
    await must(200, learner, 'PATCH', '/notifications/email', {
      json: { notificationEmail: 'learner@example.test', notifyEnabled: true },
    });
    ok('다시 로그인과 학생 가입');

    const template = await value(
      201,
      staff,
      'POST',
      '/program-authoring/uploads',
      { form: { file: pdf(2000) } },
    );
    const program = await value(
      201,
      staff,
      'POST',
      '/program-authoring/programs',
      {
        json: {
          name: '합성 프로그램',
          organizers: ['합성 운영팀'],
          trackType: 'EXTRACURRICULAR',
          description: '격리 시험',
          applicationStartAt: day(-1),
          applicationEndAt: day(10),
          startAt: day(-1),
          endAt: day(60),
          teamMinSize: 1,
          teamMaxSize: 4,
          repositoryProvisioningEnabled: false,
          notifyOnDeadline: false,
          milestones: [
            {
              name: '보고서',
              startAt: day(-1),
              dueAt: day(30),
              documents: [
                {
                  name: '보고서',
                  required: true,
                  templateUploadId: template.id,
                },
              ],
            },
          ],
        },
      },
    );
    ok('프로그램 생성과 양식 첨부');

    await must(201, learner, 'POST', `/programs/${program.id}/teams`, {
      json: { answers: {}, teamName: '합성 팀', applicationTemplateVersion: 1 },
    });
    const teams = await value(
      200,
      staff,
      'GET',
      `/programs/${program.id}/teams`,
    );
    await must(204, staff, 'PATCH', `/teams/${teams.items[0].id}`, {
      json: { action: 'APPROVE' },
    });
    ok('신청과 승인');

    const { milestones } = await value(
      200,
      learner,
      'GET',
      `/programs/${program.id}`,
    );
    const base = `/milestones/${milestones[0].id}/documents`;
    const documents = await value(200, learner, 'GET', base);
    const documentId = documents.documents[0].id;
    const attachment = pdf(4_000_000);
    const file = await value(
      201,
      learner,
      'POST',
      '/milestone-document-files',
      {
        form: { milestoneId: milestones[0].id, documentId, file: attachment },
      },
    );
    await must(201, learner, 'POST', `${base}/${documentId}/submissions`, {
      json: { expectedRevision: 0, content: { fileId: file.fileId } },
    });
    const saved = await must(
      200,
      learner,
      'GET',
      `${base}/${documentId}/submissions/current/file`,
    );
    assert.equal(sha256(saved.data), sha256(attachment));
    ok('4MB 첨부 제출과 내려받은 파일 일치');

    const mail = `/programs/${program.id}/mail`;
    const recipients = await value(200, staff, 'GET', `${mail}/recipients`);
    const draft = {
      subject: '합성 안내',
      body: '격리 시험 메일',
      applicantIds: recipients.teams.flatMap((team) =>
        team.applicants.map((applicant) => applicant.id),
      ),
    };
    const preview = await value(201, staff, 'POST', `${mail}/preview`, {
      json: draft,
    });
    await must(201, staff, 'POST', `${mail}/send`, {
      json: {
        ...draft,
        previewedAt: preview.previewedAt,
        previewVersion: preview.previewVersion,
      },
    });
    for (let second = 0; second < 60 && !(await received()); second += 1) {
      await wait(1000);
    }
    await wait(5000);
    assert.equal(await received(), 1);
    ok('메일 워커가 수집기로 한 통만 보냄');
  },

  async limits() {
    const group = Array.from({ length: 30 }, (_, index) =>
      person(100 + index, '198.51.100.7'),
    );
    const logins = await Promise.all(group.map(login));
    assert.ok(logins.every((item) => item.location === `${ORIGIN}/signup`));
    ok('같은 공인 IP에서 30명 동시 로그인');

    const learner = person(2, '198.51.100.8');
    assert.equal((await login(learner)).location, ORIGIN);
    const catalog = await value(200, learner, 'GET', '/programs');
    const program = `/programs/${catalog.items[0].id}`;
    const screen = [
      '/auth/session',
      '/consents',
      program,
      `${program}/viewer`,
      `${program}/overview`,
      `${program}/activity`,
      `${program}/team`,
    ];
    const room = group.map(() => ({ ...learner, ip: '198.51.100.7' }));
    const started = Date.now();
    const views = await Promise.all(
      room.flatMap((user) => screen.map((path) => call(user, 'GET', path))),
    );
    const failed = Map.groupBy(
      views.filter((item) => item.status !== 200),
      (item) => item.status,
    );
    assert.equal(
      failed.size,
      0,
      `프로그램 화면 요청 ${views.length}개 중 실패 ${[...failed].map(([status, items]) => `${status}×${items.length}`)}`,
    );
    ok(`이어서 30명이 프로그램 화면을 동시에 열기 (${Date.now() - started}ms)`);
    const session = (user) => call(user, 'GET', '/auth/session');
    const burst = async (count) =>
      (
        await Promise.all(Array.from({ length: count }, () => session(learner)))
      ).map((item) => item.status);
    assert.ok((await burst(20)).every((status) => status === 200));
    ok('정상 동시 요청 20개');

    const flood = await burst(600);
    const limited = flood.filter((status) => status === 429).length;
    assert.ok(limited > 0);
    assert.equal(
      flood.filter((status) => status === 200).length,
      600 - limited,
    );
    ok(`버스트 600개 중 ${limited}개 제한, 그 밖의 오류 없음`);

    assert.equal((await session(person(3, '198.51.100.9'))).status, 200);
    ok('다른 주소는 영향 없음');
    await wait(4000);
    const recovered = await value(200, learner, 'GET', '/auth/session');
    assert.ok(recovered.user);
    ok('제한 뒤 로그인 상태를 유지한 채 회복');
  },
};

steps[process.argv[2]]().catch((error) => {
  console.error(`실패: ${error.message}`);
  process.exit(1);
});
