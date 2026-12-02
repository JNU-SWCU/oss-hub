<h1 align="center">
  <a href="https://jnu-oss-hub.com">
    <img src="docs/assets/readme-hero.svg" alt="OSS Hub. Chonnam National University · Open Source Hub" width="100%">
  </a>
</h1>

<h3 align="center">전남대학교 SW중심대학사업단의 오픈소스 경진대회·해커톤·스터디를 신청부터 서류 검토까지 운영하는 웹 서비스</h3>

<p align="center">학생은 GitHub 계정으로 로그인해 프로그램을 찾고 팀으로 신청한 뒤 계획서와 결과물 같은 서류를 냅니다. 교직원은 신청을 승인하거나 반려하고 서류를 검토합니다. 승인된 팀은 서비스가 만들어 주는 GitHub 저장소나 직접 연결한 저장소에서 활동합니다. 서비스는 커밋, PR, 이슈 같은 활동을 1시간마다 모아 보여 줍니다.</p>

<p align="center">
  <b>학생과 교직원</b>은 <a href="https://jnu-oss-hub.com">jnu-oss-hub.com</a>에서 바로 이용합니다. 사용법은 <a href="https://jnu-swcu.github.io/oss-hub/">사용 가이드</a>에서 봅니다. 이 저장소는 서비스의 소스 코드입니다. <b>기여할 개발자</b>는 <a href="#로컬에서-시작하기">로컬에서 시작하기</a>를 따라 직접 실행해 봅니다.
</p>

<p align="center">
  <b>한국어</b> · <a href="README.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/JNU-SWCU/oss-hub/releases"><img src="https://img.shields.io/github/v/release/JNU-SWCU/oss-hub?color=003399&label=release" alt="최신 릴리스"></a>
  <a href="https://github.com/JNU-SWCU/oss-hub/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/JNU-SWCU/oss-hub/ci.yml?branch=main&label=CI" alt="CI 상태"></a>
  <a href="https://jnu-oss-hub.com"><img src="https://img.shields.io/badge/service-jnu--oss--hub.com-2aab63" alt="서비스 주소"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT 라이선스"></a>
  <br>
  <img src="https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white" alt="Next.js 15">
  <img src="https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white" alt="NestJS 11">
  <img src="https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 17">
  <img src="https://img.shields.io/badge/Node.js-24%2B-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 24 이상">
  <img src="https://img.shields.io/badge/pnpm-11-F69220?logo=pnpm&logoColor=white" alt="pnpm 11">
</p>

<p align="center">
  <a href="https://jnu-oss-hub.com"><b>서비스 바로가기</b></a> •
  <a href="https://jnu-swcu.github.io/oss-hub/"><b>사용 가이드</b></a> •
  <a href="#화면-예시">화면 예시</a> •
  <a href="#주요-기능">주요 기능</a> •
  <a href="#참여-흐름">참여 흐름</a> •
  <a href="#로컬에서-시작하기">로컬에서 시작하기</a> •
  <a href="#기여하기">기여하기</a>
</p>

---

## 화면 예시

> [!NOTE]
> 예시 데이터로 촬영한 화면입니다. 프로그램과 사람은 모두 예시입니다. 촬영 시점의 화면이라 현재 서비스와 조금 다를 수 있습니다.

<p align="center">
  <img src="docs/assets/readme/dashboard.webp" alt="교직원 운영 대시보드. 모집중·진행중·종료 프로그램 수와 프로그램별 신청, 활동, 제출 현황이 보입니다." width="100%">
  <br>
  교직원 화면입니다. 프로그램마다 승인 대기, 저장소 활동, 미제출과 검토 대기 건수를 한 줄로 보여 줍니다.
</p>

<table>
  <tr>
    <td width="50%" valign="top"><b>프로그램 둘러보기</b><br>로그인하지 않아도 모집 상태별로 프로그램을 찾고 일정을 볼 수 있습니다.<br><br><img src="docs/assets/readme/programs.webp" alt="프로그램 목록. 전체, 모집중, 진행중, 예정, 종료 필터와 합성 프로그램 카드가 보입니다." width="100%"></td>
    <td width="50%" valign="top"><b>팀으로 신청하기</b><br>팀장이 이름이나 GitHub 아이디로 팀원을 찾아 초대합니다. 팀장이 신청서를 내면 팀도 함께 등록됩니다.<br><br><img src="docs/assets/readme/apply.webp" alt="프로그램 신청서. 팀 이름 입력칸, 팀 구성원과 초대 버튼, 개인정보 수집·이용 동의 항목이 보입니다." width="100%"></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>신청 판정</b><br>교직원이 팀별로 승인하거나 반려합니다. 반려할 때는 사유를 적어야 합니다.<br><br><img src="docs/assets/readme/team-review.webp" alt="교직원의 팀 관리 화면. 팀별 신청 상태가 검토 대기, 승인, 반려로 표시되어 있습니다." width="100%"></td>
    <td width="50%" valign="top"><b>서류 제출</b><br>제출 항목마다 마감과 검토 결과를 따로 보여 줍니다. 보완 요청을 받으면 정해진 기한까지 다시 냅니다.<br><br><img src="docs/assets/readme/submissions.webp" alt="학생의 제출 현황 화면. 서류별 마감, D-9 같은 남은 날짜, 승인과 보완 요청 상태가 보입니다." width="100%"></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>팀 활동</b><br>1시간마다 GitHub 활동을 모아 팀원별 주간 추이로 보여 줍니다.<br><br><img src="docs/assets/readme/team-activity.webp" alt="우리 팀 활동 화면. Commit 탭에 팀원별 주간 활동 꺾은선 그래프와 마지막 수집 시각이 보입니다." width="100%"></td>
    <td width="50%" valign="top"><b>활동 랭킹</b><br>학생의 GitHub 계정 활동을 Commit, PR, Issue, Repo, Star 합계로 줄 세웁니다. 표는 로그인 없이 볼 수 있습니다.<br><br><img src="docs/assets/readme/ranking.webp" alt="활동 랭킹 표. 순위, 참여자, Commit, PR, Issue, Repo, Star, 합계 열이 보입니다." width="100%"></td>
  </tr>
</table>

## 주요 기능

- 🧭 **로그인 없이 둘러보기.** 프로그램 목록과 상세, 랭킹, 공개 프로젝트를 계정 없이 볼 수 있습니다.
- 👥 **팀원 초대와 팀 신청.** 팀장이 팀원을 초대하고 신청서를 내면 팀도 함께 등록됩니다.
- ✅ **목록에서 바로 판정.** 교직원이 팀 목록에서 승인·반려합니다. 반려할 때는 사유를 남깁니다.
- 🐙 **승인된 팀의 저장소 발급.** 저장소 발급을 켠 프로그램은 승인된 팀에 비공개 저장소를 만들고 팀원을 초대합니다.
- 📄 **서류별 마감과 상태.** 제출 항목마다 마감과 검토 결과를 따로 보여 줍니다. 보완 요청을 받으면 기한 안에 다시 냅니다.
- 📦 **서류 일괄 내려받기.** 제출 파일을 `제출현황.csv`와 함께 ZIP으로 받습니다.
- 📊 **1시간마다 활동 수집.** GitHub 활동을 모아 팀원별 주간 그래프와 공개 랭킹으로 보여 줍니다.
- 📣 **게시판과 알림.** 프로그램별 공지·질문 게시판이 있습니다. 판정 결과는 앱 알림으로, 마감 안내는 메일로 받습니다.

## 참여 흐름

```mermaid
flowchart LR
  Explore[탐색] --> Apply[팀 구성·신청]
  Apply --> Decision{신청 판정}
  Decision -->|승인| Work[활동·서류 제출]
  Decision -->|반려| Rejected[반려]
  Rejected -->|신청 기간 안에 팀장이 수정| Apply
  Work --> Review{서류 검토}
  Review -->|보완 요청| Work
  Review -->|승인·반려| Done[검토 완료]
```

1. **탐색.** 신청 기간, 운영 일정, 제출 항목을 로그인 없이 봅니다.
2. **팀 구성·신청.** GitHub로 로그인해 팀 이름을 정하고 이름이나 GitHub 아이디로 팀원을 초대합니다. 신청서는 팀장만 낼 수 있습니다.
3. **신청 판정.** 교직원이 팀별로 승인하거나 반려하면 결과가 앱 알림으로 갑니다. 저장소 발급을 켠 프로그램은 승인된 팀에 비공개 저장소를 만들고 팀원을 초대합니다. 반려된 신청은 신청 기간 안에 팀장이 고쳐서 다시 낼 수 있습니다.
4. **활동·서류 제출.** 팀은 저장소에서 활동합니다. 서류는 승인된 신청에서만 낼 수 있습니다.
5. **서류 검토.** 교직원이 서류마다 승인·보완 요청·반려를 정합니다. 승인과 반려는 최종입니다. 보완 요청을 받으면 정해진 기한까지 다시 냅니다. 마감 뒤에 다시 낸 서류는 검토가 끝날 때까지 고칠 수 없습니다.

신청 승인과 서류 승인은 별개입니다. 계획서와 결과물은 서로 다른 제출 항목입니다. 마감일이 같아도 마감과 제출 상태를 따로 봅니다.

<details>
<summary><b>판정과 제출의 세부 규칙</b></summary>

- **저장소 초대.** GitHub 초대는 팀원이 각자 수락합니다.
- **직접 만든 저장소 연결.** 팀장이나 교직원이 등록합니다. 운영 조직 밖의 저장소라면 공개 저장소여야 합니다.
- **공개 전환.** 프로그램이 끝나고 필수 서류가 승인된 뒤, 신청서에서 공개 예정으로 표시한 팀의 저장소를 교직원이 공개로 바꿉니다.
- **파일.** PDF, HWP, ZIP을 5 MB까지 받습니다.
- **유예 기한.** 교직원이 유예 기한을 정하면 원래 마감 뒤에도 그 시각까지 받습니다. 이렇게 낸 서류는 지각 제출로 표시합니다.
- **마감 안내 메일.** 프로그램에서 켜 두면 매일 오전 9시에 메일이 갑니다. 받는 사람은 24시간 안에 마감인 필수 서류를 아직 내지 않은 승인 팀의 팀원입니다. 팀원도 설정에서 메일 수신을 켜고 메일 주소를 등록해야 합니다.
- **랭킹과 수집 범위.** 수집 항목과 공개 범위는 [GitHub 활동 수집·공개 범위](https://jnu-oss-hub.com/policies/github-activity)에서 설명합니다.

</details>

### 역할

| 역할 | 시작 | 하는 일 | 가이드 |
| --- | --- | --- | --- |
| 학생 · `STUDENT` | 가입 즉시 | 프로그램 신청, 팀 참여, 서류 제출과 재제출, 본인 저장소와 활동 확인 | [학생 가이드](https://jnu-swcu.github.io/oss-hub/student/) |
| 교직원 · `STAFF` | 승인 후 | 프로그램 생성(공지 글 주소로 내용 채우기 포함), 신청 판정, 서류 검토와 보완 요청, 인사이트 통계 | [교직원 가이드](https://jnu-swcu.github.io/oss-hub/staff/) |
| 관리자 · `ADMIN` | 권한 부여 후 | 교직원 업무에 더해 사용자와 권한 관리, 감사 로그, 시스템 상태 확인과 수동 수집 | [관리자 가이드](https://jnu-swcu.github.io/oss-hub/admin/) |

회원 유형과 관리자 권한은 따로 관리하므로 한 계정이 교직원이면서 관리자일 수 있습니다. 교직원도 관리자도 자기 팀의 신청을 판정하거나 서류를 검토할 수 없습니다.

### 도움 받기

- 자주 묻는 질문은 [FAQ](https://jnu-swcu.github.io/oss-hub/faq/)에 있습니다.
- 프로그램 운영 문의는 담당 교직원이나 관리자에게 합니다.
- 오류 제보와 기능 제안은 [GitHub Issues](https://github.com/JNU-SWCU/oss-hub/issues)에 올립니다.
- 보안 취약점은 공개 이슈 대신 [보안 정책](SECURITY.md)을 따라 알립니다.

## 로컬에서 시작하기

준비물은 Node.js 24 이상(CI는 24를 씁니다), Docker Compose, bash, OpenSSL입니다. Node.js 25부터는 corepack이 함께 오지 않습니다. `corepack` 명령이 없으면 먼저 `npm install -g corepack`을 실행합니다.

```bash
git clone https://github.com/JNU-SWCU/oss-hub.git
cd oss-hub
corepack enable
pnpm install

cp .envrc.example .envrc
echo "export SESSION_SECRET=$(openssl rand -hex 32)" >> .envrc
source .envrc

pnpm dev
```

준비가 끝나면 <http://localhost:3000>에서 화면이 열립니다. direnv를 쓴다면 `source .envrc` 대신 `direnv allow`를 실행해도 됩니다.

처음에는 프로그램 목록이 비어 있습니다. 다른 터미널에서 합성 시연 데이터(프로그램 4개, 학생 14명, 교직원 1명)를 넣으면 목록을 채울 수 있습니다.

```bash
source .envrc
SEED_PROFILE=demo pnpm db:seed
```

> [!NOTE]
> 개발용 로그인은 없습니다. 화면은 로그인 없이 볼 수 있습니다. 로그인까지 해 보려면 직접 만든 GitHub OAuth App이 필요합니다.

<details>
<summary><b>GitHub 로그인과 역할 계정</b></summary>

1. <https://github.com/settings/developers>에서 OAuth App을 만듭니다. Homepage URL은 `http://localhost:3000`입니다. 콜백 주소는 다음과 같습니다.

   ```text
   http://localhost:3000/api/v1/auth/github/callback
   ```

2. `.envrc`의 `GITHUB_OAUTH_CLIENT_ID`와 `GITHUB_OAUTH_CLIENT_SECRET`을 발급받은 값으로 바꿉니다.
3. `/signup`을 마쳐 계정을 만듭니다.
4. `source .envrc`를 다시 실행하고 `pnpm dev`를 재시작합니다.

`/signup`을 마친 활성 계정을 첫 관리자로 지정하려면 `pnpm --filter backend exec ts-node src/cli.ts bootstrap-admin <github-id> <operator-receipt>`를 실행합니다. GitHub 숫자 ID와 운영자 승인 증빙이 필요하며, 기존 관리자와 관리자 이력이 모두 없어야 합니다. 백엔드 이미지에서는 `node dist/src/cli.js bootstrap-admin <github-id> <operator-receipt>`를 실행합니다.

GitHub App 관련 값은 비워 두어도 서버가 뜹니다. 저장소 발급과 활동 수집을 시험할 때만 채웁니다. `.envrc`와 `secrets/`는 Git이 무시합니다. 커밋하면 안 됩니다. `.env.example`은 운영 Compose용 목록이므로 로컬 개발에는 쓰지 않습니다.

시연 데이터를 지울 때는 다음 명령을 실행합니다.

```bash
source .envrc
pnpm --filter backend exec prisma db seed -- --profile demo --teardown
```

</details>

<details>
<summary><b><code>pnpm dev</code>가 하는 일과 종료 방법</b></summary>

`pnpm dev`는 필수 환경 변수 5개(`DATABASE_URL`, `SESSION_SECRET`, `FRONTEND_URL`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`)와 포트 3000·4000을 확인합니다. 이어서 Docker로 PostgreSQL과 S3 호환 모의 파일 저장소를 띄우고, 마이그레이션을 적용한 뒤 프런트엔드와 백엔드를 시작합니다. 시드는 자동으로 넣지 않습니다.

앱은 Docker가 아니라 호스트에서 hot reload로 돕니다. 프런트엔드와 백엔드 중 하나가 끝나면 나머지도 함께 멈춥니다. Prisma Client는 `pnpm install`이 생성합니다. `.envrc.example`의 `MAIL_MODE=dry-run`은 메일을 보내지 않고 로그만 남깁니다. [compose.dev.yml](compose.dev.yml)은 로컬 인프라, [compose.yml](compose.yml)은 운영 런타임입니다.

| 명령 | 결과 |
| --- | --- |
| `Ctrl+C` | 프런트엔드와 백엔드를 멈춥니다. 컨테이너는 계속 돕니다. |
| `docker compose -f compose.dev.yml stop` | 컨테이너를 멈춥니다. 데이터는 남습니다. |
| `docker compose -f compose.dev.yml down` | 컨테이너를 지웁니다. 볼륨의 데이터는 남습니다. |
| `docker compose -f compose.dev.yml down -v` | 컨테이너와 볼륨을 함께 지웁니다. 데이터도 사라집니다. |

</details>

## 기술 구성

| 영역 | 사용 기술 |
| --- | --- |
| 프런트엔드 | Next.js App Router, React, TypeScript, Tailwind CSS, Radix UI |
| 백엔드 | NestJS, TypeScript, Prisma |
| 데이터와 파일 | PostgreSQL, 비공개 Cloudflare R2 |
| 인증과 연동 | GitHub OAuth, GitHub App(저장소 생성과 활동 수집), Gmail(메일 발송) |
| 검증 | Vitest, Jest, Playwright와 Chrome, GitHub Actions |
| 배포 | 프런트엔드 Vercel, 백엔드 Docker Compose·nginx·Jenkins |

운영 환경의 주요 요청 흐름입니다.

```mermaid
flowchart LR
  Browser[브라우저] --> Frontend[Next.js · Vercel]
  Frontend -->|인증된 API 요청| Nginx[nginx]
  Nginx --> Backend[NestJS]
  Backend --> Database[(PostgreSQL)]
  Backend --> Storage[(Cloudflare R2)]
  Backend -->|저장소 생성·활동 수집| GitHub[GitHub]
```

브라우저는 프런트엔드와 같은 도메인의 `/api/v1`으로 API를 부릅니다. 데이터베이스와 파일 저장소에는 백엔드만 접근합니다. 운영 구성은 [compose.yml](compose.yml)에, 백엔드 모듈 구성은 [app.module.ts](apps/backend/src/app.module.ts)에 있습니다.

<details>
<summary><b>저장소 구조</b></summary>

```text
apps/
├── frontend/            # Next.js 화면·기능·브라우저 테스트
└── backend/             # NestJS API·업무 규칙·예약 작업
    └── prisma/          # 데이터 모델·마이그레이션·시드
docs/
├── assets/              # README 이미지
└── design-tokens/       # 디자인 토큰
skills/                  # 저장소 전용 에이전트 작업 절차
guide/                   # 사용자 가이드 사이트(GitHub Pages)
deploy/                  # 배포 도구·nginx 설정·검증
.github/workflows/       # CI와 프런트엔드 배포
Jenkinsfile              # 백엔드 배포
dev.sh                   # 로컬 개발 실행
compose.dev.yml          # 로컬 개발 인프라
compose.yml              # 운영 런타임
```

</details>

<details>
<summary><b>배포</b></summary>

- **프런트엔드.** `main`의 태그로 `vX.Y.Z` Release를 게시하면 프런트엔드가 바뀐 경우에만 GitHub Actions가 Vercel에 배포합니다.
- **백엔드.** GitHub의 `release` 웹훅과 `main`의 `push` 웹훅이 Jenkins를 실행하고, 태그 push는 무시합니다. 주기 실행은 없습니다. 웹훅을 놓치면 GitHub에서 Redeliver하거나 Jenkins의 Build with Parameters에서 `VERIFY_ONLY`를 해제해 실행합니다. 매개변수 없는 실행과 `VERIFY_ONLY` 실행은 검증만 하고 배포하지 않습니다. `main` push는 백엔드 이미지를 미리 빌드하고, release는 그 이미지를 승격합니다. 모든 판정은 매번 GitHub의 최신 Release를 직접 조회해 태그 SHA와 `main` 포함 여부를 확인합니다. 같은 태그가 실패하면 10분 동안 웹훅 재전달을 보류하고, 최신보다 오래된 release 이벤트는 배포 없이 끝냅니다. 이미지와 백업 정리는 새 백엔드가 응답한 뒤 별도 job `oss-hub-cleanup`이 합니다. 일반 배포에서는 백업과 마이그레이션 후 기존 백엔드를 유지한 채 새 백엔드를 시작하고 상태와 마운트된 키를 확인합니다. nginx는 새 컨테이너 이름으로 요청을 전달합니다. 새 컨테이너를 통한 상태 응답과 기존 nginx 워커 종료를 확인한 뒤 기존 백엔드를 중지하고 스모크 테스트를 실행합니다. 전환 후 실패하면 같은 절차를 역순으로 수행합니다. 두 백엔드가 동시에 동작하는 동안 마이그레이션은 두 버전과 호환되어야 합니다. 고정 nginx 마운트로 처음 전환할 때는 포트를 잠시 다시 바인딩하고, 검증에 실패하면 이전 마운트를 복구합니다. 최초 메일 전환은 별도의 일시 중지 및 복구 절차를 따릅니다.

**운영자 최초 설정:** 공개 :80/:443은 compose `nginx`가 받고, 인증서 갱신은 compose `certbot`이 webroot로 합니다. 원본 서버의 `/var/lib/oss-hub/edge/`(root 전용)에 `letsencrypt/`(인증서·renewal 설정), `oss-hub-origin.htpasswd`(root:root 0644), `bin/edge-reload`(`deploy/edge/reload.sh` 사본)를 두고, 외부 health 확인용 basic auth는 `/var/lib/oss-hub/edge/origin-health.curl`(root 0600, curl `user =` 한 줄)에 둡니다. nginx 설정의 고정 경로는 `/var/lib/oss-hub/runtime/nginx`입니다. `deploy/jenkins-bridge/`의 소켓 프록시와 방화벽 유닛을 설치해 웹훅이 `172.17.0.1:18080`을 거쳐 loopback Jenkins로 가게 합니다. edge 네트워크는 `172.30.254.0/29`(nginx `172.30.254.2`)로 고정합니다. host nginx에서 compose edge로 옮기는 일회성 전환은 승인 파일 `/var/lib/oss-hub/runtime/edge-handoff.approved`가 있을 때 `deploy/edge/edge-handoff.sh`가 하고, 실패하면 이전 상태로 되돌립니다. 수동 원복은 SSH로 `deploy/edge/edge-rollback.sh`를 직접 실행하지 않고, Jenkins job `oss-hub-edge-rollback`(Pipeline from SCM, main, `Jenkinsfile.edge-rollback`, 트리거 없음)을 `PROTECT_RECORD`에 `edge-handoff-<run>.json`을 넣어 실행합니다. 이 job은 배포와 같은 `oss-hub-host` 잠금과 자격 증명으로 돌며, 실행 중인 배포가 끝날 때까지 기다리고 `/var/lib/oss-hub/runtime/deploy-hold`를 남깁니다. 이 파일이 있으면 release와 수동 배포는 배포 없이 끝나므로, 원인을 고친 뒤 운영자가 지웁니다. 사용자 통합 migration의 `required` 경로는 host nginx와 systemd에 묶여 있어 compose edge에서는 `USER_CONSOLIDATION_REQUIRES_HOST_EDGE`로 멈춥니다. `required` 상태로 되돌리는 복구는 이전 topology나 별도 검증 절차가 필요합니다. Jenkins에 `oss-hub-release-webhook-token` 이름의 Secret text 자격 증명을 만들고, Lockable Resources 플러그인을 설치하고, 배포 작업을 매개변수 없이 한 번 실행해 트리거와 `VERIFY_ONLY` 매개변수를 등록합니다. 이 실행은 검증만 합니다. 정리 job `oss-hub-cleanup`은 Pipeline from SCM(main, `Jenkinsfile.cleanup`, 트리거 없음)으로 만들고 한 번 실행해 `CLEANUP_NOOP`을 확인합니다. 인증서 경보 job `oss-hub-edge-watch`는 Pipeline from SCM(main, `Jenkinsfile.edge-watch`)으로 만들고 한 번 실행해 `EDGE_WATCH_OK`를 확인합니다. 하루 한 번 실행되며, 인증서 만료 21일 전, certbot 갱신 실패, nginx 주기 reload 36시간 지연을 관리자 메일로 알립니다. 같은 토큰을 넣은 `https://origin.jnu-oss-hub.com/hooks/jenkins?token=…` 주소로 GitHub 웹훅을 등록하고, JSON 형식과 `release`, `push` 이벤트를 선택합니다. Jenkins 계정에는 `/var/lib/oss-hub/runtime/nginx` 쓰기 권한이 필요합니다.

`SIGKILL` 또는 호스트 장애 후에는 배포가 자동으로 재개되지 않습니다. 운영자는 `SPLIT_STATE`에 표시된 컨테이너를 확인하고 정리해야 합니다.

</details>

## 기여하기

이슈에서 범위와 완료 조건을 정합니다. [로컬에서 시작하기](#로컬에서-시작하기)로 환경을 준비한 뒤 실제로 돌린 검증을 PR에 적습니다. PR을 열기 전에 `bash .github/check-public-safe.sh`를 통과해야 합니다.

자세한 내용은 [기여 안내](CONTRIBUTING.md), [행동 강령](CODE_OF_CONDUCT.md), [보안 정책](SECURITY.md)을 봅니다. 이 문서들의 기준본은 한국어입니다.

<details>
<summary><b>개발과 검증 명령</b></summary>

저장소 루트에서 실행합니다. 변경한 경로에 필요한 검증은 [CI workflow](.github/workflows/ci.yml)를 기준으로 고릅니다.

| 목적 | 명령 |
| --- | --- |
| 코드·구조 검사 | `pnpm lint` |
| 타입 검사 | `pnpm typecheck` |
| 프런트엔드 테스트와 백엔드 단위 테스트 | `pnpm test` |
| 전체 앱 빌드 | `pnpm build` |
| 포맷 검사 | `pnpm format:check` |
| 백엔드 DB 통합 테스트 | `pnpm --filter backend test:integration` |
| 브라우저 테스트 | `pnpm --filter frontend e2e` |
| 개발 마이그레이션 생성 | `pnpm db:migrate:dev` |

`pnpm test`에는 백엔드 DB 통합 테스트와 브라우저 테스트가 들어 있지 않습니다. DB 통합 테스트는 전용 격리 실행기를 씁니다. 브라우저 테스트는 설치된 Chrome과 별도 테스트 환경을 씁니다. 브라우저 준비 명령은 `pnpm --filter frontend e2e:install`입니다. 실행 조건은 [Playwright 설정](apps/frontend/playwright.config.ts)에 있습니다.

`pnpm build`에는 허용 목록에 있는 HTTPS `BACKEND_ORIGIN`이 필요합니다. `.envrc`를 불러온 셸에서는 CI와 같은 값을 넘깁니다.

```bash
BACKEND_ORIGIN=https://backend.example.test pnpm build
```

`git config core.hooksPath .githooks`를 실행하면 저장소의 Git 훅이 켜집니다. 커밋 메시지 형식과 스테이지한 앱 파일의 주석 금지를 검사합니다. 푸시 전에는 `pnpm format:check`를 돌린 뒤, 푸시하는 범위에 `node verify/index.mjs scoped --pre-push`를 실행합니다. 시크릿 검사(gitleaks, `.github/check-public-safe.sh`)는 항상 돌고, 백엔드 변경에는 OpenAPI 계약 검사(oasdiff 1.38.0)가 붙습니다. 어떤 게이트에도 예외 목록은 없습니다. `verify/`, `.githooks/`, 루트 `package.json`, `pnpm-lock.yaml`, `compose*.yml`, `.github/workflows/` 변경은 양쪽을 모두 검사하고, 문서만 바꾼 푸시는 시크릿 검사만 합니다. CI의 `verify` 잡도 같은 명령을 실행합니다. 직접 실행할 때는 `pnpm verify:frontend`, `pnpm verify:backend`, `pnpm verify:full`을 씁니다. `verify:full`은 운영 Core Web Vitals 목표도 측정합니다. 의도한 API 호환성 깨짐에는 `API-Break-Approved: #<이슈>` 커밋 트레일러가 필요하고, CI에서는 `verify/openapi.baseline.json` 변경에 CODEOWNERS 승인이 추가로 필요합니다.

</details>

### 문서 길잡이

CI와 pre-push는 같은 프런트엔드 범위에서 분기점에 없던 위반만 차단합니다. `node verify/route-manifest.mjs origin/main`으로 한 커밋의 전체 결과를 볼 수 있습니다. 검사기는 테스트를 제외한 프런트엔드·백엔드 소스의 문자열, 템플릿, 경로 함수, 리다이렉트에서 App Router 페이지 주소를 찾습니다. 사용되지 않는 코드에 주소가 있어도 참조로 인정합니다. 탐색 가능성을 증명하는 검사가 아닙니다. 화면 중복은 공통 위젯이 아닌 주 페이지 컴포넌트를 비교합니다.

| 알고 싶은 내용 | 문서 |
| --- | --- |
| 기여 순서와 시작점 | [CONTRIBUTING.md](CONTRIBUTING.md) |
| 변경 경로별 테스트와 배포 | [CI workflow](.github/workflows/ci.yml) |
| 데이터베이스와 시드 | [Prisma 안내](apps/backend/prisma/README.md) |
| 프런트엔드 기능 구조 | [features 안내](apps/frontend/src/features/README.md) |
| PR과 이슈 양식 | [PR 템플릿](.github/pull_request_template.md), [이슈 양식](.github/ISSUE_TEMPLATE/) |

## 라이선스

[MIT](LICENSE)
