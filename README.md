<h1 align="center">
  <a href="https://jnu-oss-hub.com">
    <img src="docs/assets/readme-hero.svg" alt="OSS Hub. Chonnam National University · Open Source Hub" width="100%">
  </a>
</h1>

<h3 align="center">Run open-source programs, from team applications to document review and GitHub contribution tracking.</h3>

<p align="center">Built for Chonnam National University’s SW-Centered University Project Group, OSS Hub brings competitions, hackathons, and study groups into one workflow. Students sign in with GitHub, find a program, apply as a team, and submit documents such as plans and final deliverables. University staff approve or reject applications and review each document. Approved teams get a GitHub repository from the service or link one of their own. The service collects their commits, pull requests, and issues every hour.</p>

<p align="center">
  <b>Students and staff</b> use the service at <a href="https://jnu-oss-hub.com">jnu-oss-hub.com</a>. Read the user guide in <a href="https://jnu-swcu.github.io/oss-hub/en/">English</a> or <a href="https://jnu-swcu.github.io/oss-hub/">한국어</a>. This repository is the service's source code. <b>Developers</b> can run it locally by following <a href="#getting-started-locally">Getting started locally</a>.
</p>

<p align="center">
  <b>English</b> · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://github.com/JNU-SWCU/oss-hub/releases"><img src="https://img.shields.io/github/v/release/JNU-SWCU/oss-hub?color=003399&label=release" alt="Latest release"></a>
  <a href="https://github.com/JNU-SWCU/oss-hub/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/JNU-SWCU/oss-hub/ci.yml?branch=main&label=CI" alt="CI status"></a>
  <a href="https://jnu-oss-hub.com"><img src="https://img.shields.io/badge/service-jnu--oss--hub.com-2aab63" alt="Service URL"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT license"></a>
  <br>
  <img src="https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white" alt="Next.js 15">
  <img src="https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white" alt="NestJS 11">
  <img src="https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 17">
  <img src="https://img.shields.io/badge/Node.js-24%2B-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 24 or later">
  <img src="https://img.shields.io/badge/pnpm-11-F69220?logo=pnpm&logoColor=white" alt="pnpm 11">
</p>

<p align="center">
  <a href="https://jnu-oss-hub.com"><b>Visit OSS Hub</b></a> •
  <a href="https://jnu-swcu.github.io/oss-hub/en/"><b>User guide</b></a> •
  <a href="#screenshots">Screenshots</a> •
  <a href="#features">Features</a> •
  <a href="#how-a-program-runs">How a program runs</a> •
  <a href="#getting-started-locally">Getting started</a> •
  <a href="#contributing">Contributing</a>
</p>

---

## Screenshots

> [!NOTE]
> The service and these screenshots are in Korean. The people, GitHub IDs, and programs shown are made-up examples. The screens may differ slightly from the live service.

<p align="center">
  <img src="docs/assets/readme/dashboard.webp" alt="Staff dashboard with counts of programs that are recruiting, running, and finished, and a row per program for applications, activity, and submissions." width="100%">
  <br>
  The staff dashboard shows one row per program: pending approvals, repository activity, missing documents, and documents awaiting review.
</p>

<table>
  <tr>
    <td width="50%" valign="top"><b>Browse programs</b><br>Anyone can filter programs by recruiting status and read the schedule without signing in.<br><br><img src="docs/assets/readme/programs.webp" alt="Program list with filters for all, recruiting, running, upcoming, and finished, above cards for synthetic programs." width="100%"></td>
    <td width="50%" valign="top"><b>Apply as a team</b><br>The team leader finds members by name or GitHub ID and invites them. Submitting the application also registers the team.<br><br><img src="docs/assets/readme/apply.webp" alt="Application form with a team name field, team members and an invite button, and a personal data consent item." width="100%"></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>Decide on applications</b><br>Staff approve or reject each team. A rejection needs a written reason.<br><br><img src="docs/assets/readme/team-review.webp" alt="Staff team management screen showing each team's application as pending, approved, or rejected." width="100%"></td>
    <td width="50%" valign="top"><b>Submit documents</b><br>Each required document shows its own deadline and review result. D-9 means nine days left. After a revision request, the team resubmits by the date staff set.<br><br><img src="docs/assets/readme/submissions.webp" alt="Student submission screen listing each document with its deadline, days left such as D-9, and an approved or revision requested status." width="100%"></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>Team activity</b><br>GitHub activity collected every hour appears as a weekly trend for each team member.<br><br><img src="docs/assets/readme/team-activity.webp" alt="Team activity screen with the Commit tab open, a weekly line chart per member, and the last collection time." width="100%"></td>
    <td width="50%" valign="top"><b>Activity ranking</b><br>Students rank by the sum of Commit, PR, Issue, Repo, and Star counts from their GitHub accounts. The table is public.<br><br><img src="docs/assets/readme/ranking.webp" alt="Ranking table with rank, participant, Commit, PR, Issue, Repo, Star, and total columns." width="100%"></td>
  </tr>
</table>

## Features

- 🧭 **Browse without an account.** The program list, program details, ranking, and public projects need no sign-in.
- 👥 **Apply as a team.** The team leader invites members and submits the application, which also registers the team.
- ✅ **Decide from one list.** Staff approve or reject each team from the team list, and a rejection needs a reason.
- 🐙 **Repositories on approval.** If a program issues repositories, each approved team gets a private repository and its members get invitations.
- 📄 **Documents tracked one by one.** Each required document has its own deadline and review status, and after a revision request the team can resubmit by a set date.
- 📦 **Bulk download.** Staff download submitted files as a ZIP with a `제출현황.csv` manifest.
- 📊 **Hourly activity and a public ranking.** The service collects GitHub activity every hour and shows a weekly chart per team member and a public ranking.
- 📣 **Boards and notifications.** Each program has a board for notices and questions. Decisions arrive as in-app notifications and deadline reminders as email.

## How a program runs

```mermaid
flowchart LR
  Explore[Browse] --> Apply[Form a team and apply]
  Apply --> Decision{Application decision}
  Decision -->|Approved| Work[Work and submit documents]
  Decision -->|Rejected| Rejected[Rejected]
  Rejected -->|Leader revises within the application period| Apply
  Work --> Review{Document review}
  Review -->|Revision requested| Work
  Review -->|Approved or rejected| Done[Review finished]
```

1. **Browse.** Application dates, the schedule, and required documents are visible without signing in.
2. **Form a team and apply.** Sign in with GitHub, name the team, and invite members by name or GitHub ID. Only the team leader can submit the application.
3. **Application decision.** Staff approve or reject each team, and the result arrives as an in-app notification. If the program issues repositories, each approved team gets a private repository and its members get invitations. A rejected application can be revised and resubmitted by the team leader while the application period is open.
4. **Work and submit documents.** Teams work in their repository. Only approved applications can submit documents.
5. **Document review.** Staff approve, reject, or request a revision for each document. Approval and rejection are final. After a revision request, the team resubmits by the date staff set. Once a team resubmits after the deadline, it cannot change the document until the review is done.

Approving an application does not approve its documents. A plan and a final report are separate items, so each keeps its own deadline and status even when the dates match.

<details>
<summary><b>Detailed rules for decisions and submissions</b></summary>

- **Repository invitations.** Each member accepts their own GitHub invitation.
- **Linking your own repository.** The team leader or staff can register it. A repository outside the organization must be public.
- **Making a repository public.** If the team said on the application that it plans to make it public, staff can make it public after the program ends and required documents are approved.
- **Files.** The service accepts PDF, HWP, and ZIP files up to 5 MB.
- **Grace deadlines.** When staff set a grace deadline, the service accepts submissions until then and marks them late.
- **Deadline email.** If the program turns this on, members of approved teams that have not submitted a required document due within 24 hours get an email at 9:00 a.m. each day. Each member must also turn on email and set a mail address in their settings.
- **Ranking and collection scope.** The [GitHub activity policy](https://jnu-oss-hub.com/policies/github-activity) (in Korean) explains what is collected and shown.

</details>

### Roles

| Role | Starts | Can do | Guide (English) |
| --- | --- | --- | --- |
| **Student** (학생) · `STUDENT` | On sign-up | Apply to programs, join teams, submit and resubmit documents, see their own repositories and activity | [Student guide](https://jnu-swcu.github.io/oss-hub/en/student/) |
| **Staff** (교직원) · `STAFF`, meaning faculty and administrative staff | After approval | Create programs, including filling one in from a notice URL, decide on applications, review documents and request revisions, see student activity statistics | [Staff guide](https://jnu-swcu.github.io/oss-hub/en/staff/) |
| **Administrator** (관리자) · `ADMIN` | When granted | Everything staff can do, plus users and permissions, audit logs, system status, and manual collection | [Administrator guide](https://jnu-swcu.github.io/oss-hub/en/admin/) |

Member type and administrator permission are separate, so one account can be both staff and an administrator. Neither staff nor administrators can decide on their own team's application or review its documents.

### Getting help

- The [FAQ](https://jnu-swcu.github.io/oss-hub/en/faq/) answers common questions.
- Ask the staff member in charge or an administrator about a specific program.
- Report bugs and suggest changes in [GitHub Issues](https://github.com/JNU-SWCU/oss-hub/issues).
- Report security problems through the [security policy](SECURITY.md), not a public issue.

## Adapting OSS Hub for your organization

OSS Hub is open source under the MIT license. The public instance serves Chonnam National University; running a separate instance requires your own infrastructure and integration credentials.

- Follow the local setup below to evaluate the application before deploying it.
- Configure your own GitHub OAuth App, repository integrations, storage, and mail delivery. Do not reuse the university instance’s accounts or secrets.
- Review university-specific branding, sign-up fields, roles, privacy notices, and program policies for your institution before inviting users.
- The product UI and example screenshots are currently Korean. English documentation explains the Korean controls; it does not add an English UI or certify readiness for every jurisdiction.

## Getting started locally

You need Node.js 24 or later (CI uses 24), Docker Compose, bash, and OpenSSL. Node.js 25 and later no longer ship corepack, so if the `corepack` command is missing, run `npm install -g corepack` first.

```bash
git clone https://github.com/JNU-SWCU/oss-hub.git
cd oss-hub
corepack enable
pnpm install

cp .envrc.example .envrc
echo "export SESSION_SECRET=$(openssl rand -hex 32)" >> .envrc
echo "export TEAM_JOIN_CODE_SECRET=$(openssl rand -hex 32)" >> .envrc
source .envrc

pnpm dev
```

Once it starts, the app is at <http://localhost:3000>. If you use direnv, you can run `direnv allow` in place of `source .envrc`.

The program list starts empty. To fill it, load the synthetic demo data (4 programs, 14 students, 1 staff member) from another terminal.

```bash
source .envrc
SEED_PROFILE=demo pnpm db:seed
```

> [!NOTE]
> There is no development login. You can browse public pages without one, but signing in requires a GitHub OAuth App of your own.

<details>
<summary><b>GitHub sign-in and role accounts</b></summary>

1. Create an OAuth App at <https://github.com/settings/developers>. Set the Homepage URL to `http://localhost:3000` and the callback URL to this address.

   ```text
   http://localhost:3000/api/v1/auth/github/callback
   ```

2. Replace `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET` in `.envrc` with the values GitHub gave you.
3. Complete `/signup` to create an account.
4. Run `source .envrc` again and restart `pnpm dev`.

To bootstrap the first administrator after that account completes `/signup`, run `pnpm --filter backend exec ts-node src/cli.ts bootstrap-admin <github-id> <operator-receipt>`. This requires a numeric GitHub ID, an operator authorization receipt, and no existing administrator or administrator history. In the backend image, use `node dist/src/cli.js bootstrap-admin <github-id> <operator-receipt>`.

The server starts with the GitHub App values blank. Fill them in only to try repository creation and activity collection. Git ignores `.envrc` and `secrets/`, and neither should ever be committed. `.env.example` lists production Compose values and is not for local development.

To remove the demo data, run this command.

```bash
source .envrc
pnpm --filter backend exec prisma db seed -- --profile demo --teardown
```

</details>

<details>
<summary><b>What <code>pnpm dev</code> does and how to stop it</b></summary>

`pnpm dev` checks six required environment variables (`DATABASE_URL`, `SESSION_SECRET`, `TEAM_JOIN_CODE_SECRET`, `FRONTEND_URL`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`) and ports 3000 and 4000. It then starts PostgreSQL and an S3-compatible mock file store in Docker, applies migrations, and starts the frontend and backend. It does not seed data.

The apps run on the host with hot reload, and when one exits the other stops too. `pnpm install` generates the Prisma Client. `MAIL_MODE=dry-run` in `.envrc.example` logs mail instead of sending it. [compose.dev.yml](compose.dev.yml) is the local infrastructure and [compose.yml](compose.yml) is the production runtime.

| Command | Result |
| --- | --- |
| `Ctrl+C` | Stops the frontend and backend. Containers keep running. |
| `docker compose -f compose.dev.yml stop` | Stops the containers and keeps the data. |
| `docker compose -f compose.dev.yml down` | Removes the containers and keeps the data in volumes. |
| `docker compose -f compose.dev.yml down -v` | Removes the containers and volumes, which deletes the data. |

</details>

## Architecture

| Area | Technology |
| --- | --- |
| Frontend | Next.js App Router, React, TypeScript, Tailwind CSS, Radix UI |
| Backend | NestJS, TypeScript, Prisma |
| Data and files | PostgreSQL, private Cloudflare R2 |
| Auth and integrations | GitHub OAuth, GitHub App for repository creation and activity collection, Gmail for mail |
| Testing | Vitest, Jest, Playwright with Chrome, GitHub Actions |
| Deployment | Vercel for the frontend, Docker Compose, nginx, and Jenkins for the backend |

This is how the main requests flow in production.

```mermaid
flowchart LR
  Browser[Browser] --> Frontend[Next.js on Vercel]
  Frontend -->|Authenticated API requests| Nginx[nginx]
  Nginx --> Backend[NestJS]
  Backend --> Database[(PostgreSQL)]
  Backend --> Storage[(Cloudflare R2)]
  Backend -->|Repositories and activity| GitHub[GitHub]
```

The browser calls the API at `/api/v1` on the frontend's domain, and only the backend reaches the database and file storage. See [compose.yml](compose.yml) for the production setup and [app.module.ts](apps/backend/src/app.module.ts) for the backend modules.

<details>
<summary><b>Repository layout</b></summary>

```text
apps/
├── frontend/            # Next.js screens, features, browser tests
└── backend/             # NestJS API, business rules, scheduled jobs
    └── prisma/          # Data model, migrations, seeds
docs/
├── assets/              # README images
└── design-tokens/       # Design tokens
skills/                  # Agent procedures for this repository
guide/                   # User guide site (GitHub Pages)
deploy/                  # Deployment tools, nginx configuration, checks
.github/workflows/       # CI and frontend deployment
Jenkinsfile              # Backend deployment
dev.sh                   # Local development entry point
compose.dev.yml          # Local development infrastructure
compose.yml              # Production runtime
```

</details>

<details>
<summary><b>Deployment</b></summary>

- **Frontend.** Publishing a `vX.Y.Z` Release from a tag on `main` makes GitHub Actions deploy to Vercel, but only when the frontend changed.
- **Backend.** GitHub `release` webhooks and `push` webhooks for `main` trigger Jenkins; tag pushes are ignored. There is no periodic run. If a webhook is missed, redeliver it from GitHub or use Build with Parameters in Jenkins with `VERIFY_ONLY` cleared. Runs without parameters and `VERIFY_ONLY` runs only verify and never deploy. A `main` push prebuilds the backend image and a release promotes it. Every decision queries the latest GitHub Release live and checks the tag SHA and `main` ancestry. A failed tag is held back from redelivery for 10 minutes, and a release event older than the latest ends without deploying. Image and backup cleanup runs afterwards in the separate `oss-hub-cleanup` job once the new backend responds. After backups and migrations, an ordinary deploy starts the new backend beside the old one and verifies its health and mounted keys. nginx then routes to the new container by name. Jenkins confirms that nginx serves health from that container and that the old workers have drained before stopping the old backend and running smoke tests. A post-swap failure reverses the same handoff. Migrations must be compatible with both versions during the overlap. The first stable nginx mount migration briefly rebinds the origin port and restores the previous mount if validation fails. The one-time mail cutover retains its separate pause and recovery steps.

**One-time operator setup:** Public :80/:443 are served by the compose `nginx` service, and the compose `certbot` service renews certificates through the webroot. On the origin, keep `letsencrypt/` (certificates and renewal config), `oss-hub-origin.htpasswd` (root:root 0644) and `bin/edge-reload` (a copy of `deploy/edge/reload.sh`) under the root-only `/var/lib/oss-hub/edge/`, and the basic-auth line for external health checks in `/var/lib/oss-hub/edge/origin-health.curl` (root 0600, one curl `user =` line). The stable nginx config path is `/var/lib/oss-hub/runtime/nginx`. Install the socket-proxy and firewall units from `deploy/jenkins-bridge/` so webhooks reach the loopback Jenkins through `172.17.0.1:18080`; the edge network is fixed at `172.30.254.0/29` (nginx `172.30.254.2`). The one-time move from host nginx to the compose edge is done by `deploy/edge/edge-handoff.sh` only when the approval file `/var/lib/oss-hub/runtime/edge-handoff.approved` exists, and it restores the previous state on failure. Manual rollback never runs `deploy/edge/edge-rollback.sh` directly over SSH: run the Jenkins job `oss-hub-edge-rollback` (Pipeline from SCM, main, `Jenkinsfile.edge-rollback`, no triggers) with `PROTECT_RECORD` set to `edge-handoff-<run>.json`. It uses the same `oss-hub-host` lock and credentials as deployment, waits for an admitted release to finish, and leaves `/var/lib/oss-hub/runtime/deploy-hold`, which makes release and manual runs finish without deploying until the operator removes it after fixing the cause. The user-consolidation `required` path depends on host nginx and systemd, so it stops with `USER_CONSOLIDATION_REQUIRES_HOST_EDGE` on the compose edge; recovering into a `required` state needs the previous topology or a separately verified procedure. Create a Jenkins secret-text credential named `oss-hub-release-webhook-token` and install the Lockable Resources plugin, and run the release job once without parameters to register the trigger and the `VERIFY_ONLY` parameter; that run only verifies. Create the `oss-hub-cleanup` job as Pipeline from SCM (main, `Jenkinsfile.cleanup`, no triggers) and run it once to confirm `CLEANUP_NOOP`. Create the `oss-hub-edge-watch` job as Pipeline from SCM (main, `Jenkinsfile.edge-watch`) and run it once to confirm `EDGE_WATCH_OK`; it runs daily and emails the administrators when the served certificate expires within 21 days, a certbot renewal failed, or the periodic nginx reload is over 36 hours old. Configure a GitHub webhook at `https://origin.jnu-oss-hub.com/hooks/jenkins?token=…` with that token, JSON content, and the `release` and `push` events. Ensure the Jenkins account can write `/var/lib/oss-hub/runtime/nginx`.

After `SIGKILL` or host loss, deployment does not resume automatically; `SPLIT_STATE` names conflicting containers for operator reconciliation.

</details>

## Contributing

Agree on scope and done criteria in an issue first. Set up with [Getting started locally](#getting-started-locally), then record the checks you actually ran in the PR. Run `bash .github/check-public-safe.sh` and make it pass before you open a PR.

See the [contributing guide](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md), and [security policy](SECURITY.md). These are in Korean, and the Korean text is authoritative.

<details>
<summary><b>Development and test commands</b></summary>

Run these from the repository root. The [CI workflow](.github/workflows/ci.yml) shows which checks each changed path needs.

| Purpose | Command |
| --- | --- |
| Lint and structure checks | `pnpm lint` |
| Type checks | `pnpm typecheck` |
| Frontend tests and backend unit tests | `pnpm test` |
| Build all apps | `pnpm build` |
| Format check | `pnpm format:check` |
| Backend database integration tests | `pnpm --filter backend test:integration` |
| Browser tests | `pnpm --filter frontend e2e` |
| Create a development migration | `pnpm db:migrate:dev` |

`pnpm test` leaves out the database integration tests and the browser tests. Integration tests use a dedicated isolated runner, and browser tests use an installed Chrome and a separate test environment. Run `pnpm --filter frontend e2e:install` to prepare the browser. The [Playwright config](apps/frontend/playwright.config.ts) has the details.

`pnpm build` needs an allowlisted HTTPS `BACKEND_ORIGIN`. In a shell that has loaded `.envrc`, pass the value CI uses.

```bash
BACKEND_ORIGIN=https://backend.example.test pnpm build
```

Run `git config core.hooksPath .githooks` to turn on the repository's Git hooks. They check commit message format and ban comments in staged app files. Before a push they run `pnpm format:check` and then `node verify/index.mjs scoped --pre-push` on the pushed range: secrets (gitleaks and `.github/check-public-safe.sh`) always, and the OpenAPI contract check (oasdiff 1.38.0) for backend changes. No gate has an exception list. Backend source, `prisma/` and `test/` changes also run the query gates: `query-lint:check` (every production `findMany` needs `take`, and no `await` inside a loop), then the query-growth and two read-baseline integration specs in Docker. Changes under `verify/`, `.githooks/`, the root `package.json`, `pnpm-lock.yaml`, `compose*.yml` or `.github/workflows/` run both sides; a docs-only push runs only the secrets check. CI runs the same command in the `verify` job, except that the three gate specs run once in the `ci` job's backend integration step. `pnpm verify:frontend` and `pnpm verify:backend` run the checks by hand. `pnpm verify:full` runs every check against the branch since `origin/main`, whatever changed, and also measures production Core Web Vitals goals. An intentional API break needs an `API-Break-Approved: #<issue>` commit trailer and, in CI, a CODEOWNERS approval of the `verify/openapi.baseline.json` change on the PR's head commit. The `verify` job does not re-run on its own after that approval: re-run it from the PR's Checks tab.

</details>

CI and pre-push compare route findings at the merge base and head on the shared frontend scope. `node verify/route-manifest.mjs origin/main` lists all findings at one revision. The gate looks for App Router page paths in non-test frontend and backend source, including templates, route helpers and redirects. A matching path counts even in unused code: this is a reference check, not proof that a user can navigate there. The duplicate check compares primary page components, not shared widgets.

The Core Web Vitals verifier uses Lighthouse 13.6.0 and compares the median of five runs per page against the unchanged absolute thresholds. The local report records host load, CPU-heavy processes and running Docker containers immediately before and after each run. These diagnostics do not change the verdict or trigger retries.

Docker-backed work uses the verify runner's native inherited file lock in the user's cache directory, shared across worktrees. Python 3 is required. The kernel retains ownership until the process tree closes the descriptor, including after its supervisor crashes. Do not use a shell mkdir lock or wrap the runner in another lock. Use `node verify/index.mjs backend` for the isolated query gates. Failure summaries use Jest's private JSON report, showing only suite paths and sanitized test names. Error text is never parsed for names. Full process output stays in a private local log; do not share it without reviewing it.

### Documentation map

| What you want to know | Document |
| --- | --- |
| Contribution steps and where to start | [CONTRIBUTING.md](CONTRIBUTING.md) (Korean) |
| Tests per changed path, and deployment | [CI workflow](.github/workflows/ci.yml) |
| Database and seeds | [Prisma notes](apps/backend/prisma/README.md) (Korean) |
| Frontend feature structure | [Features notes](apps/frontend/src/features/README.md) (Korean) |
| PR and issue templates | [PR template](.github/pull_request_template.md), [issue forms](.github/ISSUE_TEMPLATE/) (Korean) |

## License

[MIT](LICENSE)
