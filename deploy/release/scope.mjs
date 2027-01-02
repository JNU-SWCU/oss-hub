export const SHA = /^[0-9a-f]{40}$/;
const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const REQUIRED_JOBS = ['ci', 'verify'];

const MANIFESTS = [
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^\.npmrc$/,
];
const BACKEND_IMAGE = [
  /^apps\/backend\//,
  /^\.dockerignore$/,
  /^deploy\/(?:railway\/(?:Dockerfile|runtime\.cjs)|release\/stage\.mjs)$/,
  ...MANIFESTS,
];
const MIGRATIONS = /^apps\/backend\/prisma\/migrations\//;

// 배포 순서이기도 하다.
export const SERVICES = {
  api: BACKEND_IMAGE,
  worker: [...BACKEND_IMAGE, /^deploy\/railway\/worker\.sh$/],
  edge: [/^deploy\/railway\/health-edge\/(?!.*\.test\.sh$)/],
  backup: [/^deploy\/railway\/backup\//],
  watch: [/^deploy\/railway\/watch\/(?!.*\.test\.mjs$)/],
  frontend: [/^apps\/frontend\//, ...MANIFESTS],
};

export function assertReleaseIdentity({ tag, eventSha, tagSha, headSha }) {
  if (!RELEASE_TAG.test(tag ?? ''))
    throw new Error(`정식 버전 태그가 아닙니다: ${tag}`);
  for (const [name, value] of Object.entries({ eventSha, tagSha, headSha })) {
    if (!SHA.test(value ?? ''))
      throw new Error(`커밋을 확인할 수 없습니다: ${name}`);
  }
  if (eventSha !== tagSha || eventSha !== headSha)
    throw new Error(
      `발행 커밋이 일치하지 않습니다: event=${eventSha} tag=${tagSha} head=${headSha}`,
    );
  return eventSha;
}

export function assertRequiredJobs(jobs) {
  for (const name of REQUIRED_JOBS) {
    const job = jobs.find((candidate) => candidate.name === name);
    if (job?.conclusion !== 'success')
      throw new Error(`main 필수 검사가 성공하지 않았습니다: ${name}`);
  }
}

export function selectReleaseScope({
  targetSha,
  records,
  active,
  git,
  initialize = false,
}) {
  if (!SHA.test(targetSha)) throw new Error('Invalid release SHA');
  const deploy = {};
  let migrations = false;
  for (const [service, patterns] of Object.entries(SERVICES)) {
    const record = records[service];
    // 승인된 태그에서만 기준을 증명할 수 없는 서비스를 처음부터 배포한다.
    // API는 기준이 있어야 DB 변경 여부를 판정할 수 있으므로 제외한다.
    if (!record && initialize && service !== 'api' && active[service]) {
      deploy[service] = true;
      continue;
    }
    if (!record || !SHA.test(record.sha) || !record.platformId)
      throw new Error(`배포 기준이 없습니다: ${service}`);
    if (!active[service] || active[service] !== record.platformId)
      throw new Error(
        `배포 기록과 활성 배포가 다릅니다: ${service} record=${record.platformId} active=${active[service]}`,
      );
    if (record.sha === targetSha) {
      deploy[service] = false;
      continue;
    }
    if (!git.isAncestor(record.sha, targetSha))
      throw new Error(
        `릴리스가 현재 배포보다 오래됐거나 이력이 갈라졌습니다: ${service}`,
      );
    const paths = git.changedPaths(record.sha, targetSha);
    deploy[service] = paths.some((path) =>
      patterns.some((pattern) => pattern.test(path)),
    );
    if (service === 'api')
      migrations = paths.some((path) => MIGRATIONS.test(path));
  }
  return { deploy, migrations };
}
