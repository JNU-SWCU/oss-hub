# Jenkins controller runbook

The `oss-hub-jenkins` Compose project is separate from app Compose. The pinned LTS image and [plugin inventory](PLUGINS.md) supply Jenkins and its plugins. JCasC creates one local administrator (`admin`), no anonymous access, one exclusive `oss-hub-production` executor on the controller, and three Pipeline-from-SCM jobs on public `main`: release CD, cleanup, and edge watch. Do not put other jobs or untrusted pipelines on this controller: root plus the Docker socket is host-root access. Adding `group_add` for the Docker socket would be part of a separate non-root redesign; it would not remove the host-root implication.

## Host preparation

- Require a Linux Docker 29 daemon on `/var/run/docker.sock`, the Phase 2 Compose edge, and no running or unresolved legacy user-consolidation migration. The `required` migration and recovery require the legacy host topology and fail closed on the controller.
- Keep `/var/lib/oss-hub` and `/etc/oss-hub` at their canonical host paths. The workspace is `/var/lib/oss-hub/controller`. App runtime and key generations are siblings, not children of the workspace. The controller resolves each live app bind source with `realpathSync`; those sources and all their symlink targets must be visible at the same absolute path inside the controller and on the daemon host. In particular, do not mount `/var/lib/oss-hub` at a different container path. `/etc/machine-id` is mounted read-only for the mail-worker mount inventory.
- The controller runs as root, so the workspace must be owned by root. When migrating from the host `jenkins` user, run `sudo chown -R root:root /var/lib/oss-hub/controller` before the first build; otherwise git rejects the checkout with `fatal: not in a git directory`.
- Create root-only controller state and secrets directories under `/var/lib/oss-hub-jenkins`. Create `/var/lib/oss-hub/secrets` as root, group **1000**, mode **2750**; setgid ensures new generation directories inherit group 1000, and the pipeline installs the private keys `root:1000` mode 0640 for the backend's UID/GID 1000. Keep the live `current` symlink and its generations when migrating an existing app.
- Keep Tailscale Serve `:8443 → http://127.0.0.1:8080`. Set `CONTROLLER_BRIDGE_IP` to the daemon's host-gateway IPv4 address (`docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}'` for an unmodified daemon). It must agree with the edge's host-gateway alias and the firewall's original destination (the supplied firewall unit uses `172.17.0.1`). Keep both `INPUT` and `DOCKER-USER` restrictions from `deploy/jenkins-bridge/oss-hub-jenkins-bridge-fw.service`: only `br-oss-hub-edge`/`172.30.254.2` may reach the webhook listener. Do not start the legacy socket proxy while Compose owns `:18080`. nginx proxies only `/hooks/jenkins` to this listener. Verify the real source/destination tests before opening access. The controller checks the served edge certificate via `edge-host:443`; allow that connection without exposing a new listener.

Install `deploy/jenkins-bridge/oss-hub-jenkins-bridge-fw.service` under `/etc/systemd/system/`, then run `sudo systemctl daemon-reload` and `sudo systemctl enable --now oss-hub-jenkins-bridge-fw.service` independently of the socket. The unit installs the `INPUT` and forwarding rules before Docker starts; its `docker.service` requirement prevents listener restore when firewall setup fails. This assumes Docker uses the iptables firewall backend. Verify the rule ordering and both listener ports on a disposable daemon restart and cold boot before cutover.

The base image digests and exact plugin name/version set are pinned. Debian packages installed by `apt-get` are not snapshot-pinned, so a clean build is not necessarily reproducible.

## Secret files

Write each file beneath `/var/lib/oss-hub-jenkins/secrets/`, owned by root mode **0600**. Compose mounts that file as `/run/secrets/<name>`. For file credentials, write standard base64 of the exact original file bytes (including final newlines), without wrapping (`base64 -w0 < original > destination` on Linux, with `umask 077`). For the other entries, write one UTF-8 value with no trailing newline or surrounding whitespace. Provision the five release credentials before cutover; stop if any cannot be recovered. Do not put secret values in command arguments, terminals, job logs, notes, the repository, or the PR.

| File | Contents |
| --- | --- |
| `admin_password` | Local administrator password |
| `production_env_b64` | Production dotenv, base64 |
| `collection_pem_b64` | Collection App private key PEM, base64 |
| `operations_pem_b64` | Operations App private key PEM, base64 |
| `r2_username`, `r2_password` | R2 S3 access key and secret key |
| `release_webhook_token` | Existing release webhook shared token |
| `smtp_host`, `smtp_port` | SMTP relay hostname and port |
| `smtp_username`, `smtp_password` | Relay authentication |
| `smtp_tls` | `true` for STARTTLS; only use `false` for an explicitly trusted local test sink |
| `smtp_from` | SMTP sender address |
| `smtp_recipients` | Comma-separated email-ext default recipients |

Rotate secrets by replacing the files securely, then `docker compose … up -d --force-recreate jenkins` so file mounts bind the new inodes and JCasC rereads them. Do not paste a raw JCasC export in a ticket: identity, routing and recipient settings are configuration metadata and can be visible even when secret material is encrypted or redacted.

## Cutover and rollback

1. With approval and after Phase 2 soak, record the running app tag/SHA and network IDs. Current tag must match the latest GitHub Release. Compare the old job/trigger configuration and mail settings against JCasC, and build the image ahead of the window with `docker compose -f deploy/jenkins-controller/compose.yml build` (export `CONTROLLER_BRIDGE_IP` first). Export credentials directly to restrictive files without printing them.
2. Enter quiet-down, wait for executors and queue to empty, stop the apt Jenkins and deployment worker, then complete the final backup of data, configuration, launch settings and authentication files. Record the shutdown time, backup size and checksum, and verify the archive. Abort or roll back on any backup failure. After verification and before starting the new listener, run `sudo systemctl disable --now jenkins oss-hub-production-agent` and `sudo systemctl disable --now oss-hub-jenkins-bridge.socket`. Leave the independently enabled firewall running. Do not purge anything yet.
3. Run `docker compose -f deploy/jenkins-controller/compose.yml up -d`. `/login` indicates startup only. Log in via the tailnet URL, confirm job/credential inventory and the executor, then run the release job once without parameters (or with `VERIFY_ONLY=true`) to register its trigger. Confirm it verifies without deploying/prebuilding/queuing cleanup. Run cleanup once to confirm `CLEANUP_NOOP` and edge watch to confirm `EDGE_WATCH_OK`.
4. GitHub's JSON webhook URL remains `https://origin.jnu-oss-hub.com/hooks/jenkins?token=…` for `release` and `push` events. Redeliver a known main push from Recent Deliveries and correlate the delivery ID to a **new Jenkins queue/build ID**. A bad token and filtered event must create no build; the HTTP status alone is not evidence. Verify that another app-network container, an unrelated bridge container, and an external interface cannot reach the bridge endpoint directly, while edge nginx can. Verify that the app network ID did not change. Record tailnet + webhook recovery time, then check two successive real releases (zero failed health samples and successful cleanup).
5. Roll back if backup/startup fails, the listener is exposed, Jenkins jobs/triggers cannot be restored within the approved window, or app health/release checks fail. Drain the container's builds and `docker compose -f deploy/jenkins-controller/compose.yml down` **without** removing volumes or state. Only on rollback, restore apt Jenkins and its agent with `sudo systemctl enable --now jenkins oss-hub-production-agent`, then re-enable the socket proxy with the firewall still active. Cancel quiet-down, and confirm tailnet UI, app health, identical app network IDs, and blocked direct bridge access. Redeliver a main push through **Compose edge → host gateway `:18080` → restored controller** and record its actual queue/build ID. Run VERIFY before submitting manual `VERIFY_ONLY=false`; only submit for a proven no-op at the live latest tag. Keep backups and the old installation until the two-release soak passes and a separate approval authorizes removal.

After interruption or loss, inspect any `SPLIT_STATE` before another deploy.

## Isolated verification

Run `sudo env CONTROLLER_FIXTURE_HOST=1 bash deploy/jenkins-controller/verify-local.sh` only in a disposable Linux Docker VM. The test uses loopback ports 28080/28025/28082, bridge port 28081, TLS port 28443 on the host gateway, the real daemon socket, and same-path `/var/lib/oss-hub-ci` mounts. It refuses to overwrite an existing fixture root or take over an existing `oss-hub` Compose app. It checks admin auth, SCM, the exact loaded plugin set, credential rotation by inode replacement and recreation, malformed-config rejection before migration, activation and recovery, and authenticated Mailpit delivery with a wrong-password negative control. It checks both listener ports from the app network, an unrelated network, the default bridge, and an external namespace, in both the Compose and host-proxy rollback topologies. CI runs the same script on its Linux runner.

The disposable daemon must resolve `host-gateway` to the Linux Docker bridge gateway. On Colima, remove any daemon `--host-gateway-ip` override that points at the Mac, or set it to the VM's Docker bridge gateway, then restart Docker inside the disposable VM before running the fixture.
