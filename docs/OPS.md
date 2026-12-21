# Operations Guide — jtaynl/deer-flow (local-fixes)

This document covers the production-deployment shape used on the `local-fixes`
branch of this fork: Docker Compose (`make up`), managed Postgres, hosted
LLM APIs only, and Caddy as the public HTTPS reverse proxy with basic_auth.

For instance-specific values (domain, DB hostname, credentials), see the
private operator notes — this file is intentionally generic.

## Branch model

```
main          a LOCAL MARKER = the upstream commit last merged into local-fixes (moved by update-ref at each
              sync, never patched, never pushed — origin/main auto-syncs to upstream on GitHub)
local-fixes   main + local-only commits (UI branding, prompt tweaks, hotfixes)
              ← this is what the server checks out and builds from
```

See `git log --oneline upstream/main..local-fixes` for the exact set of local
patches at any time.

## Required prereqs on the host

Installed once via `scripts/install-prereqs.sh`-equivalent (see commit history
or the operator's runbook):

- Docker Engine + Compose plugin (from `download.docker.com`)
- Caddy v2 (from `cli.cloudsmith.io`)
- `git`, `make`, `build-essential`, `ufw`
- (Optional) `gh` CLI for `git push` over HTTPS without prompts
- UFW: allow 22, 80, 443; everything else denied. The DeerFlow gateway is
  pinned to `127.0.0.1:2026` (see `.env`/`PORT` below), so 2026 is not
  publicly reachable even if UFW were down.

Add the deploy user to the `docker` group (`usermod -aG docker <user>`); a
fresh login is required to pick up the group, otherwise wrap commands with
`sg docker -c '...'`.

## Repository layout on the host

```
~/deer-flow/                    repo, branch = local-fixes
├── .env                        secrets + env vars (chmod 600)
├── docker/.env → ../.env       SYMLINK — compose substitution reads this
├── config.yaml                 active config (bind-mounted into gateway, RO)
├── extensions_config.json      MCP + skills enable map (bind-mounted RW since #4852 sync
│                               2026-08-24 — Gateway API writes it for MCP/skill toggles;
│                               ⚠ our playwright `env` block is LOAD-BEARING: re-verify it
│                               after ANY toggle via UI/API)
└── backend/.deer-flow/         persistent data (BETTER_AUTH_SECRET, per-user dirs)
```

Public 80/443 → Caddy → `127.0.0.1:2026` (compose `nginx`) → `frontend` /
`gateway:8001`. The internal compose `nginx` does same-origin routing.

## Daily commands

All from `~/deer-flow`. Drop `sg docker -c '...'` once your shell has the
`docker` group.

```bash
make up                          # build (cached) + start, idempotent
make down                        # stop + remove containers (volumes preserved)
make down && make up             # full restart

docker compose -p deer-flow -f docker/docker-compose.yaml logs -f
docker logs --tail 200 -f deer-flow-gateway      # backend only
docker logs --tail 200 -f deer-flow-frontend     # Next.js
docker logs --tail 50  -f deer-flow-nginx        # internal nginx (compose)
docker logs --tail 50  -f deer-flow-redis        # sandbox ownership lease store (note 20a)

sudo systemctl reload caddy      # after /etc/caddy/Caddyfile edits
sudo journalctl -u caddy -f
```

## When to recreate vs. just restart

| Change                                     | Action                          |
| ------------------------------------------ | ------------------------------- |
| Any var in `.env`                          | `make down && make up`          |
| `config.yaml`                              | `make down && make up`          |
| `extensions_config.json`                   | `make down && make up`          |
| Anything under `backend/` or `frontend/`   | `make down && make up` (rebuild) |
| `/etc/caddy/Caddyfile`                     | `sudo systemctl reload caddy`   |

`docker compose restart <svc>` is **not** sufficient for `config.yaml` or
`extensions_config.json` changes — both are single-file bind mounts, which
pin to the source file's inode at container creation. Most editors
(including `Edit` in this fork's tooling) use write-and-rename, which
creates a new inode. The container keeps seeing the old content until it's
recreated.

## Instance config change — 2026-12-21 09:24 UTC (the owner's run): `memory.enabled` true → false

- `config.yaml` `f7159406` → `57de6453e3d2f41ca7d856fb38340a9d` (12,134 bytes; one line), in place, inode 536614 kept, no restart (`memory.*`
  hot-reloads). The stored memory files were cleared in the same run. Why, the kit and the undo: the private kit's RUNBOOK
  (`~/.local/state/wri-scratch-keep/deerflow_notes_off_20261221/`). Gist `config.yaml` = `57de6453` (09:26 UTC, verified).
  If memory is ever switched on again: restart the gateway first and give `memory.model` an explicit entry, never the default.

## Instance config change — 2026-12-18 11:53 UTC (the owner's run): `kimi-k3.1-pro` → the Token Plan, + `qwen3.8-flash`, + `deepseek-v4.1-flash`

The owner's decisions: 11 Dec (Kimi K3.1 Pro to the Token Plan, straight after the 55576b218 sync) and 15 Dec (add DeepSeek V4.1
Flash and Qwen3.8 Flash). One owner-run step, after the sync's DONE and the owner's look: the kit
`~/.local/state/wri-scratch-keep/deerflow_models_20261218/` (`add_models.sh`; RUNBOOK.txt; Claude never runs it).

- **config.yaml `253bbd7b` → `f7159406`** (10,939 → 12,133 bytes), written in place, inode 536614 kept, no restart (mtime
  reload); backup `~/deer-flow-sync-backups/20261218-models/config.yaml.before-apply-20261218T115314Z`. The edit's own checks:
  the kimi entry differs in exactly 3 lines (`display_name`, `api_key`, `api_base`); the other 7 models and 36 top-level keys
  equal; 8 → 10 models; the default stays `deepseek-v4-pro`.
- **Entries** (all `$BAILIAN_API_KEY` at `https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`):
  `kimi-k3.1-pro` (`PatchedChatDeepSeek`, `api_base`, `max_tokens` 131072; was QwenCloud pay-as-you-go with
  `DASHSCOPE_API_KEY` since 8 Dec); `qwen3.8-flash` (`ChatOpenAI`, `max_tokens` 65536 — the API refuses above 131072;
  thinking supported, no effort levels; its thinking is not shown in the app, like the other Qwen entries);
  `deepseek-v4.1-flash` (`PatchedChatDeepSeek`, `max_tokens` 65536; thinking shown). Settings tested 15 Dec in a throwaway
  container of the `:sync-55576b21` image with the app's own loader (thinking on/off, a tool call and the turn after it).
- **The three test calls** (inside the gateway, the app's loader and factory): Qwen3.8 Flash OK 1.1 s, DeepSeek V4.1 Flash OK
  0.6 s, Kimi K3.1 Pro OK 1.6 s. Gateway log after: no error line.
- **Undo** (owner): the same command + ` undo` → `253bbd7b` byte for byte. Kimi only back to pay-as-you-go: the 15 Dec kit's
  `kimi_tokenplan_edit.py --revert --expect-md5 f7159406…`. The gist's config.yaml copy = `f7159406`.

## Instance config change — 2026-12-08 17:55 UTC (the owner's request): + `qwen4-max`, + `glm-5.4`, `kimi-k3` → `kimi-k3.1-pro`

The owner (8 Dec ~17:05 UTC): add `qwen4-max` and `glm-5.4` on the Token Plan address
`https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`, and replace `moonshotai/kimi-k3` (OpenRouter) with
`kimi-k3.1-pro` on Alibaba's pay-as-you-go address `https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1`
("The pay-as-you-go address is for kimi-k3.1-pro"). The same day the owner kept every automated qwen job on the Token Plan
(Alibaba support told the owner our use is fine), so the planned pay-per-use key switch is cancelled.

- **Host.** `qwencloudapi.com` is Alibaba's QwenCloud API domain: named on docs.qwencloud.com (linked from www.qwencloud.com,
  which Alibaba Cloud's 16 Nov 2026 qwen4-max press release links); OV TLS certificate for Alibaba (China) Technology Co., Ltd.
  Alibaba Cloud's own Model Studio pages do not name it.
- **Keys** (status-only `GET /models`, redirects refused so the key cannot follow a redirect, 17:53 UTC): `BAILIAN_API_KEY`
  (Token Plan, `sk-sp-`) at the Token Plan host → 200, 33 models, `qwen4-max` and `glm-5.4` listed; `DASHSCOPE_API_KEY` (an older
  `sk-` Model Studio Singapore key) at the qwencloudapi host → 200, 108 models, `kimi-k3.1-pro` listed (also 200 at
  dashscope-intl). The gateway container's `DASHSCOPE_API_KEY` equals `.env`'s (fingerprints compared, not printed).
- **Entries** (backup and kit: `~/deer-flow-sync-backups/20261208-models/`; research with vendor URLs in `research_*.md`):
  - `kimi-k3.1-pro`: `PatchedChatDeepSeek` with **`api_base`** (with `base_url` this adapter ignores the address and sends the key
    to api.deepseek.com — a YAML comment says so), `reasoning:` contract — thinking required, history preserve, effort
    low/medium/high/max with **default high** (Alibaba's default is max; title, summary and subagent calls use the default),
    no temperature (Alibaba fixes 1.0 / top_p 0.95 and rejects other values), `max_tokens` 131072.
  - `qwen4-max`: `ChatOpenAI` like `qwen3.8-max`, `supports_reasoning_effort: true`, thinking-off template
    `enable_thinking: false` + `reasoning_effort: none`, temperature 0.5 (like the 3.x entries, so the 16–18 Dec comparison is
    like-for-like), `max_tokens` 131072 (for qwen4-max it covers thinking + answer).
  - `glm-5.4`: `PatchedChatDeepSeek` with **`api_base`**, thinking required (GLM-5.4 cannot turn it off), effort low/high/max,
    **default high**, no temperature, `max_tokens` 131072.
- **Tests** (host venv, DeerFlow's own loader + factory on the candidate file, `max_retries` 0, the built client's host and key
  variable checked before each call; 17:55 UTC): qwen4-max thinking on 2.0 s and off 1.1 s, glm-5.4 0.8 s, kimi-k3.1-pro 1.0 s —
  all answered "OK", finish=stop. glm-5.4 returned no reasoning text for the one-word prompt.
- **Live.** Written IN PLACE 17:55:34 UTC (inode 536614 kept; md5 `b6c7df73…` → `4c1eaa6a…`); the container sees the new
  md5 and its loader lists 8 models; the running gateway reloads on the file's mtime at its next config read (no restart).
  Gist `config.yaml` + `ops-private.md` refreshed 17:56 UTC.
- **Effects of the rename.** A web thread that remembered `kimi-k3` falls back to the default model; `--single-model kimi-k3`
  in LGI Stage 1 now fails — use `kimi-k3.1-pro`.
- **Open (untested):** a tool-call turn without `reasoning_content` in a kimi/glm history (e.g. a thread switched mid-way from a
  qwen model) — `PatchedChatDeepSeek` adds the empty placeholder only for the DeepSeek dialect and api.moonshot.cn.
  Watch the first real kimi/glm runs.
- **Web-added duplicates removed (owner, 8 Dec ~18:00 UTC: 'Yes it was me. You can remove them').** The owner had added
  `qwen4-max` and `glm-5.4` in Settings → Models at 17:00–17:02 UTC (both saved DISABLED, each with a stored key). The UI can
  only disable, not delete; they were the only entries, so `/app/backend/.deer-flow/managed-models/catalog.enc` was removed
  inside the gateway at 18:01 UTC (no copy kept: it held a key). Managed entries now 0; the encryption `key` file stays.
- **Rollback:** write `~/deer-flow-sync-backups/20261208-models/live_config_snapshot.yaml` back IN PLACE (same inode), e.g.
  `python3 -c "d=open(SNAP,'rb').read(); f=open('/home/brandon/deer-flow/config.yaml','r+b'); f.write(d); f.truncate()"`.

## Instance config change — 2026-10-13 (DEPLOYED 04:42–04:51 UTC on the owner's instruction): database login `doadmin` → `deerflow_app`
Why: a doadmin password of THIS cluster was printed into a local agent transcript on 12 Oct 2026 (cause fixed); the owner
approved changing it ("you can change password of DeerFlow's database", 13 Oct). DigitalOcean manages `doadmin` and may put
back its stored password if it is changed in SQL, so DeerFlow moved to its own login and the owner resets doadmin in the DO
panel afterwards (the supported way; nothing on this host needs the new doadmin password). WRI Intelligence's production DB is
ANOTHER cluster with its own doadmin password (host + keyed-hash comparison, 13 Oct) — untouched.
How: `~/deer-flow-sync-backups/20261013-dbuser/switch_db_user.py` (reviewed twice: wf_983b609b-0d8 fix-first → fixed;
wf_b7caf9cd-ac6 'go'): with the stack STOPPED — new role `deerflow_app` (password sent as a SCRAM-SHA-256 verifier), doadmin
a member (INHERIT, SET), USAGE+CREATE on schema public, the 33 tables (+ their owned sequences) given to deerflow_app, the new
login checked (owns everything in public, schema rights, a rolled-back DDL probe), `.env` DATABASE_URL rewritten IN PLACE (same
inode and mode; PGSSLMODE untouched). Backup of .env: env.before (mode 600) in that folder — shred it after the reset.
Restart: `make down` → apply → `./scripts/deploy.sh start` (no rebuild; HEAD differs from the deployed tree only in docs).
Checks (13 Oct): pre-checks clean (4 containers, no sandboxes, no embedded batch; the 04:35 LAR brief had ended 04:42,
rc=0); `make down` 04:42:58–04:44:29; apply 04:44:33 (33 tables, 0 standalone sequences, 0 other objects; deerflow_app owns
all 35 objects incl. 2 owned sequences; alembic 0033_batch_result_artifact; DDL probe ok; .env same inode/mode);
`deploy.sh start` 04:44:45 → 4× Up, gateway healthy 04:45:18 (≈ 2½ min down); 'Application startup complete'; HTTP 200;
schema_sync 'in sync'; probe_3b ok, fails []; sessions on defaultdb = deerflow_app ×8 (no doadmin); smokes PW_STRONG PASS,
MCP_POOL_OK, ALL_OK, LANG_OK, FIRECRAWL_OK, OWNERSHIP_OK (redis); gateway log clean since the restart.
Owner's step (after a soak through the 14 Oct 04:35 UTC LAR brief, and after a read-only check as deerflow_app that no
doadmin session exists): DigitalOcean panel → Databases → DeerFlow's cluster → Users & Databases → doadmin → Reset password;
then refresh the local-drive copy of `.env`; then shred env.before.
Rollback BEFORE the owner's reset: make down → `switch_db_user.py restore-env` → (`undo-db` to give the tables back) →
deploy.sh start. AFTER the reset a rollback needs the new doadmin password from the owner.
Consequences: a future migration with CREATE EXTENSION / CREATE SCHEMA, or `database.postgres_schema`, fails the boot-time
alembic run as deerflow_app — flag such migrations in the sync runbook's migration-diff step (the owner supplies doadmin). The
'clean slate' recipe below needs a doadmin DSN from the owner and afterwards `GRANT USAGE, CREATE ON SCHEMA public TO
deerflow_app`. `/etc/environment` (root, 644) still exports the OLD doadmin DSN (public host) to every shell and cron job —
dead after the reset; ask the owner to delete those DATABASE_* lines (nothing scheduled uses them).
**14 Oct 2026 — DONE.** Soak passed: the 04:35 LAR brief ran on deerflow_app (rc=0, 350 s, email sent); read-only as
deerflow_app: no doadmin session, deerflow_app ×10; gateway log clean for 24 h. The owner reset doadmin in the DO panel and
refreshed the local-drive `.env` copy (~05:15 UTC). Verified: the OLD doadmin password is REJECTED on DeerFlow's cluster;
DeerFlow unaffected (4× Up, healthy); the WRI site's cluster untouched — its doadmin login
still works (read-only check). `env.before` shredded. ⚠ The on-box backups `~/deer-flow-sync-backups/*/.env` made BEFORE 13 Oct still
carry the OLD doadmin DSN (now dead): NEVER restore `DATABASE_URL` from them — a rollback keeps deerflow_app's DSN from the live `.env`.
(A `.env` backup taken AFTER a credential change holds LIVE credentials — keep it at 600 and shred it when its rollback
window closes; the private notes say which backups those are.)
**12 Nov 2026:** the nine older `.env` copies in `~/deerflow-syncbak-20260802-010014` … `~/deerflow-syncbak-20260917-023308`
(August–September instance backups) were shredded (`shred -u`, 10:56 UTC) on the owner's OK, after checking that none
was in use: each was a separate single-link file whose content differed from the live `.env` and `frontend/.env`; no
container mount or compose label, cron line, systemd unit, Caddy file, shell profile or open file referred to them; the
running stack reads only `~/deer-flow/.env`. Their `config.yaml` / `extensions_config.json` / `schema_sync.py` copies remain.

## Instance config change — 2026-10-01 16:56 UTC: `deepseek-v4-pro` `max_tokens` 32768 → 65536

Owner-approved and owner-run (the classifier refuses config edits from the session). Why: the PMI contract/3 pilot (one research turn,
thinking on) showed DeepSeek's reasoning sharing the output cap with the answer — final-turn reasoning 27.7–32.8K tokens of 32,768 —
so replies were cut or replaced by the length-cap notice. How: `cp -p` backup to `~/deer-flow-sync-backups/config.yaml.pre-maxtokens-20261001`,
then an in-place `r+` rewrite of the single line that PRESERVES THE INODE (536614 before and after) — the bind mount keeps seeing the file
and `get_app_config` hot-reloads on mtime, so NO recreate/restart was needed (the table above applies to write-and-rename editors).
Verified by instantiation inside the gateway at 16:57:25 UTC: config entry 65536; `create_chat_model("deepseek-v4-pro", thinking_enabled=True).max_tokens`
= 65536 (PatchedChatDeepSeek). Gist copies refreshed 16:58:13 UTC and verified identical (config.yaml md5 `578cd7a360347cb3dfd224651ad76750`;
extensions unchanged `efba0945`). The ceiling 65536 is DeepSeek's maximum (131072 rejected — see the model-roster entry).

## Instance config change — 2026-10-02 05:33 UTC: `web_fetch` tool `timeout` 60 → 120

Owner-approved (item 1 of the 2 Oct fetch plan) and owner-run with the same inode-preserving in-place edit as the 1 Oct change (inode 536614
unchanged; config.yaml md5 now `63227485caa2a727d207eec2bf36c62d`; gist copy refreshed 05:35:48 UTC and verified identical). Why: across the 41 PMI
pilot threads of 1 Oct the agent's `web_fetch` failed 9 of 190 calls, 8 of them Jina ReadTimeouts at the 60 s limit (the Jina client passes the
value as `X-Timeout`; Jina allows up to 180). The rest of the plan: upstream sync (two-step), then ONE additive chained `web_fetch` module (Jina →
Firecrawl → Tavily extract; `FIRECRAWL_API_KEY` in `.env`, never the gist), prompt lines in the PMI and LGI research prompts; ScrapingBee stays host-side.

## Instance config change — 2026-10-03 (DEPLOYED 17:50–17:53 UTC on the owner's instruction): `sandbox.ownership` → redis

**Status: DEPLOYED 3 October 2026** — `~/deer-flow-sync-backups/REDIS_OWNERSHIP_RUNBOOK.md` run end to end on the owner's
instruction ("go ahead with Redis"): pre-checks clean (0 embedded clients, no sandboxes, 3× Up, inode 536614, md5 `cace376e…`);
ff-merge of `redis-ownership` 17:49 UTC (`434b6574` + `38e33d12`; local tag `pre-redis-ownership-20261003`; instance backup
`~/deer-flow-sync-backups/20261003-1749-redis-ownership/`); `make down` 17:49:57; the edit script 17:50 (inode 536614 → 536614,
md5 `cace376e68b0c1e6a054b6e41719206e` → **`83cdcc63e97d90d14c7b5f8d80e05259`**, backup
`~/deer-flow-sync-backups/20261003-1750/config.yaml.pre-redis-ownership`); `make up` 17:50:43–17:52:58 (≈ 3 min of downtime).
3a: 4× Up (nginx, frontend, gateway healthy, **redis healthy**), bootstrap `0028_parked_attempts`, startup complete, no
error/traceback lines, no `STREAM_BRIDGE_REDIS` variable in the gateway env, the fork's loader inside the container reports
`ownership: redis redis://redis:6379/0 ttl 180.0` and `redis ping: True`. 3b: probe `ok: true`, `fails: []`,
`sandbox_ownership_type: redis`, 6 models; `schema_sync.py` in sync. Smoke **`OWNERSHIP_OK`** (ts 1791050020, 17:53:40–17:56:28):
both replies DONE (115.1 s / 113.5 s — the full 100-s task), `cross_kill: []`, two `own:` leases with distinct owner ids at
+16 s, `adopted_peers: []` on both, every kill after its own run's end, leases released; logs
`~/deer-flow-sync-backups/smoke_ownership_logs/1791050020/`. Gist refreshed 2026-10-03T17:56:41Z (config.yaml and
extensions_config.json both "gist copy identical"). The gateway's own `Sandbox ownership store: redis` line is LAZY — it appears
on the gateway process's first sandbox acquire (the next web-UI sandbox turn); the embedded processes' stores were asserted by the
smoke. From here `probe_3b_inside.py` expects `sandbox_ownership_type == "redis"` (memory-era copy kept beside it). Embedded
research batches may now run concurrently, bounded by the host (≤ 3–4 sandboxes; capacity is still per process).
Why: note 20a — several embedded `DeerFlowClient` processes (the WRI research batches: `docker exec … python -`, one per thread)
share one sandbox backend, and under the per-process `memory` ownership store they adopt and destroy each other's live sandboxes
(#4206; observed 2 Oct 2026, batches serialized since). The compose/deploy side (redis service + `depends_on` + `services`) is
the branch; the instance side is this stanza, added by the owner-run, inode-preserving in-place edit
`python3 ~/deer-flow-sync-backups/config_edit_sandbox_ownership_redis.py` (backup to
`~/deer-flow-sync-backups/<ts>/config.yaml.pre-redis-ownership`, idempotent, `--revert` removes exactly this stanza, validates the
new text with the fork's `SandboxConfig` model BEFORE writing and with the fork's full loader inside the gateway after) at the END
of the existing `sandbox:` block (`bash_command_timeout: 600` is its last key today):

```yaml
sandbox:
  use: deerflow.community.aio_sandbox:AioSandboxProvider
  …
  bash_command_timeout: 600
  ownership:                        # 2026-10-03 shared lease store for the embedded multi-process research batches (#4206) — OPS note 20a
    type: redis
    redis_url: redis://redis:6379/0
    renewal_interval_seconds: 30
    ttl_multiplier: 6
    key_prefix: deerflow:sandbox:owner
```

**Values and why.** `type: redis` + `redis_url: redis://redis:6379/0` (the compose service name on the `deer-flow` network — the
embedded processes run inside the gateway container, so they resolve it identically) — explicit, so nothing is inferred from
`DEER_FLOW_STREAM_BRIDGE_REDIS_URL` (deliberately unset: it would also flip the stream bridge) and the stream bridge stays
`memory`. `renewal_interval_seconds: 30` = upstream default: one Lua round trip per owned sandbox every 30 s from a daemon
thread (`_start_lease_renewal`, independent of `idle_timeout`), negligible. `ttl_multiplier: 6` → lease TTL **180 s** (default
4 → 120 s): a live owner survives 5 consecutive missed renewals instead of 3 (the batches share the box with 4–6 sandboxes at
2 CPUs each, and the renewal thread competes for the GIL of a busy embedded process); the only cost is slower orphan cleanup
after a CRASHED owner — its lease lingers 180 s, a peer's reconciliation must then see the container unowned for a further
full TTL (`_adoptable_after_grace`) before adopting it, and `idle_timeout` (600 s) before destroying it: ~16 min of a stale
container, never a live one. `key_prefix` = upstream default, made explicit so the inspection command is documented:
`sg docker -c "docker exec deer-flow-redis redis-cli --scan --pattern 'deerflow:sandbox:owner:*'"` (values `own:<hostname:uuid>`
per live sandbox; `del:` while a teardown is in flight). **A 40-minute research turn is unaffected by the TTL**: the owning
process renews its active sandbox ~80 times during the turn, and warm (released) sandboxes are renewed too, so a peer can
never adopt them while the owner lives. A redis blip under 150 s costs nothing; a longer outage lapses the lease, which the
owner re-establishes on its first good renewal (`LAPSED` is re-claimed, only `LOST` — a peer's lease — is surrendered).
**Fail-closed:** while redis is down, sandbox ACQUIRE raises `OwnershipBackendError` (no sandbox is handed out unowned), so a
redis outage stalls sandbox turns rather than reopening #4206 — see note 20a. **Capacity is NOT shared:** `replicas: 4` still
counts THIS process's containers only (AIO keeps process-local accounting; only E2B shares capacity through redis), so the
un-strip removes the cross-kill, not the host's ceiling — size concurrent batches by host CPU/RAM (each sandbox 2 CPUs / 2 GB).
**Gist:** refresh the `config.yaml` copy after the edit (procedure above; `.env` never). **Rollback:** the edit script's
`--revert`, then `make down && make up` (note 20a).
**Baseline (3 Oct 2026 08:08–08:11 UTC, the memory store, the smoke run ONCE before any deploy): `BASELINE_CROSS_KILL`** —
process `a` adopted `b`'s live sandbox at its 60-second reconciliation tick (`Adopted container … (age: 33s)`) and its exit-time
`shutdown()` (`0 active + 2 warm-pool sandbox(es)`) stopped it 9 s before `b`'s turn ended (`docker events`: kill(15) → kill(9) →
destroy); `b`'s 100-second `sleep` was cut 10 s short yet the model still answered DONE — the reply criterion alone is not a gate,
the events criterion is. `b` had adopted `a`'s sandbox at its own startup reconciliation. Chronology + artifacts
(`~/deer-flow-sync-backups/smoke_ownership_logs/1791014920/`): the runbook's Baseline section.

## WRI chained `web_fetch` (fork-owned, additive)

**What.** `backend/packages/harness/deerflow/community/wri_chained_fetch/` (`tools.py`; tests `backend/tests/test_wri_chained_fetch.py`,
86 cases, fakes only — no network) — item 3 of the 2 Oct fetch plan. A `web_fetch` tool with the SAME model-visible name, docstring and
argument schema as the stock Jina tool (pinned by a test), running the ladder **Jina → Firecrawl → Tavily extract**: the Jina rung IS the
Jina tool (same `JinaClient.crawl` html request, same readability extraction off the event loop, same `# <title>` + markdown document,
same 4096 cap); whenever a rung does not yield content — transport error, Jina's own 200 error shell (`Warning: Target URL returned error
<NNN>`), a challenge page (Cloudflare "Just a moment" / "Attention Required", "Enable JavaScript and cookies", Akamai "Access Denied",
CloudFront "Request blocked", a captcha… — short texts only, so a long article mentioning "access denied" is never rejected), a 4xx/5xx
the target itself returned (Firecrawl reports it as `metadata.status_code`; a branded 404/403 page is never content, however long), a THIN
page (under `min_content_chars` of extracted text — typically the nav shell of a JS-rendered page), a timeout — the next rung is tried,
and the first rung that clears both gates wins. Exhausted → ONE `Error: web_fetch ladder exhausted — jina: <reason>; firecrawl: <reason>;
tavily: <reason>` string (the model sees it; the fetch plan's prompt lines send it to the browser tools next). ONE exception, `thin_policy`
(2 Oct review, option b): when EVERY attempted rung fails on the content floor alone — no shell, error or timeout anywhere; skipped (no key)
and disabled rungs do not count — the page is most likely just short, and the default `thin_policy: longest` returns the longest of those
thin pages (logged `outcome=thin`); `thin_policy: error` keeps the strict pmi rule (a thin page at every rung is an error and the browser
is next). Every rung's outcome is one INFO line
`web_fetch ladder: tier=<t> outcome=<ok|fail|thin> reason=<r> url=<url without query string>` — never the content, never a key (reasons
are redacted against every key the ladder knows, stripped and raw). The Firecrawl rung closes the per-call client's pooled async HTTP
client after every call (upstream fix #6013 / `5312271f` — in `local-fixes` since the 2 Oct sync; mirrored locally rather than imported, so
the module never depends on the stock tool's private helper; best-effort, never masks the result).
Worst-case wall clock = `timeout` (Jina) + `fallback_timeout` (Firecrawl) + min(`fallback_timeout`, 30) (Tavily — its SDK caps `extract`
at 30 s itself): ~270 s with the instance's `timeout: 120` and no `fallback_timeout`, ~210 s with the `fallback_timeout: 60` of the stanza
below. Nothing in the harness cuts a tool call short, so set `fallback_timeout` deliberately rather than letting the Jina budget propagate.

**Switch** (`config.yaml`, the `web_fetch` entry under `tools:`; every key but `use:` optional, defaults shown; the inode-preserving
in-place edit of 1–2 Oct applies, then verify by the smoke below — if the new `use:` is not picked up by hot-reload, recreate per the
table above). Rollback = `use:` back to `deerflow.community.jina_ai.tools:web_fetch_tool` (the package stays inert):

```yaml
  - name: web_fetch
    group: web
    use: deerflow.community.wri_chained_fetch.tools:web_fetch_tool
    timeout: 60               # seconds: Jina X-Timeout + httpx timeout — the Jina rung only (instance: 120)
    fallback_timeout: 60      # seconds: bounds EACH fallback rung (Firecrawl, Tavily); default = timeout — set it, or the Jina budget propagates
    proxy: null               # forwarded to the Jina httpx client, exactly as the Jina tool does
    trust_env: true           # idem
    min_content_chars: 500    # content floor on the extracted text (title line excluded); 0 disables
    thin_policy: longest      # every attempted rung thin and nothing else wrong: return the longest thin page; "error" = the exhausted error
    max_chars: 4096           # output cap — the stock tools' cap
    tiers: [jina, firecrawl, tavily]   # the ladder in order; drop a name to disable that rung
    firecrawl_api_key: null   # optional; otherwise the SDK reads FIRECRAWL_API_KEY from the environment
    firecrawl_base_url: null  # optional self-hosted Firecrawl
    tavily_api_key: null      # optional; otherwise the SDK reads TAVILY_API_KEY from the environment
```

**Env keys (names only; they live in `.env` — never the gist):** `JINA_API_KEY` (optional — higher Jina rate limit),
`FIRECRAWL_API_KEY` (new for this plan), `TAVILY_API_KEY` (the Tavily rung; the same key the Tavily `web_search` provider reads). Without a
key the rung is SKIPPED (logged `reason=skipped (FIRECRAWL_API_KEY not set …)`) and the ladder continues — a missing key alone never fails the tool.

**Fork-owned path.** Upstream never writes `deerflow/community/wri_chained_fetch/`, so syncs cannot conflict on it; the stock
`jina_ai` / `firecrawl` / `tavily` modules are untouched (the ladder imports `JinaClient` and `ReadabilityExtractor` from upstream code and
builds its own Firecrawl/Tavily clients). Hatchling packages the whole `deerflow` tree, so the rebuild ships it with no Dockerfile change.
Not in `backend/docs/CONFIGURATION.md` (upstream-owned) by design — this section is the documentation.

**Smoke after a rebuild** (inside the gateway; one shell command — the `\`-newlines are shell continuations, paste as is). Expect: the
Wikipedia page → `tier=jina outcome=ok` and ~4096 chars; singstat → `tier=jina outcome=fail` (reason: a `challenge/error shell (…)`, a
Jina `target returned 403` shell, or `thin content` when readability strips the challenge page down to a few words), then a later rung (or
the exhausted error) — never a 200 shell as content; `httpbin …/403` → the exhausted error naming all three reasons (with
`FIRECRAWL_API_KEY` absent its reason reads `skipped (FIRECRAWL_API_KEY not set …)`; a 403 is a shell / `target returned 403` at every
rung, so the thin return cannot apply). The same snippet is in the package docstring (`tools.py`):

```bash
sg docker -c "docker exec -w /app/backend -e PYTHONPATH=/app/backend deer-flow-gateway .venv/bin/python -c \"import asyncio, logging; \
  logging.basicConfig(level=logging.INFO, force=True); from deerflow.community.wri_chained_fetch.tools import web_fetch_tool as t; \
  [print(u, '->', len(r), 'chars:', r[:120].replace(chr(10), ' ')) for u in ('https://en.wikipedia.org/wiki/Supply_chain', \
  'https://www.singstat.gov.sg/', 'https://httpbin.org/status/403') for r in (asyncio.run(t.ainvoke({'url': u})),)]\""
```

## Off-box copies of the instance files (gist)

`config.yaml` and `extensions_config.json` are hand-maintained, gitignored, and until 2026-09-29 existed ONLY on the
droplet (live file + `~/deer-flow-sync-backups/<ts>/`). Since 2026-09-29 the private ops gist (URL = a credential, see
the memory topic file) holds VERBATIM copies as the gist files `config.yaml` and `extensions_config.json`. Both are
secret-free by construction — every credential in `config.yaml` is a `$ENV` reference resolved from `.env`, and the
extensions file carries only paths; the off-box copy of `.env` is the OWNER's local-drive download (refresh it after every `.env` change);
`.env` must NEVER go into the gist.

**Refresh the copies after ANY change to either file** (a sync that edits them, a `lead_prompt_overlay` edit, a model
swap, an extensions toggle) — and verify by md5, never trust the PATCH response alone:

```bash
GIST=<gist id from the memory topic file>
gh api gists/$GIST --method PATCH \
  -F "files[config.yaml][content]=@config.yaml" \
  -F "files[extensions_config.json][content]=@extensions_config.json" --jq '.updated_at'
for f in config.yaml extensions_config.json; do   # the gist API appends ONE trailing newline — compare modulo that
  gh api gists/$GIST --jq ".files.\"$f\".content" | python3 -c "import sys; g=sys.stdin.read().rstrip('\n'); l=open('$f').read().rstrip('\n'); print('$f:', 'gist copy identical' if g==l else 'DIFFERS — re-push')"
done
```

⚠ **Trailing-newline effect on a RESTORE:** the gist API stores each file with a final newline, so a file restored
from the gist is byte-identical EXCEPT for that newline — the live `extensions_config.json` has none (md5 `efba0945`),
the gist copy has one (md5 `c0e303f2`). Both fingerprints denote the same JSON; after a restore either strip it
(`perl -pi -e 'chomp if eof' extensions_config.json` → `efba0945`) or accept `c0e303f2` as the equivalent. Verified
2026-09-29 01:31 UTC: both copies identical modulo that newline.

Recovery uses them in step 5b of the gist's rebuild procedure. Droplet-level backups (DigitalOcean control panel →
Backups) are a separate, coarser safety net — ON for both droplets (the ops box and the LGI site's): daily between 04:00
and 08:00 UTC, kept for 30 days (the owner checked, 12 Nov 2026). DigitalOcean deletes a droplet's backups when the
droplet itself is destroyed: never destroy a broken ops box before restoring it, or first turn its newest backup into a
snapshot.

## Upstream sync workflow

> **18 Dec 2026 — newest sync record: '### 2026-12-18 sync'** (pin B `55576b218`, 538 commits past `a73a94a6a`; merge
> `516427a2d` + the chained-fetch carry `7f807729d`; alembic 0052 → 0066; in the dated sync log further down — search for the
> date). Rollback, on Claude's word only: the v4 launcher's `rollback` (`/home/brandon/wri-deerflow-sync-v4-launcher`) — the
> database step `kit/rollback_downgrade_0066_to_0052.py` (rehearsed on a PG 18.7 replica), then the `:pre-sync-55576b21`
> images (gateway `40ec3dcc755a`, frontend `94c8314c2e01`) and git tag `pre-sync-55576b21` (= `145f46643`), all kept until
> the next sync. The 11 Nov paragraph below is history.
>
> **(History.) 11 Nov 2026 — then the newest sync record: '### 2026-11-11 sync'** (600 commits; merge `eee787dc8` (`main`@`a73a94a6a`) + the
> sandbox carry `67fd7694b`; alembic 0041 → 0052; in the dated sync log further down — search for the date). Rollback, on
> Claude's word only, as that record gives it: the sync launcher's `rollback` — the database step
> `kit/rollback_downgrade_to_0041.py` (rehearsed on a PG18 replica), then the `:pre-sync-a73a94a6` images (gateway
> `d83f584e547a`, frontend `0b4dc4a01068`) and git tag `pre-sync-a73a94a6` (= `91685872e`), all kept until the next sync.
> The images `:pre-sync-20261008`, `:pre-sync-20261014` and `:post-sync-20261014` were removed on 11 Nov (the git tags
> stay), so the 14 Oct rollback recipes below no longer work as written. The 7 Nov, 18 Oct and 14 Oct paragraphs below are
> history.
>
> **Upstream check 24 Nov 2026 (report only; nothing merged).** The range was `main` a73a94a6a..`ec189ccd2` (upstream main of
> 24 Nov), 284 commits, with 8 migrations 0053–0060. The review is saved in
> ~/deer-flow-sync-backups/review-ec189ccd2/ (REVIEW_2026-11-24_upstream_ec189ccd2.md; the prepared kits in kits/). The owner
> chose to **wait until the December release cycle is over and sync on Tue 15 Dec 2026** (backup days Fri 18, Mon 21 and Tue
> 22 Dec), after a delta review of what upstream adds by then (the owner, 8 Dec: the sync stays Tue 15 Dec; its preparation
> starts Thu 10 Dec; the qwen pay-per-use key switch was CANCELLED by the owner on 8 Dec — the automated jobs stay on the Token
> Plan; config.yaml changed on 8 Dec instead, see 'Instance config change — 2026-12-08'). To act on at that sync:
> - **#8248 (`25a744a99`) made the per-tool frequency warning and stop observe-only.** The 'Stop calling tools and produce your
>   final answer now' nudge after 30 calls of one tool type is gone upstream (measured offline: the tip runs 60 search rounds
>   where this build answers after 30). Carry it (carried since the 18 Dec 2026 sync as variant B — the 24 Nov kit, loop blob `42890c07` — plus a tripwire test;
>   'option a2' was an earlier draft) and record it under 'Runtime
>   behaviour'. The loop file needs the prepared blob-gated resolution: `git checkout --ours` breaks the gateway import.
> - Model-visible changes with no switch (#7986 tool-result envelopes and a contract paragraph, the clarification and
>   deep-research rewrites; #8248 shorter citations guidance; #8114 the summary prompt): step 3d (the chokepoint trio and a
>   3-country sample) is a hard gate.
> - Migrations 0053–0060 add tables for features not used here; a rollback needs a rehearsed 0060 → 0052 downgrade on a PG18
>   replica.
> - The sync launcher's hard gates are pinned to the 11 Nov facts (next 16.4.1, the table counts, the migration files, its days,
>   the deleted frequency constant read by the 3b probe): build v4.
> - Voice input (#8286): the microphone now shows only with a `voice_input:` block (an OpenAI-compatible transcription
>   service). The owner wants it kept (yes, 4 Dec 2026): configure it at the sync with OpenRouter's
>   /api/v1/audio/transcriptions (base_url https://openrouter.ai/api/v1, the existing OPENROUTER_API_KEY by env var), model
>   `openai/gpt-transcribe` (cheaper fallback `openai/whisper-large-v3-turbo`), one live test. The new Share button stays as
>   upstream ships it (no carry).
> - Firecrawl v1 ends 10 Dec 2026 15:00 UTC (the gateway is already on v2): v2 serves a cached copy up to 4 hours old (firecrawl-py's default maxAge), so at
>   the sync pass `max_age=0` in community/wri_chained_fetch/tools.py `_run_firecrawl` (with a test) — done at the 18 Dec sync (`7f807729d`).
> - Re-skin: two locale conflicts (take upstream's voice string; rebrand the new extensions guide hint to 'WRI AI').
>
> **(History.) 7 Nov 2026 — the hold is over.** The LGI October 2026 edition was released on 7 Nov at 08:26:59 UTC, so the freeze
> (no DeerFlow change from 23 Oct) and the 18 Oct hold have ended. The next sync is planned for the week of 9 Nov and stays
> two-step: fetch, review the range beyond `12e619c2` (the fork's main already shows about 480 more commits), report it, and
> merge and deploy only on the owner's 'go ahead and sync'. Not built yet: the patch that deletes SandboxMiddleware's two
> no-op `before_model`/`abefore_model` overrides from `16d36ccd2` (#6998), with its test; the 0044→0041 downgrade helper;
> the owner-run launcher and its rehearsal. Without the patch the 7 recursion limits below buy about 7 % fewer rounds.
> Restart windows: not 04:00–05:15 UTC (the LAR watch) or 19:00–21:00 UTC (outreach discovery), never during an outreach
> send (the October LGI tranches from Mon 9 Nov) or an embedded LGI/PMI/outreach client run; deployed and smoked (step 3d)
> before the Monitor's December stage 1c (26 Nov) and the LGI November edition's Run 1. The rollback images
> `:pre-sync-20261008`, `:pre-sync-20261014` and `:post-sync-20261014` may now be removed; the next sync tags its own first.
> Since the 14 Oct restart the gateway logged readiness-probe warnings on 16 Oct (2), 28 Oct (4, one episode) and 1 Nov (1),
> all self-recovered.
>
> **Upstream check 18 Oct 2026 (report only; nothing merged).** The range was `main` 4e9f6c68 .. `12e619c2`, 103 commits.
> Review wf_05322455-db9 is saved in ~/deer-flow-sync-backups/upstream-check-20261018/ (review.json, commits.txt).
> The owner chose to **HOLD until after the 7 Nov release**, knowing the range keeps growing (about 25 commits a day).
>
> Findings, still to re-check at that sync:
> - The merge is clean, and the carried 80a71b09 revert stays byte-identical.
> - The migrations 0042–0044 run as deerflow_app. But 0043 rewrites notification_deliveries, so a rollback needs a NEW
>   0044→0041 downgrade helper.
> - config_version 61 only adds `sandbox.prewarm` (off) and only warns; config.yaml needs no edit.
> - **`16d36ccd2` (#6998) costs every research turn rounds.** SandboxMiddleware always overrides before_model/abefore_model,
>   which do nothing with prewarm off. That adds one graph node per round: 14 steps instead of 13, so recursion_limit
>   500 ≈ 35 rounds (was 38). BEFORE any restart, carry a patch that deletes the two no-op hooks (preferred), or raise the
>   7 recursion limits in lgi-pipeline and WRI.
> - **#6918 (246456694) summarization covers all selected history.** This is a model-visible change of the 80a71b09 kind; judge
>   it with the step-3d LGI smoke.
>
> The deploy, with its boot migrations, will need an owner-run launcher: the classifier blocks production deploys.
>
> **Previous sync record (history):** '### 2026-10-14 sync' (in the dated sync log further down — that log is NOT in date order;
> search for the date). It carries a runtime patch: the revert of upstream `80a71b09` ("Runtime behaviour" under 'Local
> patches currently carried' — check it at every sync). **Freeze (23 Oct – 7 Nov 2026): ended** with the LGI
> October 2026 release on 7 Nov. The images `:pre-sync-20261008`, `:pre-sync-20261014` and `:post-sync-20261014` were kept
> until then; they may now be removed (the next sync tags its own rollback images first).
> Rollback of the 14 Oct fix only (code-only): `make down`; tag `:post-sync-20261014` (gateway + frontend) back to `:latest`;
> `./scripts/deploy.sh start`; then a revert-of-the-revert commit. Rollback past the 14 Oct sync: FIRST alembic downgrade to
> `0033_batch_result_artifact` with the current code (`~/deer-flow-sync-backups/sync-4e9f6c68/rollback_downgrade_to_0033.py`,
> UNTESTED; fallback = a one-row alembic_version edit, the owner's call), then `git switch --detach pre-sync-20261014`
> (= `16f940ed`) + the `:pre-sync-20261014` images; past both syncs, then `alembic downgrade 0028_parked_attempts` and
> `pre-sync-20261008` (= `d754dad9`). NEVER `git reset` or force-push local-fixes; record any rollback on local-fixes with a
> normal commit (`git switch local-fixes`).

`local-fixes` is **merge-maintained** (50+ merge commits — it merges `upstream/main`
directly). **Do NOT rebase it**: a rebase would rewrite 200+ commits and force-push a
destructive history. Merge instead (this is what every prior sync did).

> ⚠ **`origin/main` auto-syncs to `upstream/main` on GitHub — a mismatch with your
> LOCAL `main` is NORMAL and does NOT mean a push was lost.** Our fork's `main` tracks
> bytedance/deer-flow automatically, so `origin/main` can be many commits ahead of the
> local `main` at any time. **Local `main` deliberately marks the upstream tip we have
> actually MERGED into `local-fixes`** — that is what makes `git log main..upstream/main`
> the correct "what's new since our last sync" query. So: **never fast-forward local `main`
> outside a real sync**, or you destroy that marker and the next sync's commit range will
> silently under-report. (Diagnosed 2026-07-27 after `origin/main` `e01173d8` vs local
> `main` `244ce773` briefly looked like a failed push.)
>
> ⚠⚠ **DO NOT `git push origin main` — drop it from the sync routine.** It is both
> unnecessary (the fork auto-syncs, so `origin/main` already contains whatever you merged)
> and *actively fails*: once the fork has auto-synced past your merged tip the push is
> **rejected non-fast-forward**. Observed on the 2026-07-27 sync — it was rejected because
> `origin/main` had already advanced to `62b73fd2`, two commits past our merged `b22f85c6`.
> **The rejection is harmless**; confirm with
> `git merge-base --is-ancestor <merged-tip> origin/main` (exit 0 = origin already contains
> it). **Push only `local-fixes`** — that branch is ours; `main` is a local bookmark.
>
> Corollary, already noted below: `git diff local-fixes..upstream/main` is misleading —
> it shows OUR divergence as "touched". Use `main..upstream/main`.

```bash
cd ~/deer-flow

# 0. TWO-STEP, ALWAYS (owner rule): fetch, review the range main..upstream/main (commits, conflicts — incl. SEMANTIC ones
#    merge-tree cannot see, e.g. duplicate compose keys — migrations, config/.env changes, risk) and REPORT it to the
#    owner; then WAIT for "go ahead and sync". Pin the reviewed tip SHA in the report.
#    Pre-flight right before the restart: no embedded LGI/PMI/outreach client (`pgrep -af 'stage1[_]|outreach_discove[r]|
#    lar_watch_brie[f]'` on the host; `docker top deer-flow-gateway -eo pid,args` — `-eo args` alone FAILS), 0 sandboxes,
#    the never-set gate variables count 0 (note 20). Windows to avoid: 04:35 UTC (LAR brief), 19:00 UTC discovery (~2.7 h),
#    and any outreach send — from Mon 9 Nov 2026 the October-edition LGI tranches; their send times are in the pointer
#    at the top of WRI docs/OUTREACH_ENGINE.md.
# 1. Merge THE REVIEWED, PINNED TIP into local-fixes — NEVER `upstream/main` by name (it moves after the review).
git fetch upstream main
git checkout local-fixes
git merge-tree --write-tree local-fixes <reviewed-tip-sha> >/dev/null && echo "clean"  # optional conflict preview
git merge --no-edit <reviewed-tip-sha>             # resolve conflicts if any
#    Then walk 'Local patches currently carried' (below) as a checklist — incl. the "Runtime behaviour" git-log check:
#    the two loop-warning constants must still say 'Stop calling tools and produce your final answer now'.

# 2. Record the sync in this file: add a '### YYYY-MM-DD sync — N commits, merge <sha> (`main`@<tip>)' entry ABOVE the
#    newest one in the dated sync log, and UPDATE the pointer at the top of this section (newest record; rollback git tag +
#    image tags and how long the images are kept; any alembic downgrade target a rollback needs). Then commit.
git add docs/OPS.md
git commit -m "docs(ops): record YYYY-MM-DD sync (N commits, <upstream-tip>) — clean merge"

# 3. Rebuild + verify BEFORE pushing (don't publish a sync you haven't deployed).
#    BUILD AHEAD while the old stack serves (2026-10-08: ~1 min down instead of ~10): tag the running images
#    `:pre-sync-<date>` + `git tag pre-sync-<date>`, run `sg docker -c './scripts/deploy.sh build'` (expect "Images built
#    successfully"), THEN `make down && make up`. `make down` can take up to 90 s (#6347 stop_grace_period 90s).
make down && make up
# verify: gateway logs "Application startup complete"; the app answers
#   curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: localhost:2026' http://127.0.0.1:2026/      # expect 200
#   (a bare 127.0.0.1 Host now gets 301 on purpose — nginx #6158, 8 Oct 2026 — that is NOT a failure); deps + models intact.
# 3a (since 2026-10-03, note 20a — the redis ownership un-strip): FOUR containers Up incl. `deer-flow-redis` (healthy);
#    the gateway env has NO DEER_FLOW_STREAM_BRIDGE_REDIS_URL; `sandbox.ownership.type == redis` by instantiation (the 3b
#    probe below records `sandbox_ownership_type`); the gateway log shows `Sandbox ownership store: redis` only AFTER the
#    3c sandbox turn (the provider is built lazily — never at boot); then the two-process smoke → `OWNERSHIP_OK`:
sg docker -c 'docker ps --filter name=deer-flow --format "{{.Names}}: {{.Status}}"'                       # 4x Up, redis + gateway (healthy)
sg docker -c 'docker exec deer-flow-gateway sh -c "env | grep -c STREAM_BRIDGE_REDIS"'                   # expect 0
~/deer-flow-sync-backups/smoke_ownership_redis.sh                                                        # expect "summary": "OWNERSHIP_OK"

# 3b. RECONCILE THE DB SCHEMA. SINCE 2026-06-25 (#3706) alembic is wired: `make up` runs a hybrid bootstrap
#     in the FastAPI lifespan (empty→create_all+stamp head; legacy→create_all backfill + stamp 0001_baseline
#     + upgrade head; versioned→upgrade head; pg_advisory_lock'd). Upstream column adds now arrive as
#     migrations applied AUTOMATICALLY on startup — alembic OWNS DDL. schema_sync.py is now a read-only
#     SENTINEL (confirms no MISSING columns; it does NOT track server_default/type drift — alembic does):
sg docker -c 'docker exec deer-flow-gateway sh -lc "cd /app/backend && PYTHONPATH=/app/backend .venv/bin/python scripts/schema_sync.py"'
#     (exits 1 on a missing column; --apply still backfills missing columns but with alembic that is a no-op.
#      If 0002's safe_add_column WARNs about server_default/type drift on a PRE-EXISTING column — as on the
#      2026-06-25 sync for runs.token_usage_by_model — apply the one canonical ALTER by hand; see that entry.)
# 3b-2. INVARIANTS BY INSTANTIATION (never a config dump). The probe + smoke scripts live PERSISTENTLY in
#       ~/deer-flow-sync-backups/ (since 2026-09-29; they were /tmp-only before). Expect `"ok": true, "fails": []`:
#       pii_redaction False, language_block_in_template FALSE + language_overlay_rendered_count 1 (the <language>
#       rule lives in config.yaml lead_prompt_overlay.append since 2026-09-29), alembic head STRING, sandbox
#       bash timeout 600.0, authorization False, consolidation False, eviction confidence, models present (incl.
#       deepseek-v4-pro, the research retry model), loop_warning_text_ok True (since 2026-10-14 — the carried revert).
sg docker -c 'docker exec -i -w /app/backend -e PYTHONPATH=/app/backend deer-flow-gateway .venv/bin/python -' < ~/deer-flow-sync-backups/probe_3b_inside.py

# 3c. SMOKE A REAL CHAT RUN — HTTP 200 + "startup complete" do NOT exercise the run/persist path (that's
#     how the 2026-06-21 token_usage_by_model 500 slipped through). Open https://<domain>/workspace/chats/new
#     and send one message; confirm it streams a reply (no 500). Then check the gateway log is clean:
sg docker -c 'docker logs --since 3m deer-flow-gateway 2>&1 | grep -iE "error|traceback|UndefinedColumn|500" | grep -v PendingDeprecation'   # expect no output
# 3c-2. THE SMOKE BATTERY, in this order (each runs INSIDE the gateway; one JSON line per smoke):
#       (1) smoke_pw3_inside.py — PW_STRONG, ALWAYS FIRST: the only trustworthy browser gate (agent-path smokes
#           print OK on a dead browser via the Jina fallback); expect `PW_STRONG PASS  WRI AI`.
#       (2) smoke_embedded_inside.py — chat×3 + deepseek-thinking, thread-id contract (65 chars / dots rejected),
#           sandbox hostname (close it ONLY by a `docker events … create` match on that hostname), present_files,
#           subagent; expect `{"summary": "ALL_OK"}`.
#       (3) smoke_language_inside.py — the <language> rule: EN→EN, ZH→ZH on qwen + deepseek, EN-then-ZH turn
#           switch on one thread; expect `{"summary": "LANG_OK"}`.
#       (1b) smoke_mcp_pool_inside.py — since 2026-10-08 (#6133/#6435 rewrote the stdio MCP session pool): DeerFlow's
#           OWN MCP path, two calls on one thread share one browser session; expect `MCP_POOL_OK`. If it fails while
#           PW_STRONG passes, HOLD: agent browsing would silently fall back to Jina.
for f in smoke_pw3_inside smoke_mcp_pool_inside smoke_embedded_inside smoke_language_inside smoke_firecrawl_inside; do
  sg docker -c 'docker exec -i -w /app/backend -e PYTHONPATH=/app/backend deer-flow-gateway .venv/bin/python -' < ~/deer-flow-sync-backups/$f.py
done
#       (4) smoke_models_inside.py — ONLY after a change to the `models:` list: chats the changed model with thinking
#           off + on and asserts the removed names are rejected; expect `{"summary": "MODELS_OK"}`. ⚠ It is
#           roster-specific (names hard-coded: mimo-v2.6-pro live; qwen3.6-plus / mimo-v2.5-pro removed) — edit the
#           names before the next roster change, then persist the edited copy.
sg docker -c 'docker exec -i -w /app/backend -e PYTHONPATH=/app/backend deer-flow-gateway .venv/bin/python -' < ~/deer-flow-sync-backups/smoke_models_inside.py

# 3d. LGI EMBEDDED RESEARCH SMOKE — ALWAYS (since 2026-10-14: the whole battery above passed on a build whose upstream
#     loop-warning text made qwen3.7-plus keep researching; only this smoke caught it).
#     (a) Once LGI stage 0 has recent_readings — the 3-country recipe (production path, with the retry ladder):
#       cd ~/lgi-pipeline && ~/.local/bin/uv run --python 3.12 python scripts/stage1_batch_orchestrator.py \
#         --countries Singapore Norway Morocco --concurrency 3 --output-dir stage1_outputs_smoke_<date>
#       PASS = Failures 0 after the ladder AND first-attempt recursion failures no higher than the known rate (compare with
#       the last record; 8 Oct: 1 of 3 — Norway, rescued on deepseek-v4-pro). A recursion failure on attempt 1 alone is the
#       known qwen pattern, not a HOLD.
#     (b) Until then — the chokepoint trio with NO retry, concurrently:
#       cd ~/lgi-pipeline && for s in panama-canal suez-canal strait-of-hormuz; do ~/.local/bin/uv run --python 3.12 python \
#         scripts/stage1_chokepoint_research.py --chokepoint $s --model qwen3.7-plus --no-fallback \
#         --output-dir stage1_outputs_smoke_<date>_chokepoint & done; wait
#       PASS = all three OK with 8/8 blocks, times near the last record (14 Oct after the fix: 696 / 721 / 726 s). Here any
#       GraphRecursionError = HOLD (do not push; find the cause before the next scheduled DeerFlow job): with no retry the
#       trio has no ladder to hide a loop (1 Oct, old text: Suez stopped right after the warning; 14 Oct after the fix: all three).

# 4. Push (NO force — a merge appends; it never rewrites history).
git push origin local-fixes

# 4b. If the sync (or its follow-ups) changed config.yaml / extensions_config.json, refresh the gist copies
#     ("Off-box copies of the instance files" above) and verify by md5. ALSO update the gist's notes file
#     (ops-private.md) whenever the carried patches, the DB login, the secret-file layout or the rollback tags change —
#     re-fetch it to verify (14 Oct 2026: the notes had drifted since 3 Oct while the config copies stayed current).

# 5. Move the local main MARKER to the merged upstream tip (no checkout, NO push — see the warning above; 2026-10-08).
git merge-base --is-ancestor main <merged-tip> && git update-ref refs/heads/main <merged-tip> <old-main>
```

**Never force-push.** With the merge workflow no `--force` is needed on any branch;
`main` only ever fast-forwards.

**Gotcha — a stale ROOT-owned working-tree dir can block the `git checkout` between
branches** (e.g. `frontend/public/wri/`, a container-written artifact). Without sudo,
`brandon` can't move or delete a root-owned dir (a cross-parent rename needs write *on the
dir* to update `..`). Clear it via a throwaway root container, then re-checkout — git
restores the tracked, brandon-owned copy:

```bash
docker run --rm --entrypoint sh -v ~/deer-flow/frontend/public:/pub <any-present-image> -c 'rm -rf /pub/wri'
git checkout local-fixes
```

## Non-obvious gotchas

- **Edge basic-auth + app auth (2026-08-30):** since #5041 the gateway 401s any request whose `Authorization` header is not a valid Bearer PAT — including the browser's replayed `Basic` credential from Caddy's `basic_auth`. Caddy MUST strip it: `header_up -Authorization` inside `reverse_proxy`. Symptom: login loop to `/login?next=…`, nginx log shows the basic-auth user on every request, gateway log shows `/api/features` 401.

1. **`docker/.env → ../.env` symlink is required.** Without it, compose
   variable substitution (`${PORT:-…}`, `${UV_EXTRAS:-}`) never sees your
   `.env`. The `env_file: ../.env` directive only passes vars into the
   container at runtime — it doesn't feed compose's own parser.

2. **`PORT=2026` in `.env` + `BIND_HOST` UNSET** pins the compose `nginx` to loopback.
   ⚠ **Changed 2026-08-01 by upstream `#4618`.** The compose line is now
   `"${BIND_HOST:-127.0.0.1}:${PORT:-2026}:2026"`, i.e. upstream does natively what our old
   `PORT=127.0.0.1:2026` trick did. **Keeping the trick would expand to a malformed
   `127.0.0.1:127.0.0.1:2026:2026` and fail `make up`.** Leave `BIND_HOST` unset;
   set it to `0.0.0.0` ONLY behind a TLS/auth front door.
   *Historical note:* the old trick worked because the spec was plain `${PORT:-2026}:2026`, so
   `PORT=127.0.0.1:2026` expanded to `127.0.0.1:2026:2026`. That is no longer valid.

3. **`PGSSLMODE=require` belongs in `.env`, not in `DATABASE_URL`.** DeerFlow
   uses two Postgres clients against the same URL: SQLAlchemy + asyncpg
   (engine) and langgraph + psycopg (checkpointer). asyncpg rejects
   `?sslmode=…` (it uses `ssl=`), psycopg rejects `?ssl=…` (it uses
   `sslmode=`). They are mutually incompatible URL syntaxes. Stripping the
   SSL param from the URL and setting the libpq env var `PGSSLMODE=require`
   works for both.

4. **`GATEWAY_CORS_ORIGINS=https://your-domain` is required behind any
   external reverse proxy.** The compose `nginx` rewrites `X-Forwarded-Proto`
   to `http` (since the Caddy → compose-nginx hop is plain HTTP on loopback),
   which makes the gateway's derived request_origin `http://…` while the
   browser's `Origin` header is `https://…`. The CSRF middleware rejects the
   mismatch with `403 Cross-site auth request denied`. Setting
   `GATEWAY_CORS_ORIGINS` to the public origin bypasses the equality check.

5. **`agents_api.enabled: true` in `config.yaml`** is required to use the
   Custom Agents page. Off by default upstream.

6. **`supports_thinking: true` + `supports_reasoning_effort: true` on every
   model entry** are required for the UI mode picker to offer
   Reasoning/Pro/Ultra. Without them, every model is forced to Flash.
   Also bump `max_tokens` to at least `32768` (16384 minimum) on these
   entries. With thinking enabled, reasoning tokens count against
   `max_tokens` — the upstream example value of `8192` regularly burns the
   whole budget on the reasoning chain and truncates the visible answer
   to a few tokens. Modern reasoning models (DeepSeek V4, Kimi K2.6,
   Claude Opus 4.x) all support 128K+ completion tokens; `32768` is a
   safe headroom for Ultra-mode answers without any meaningful cost
   increase (you only pay for tokens actually generated).

7. **`UV_EXTRAS=postgres` in `.env`** is required when `database.backend:
   postgres`. It's passed through to the gateway image build as a Docker
   build arg (`backend/Dockerfile` line 17), which adds `asyncpg` to the
   `uv sync`. Without it the gateway crashes at startup with
   `ImportError: asyncpg is not installed`.

7a. **`GATEWAY_ENABLE_DOCS=false` in `.env`** — set **2026-07-27**. ⚠ **`.env` is
   gitignored, so this is INSTANCE-ONLY and will NOT come back from a `git clone`
   — a droplet rebuild silently reverts to docs-ENABLED unless you re-add it.**
   It disables the Gateway's Swagger UI (`/docs`), ReDoc (`/redoc`) and OpenAPI
   schema (`/openapi.json`). Read once at startup (`app/gateway/config.py:24`,
   default `"true"`) and consumed at `app/gateway/app.py:384-386`, which simply
   passes `None` for those three URLs so FastAPI never mounts them.
   **Why off:** all three sit in `app/gateway/auth_middleware.py`'s
   `_PUBLIC_PATH_PREFIXES` — *"Paths that never require authentication"* — so they
   **bypass Gateway auth entirely** and were protected by the Caddy basic-auth layer
   alone. `/openapi.json` in particular is a complete machine-readable inventory of
   every route/parameter/schema, including admin and internal routes. Upstream's own
   `backend/AGENTS.md` recommends `false` in production.
   **Nothing consumes them** (verified by grep across the frontend, backend,
   `~/lgi-pipeline` and `~/worldresearch-intelligence`): the LGI pipeline uses the
   **embedded** `DeerFlowClient` via `docker exec` and never touches Gateway HTTP,
   and the frontend calls `/api/langgraph/*` + `/api/*` directly rather than reading
   the schema. This was defence-in-depth, **not** a live exposure — the whole site
   returns 401 publicly.
   ⚠ **`env_file:` is read at container CREATE time — `docker restart` does NOT pick
   up an `.env` change. Use `make up`.** No `docker-compose.yaml` edit is needed
   (the gateway service already does `env_file: ../.env`), which deliberately avoids
   a second carried patch on a file upstream actively edits.
   **Verified:** `/docs` `/redoc` `/openapi.json` → **404**, while `/health` → 200 and
   real routes stay mounted-and-protected (`/api/models`, `/api/v1/auth/me` → **401**,
   not 404). To browse the API interactively again: set `true` and `make up`.
   ℹ️ Unrelated to this flag: `/en/docs` (title "DeerFlow Documentation") is upstream's
   **Next.js nextra** docs site, a frontend route this env var does not affect.

8. **`make doctor` is host-only.** It validates `make dev` (local-Python)
   prereqs: pnpm, node, nginx on the host, plus `.env`/`config.yaml` at
   host-relative paths. None of those checks are useful for Docker
   production. To verify runtime health, look at gateway logs for
   `Application startup complete` and check
   `curl -u <user>:<pw> https://<your-domain>/setup` returns 200.

9. **AIO sandbox image** lives at
   `enterprise-public-cn-beijing.cr.volces.com/vefaas-public/all-in-one-sandbox:latest`.
   First pull from non-CN regions can be slow. Run `make docker-init` if you
   ever lose the local image (e.g., after `docker system prune`).

10. **Gateway image rebuilds on every `make up`.** Backend code is **not**
    bind-mounted; it's baked into the image. So any patch to
    `backend/packages/harness/deerflow/...` needs `make up` (which calls
    `docker compose build` + `up`). The only exceptions are `config.yaml`,
    `extensions_config.json`, and `skills/` — those *are* mounted from the
    host.

11. **Caddy `encode` must skip `/api/*` and `reverse_proxy` needs
    `flush_interval -1`.** Caddy's `encode gzip zstd` buffers compressed
    output until each chunk boundary; the gateway's SSE responses
    (`text/event-stream`) appear to hang for tens of seconds and then dump
    the entire result at once — visible to users as "moving dots, then a
    sudden big response." The Caddyfile must use a request matcher that
    excludes the `/api/*` surface from `encode`, and the `reverse_proxy`
    block must set `flush_interval -1` to forward each chunk immediately
    (matching the internal compose-nginx, which already does this with
    `proxy_buffering off` + `X-Accel-Buffering: no` on streaming routes).

    Working `/etc/caddy/Caddyfile` for this setup (replace placeholders):

    ```caddyfile
    your-domain.example {
        @encodeable {
            not {
                path /api/*
            }
        }
        encode @encodeable gzip zstd

        basic_auth {
            <user> <bcrypt-hash from `caddy hash-password`>
        }

        reverse_proxy 127.0.0.1:2026 {
            flush_interval -1
            header_up Host {host}
            header_up X-Real-IP {remote_host}
            header_up X-Forwarded-Proto {scheme}
        }
    }
    ```

    Generate the bcrypt hash once with `caddy hash-password` (interactive
    prompt — never pass `--plaintext` from your shell history). After
    editing the Caddyfile, reload with `sudo systemctl reload caddy`;
    Caddy's reload is graceful and never drops in-flight connections.

12. **`run_events.backend: db` is required for the chat-history UI.** The
    upstream default is `memory`, which keeps events only in-process. The
    frontend's `GET /api/threads/{id}/runs/{rid}/messages` endpoint reads
    from the `run_events` table, so with `memory` it always returns an
    empty list — the user's own prompt vanishes from the chat the moment
    the UI re-syncs from the server during a streaming run. Set
    `run_events.backend: db` to persist messages and traces into Postgres.

13. **The legacy `checkpointer:` section is required *in addition to*
    `database:`** for the LangGraph Store. Without it, the store falls
    back to `InMemoryStore` (the gateway logs `WARNING - No 'checkpointer'
    section ... Thread list will be lost on server restart`). The
    `database:` section drives application data only (runs, threads_meta,
    feedback, run_events). Both should point at the same Postgres:

    ```yaml
    checkpointer:
      type: postgres
      connection_string: $DATABASE_URL
    database:
      backend: postgres
      postgres_url: $DATABASE_URL
    ```

    psycopg (which the checkpointer + store use) reads `PGSSLMODE=require`
    from the env, so the URL still has no SSL query param.

14. **AIO sandbox provider stale-handle reuse — PARTIALLY FIXED as of
    `f401e7ba` (2026-06-11 sync).** The gateway keeps an in-process map of
    `thread_id → sandbox_id`. If the underlying sandbox container dies
    (idle eviction, OOM, `--rm` after exit, a host-level `docker rm`, or
    any DooD-side cleanup), a stale ID could be reused. Symptom when it
    bites: every subsequent tool call in that thread hangs ~120 s and then
    fails with
    `Failed to execute command in sandbox: [Errno 110] Connection timed out`,
    and the agent's reasoning loop keeps retrying, burning tokens.

    **Two timing windows — only one is now auto-healed:**

    - **Window A — container dies, then a *new* run/turn starts for that
      thread: FIXED.** `f401e7ba` added an `is_alive` health check
      (`docker inspect`, works for us via the docker.sock DooD mount, 5 s
      timeout, offloaded via `asyncio.to_thread`) to the two acquire-time
      reuse paths (`_reuse_in_process_sandbox` active cache,
      `_reclaim_warm_pool_sandbox` warm pool). A definitively-dead
      container is now evicted from the maps, destroyed, and recreated, so
      the next run no longer inherits a dead `sandbox_id`. **No manual
      `docker restart deer-flow-gateway` needed for between-run staleness
      anymore.** Our `GATEWAY_WORKERS=1` (single in-process map) is exactly
      the targeted scenario; the LGI batch (sequential thread-reusing runs)
      self-heals between runs.
    - **Window B — container dies *mid-run* (tool calls within an
      already-acquired run): NOT FIXED.** The hot tool path
      (`sandbox/tools.py` `_get_sandbox` / `ensure_sandbox_initialized` →
      `provider.get()`) is deliberately a lock-protected in-memory lookup
      with **no** health check (kept event-loop-safe; enforced by
      `test_get_uses_in_memory_registry_only`). With `lazy_init=True` a
      sandbox is acquired once at first tool use and reused via `get()` for
      the rest of the run, so a mid-run death still hangs that run ~120 s.
      Only the *following* run self-heals. **Manual gateway restart is now
      only needed to unblock a long-lived run mid-flight.**

    Diagnose:

    ```bash
    sg docker -c 'docker ps --filter name=deer-flow-sandbox --format "{{.Names}}: {{.Status}}"'
    # if empty AND the gateway log shows "Reusing in-process sandbox <id>"
    # for a thread that's stuck, you're in this state.
    ```

    Fix — restart **just the gateway**, not the full stack. That clears
    the in-process map without bouncing the frontend/nginx:

    ```bash
    sg docker -c 'docker restart deer-flow-gateway'
    ```

    `docker compose restart gateway` does NOT work outside of `make up` —
    it silently fails to substitute the volume specs (the env vars
    `deploy.sh` exports aren't present), prints `invalid spec:
    :/app/backend/config.yaml:ro: empty section between colons`, and
    leaves the gateway unchanged. Use plain `docker restart`.

    After the gateway restart, the next tool call from any thread spins
    up a fresh sandbox container automatically — no manual cleanup
    needed.

15. **AIO sandbox `/v1/shell/exec` runs as `uid=1000 (gem)`, NOT as root.**
    The container itself starts as root (visible from
    `docker exec <sandbox> id` → `uid=0`), but the shell-exec HTTP
    endpoint the agent actually uses runs commands as a non-root user
    `gem`. This trips up any operator who tests sandbox file access with
    `docker exec` and concludes "works fine" — the agent will still hit
    `Permission denied`. **Use the HTTP endpoint for any sandbox file/
    permission verification:**

    ```bash
    curl -sS -X POST -H 'Content-Type: application/json' \
      -d '{"command":"id; head -c 80 /mnt/user-data/uploads/<file>"}' \
      "http://127.0.0.1:<sandbox-host-port>/v1/shell/exec"
    ```

    The gateway by default writes uploaded files as root with mode
    `0600` (its own umask), so the sandbox user immediately gets
    `Permission denied` on `/mnt/user-data/uploads/*`. The agent then
    detours through `sudo cp /mnt/user-data/uploads/X /mnt/user-data/workspace/X
    && sudo chown $(whoami):$(whoami) /mnt/user-data/workspace/X` —
    which works but burns turns and triggers the audit middleware's
    medium-risk warning on every upload.

    **Upstream fix landed 2026-05-25 in `f9b70713`** — adds a
    `_make_file_sandbox_readable()` helper (sets `S_IRGRP | S_IROTH`
    on every uploaded file) and a `SandboxProvider.needs_upload_permission_adjustment`
    attribute so the local-filesystem provider can opt out cleanly.
    Any deployment current with upstream `main` (or any merge after
    `f9b70713`) gets this automatically — no local patch required.
    The previous `fix(uploads): chmod uploaded files to 0644` patch
    on this fork is now redundant; commit `f83611f1` removed our
    inline duplicate after the merge.

    For older deployments still on a pre-`f9b70713` snapshot, the
    one-off remediation that fixes already-uploaded files is:

    ```bash
    sg docker -c 'docker exec deer-flow-gateway sh -c \
      "find /app/backend/.deer-flow/users -path \"*/user-data/uploads/*\" \
       -type f -exec chmod 644 {} +"'
    ```

16. **`readabilipy`'s bundled Node deps aren't installed by `uv sync`.**
    The Python `readabilipy` package (used by `deerflow.community.jina_ai`
    as the local fallback when Jina's reader returns sparse content)
    ships an `ExtractArticle.js` that does `require('@mozilla/readability')`,
    `require('jsdom')`, and `require('minimist')`. None of those are pip
    dependencies — they're Node modules declared in a `package.json`
    *inside the venv* at `site-packages/readabilipy/javascript/`, and the
    package's documented install flow is `pip install readabilipy && cd
    .../javascript && npm install`. `uv sync` only runs the pip half,
    leaving an empty `node_modules/@mozilla/` directory. The visible
    failure is repeated `Cannot find module '@mozilla/readability'`
    tracebacks at WARNING level whenever the Readability.js fallback
    fires (typically alongside Jina `ReadTimeout` warnings on slow sites).

    This fork's `backend/Dockerfile` (commit `910d6b6d`) adds an explicit
    `npm install --omit=dev` step in the builder stage so the populated
    `node_modules` ships inside the venv copied to the runtime image. If
    you're deploying on a different fork or branch, either cherry-pick
    that change or hot-patch the running container (ephemeral — wiped on
    next rebuild):

    ```bash
    sg docker -c 'docker exec deer-flow-gateway sh -c \
      "cd /app/backend/.venv/lib/python3.12/site-packages/readabilipy/javascript \
       && rm -rf node_modules package-lock.json \
       && npm install --omit=dev --no-audit --no-fund"'
    ```

    To verify resolution works after either path:

    ```bash
    sg docker -c 'docker exec deer-flow-gateway node -e \
      "console.log(require.resolve(\"@mozilla/readability\"))"' 2>/dev/null
    # expect: /app/backend/.venv/.../node_modules/@mozilla/readability/index.js
    ```

17. **~~Managed Postgres resize / failover invalidates the gateway's psycopg
    connection pool.~~ RETIRED 2026-06-01** — fixed upstream by `031d6fbc`
    (PR #3226). The gateway now uses `AsyncConnectionPool` with
    `check_connection` + TCP keepalive, so dead idle connections are
    detected and replaced on checkout. No more manual `docker restart
    deer-flow-gateway` after DO Postgres maintenance / resize / failover.

    Historical detail preserved below for reference if the symptom ever
    recurs from a different cause:

    > When the DB host was resized (e.g. DO managed Postgres tier
    > change), maintenance-restarted, or failed over, existing TCP
    > connections from the gateway were dropped server-side. The
    > gateway's psycopg async pool did **not** auto-recycle dropped
    > connections — it handed stale handles to the next request, which
    > then raised `psycopg.OperationalError: the connection is closed`.
    > Symptoms were: HTTP 500 on `/api/threads/{id}/history` and other
    > DB-backed endpoints right after a Postgres maintenance event;
    > repeated `connection is closed` tracebacks in gateway logs;
    > `/api/health` still 401'd fine (no DB call) so naive uptime checks
    > didn't catch it. Manual fix was `docker restart deer-flow-gateway`
    > (no rebuild — pool reinit only). The Langchain checkpointer
    > auto-recovered on the next write; the app-level pool didn't —
    > hence the asymmetric failure mode.

18. **`DEER_FLOW_INTERNAL_AUTH_TOKEN` must be shared across gateway
    workers.** As of upstream #3184 (merged 2026-05-27), the gateway
    requires a stable internal auth token so channel workers handled by
    one Uvicorn worker can call internal APIs served by another. The
    canonical workflow is `scripts/deploy.sh`, which auto-generates the
    token and persists it to `$DEER_FLOW_HOME/.internal-auth-token` (or
    reuses an existing one). Symptoms of a missing or non-shared token:
    `403`/`401` on internal `/api/...` calls when channel workers fan
    out across multiple Uvicorn workers.

    If running `docker compose` directly without `deploy.sh`, you must
    set `DEER_FLOW_INTERNAL_AUTH_TOKEN` yourself (e.g.,
    `export DEER_FLOW_INTERNAL_AUTH_TOKEN=$(openssl rand -hex 32)`) —
    otherwise each worker process generates its own and inter-worker
    requests fail authentication.

19. **MCP HTTP/SSE transports cannot be session-pooled.** As of upstream
    #3203 (merged 2026-05-27), only `transport: stdio` MCP servers are
    wrapped with persistent-session logic. HTTP/SSE servers are returned
    unwrapped because their internal anyio TaskGroups can't be closed
    from a different async task — pooling them previously caused
    `anyioRuntimeError` on cleanup. If you add an HTTP/SSE MCP entry to
    `extensions_config.json` and see those errors, the fix is now
    automatic; no config change needed.

20. **`GATEWAY_WORKERS` must stay at 1 — do NOT raise it** (and never set `WEB_CONCURRENCY`, `DEER_FLOW_MULTI_INSTANCE` or a
    `deployment.multi_instance` block — upstream #6328's multi-instance startup gate, 2026-10-08). The gateway holds
    run state **in-process and per-worker**: `RunManager._runs` (each run's
    `asyncio.Task` + abort event) and the `MemoryStreamBridge` (per-run SSE
    event log) live in one worker's memory, and there is **no shared
    cross-worker stream bridge** *in our deployment* — our config sets no
    `stream_bridge` block, so we take the `memory` default (see note 20a for
    why the redis backend, which upstream shipped on 2026-07-04, is stripped
    rather than used). nginx round-robins with **no sticky
    sessions**, so with >1 worker a cancel/reconnect/SSE request has a high
    chance of landing on a worker that never saw the run → `cancel`/`join`
    return **HTTP 409 "not active on this worker"**, and an SSE reconnect
    subscribes to an empty stream and **emits only a 15s heartbeat, never an
    END (reconnect hangs)**. We ran the `:-4` default (4 workers) until
    **2026-06-10**, when upstream `05ae4467` (#3475) changed the compose
    default to `${GATEWAY_WORKERS:-1}`; merging it dropped us to 1 worker and
    eliminated the race (gateway memory fell ~662 MB → ~175 MB as a side
    effect). **`GATEWAY_WORKERS` is intentionally unset in `.env`** so we take
    that `:-1` default; a regression test (`test_compose_default_workers.py`)
    pins it. Scale a single worker with **more CPU/RAM**, not more workers.
    (Upstream's shared stream bridge, tracked in #3191, **has since shipped** —
    2026-07-04, `72f033fb`. Raising `GATEWAY_WORKERS` is therefore no longer
    *impossible*, just not free: it requires `stream_bridge.type: redis` (plus
    the `DEER_FLOW_STREAM_BRIDGE_REDIS_URL` env we still omit) on top of the
    redis container and `sandbox.ownership.type: redis` — and THOSE two are in
    place since 2026-10-03 for a different reason, see note 20a; the `redis`
    extra has always been in the image.) The LGI Stage-1 batch is unaffected by
    worker count (it uses `docker exec` → embedded `DeerFlowClient`, bypassing
    the HTTP/RunManager/StreamBridge path) — but SEVERAL such processes at once
    need the shared ownership store: note 20a.

20a. **The redis container: stripped 2026-07-04, PARTIALLY un-stripped 2026-10-03
    (sandbox OWNERSHIP store only — the stream bridge stays `memory`).**
    Upstream added a `redis:7-alpine` service on **2026-07-04** with #3191
    (`72f033fb`); we removed it the same day in `08a1a242`. Redis serves exactly
    two consumers in deer-flow, and **both are cross-process coordination
    primitives**: (1) the **stream bridge** (`runtime/stream_bridge/redis.py`) —
    a shared SSE event log so any gateway worker can serve a reconnect/cancel
    for a run started on another worker; and (2) **sandbox ownership**
    (`community/aio_sandbox/ownership/redis.py`) — so processes sharing one
    container backend don't adopt and idle-destroy each other's live sandboxes
    (#4206). We run one gateway worker in one instance (note 20), so (1) stays
    unneeded and stripped. **The trigger for (2) was reached on 2026-10-02 — not
    by workers or instances but by the WRI research batches** (PMI reference
    research, the LGI Stage-1 batch runs the same way): they run SEVERAL embedded
    `DeerFlowClient` processes at once (`docker exec … python -` inside the
    gateway container, one per thread), and every such process builds its OWN
    `AioSandboxProvider` (`get_sandbox_provider()` is process-local;
    `aio_sandbox_provider.py` `__init__` → `_reconcile_orphans()` +
    `_start_lease_renewal()`) against the SAME Docker backend. Under
    `sandbox.ownership.type: memory` each process's startup and 60-second
    reconciliation (`_cleanup_idle_resources` → `_reconcile_orphans`;
    `_adoptable_after_grace` short-circuits because `supports_cross_process` is
    `False`) adopted every running `deer-flow-sandbox-*` container it did not
    track — its peers' LIVE sandboxes — into its warm pool, then destroyed them on
    warm-pool eviction (`replicas: 4` is per process), idle expiry (600 s) or its
    own exit (`shutdown()` destroys every warm entry). Six concurrent research
    threads quarantined/destroyed each other's sandboxes; the batches have run ONE
    AT A TIME since. **Un-stripped (branch `redis-ownership` → `local-fixes`,
    `docker/docker-compose.yaml` + `scripts/deploy.sh`):** the `redis` service
    exactly as upstream carries it (`redis:7-alpine`, `deer-flow-redis`,
    appendonly, `redis-cli ping` healthcheck, `redis-data` volume,
    `restart: unless-stopped`), the gateway's `depends_on: redis: service_healthy`
    gate, and `redis` in the deploy script's `services` list. **Still stripped on
    purpose:** the gateway's `DEER_FLOW_STREAM_BRIDGE_REDIS_URL` env — set, it would
    make the ownership factory *infer* redis AND flip the stream bridge; instead
    `config.yaml` selects the ownership store EXPLICITLY (the `sandbox.ownership`
    stanza, "Instance config change — 2026-10-03" above) and the bridge keeps its
    `memory` default (`stream_bridge` block ABSENT from `config.yaml`, the bridge's
    own resolver reads only its section + that env). Resolution order in
    `ownership/factory.py`: an explicit `sandbox.ownership` section wins
    (`resolve_ownership_config`, lines 49–50), else `stream_bridge.type: redis`
    infers redis (52–55), else `DEER_FLOW_SANDBOX_OWNERSHIP_REDIS_URL` /
    `DEER_FLOW_STREAM_BRIDGE_REDIS_URL` infer it (57–60), else memory; the URL is
    `config.redis_url` → those two envs → `REDIS_URL` → `redis://localhost:6379/0`
    (line 68). **No Python is patched and no build arg changes**: `backend/Dockerfile`
    line 74 runs `uv sync --locked --extra redis …` UNCONDITIONALLY (comment at
    lines 57–59; `test_extension_dependency_sync.py` pins it), so redis-py (7.4.0
    today) has been in every image we ever built — the July sentence "`UV_EXTRAS`
    stays `postgres` so the redis extra is never installed" was wrong about the
    image; `UV_EXTRAS=postgres` itself is correct and unchanged. **The boot-log
    line** `Sandbox ownership store: redis (ttl=180.0s, renewal=30.0s)` is logged
    by the ownership factory when an `AioSandboxProvider` is BUILT. The gateway
    builds its provider LAZILY on its first sandbox acquire (nothing in the
    lifespan constructs it — the 2 Oct container logged no ownership line in 24 h
    of uptime), so right after `make up` the gateway log has NO such line; it
    appears after the first web-UI sandbox turn (3c). Each embedded batch process
    logs it to its own stderr at start — that is where the multi-process guarantee
    lives, and what the smoke asserts. **Failure modes (fail-closed by design,
    `ownership/base.py` lines 36–40):** with redis down or unreachable, `take()`
    raises `OwnershipBackendError` and the sandbox acquire FAILS
    (`_publish_ownership` is deliberately not fail-open) — every sandbox turn
    errors until redis is back; `Redis.from_url` is lazy, so the gateway still
    boots (the `depends_on` gate only orders container start, `restart:
    unless-stopped` brings redis back). Reap/adopt paths treat "unknown" as
    peer-owned (nothing is destroyed); renewal treats it as "retry next tick". A
    redis flush/restart is survived: a lapsed lease is re-established
    (`RenewOutcome.LAPSED`, not `LOST`), and reconciliation must see a container
    unowned for one full TTL before adopting it (`_adoptable_after_grace`).
    **The 3a check now asserts the OPPOSITE of before:** `deer-flow-redis`
    present and healthy (4 `Up`), the gateway environment WITHOUT
    `DEER_FLOW_STREAM_BRIDGE_REDIS_URL`, `sandbox.ownership.type == redis` by
    instantiation inside the gateway (the 3b probe records
    `sandbox_ownership_type`), the ownership line in the gateway log after the
    3c sandbox turn, and the two-process smoke
    `~/deer-flow-sync-backups/smoke_ownership_redis.sh` → `OWNERSHIP_OK`
    (sync-time carried-patch check: compose has the redis service and 0
    `DEER_FLOW_STREAM_BRIDGE_REDIS_URL`). **Rollback:**
    `python3 ~/deer-flow-sync-backups/config_edit_sandbox_ownership_redis.py --revert`
    (inode-preserving; the stanza is the only redis consumer — embedded processes
    pick up `memory` on their next start, the gateway on recreate), then
    `make down && make up`. The idle redis container is harmless and may stay; to
    drop it too (full revert, back to the 2 Oct compose) run, in this order,
    `python3 ~/deer-flow-sync-backups/config_edit_sandbox_ownership_redis.py --revert && git -C /home/brandon/deer-flow revert --no-edit 434b6574d6a583bac536205d6dae0fb45d59e282 && cd /home/brandon/deer-flow && make down && make up`
    — the stanza MUST be reverted before the compose revert, or every sandbox
    turn fails closed (a `sandbox.ownership: redis` stanza with no redis service
    makes every sandbox acquire raise `OwnershipBackendError`; `--revert` is
    idempotent, so it is safe to run first even when it already happened).
    Keep `stream_bridge` ABSENT from `config.yaml` either way. Runbook:
    `~/deer-flow-sync-backups/REDIS_OWNERSHIP_RUNBOOK.md`.

21. **The IM-channels subsystem is always wired in, even with zero channels
    configured — and it auto-creates 4 Postgres tables on boot.** As of the
    **2026-06-12** sync (upstream `aa015462`, #3487, user-owned IM channel
    connections), the gateway lifespan unconditionally calls
    `start_channel_service()` every boot and a `channel_connections` router is
    mounted at `/api/channels`. With **no IM channels in `config.yaml`** (our
    case — Playwright MCP only) this is **inert**: the boot log shows
    `Channel service started: {... all 7 providers enabled:false, running:false}`,
    no channel workers run, and the mutating `runtime-config` endpoints are
    **admin-gated** (`/api/channels/providers` returns 401 unauthenticated).
    The one real side effect: because we have a live DB engine
    (`run_events.backend: db`), `Base.metadata.create_all` **auto-creates 4 new
    empty tables** — `channel_connections`, `channel_credentials`,
    `channel_oauth_states`, `channel_conversations` — idempotently, with no
    alembic migration and no data. This is expected and benign; do **not**
    "clean them up." The same sync also **rescoped internal-token authz**:
    internal-token callers (which we don't use — they're for IM channel
    workers) are no longer exempt from the stateless-run thread-ownership
    guard, scoped instead to an `X-DeerFlow-Owner-User-Id` owner header that is
    ignored for all `system_role` `user`/`admin` (i.e. all our) traffic. Net
    security hardening; zero behavior change for the operator or the LGI batch.
    Keep the `channels`/`channel_connections` config blocks **absent** to keep
    the feature disabled.

## Tuning recommendations

These aren't required for a working deployment but are improvements
discovered during production hardening. They're separate from the gotchas
above because the upstream defaults work — these are just better.

### Temperature for research/analysis workloads (0.7 → 0.5)

The upstream `config.example.yaml` sets `temperature: 0.7` on every model
— a generic "creative but coherent" default tuned for chatbot breadth,
not for factual synthesis. For workloads dominated by deep research,
analysis, or forecasting, lower temperatures (0.3-0.5) reduce
hallucination by keeping the sampler on high-confidence completions.

The effect is muted on reasoning-enabled models — most of the sampling
diversity happens inside the thinking chain, and the final answer is
closer to deterministic regardless. (Anthropic deprecated `temperature`
entirely on Opus 4.7 for exactly this reason — see the Claude tuning
section above.) But the marginal accuracy gain is still real, and the
cost is nil.

This deployment runs `temperature: 0.5` across all six active models
(`deepseek-v4-pro`, `kimi-k3`, `qwen3.7-plus`, `qwen3.7-max`, `qwen3.8-max`,
`mimo-v2.6-pro`) since 2026-05-22 (MiMo added 2026-05-28; roster as of 2026-09-29 —
`qwen3.6-plus` removed and MiMo moved to v2.6-pro that day). If outputs start feeling flat or repetitive, bump back to
0.6-0.7 — there's no harm in iterating. The commented example blocks
in `config.yaml` for disabled models (Gemini, Claude, vLLM templates)
remain at the upstream 0.7 default as reference.

### Summarization trigger (15564 → 32000)

Upstream raised the default `summarization.trigger.tokens` from 15564 to
32000 in commit `a64a39db` (before v2.0-m1). For research, analysis, and
forecasting workloads on models with ≥32K context windows, the higher
threshold is unambiguously better:

- Summarization is a **lossy** operation — it compresses verbatim content
  into a summary, which means downstream tool calls can no longer quote
  exact passages from the source material.
- 15564 tokens (~12k words) fires summarization aggressively early.
  Research threads that pull a few full articles via `web_fetch` cross
  that line quickly, then operate on compressed memory for the rest of
  the run.
- 32000 tokens (~24k words) roughly doubles the verbatim retention
  window before compression. Models with 32K+ contexts (all four active
  on this fork) handle that easily.

Bump both fields together so the summarization input budget stays sized
to the trigger threshold:

```yaml
summarization:
  trigger:
    - type: tokens
      value: 32000          # was 15564
  trim_tokens_to_summarize: 32000  # was 15564
```

`summarization.*` is hot-reloadable per `CLAUDE.md`, but the
single-file bind-mount inode pin (gotcha #14) means a config edit via
write-and-rename effectively requires `make down && make up` to land.
Trade-off: slightly higher per-run token spend; meaningfully better
citation fidelity in long research threads.

### Jina `web_fetch` timeout (10 → 30)

The upstream `config.example.yaml` sets `timeout: 10` for the Jina reader
tool. JavaScript-heavy pages routinely take longer than 10s to extract,
causing roughly a 20% `ReadTimeout` rate in observed workloads. Bumping
to 30 drops the timeout rate to near-zero without measurable downside:

```yaml
- name: web_fetch
  group: web
  use: deerflow.community.jina_ai.tools:web_fetch_tool
  timeout: 30
```

### DeepSeek via native API instead of OpenRouter

OpenRouter's OpenAI-compatible passthrough strips the `reasoning_content`
field from DeepSeek's responses, which breaks multi-turn thinking — on
the second turn the DeepSeek API rejects the request because earlier
assistant messages are missing their required `reasoning_content`. The
fork ships `PatchedChatDeepSeek` (in `deerflow.models.patched_deepseek`)
which talks to DeepSeek's native API and preserves the field across
turns. To use it (substitute the DeepSeek model slug you want from
`https://api.deepseek.com/v1/models`):

```yaml
- name: deepseek-v4-pro
  use: deerflow.models.patched_deepseek:PatchedChatDeepSeek
  model: deepseek-v4-pro
  api_key: $DEEPSEEK_API_KEY
  timeout: 600.0
  max_retries: 2
  max_tokens: 32768
  supports_thinking: true
  supports_reasoning_effort: true
  when_thinking_enabled:
    extra_body:
      thinking:
        type: enabled
  when_thinking_disabled:
    extra_body:
      thinking:
        type: disabled
```

Add `DEEPSEEK_API_KEY=<key>` to `.env`. Kimi K2.6 and Claude Opus 4.7
don't have this issue with OpenRouter — they can stay on the
`langchain_openai:ChatOpenAI + base_url=https://openrouter.ai/api/v1`
pattern.

### Gemini 3.x via native Google API instead of OpenRouter

Same family of problem: Gemini 3.x thinking returns a `thought_signature`
on tool-call objects that the native API requires back on every
multi-turn request. OpenRouter's OpenAI-compatible passthrough drops
that field, breaking tool-using runs in Reasoning/Ultra mode. (Upstream
ships `deerflow.models.patched_openai:PatchedChatOpenAI` as a workaround
for OpenRouter-proxied Gemini — but using the native Google API is
simpler, since `langchain_google_genai:ChatGoogleGenerativeAI` handles
`thought_signature` correctly out of the box.)

```yaml
- name: gemini-3.1-pro
  display_name: Gemini 3.1 Pro Preview
  use: langchain_google_genai:ChatGoogleGenerativeAI
  model: gemini-3.1-pro-preview         # native slug, no provider prefix
  timeout: 600.0
  max_retries: 2
  max_output_tokens: 32768              # not max_tokens — Google SDK uses this name
  temperature: 0.7
  supports_thinking: true
  supports_reasoning_effort: true
```

Add `GOOGLE_API_KEY=<key>` to `.env`. `langchain_google_genai` (a hard
dep in `pyproject.toml`, already in the gateway image; no UV_EXTRAS
needed) auto-reads the key from the env var, so no `api_key:` field in
the config. Verify the key has access to the model with:

```bash
curl -sS "https://generativelanguage.googleapis.com/v1beta/models?key=$GOOGLE_API_KEY" \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print('\n'.join(m['name'] for m in d['models'] if 'gemini-3' in m['name']))"
```

### Claude via native Anthropic API + DeerFlow's ClaudeChatModel

DeerFlow ships a custom Claude provider
(`deerflow.models.claude_provider:ClaudeChatModel`) which subclasses
`langchain_anthropic.ChatAnthropic` and adds two material wins over the
OpenRouter passthrough:

1. **Prompt caching on by default** — the provider stamps
   `cache_control: { type: ephemeral }` on the system prompt, the 3 most
   recent messages, and the last tool definition. Long-running threads
   with stable system prompts then hit Anthropic's cached-input pricing
   (~90% discount on the cached prefix). Visible in `usage_metadata` as
   rising `cache_read` / `ephemeral_5m_input_tokens` over a conversation.
2. **Auto thinking budget** — when `thinking_enabled=true` (Reasoning,
   Pro, Ultra modes), 80% of `max_tokens` is automatically reserved for
   the reasoning chain. Avoids the manual `thinking.budget_tokens`
   tuning needed with raw `ChatAnthropic`.

It also transparently handles Claude Code OAuth tokens (`sk-ant-oat-…`)
if you ever paste one — auto-swaps `x-api-key` for `Authorization:
Bearer` and disables prompt caching (OAuth token's 4-cache-control limit).
For standard `sk-ant-api03-…` keys, normal `x-api-key` auth is used and
caching stays on.

```yaml
- name: claude-opus-4.7
  display_name: Claude Opus 4.7
  use: deerflow.models.claude_provider:ClaudeChatModel
  model: claude-opus-4-7                # native slug — dashes, not dots
  api_key: $ANTHROPIC_API_KEY
  default_request_timeout: 600.0        # NB: 'default_request_timeout', not 'timeout'
  max_retries: 2
  max_tokens: 32768
  supports_thinking: true               # toggles thinking_enabled, not budget
  supports_reasoning_effort: false      # see note below — Anthropic rejects it
  supports_vision: true
  enable_prompt_caching: true           # explicit (default true)
  auto_thinking_budget: false           # see note below — Opus 4.7 schema mismatch
```

Add `ANTHROPIC_API_KEY=<key>` to `.env`.

**Three Opus 4.7 quirks that older Anthropic configs got wrong** (each
returns HTTP 400 on the first call if you don't preempt it):

1. **No `temperature`** — Anthropic deprecated this on newer Opus/Sonnet/Haiku
   4.x. Requests with `temperature` return:
   `"temperature" is deprecated for this model.` Sampling diversity is
   driven by the thinking process now. Omit the field; the factory will
   not add a default.

2. **No `reasoning_effort` kwarg** — the DeerFlow UI sends an OpenAI-style
   `reasoning_effort: low|medium|high` based on the picked mode. The
   Anthropic SDK doesn't accept that param and raises
   `AsyncMessages.create() got an unexpected keyword argument 'reasoning_effort'`.
   Setting `supports_reasoning_effort: false` makes the factory strip the
   kwarg before invocation (see `backend/.../models/factory.py:113`).

3. **No legacy `thinking.type: enabled`** — Opus 4.7 changed the thinking
   API from `thinking: { type: enabled, budget_tokens: N }` to
   `thinking: { type: adaptive }` + `output_config: { effort: ... }`.
   Sending the old shape returns:
   `"thinking.type.enabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior.`
   The DeerFlow `ClaudeChatModel.auto_thinking_budget` was written for
   the old schema; **set `auto_thinking_budget: false` and omit the
   `when_thinking_enabled`/`when_thinking_disabled` blocks entirely**.
   Opus 4.7 will pick its own thinking budget adaptively. The trade-off:
   you lose UI-driven reasoning intensity control on Claude, but the
   model decides its own depth per prompt (which it's typically good at).

If a future DeerFlow update teaches `ClaudeChatModel` to emit the new
`thinking.type: adaptive` + `output_config.effort` shape, you can flip
`auto_thinking_budget` and `supports_reasoning_effort` back to `true`
and Claude will steer reasoning depth from the UI again.

### Qwen via Alibaba DashScope (OpenAI-compatible)

> **Recipe reference.** The blocks below use `qwen3.6-plus` as the worked example; the block SHAPE is what matters. As of
> 2026-09-29 the live roster carries `qwen3.7-plus` / `qwen3.7-max` / `qwen3.8-max` (all on the Bailian token-plan) and
> `qwen3.6-plus` is removed — see the gist's models table and the verbatim `config.yaml` copy there for the live entries.

DashScope's `compatible-mode/v1` endpoint accepts standard OpenAI-style
requests, so plain `langchain_openai:ChatOpenAI` with a custom `base_url`
works without any patched provider. The only quirk is the thinking
toggle: Qwen uses a top-level `enable_thinking: true|false` field
(passed via `extra_body`), **not** the OpenAI-style `reasoning_effort`
kwarg.

```yaml
- name: qwen3.6-plus
  display_name: Qwen3.6 Plus (DashScope)
  use: langchain_openai:ChatOpenAI
  model: qwen3.6-plus                        # stable production tag
  api_key: $DASHSCOPE_API_KEY
  base_url: https://dashscope-intl.aliyuncs.com/compatible-mode/v1
  request_timeout: 600.0
  max_retries: 2
  max_tokens: 32768
  temperature: 0.7
  supports_thinking: true
  supports_reasoning_effort: false           # Qwen uses enable_thinking, not reasoning_effort
  when_thinking_enabled:
    extra_body:
      enable_thinking: true
  when_thinking_disabled:
    extra_body:
      enable_thinking: false
```

Add `DASHSCOPE_API_KEY=<key>` to `.env`.

Quick verification recipe — list the slugs your key has access to:

```bash
curl -sS -H "Authorization: Bearer $DASHSCOPE_API_KEY" \
  https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print('\n'.join(m['id'] for m in d['data'] if 'qwen3' in m['id'].lower()))" \
  | head
```

**Multi-turn thinking works** through plain `ChatOpenAI` — verified in
production with 24 consecutive successful calls and `reasoning_tokens`
counts (102/145/171/270/125) across the conversation. Unlike DeepSeek,
DashScope does not require `reasoning_content` echoed back on
subsequent turns, so no `PatchedChatQwen` wrapper is needed.

**Tier / generation choice:**

- `qwen3.6-plus` (used above) — 3.6-generation mid-tier, stable
  production slug, faster and cheaper. Recommended default.
- `qwen3.6-max-preview` — 3.6 top-tier model but a `-preview` slug:
  Alibaba may rename or remove it without warning. Pin a dated suffix
  (e.g. `qwen3-max-2026-01-23`) if you want the heaviest 3.6 model with
  long-term slug stability.
- `qwen3.7-max` — newest top-tier (announced 2026-05-20). 1M-token
  context, AAII intel index 56.6 (+4.8 vs 3.6-max-preview), tuned for
  long-horizon agent tasks. The DashScope intl slug is `qwen3.7-max`
  **without** any `-preview` suffix (the `-preview` suffix is rejected
  by the API as of 2026-05-22) and no dated snapshot is published yet.
  Treat it as preview anyway — the slug can be renamed/removed
  underneath you. Once a dated variant ships (e.g.
  `qwen3.7-max-YYYY-MM-DD`), pin that instead. The block is identical
  in shape to `qwen3.6-plus` above — same `use:`, same `base_url`,
  same `enable_thinking` toggle. Verified end-to-end on this fork
  2026-05-22: model responds, returns `reasoning_content` and
  `completion_tokens_details.reasoning_tokens`.

Either way, the international DashScope endpoint
(`dashscope-intl.aliyuncs.com`) is what's used here; the mainland-China
endpoint (`dashscope.aliyuncs.com`) needs a different key. The two are
not interchangeable.

**`qwen3.8-max` — added 2026-08-03.** Same Bailian token-plan endpoint
and quota pool as the 3.6/3.7 family (`$BAILIAN_API_KEY`, no new key or
subscription). Config block is identical in shape to `qwen3.7-max`, with
one deliberate difference: `max_tokens: 65536`.

Everything about it was **probed against the live endpoint before the
config was written**, not inferred from the family:

- `/models` lists **both** `qwen3.8-max` and `qwen3.8-max-preview`. We pin
  the stable slug — so unlike `qwen3.7-max` (still preview-only), the
  rename/removal caveat above does **not** apply to 3.8.
- The `enable_thinking` toggle behaves exactly as in 3.6/3.7:
  `true` → `reasoning_content` populated, `false` → absent, clean content.
- ⚠ **Thinking is ON BY DEFAULT** — a call with no flag at all still
  returned `reasoning_content` (121 chars). Harmless through DeerFlow
  because the `when_thinking_*` blocks always send the flag explicitly,
  but it will surprise anything that calls this endpoint directly.
- **`max_tokens` ceiling is 65536**, double the 32768 the 3.7 entries use:
  131072 is rejected with `Range of max_tokens should be [1, 65536]`.
  Set to the true ceiling — it is a cap, not an allocation.

Verified end-to-end through `DeerFlowClient.chat()` (the path Stage 1
uses, not just curl): thinking-off → `Q38_OK`; thinking-on → correct
arithmetic; and a **sandbox tool-using turn** → `Q38_TOOL_OK`, since
model wiring errors frequently surface only once tools are in play.
`models[0]` is still `deepseek-v4-pro`, so the `#4540` "resolve `None` to
`models[0]`" path is unchanged.

⚠ `config.yaml` is **gitignored/instance-only**, so this model entry is
NOT in git and a droplet rebuild loses it along with the two pins —
re-add it from this section.

### MiMo (Xiaomi) via `PatchedChatMiMo` adapter

Xiaomi's MiMo reasoning model family (mimo-v2.6-pro / -flash / -pro-ultraspeed since
2026-09; earlier mimo-v2.5-pro, mimo-v2.5, mimo-v2-pro, mimo-v2-omni, mimo-v2-flash) returns `reasoning_content` in thinking mode and
**requires that field to be replayed on historical assistant messages** in
multi-turn agent/tool-call conversations. Standard `langchain_openai.ChatOpenAI`
drops the provider-specific field, causing HTTP 400 errors once tool calls
enter the conversation history. Upstream provides a dedicated adapter:

```yaml
- name: mimo-v2.6-pro                      # v2.5-pro until 2026-09-29
  display_name: MiMo V2.6 Pro
  use: deerflow.models.patched_mimo:PatchedChatMiMo
  model: mimo-v2.6-pro                      # Xiaomi: 1M context, 128K max output, $0.435/$0.87 per M tokens
  api_key: $MIMO_API_KEY
  base_url: https://api.xiaomimimo.com/v1
  request_timeout: 600.0
  max_retries: 2
  max_tokens: 32768                         # was 8192 — thinking tokens count against it (see "Tuning" #6)
  temperature: 0.5
  supports_thinking: true
  supports_vision: false
  when_thinking_enabled:
    extra_body:
      thinking:
        type: enabled
  when_thinking_disabled:
    extra_body:
      thinking:
        type: disabled
```

Endpoint selection by key prefix:
- `sk-...` keys (pay-as-you-go) → `https://api.xiaomimimo.com/v1`
- `tp-...` keys (Token Plan, regional) → `https://token-plan-cn.xiaomimimo.com/v1` (or other regional Token Plan URL)

Verified end-to-end 2026-05-28: API call returned both `content` and
`reasoning_content` fields with `completion_tokens_details.reasoning_tokens`
set, confirming thinking mode and the adapter wire-up.

`PatchedChatMiMo` is model-id agnostic — use the same `use:` line for every
MiMo thinking model entry, including subagent model overrides. The adapter
upstream PR was #3298 (merged 2026-05-28); requires this fork to be
current with that commit or later.

### Persistence config block (full reference)

Three sections must be present together for a fully-persistent deployment.
Cross-reference gotchas #3, #12, #13. Both `checkpointer:` and `database:`
point at the same Postgres URL — psycopg (used by checkpointer + store)
and asyncpg (used by SQLAlchemy engine) both read `PGSSLMODE=require`
from the env, so the URL stays SSL-param-free:

```yaml
checkpointer:                    # LangGraph state + Store (via psycopg)
  type: postgres
  connection_string: $DATABASE_URL

database:                        # DeerFlow app data (via SQLAlchemy + asyncpg)
  backend: postgres
  postgres_url: $DATABASE_URL

run_events:                      # chat-history surface — MUST be 'db'
  backend: db
  max_trace_content: 10240
  track_token_usage: true
```

## Postgres tables managed by DeerFlow

On a fresh deploy with both `database:` and `checkpointer:` configured plus
`run_events.backend: db`, the gateway's startup creates 11 tables in your
Postgres database:

| Source | Tables |
|---|---|
| DeerFlow (`database:` via SQLAlchemy) | `feedback`, `run_events`, `runs`, `threads_meta`, `users` |
| langgraph checkpointer (`database:` or `checkpointer:`) | `checkpoint_blobs`, `checkpoint_migrations`, `checkpoint_writes`, `checkpoints` |
| langgraph store (`checkpointer:` section) | `store`, `store_migrations` |

The langgraph migrations (both checkpointer and store) are **not idempotent**
across multiple uvicorn workers on a fresh DB — `GATEWAY_WORKERS=4` means
4 workers race to create the implicit row types, and 3 of them will crash
with `UniqueViolation` on `pg_type_typname_nsp_index`. The winning worker
creates the tables, the losers are auto-replaced by uvicorn, and steady-state
is reached. This is a known transient warning on first-ever start (you'll
see it for `checkpoint_migrations`, and again for `store_migrations` when
the `checkpointer:` section is first added); it is **not** a problem on
restarts where the tables already exist.

If you need a clean slate (e.g., schema drift after major upstream changes):

```bash
docker run --rm -e PGSSLMODE=require postgres:16-alpine \
  psql "$DATABASE_URL" \
  -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public; \
      GRANT ALL ON SCHEMA public TO public;"
```

## Safety termination handling

Upstream commit `be0eae98` (merged 2026-05-22) added
`SafetyFinishReasonMiddleware` to intercept AIMessages where the provider
stopped generation for safety reasons but still returned `tool_calls`.
Without it, LangChain's tool router executes those half-truncated tool
calls anyway (issue #3028) — the model says "I won't do this" while the
agent silently runs the partial `write_file` it emitted before refusing.

Built-in detectors cover:

- **OpenAI-compatible** `finish_reason='content_filter'` — DeepSeek, Kimi,
  Qwen (DashScope), OpenRouter, etc.
- **Anthropic** `stop_reason='refusal'`
- **Gemini** `finish_reason` in
  `SAFETY` / `BLOCKLIST` / `PROHIBITED_CONTENT` / `SPII` / `RECITATION` /
  `IMAGE_SAFETY`

**Default config — middleware is ON, no action needed:**

```yaml
safety_finish_reason:
  enabled: true        # default true
  # detectors: null    # default null = use the built-in set
```

When safety termination fires, the middleware:

- Clears structured `tool_calls` AND raw `additional_kwargs.tool_calls`/`function_call`
- Preserves `response_metadata.finish_reason` for downstream observers
- Stamps `additional_kwargs.safety_termination` for trace observability
- Appends a user-facing explanation to the message content
- Emits a `safety_termination` custom SSE event (live UIs reconcile any "tool starting…" indicator)
- Records a `middleware:safety_termination` row in `run_events` (offline audit)

**Audit query — which runs got safety-suppressed:**

```sql
SELECT run_id, created_at, content::json->>'changes' AS details
FROM run_events
WHERE event_type = 'middleware:safety_termination'
ORDER BY created_at DESC
LIMIT 20;
```

Tool *arguments* are deliberately excluded from the journal (the very text
the provider filtered would defeat the audit's purpose); the row records
the detector, the reason value, suppressed tool names/ids, and the
message_id.

**Customisation — extending the OpenAI detector for non-standard tokens:**

```yaml
safety_finish_reason:
  enabled: true
  detectors:
    - use: deerflow.agents.middlewares.safety_termination_detectors:OpenAICompatibleContentFilterDetector
      config:
        finish_reasons: ["content_filter", "sensitive", "risk_control"]
    - use: deerflow.agents.middlewares.safety_termination_detectors:AnthropicRefusalDetector
    - use: deerflow.agents.middlewares.safety_termination_detectors:GeminiSafetyDetector
```

Providing a `detectors:` list fully **overrides** the built-in set — to
disable the middleware entirely, use `enabled: false` instead of an empty
list.

## MCP servers

The runtime gateway image bakes Microsoft's [`@playwright/mcp`](https://github.com/microsoft/playwright-mcp)
plus Chromium so deployments can enable browser automation without
running a separate container. The package version and the browser are
pinned at image-build time in `backend/Dockerfile`:

- npm package: `@playwright/mcp@0.0.75` (override via
  `--build-arg PLAYWRIGHT_MCP_VERSION=<ver>`)
- Browser cache: `/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`)

To enable, add the entry to `extensions_config.json` (gitignored —
per-deployment state):

```json
{
  "mcpServers": {
    "playwright": {
      "enabled": true,
      "type": "stdio",
      "command": "npx",
      "args": ["@playwright/mcp@0.0.75", "--headless", "--isolated",
               "--no-sandbox", "--browser", "chromium"]
    }
  }
}
```

Flag rationale for the Docker runtime:

- `--headless` — no display server in the container
- `--isolated` — clean profile per session; sidesteps the persistent-profile
  lockfile conflict the upstream README warns about
- `--no-sandbox` — chromium's internal sandbox needs `CAP_SYS_ADMIN`
  which isn't granted by default; the gateway container is the security
  boundary, not the browser

DeerFlow loads MCP tools lazily on first agent use and watches
`extensions_config.json` via mtime polling, so the config entry itself
needs no restart. The chromium binary is baked at build time, though, so
**adding the dependency** (or bumping `PLAYWRIGHT_MCP_VERSION`) requires
`make down && make up`.

**Deferred-MCP-tool loading / `tool_search` is DISABLED here.** `config.yaml`
sets `tool_search.enabled: false`, so the whole deferred-tool subsystem
(the `tool_search` builtin, `DeferredToolFilterMiddleware`, `mcp_metadata`
tagging, `ThreadState.promoted`) is a runtime no-op for this deployment —
with a single Playwright MCP server, its tools load directly rather than
being deferred behind a search tool. Practical consequence for syncs:
upstream commits scoped to that subsystem (e.g. `d9f47249` #3342,
`2bbc7879` #3370, and the earlier deferred-tool work) are **inert for us**
and can be fast-tracked as low-priority once confirmed they don't touch
the eager tool-load or MCP-tag-on-load path. Re-evaluate only if we ever
flip `tool_search.enabled: true` (would be relevant only with many MCP
servers/tools where context-window pressure justifies deferral).

Quick sanity check that chromium launches and the MCP responds
(independent of the gateway agent path):

```bash
# 1. Write the JSON-RPC handshake payload (initialize + initialized + tools/list)
cat > /tmp/mcp-probe.jsonl <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
EOF

# 2. Pipe it into the MCP inside the gateway container
sg docker -c 'docker exec -i deer-flow-gateway \
  npx -y @playwright/mcp@0.0.75 --headless --isolated --no-sandbox \
      --browser chromium' < /tmp/mcp-probe.jsonl | head -5
```

Expect two JSON-RPC response lines — an `initialize` ack with
`serverInfo.name == "Playwright"`, then a `tools/list` reply carrying
23 tools (`browser_navigate`, `browser_click`, `browser_snapshot`,
`browser_take_screenshot`, `browser_evaluate`, etc.).

## Local patches currently carried on `local-fixes`

Authoritative list — regenerate the raw file set with
`git diff --name-only upstream/main...local-fixes`.

**Two runtime behaviour patches are carried: the loop-warning carry (the revert of upstream `80a71b09` since 2026-10-14;
since the 2026-12-18 sync 'variant B', see the note under the table) and the removal of
SandboxMiddleware's no-op model hooks (`67fd7694b`, since 2026-11-11; re-resolved at the 2026-12-18 sync)** (see "Runtime
behaviour" below). The two bug hotfixes we once had were absorbed upstream (see "Absorbed" below). Everything else
carried is **deployment config**, the **WRI re-skin**, or the fork-owned **chained `web_fetch`** module (its own section
above; upstream never writes that path). All of it can conflict, so treat this list as the checklist after every sync.

### Runtime behaviour
| Path | What we carry | Why |
| --- | --- | --- |
| `agents/middlewares/loop_detection_middleware.py` (+ `backend/tests/test_loop_detection_middleware.py`, one README line, one middleware `AGENTS.md` line) | **upstream `80a71b09` (#6804) REVERTED** (`05883116`, 2026-10-14): the two warn-level loop messages read "…Stop calling tools and produce your final answer now…" again; since the 2026-11-11 sync the file is upstream `a73a94a6a` with #6804/#7588's wrap-up block removed and our two warning texts restored, #7742's nested-JSON fix kept (blob `05756d92`; never `git checkout --ours` it — that drops #7742); the tests byte-identical to `89c9f087` (`2283ded7`) | #6804's "Stop calling <tool> and wrap up … first write what you have collected so far to that file" made qwen3.7-plus write a file after the per-tool frequency warning and then resume researching → `GraphRecursionError` at 500 (Suez, 14 Oct). Research tasks here answer inline and run without subagents. **After every sync:** `git log <old-main>..<new-main> -- backend/packages/harness/deerflow/agents/middlewares/loop_detection_middleware.py`; both `_WARNING_MSG` and `_TOOL_FREQ_WARNING_MSG` must still contain "Stop calling tools and produce your final answer now"; if upstream edits those lines again, keep ours and re-run the qwen3.7-plus chokepoint smoke. Drop the patch only after that smoke passes with upstream's text. |
| `backend/packages/harness/deerflow/sandbox/middleware.py` (+ `backend/tests/test_wri_sandbox_no_model_node.py`; skips added to `test_sandbox_prewarm.py`, `test_sandbox_middleware.py`, `test_bench_sandbox_prewarm.py`) | **upstream `16d36ccd2` (#6998)'s no-op `before_model`/`abefore_model` overrides DELETED** (`67fd7694b`, 2026-11-11), with the unused `start_sandbox_prewarm` import; the 7 upstream prewarm tests that need the hooks are skipped (one hangs without them) | with `sandbox.prewarm` off the hooks do nothing but add one graph step per research round (13 → 14; about 7 % fewer rounds at our recursion limits). The WRI test is a tripwire that fails if upstream's hooks come back; never set `sandbox.prewarm` while this is carried (it would be silently inert). **After every sync:** the step-3b 0052 probe must report no SandboxMiddleware model hooks. |
| `backend/packages/harness/deerflow/community/wri_chained_fetch/` (+ `backend/tests/test_wri_chained_fetch.py`) | the chained `web_fetch` (Jina → Firecrawl → Tavily) | fork-owned and additive — see "WRI chained `web_fetch`" above |

**Since the 2026-12-18 sync (pin `55576b218`):** the loop row is **variant B** (loop blob `42890c07`; its test `560bb435`;
the tripwire `test_wri_loop_frequency_stop.py` `247c8aff`), a partial revert of upstream #8248 (`25a744a99`): warn after 30
calls of one tool type with our two texts, stop at 50, `frequency_action: warn_and_stop` (probes: warned after 30,
forced_stop, 49 tools, loop_capped; pure upstream: GraphRecursionError at 500). Upstream's INFO line 'Tool frequency
metric reached' carries `{"action": "observe_only"}` by design — never gate on it; the real signals are the WARNING
'Tool frequency warning' and the 'hard limit reached' lines. Upstream's docs (README index, docs/guide/sandbox.md,
backend/docs/LOOP_DETECTION.md) describe wrap-up / observe-only behaviour this build does not do. The SandboxMiddleware
row: a new conflict at this pin, resolved to blob `54f7301f`; 13 graph steps per research round (pure tip 14), no
recursion-limit change. The chained-fetch row: + `max_age=0` on the Firecrawl rung (`7f807729d`).

### Deployment / infrastructure
| Path | What we carry | Why |
| --- | --- | --- |
| `docker/docker-compose.yaml` + `scripts/deploy.sh` | **redis PARTIAL strip** (since 2026-10-03): the `redis` service, its volume, the gateway `depends_on` gate and the deploy `services` entry are back exactly as upstream carries them; still stripped = the gateway's `DEER_FLOW_STREAM_BRIDGE_REDIS_URL` env (stream bridge stays memory); the provisioner stays gated off | the embedded multi-process research batches need the cross-process sandbox ownership store (`#4206`, observed 2026-10-02). **Full rationale, resolution order, failure modes, rollback: note 20a.** History: stripped `08a1a242` 2026-07-04 (same day upstream's `72f033fb`/#3191 added the service); ownership un-strip 2026-10-03 (branch `redis-ownership`) |
| `backend/Dockerfile` | **readabilipy JS deps** + **Playwright MCP + chromium** (`PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`, ~656 MB) | web-extraction + browser automation for the research path |
| `scripts/deploy.sh` | our deploy wrapper | instance-specific |
| `backend/scripts/schema_sync.py` | schema-drift **read-only sentinel** (`5e75178e`) | alembic OWNS DDL; this only *reports* drift |

⚠ `.env` also carries `UV_EXTRAS=postgres` (gitignored, so it is NOT in the diff above — restore it by hand
if the file is ever recreated). `config.yaml` is likewise gitignored/instance-only (models incl. `kimi-k3`) **and, since 2026-09-29, carries the LOAD-BEARING `lead_prompt_overlay.append` block = the `<language>` rule
(moved out of `prompt.py`, see "Moved to instance config" below). If `config.yaml` is ever rebuilt from the example the
language rule is GONE until that block is restored — copies in `~/deer-flow-sync-backups/*/config.yaml`.**
**Since 2026-11-11 `config.yaml` also carries `harness_guard:` / `enabled: false` — upstream's default is `true` (a
`config.yaml` rebuilt from the example switches HarnessGuard ON silently); the step-3b 0052 probe asserts it off; re-enable
only after a deliberate qwen3.7-plus chokepoint smoke (review-a73a94a6a).**

### WRI re-skin (the recurring conflict surface)
| Path(s) | What we carry |
| --- | --- |
| `(auth)/login/page.tsx`, `(auth)/setup/page.tsx`, `(auth)/layout.tsx` | maroon `#7b1e2b` WRI skin + logo; **grafted upstream logic lives here too** — the remember-me control and `#4371`'s `setupStatusPhase` / `unavailable` mode |
| **`core/i18n/locales/en-US.ts` + `zh-CN.ts`** | **"WRI AI", not "DeerFlow" — tally = lines containing 'WRI AI': 47 en / 46 zh (18 Dec 2026; 45 / 44 from 14 Oct); keepers 'DeerFlow' 3 + 3** (history: 29 en + 28 zh; `8f25c2cf`/`448ec920` + 2026-08-24 sync added 4/locale: MCP-task retry strings `#4833`/`#4963`, scheduler queue text `#4918`) — notification, channels, memory, IM-bot blurbs, Lark-OAuth flow, skill install, shortcuts, agent save/load, SSO notice, remember-me, notification `testTitle`. Plus the disclaimer → `AI can make mistakes` (`be0139fa`) |
| `core/agents/api.ts`, `core/sidecar/context.ts` | the two non-locale "DeerFlow" → "WRI AI" strings ("Could not reach the WRI AI backend.", the side-conversation "current WRI AI chat") |
| `workspace/workspace-nav-menu.tsx` | nav **de-branding** — deerflow.tech / GitHub / issues / mailto links + the About item + Bug/Globe/Info/Mail/Github icons removed |
| `workspace/workspace-header.tsx`, `workspace-container.tsx`, `settings/settings-dialog.tsx` | WRI chrome |
| `settings/about-content.ts`, `about.md` | WRI About page — **deliberately credits** "WRI AI runs on the open-source DeerFlow framework from ByteDance" (correct attribution for MIT-licensed upstream work — do NOT strip) |
| `app/page.tsx`, `app/layout.tsx`, `components/landing/**` (12 files) | WRI landing page |
| `frontend/public/wri/**`, `robot/**`, `favicon.ico` (20 assets) | WRI icons/manifest |

**DELIBERATELY NOT rebranded in either locale:** `officialWebsite`, `githubTooltip`, `visitGithub` — they
factually reference `bytedance/deer-flow`, and their nav entries are already removed.

**Post-sync checklist for the language rule:** the 3b probe must report `language_block_in_template: false` and
`language_overlay_rendered_count: 1` (the rule lives in `config.yaml`, not in git).

**Post-sync checklist for the re-skin:** upstream edits these files often (they conflicted on 07-19 and
07-26). After any sync that touches them: re-apply, rebuild, then verify —
`grep -c DeerFlow frontend/src/core/i18n/locales/{en-US,zh-CN}.ts` should be **3 each**, and
`/login` + `/setup` must return 200 with WRI branding and zero `deerflow.tech` references.

### Moved to instance config (no longer a source patch)
- **`lead_agent/prompt.py` `<language>` block → `config.yaml` `lead_prompt_overlay.append` (2026-09-29, upstream `#5794`).**
  Byte-equivalence was proven on the live container BEFORE the switch: upstream's template + the overlay renders the
  identical 25,543-char prompt with the block moved from after `</role>` to the very end (exactly one occurrence).
  The 3b probe now asserts `language_block_in_template: false`, `language_overlay_rendered_count: 1`,
  `language_overlay_at_end: true`, `lead_prompt_overlay_append_set: true`. No backend patch is carried for the
  `<language>` rule any more. (Backend files carried today: the `80a71b09` revert — "Runtime behaviour"; the fork-owned
  `wri_chained_fetch` module; the SandboxMiddleware hook removal `67fd7694b` (since 2026-11-11); `backend/Dockerfile`;
  `backend/scripts/schema_sync.py`.)
  ⚠ DUPLICATE trap of the FOWNER kind: should upstream ever ship its own `<language>` block in the template, the
  rendered prompt would carry two — the probe's count=1 assertion is the tripwire.
  **Restoring the block after a config.yaml loss:** the exact text is in git history —
  `git show 9fd8b397:backend/packages/harness/deerflow/agents/lead_agent/prompt.py | grep -A2 '<language>'` — put it
  under `lead_prompt_overlay:\n  append: |-` (4-space indented) at the end of `config.yaml`, then `make down && make up`
  and re-run the 3b probe (`language_overlay_rendered_count: 1`). Backup copies: `~/deer-flow-sync-backups/*/config.yaml`.

### Absorbed upstream (no longer carried)
- `.dockerignore` — our `backend/.deer-flow/` exclude was absorbed **2026-08-21** by upstream `#4853`; only a comment line
  saying so is still carried (the 08-21 record's "now reads 'excludes docs/' only" is outdated — docs/ is upstream's too).
- `stop_grace_period: 30s` on the gateway (`809dbd67`, June; never listed in the carried table) — absorbed **2026-10-08**
  by upstream `#6347` (`063383d9`): `stop_grace_period: 90s` + uvicorn `--timeout-graceful-shutdown 10` (shutdown now needs
  ~71 s incl. the 30 s memory flush; 30 s would SIGKILL it). The TEXTUAL merge kept BOTH keys and compose refused the file
  (`mapping key "stop_grace_period" already defined`) — a merge-tree-invisible conflict; ours deleted in merge `523e5acd`.
  `make down` and gateway restarts can now take up to 90 s.
- `--cap-add=FOWNER` in `community/aio_sandbox/local_backend.py` (`47fbb879`, 2026-08-28) — absorbed
  **2026-09-05**: upstream `#5163` (`83cb6767`) adds CAP_FOWNER to the default startup allowlist with a
  regression test + CI smoke against the exact 1.11.0 image. The clean merge briefly left a DUPLICATE
  `--cap-add=FOWNER` (ours + theirs) — removed in the follow-up commit; **the carried-patch table is now EMPTY.**
- `fix(task_tool): handle AsyncCallbackManager in _find_usage_recorder` — absorbed 2026-05-21 (merge into
  `e93f6584` introduced an equivalent `isinstance(BaseCallbackManager)` check).
- `fix(uploads): chmod uploaded files to 0644 so sandbox user can read` — absorbed 2026-05-25 (upstream
  `f9b70713` added `_make_file_sandbox_readable()` plus a clean `SandboxProvider` opt-out; our follow-up
  `f83611f1` removed the redundant inline chmod).

(History — sync of 2026-08-12; the newest record is the dated log, see the pointer at the top of 'Upstream sync workflow'.) Sync: **2026-08-12** — **32 commits (`480a3757`→`88252e9b`), 2 conflicts (i18n locales), ⚠ FIRST MIGRATION SINCE JUNE (`0011_mcp_tasks`), ~120 files.** Merges `3024bff7` + Dockerfile fix. Reviewed by a 20-agent workflow (7 areas, all MEDIUMs adversarially confirmed).

- **`0011_mcp_tasks` applied cleanly at boot** (`branch=versioned -> upgrade head (0011_mcp_tasks)` in the log): pure additive CREATE (one table + 7 indexes, idempotent, linear from `0010`). The durable-task runtime behind it is **gated `mcp_tasks.enabled` default false** (== example, silent-default satisfied; verified by instantiation) with zero write callers and an empty driver registry — table exists, 0 rows. `checkpoint-postgres` 3.1.0→3.1.1 verified **schema-identical against the library** (10-entry MIGRATIONS list at both tags). **3b head expectation is now `0011_mcp_tasks`.**
- **i18n: the graft was BUILD-MANDATORY, not cosmetic** — `#4703` added 11 REQUIRED `Translations` fields (auto-merged); the 2 conflicts were adjacent-line buzz/telegram insertions (keep-OURS + graft). **4 new values rebranded** (`changeAppDescription` en/zh, buzz description en/zh) → **tally now 32 en / 31 zh**; ALSO patched the two DeerFlow literals `#4727` hard-coded into `translations.test.ts` — the 2026-08-05 dangling-test lesson applied AT MERGE TIME.
- ⚠⚠ **NEW 3c BROWSER ASSERTION CAUGHT A LATENT BREAK: the playwright MCP's browser was unusable** — every browser call failed `Browser "chrome-for-testing" is not installed` while `chromium-1234` sat unused. **Mechanism: `@playwright/mcp@0.0.75` bundles its OWN playwright (1.61.0-alpha) whose browser registry ≠ the build installed by the UNPINNED stable `playwright` in the Dockerfile.** Unknown how long latent — no prior smoke exercised a browser tool (the #4512 lesson generalises: probe every tool CLASS, not just the ones the pipeline uses). **Fixed durably in `backend/Dockerfile`** (install via the MCP's own `install-browser chrome-for-testing` entry point so the registry always matches) + rebuilt. **Proven at the layer that changed**: direct launch with the bundled playwright → `LAUNCH_OK title=WRI AI — Intelligence Assistant by World Research Institute`. Agent-driven browser runs remain model-dependent (qwen sometimes prefers web_fetch; one forced deepseek run looped) — the infra layer is certified, the web-UI Browser panel deserves an owner eyeball.
- **`#4758` subagent isolation verified live**: `SUBAGENT_OK 221` on a real delegated run — registry keys changed internally, model-visible contract byte-identical (it *closes* a cross-run collision). `#4657` also ends a false "Artifact delivery incomplete" class under always-on `#4494`, and its **60s MCP bring-up bound now applies to our live playwright server** (boot log clean, no skip lines). Todo-middleware fix is plan-mode-only (not our chain). Honcho/OpenViking purely additive (DeerMem untouched; new pinned dep `langchain-openviking` rides the image). Channels/TUI/dev commits dead code.
- **Verified (all green, re-certified on the FINAL containers after the browser-fix rebuild):** 3a boot clean, 0 tracebacks, migration applied → **3b** `schema in sync`, head `0011_mcp_tasks`, `mcp_tasks` table present (0 rows), all invariants unchanged (7 models, `qwen3.8-max` present, `mcp_tasks.enabled False`) → **3c** thread-id accept/reject, `chat()` ×3, UAE e2e, sandbox bash, present_files, **subagent smoke (new)**, **browser-launch probe (new)** → landing 12 WRI markers / 0 DeerFlow, `/showcase/not-a-demo` 404, **2951 `WRI AI` in bundle**, `/api/models` 401, `/docs` 404, loopback bind, public 401.
- **Carried patches:** i18n **32 en / 31 zh** (tally UPDATED this sync), nav 0, hero 0 Galaxy, deleted sections absent, redis-strip intact, `.env` intact, all 3 instance `config.yaml` items, **Dockerfile playwright patch EVOLVED** (browser-channel fix is now part of the carried patch). Backup: `~/deerflow-syncbak-20260812-063459/` (incl. `.env` — ⚠ plain `ls` hides dotfiles; verify backups with `ls -la`).

Earlier upstream sync: **2026-08-05** — **12 commits (`bf2cb19c`→`480a3757`), 1 conflict, MIGRATION-FREE (head stays `0010`), 92 files.** Merge `6834965a`. Reviewed by a 12-agent workflow (7 areas, adversarial verify on every HIGH/MEDIUM; 2 findings REFUTED into corrected forms, both mattered).

- **The conflict:** `case-study-section.tsx` modify/delete — `#4635` modified it, our re-skin deleted it. Keep-OURS (`git rm`); safe because `git grep` finds **zero** `CaseStudySection` references anywhere on `local-fixes`. The recurring `landing/` conflict surface again.
- 📌 **The review's real catch was PRE-EXISTING, not in this range: our tree had carried two DANGLING TESTS of the upstream landing since the `#4622` merge (2026-08-02)** — `tests/unit/components/landing/case-study-section.dom.test.tsx` (imports the deleted section → `pnpm test`/`check`/`tsc` fail) and `tests/unit/components/ui/animation-scheduling.test.ts` (readFileSync-asserts Galaxy/whats-new/skills patterns on files we re-skinned/deleted — all 3 cases fail by design). **Three syncs built green over them because the Docker build only runs `pnpm build`** — deploy-path safety held empirically, but the module test suites were broken. Both removed in the merge commit. ⚠ **LESSON: when deleting an upstream file, sweep for its TEST files too — including path-string consumers (`readFileSync`), which a module-import grep misses.** (A first-pass agent claimed "sole importer is page.tsx" off a grep scoped to `frontend/src`; the verify pass caught it by unscoping the grep.)
- **`#4636` middleware plugin foundation** — gated OFF: `AppConfig.plugins` defaults `[]`, loading only inside gateway `create_app()`; the embedded client sits on `EMPTY_EXTENSIONS`. **Verified by instantiation, not config dump** (per the `#4638` lesson): `get_loaded_extensions()` → `LoadedExtensions`, `has_middleware_contributors False`, `needs_task_store False`, `plugins: []`. Note: both middleware builders now route through `compose_with_extensions` unconditionally — same semantics, but new code on every `chat()`; covered by the 3c smokes. `plugins` is STARTUP_ONLY (restart, not reload). New `deerflow-extension-api` workspace package is a hard import from `deerflow.config` — **in-image verified** (`API_VERSION 0.1.0`); ⚠ the HOST `backend/.venv` lacks it, so host-side `.venv/bin/python` probes importing `deerflow.config` will fail until `uv sync` — all our routine probes are `docker exec`, so inert.
- **`#4677` presented-files runtime user** — the always-on `#4494` path. Embedded-path resolution provably lands on `'default'` (every branch falls through to `get_effective_user_id`). **Smoked end-to-end**: a run wrote `/mnt/user-data/outputs/pf_probe.txt`, called `present_files`, run completed, artifact verified **on disk in the default bucket**.
- **`#4668` sanitize**: str fast-path unchanged; LGI sends plain strings; channels (the emitters of list-form bare strings) disabled. **`#4615` recursion-limit**: CLI-only, embedded kwarg plumbing untouched — LGI's `recursion_limit=250/500` unaffected. **`#4649` Buzz/Nostr**: lazy registry; `coincurve` is an unused optional extra (`UV_EXTRAS=postgres` unchanged); config default `enabled:false` matches example (no silent drift; `config_version` 32→33, warn-only as always). **`27648137`**: dev-script only, no compose/Makefile/deploy.sh collision.
- **cryptography 49→50 (major)**: imported at gateway boot via `channel_connections` (Fernet) even with channels off. Boot clean + explicit probe: **`cryptography 50.0.0` Fernet roundtrip OK**.
- **New public `/showcase/[thread_id]` routes**: static demo data only (13 allowlisted DeerFlow-branded ids, no backend calls, `dynamicParams=false` — unknown id → **404 verified**). Orphaned in our tree (nothing links to them) and behind the Caddy 401 front door; kept to minimize divergence. Delete `frontend/src/app/showcase/` later only if DeerFlow-branded content on the WRI host becomes unacceptable.
- **Verified (all green):** 3 containers, 0 tracebacks, startup complete → **3b** `schema in sync`, head `0010`, all invariants unchanged (consolidation/injection/authz/scheduler off, `retrieval_adapter ''`, sandbox `1.11.0`, `checkpoint_channel_mode full`, 7 models, `qwen3.8-max` present, `plugins []`) → **3c** thread-id accept(64)+reject(65), `chat()` ×3 `CHAT_OK`, UAE e2e `UAE_THREAD_OK`, sandbox bash `COUNT=3`+`2:beta`, **present_files probe OK (new)** → landing 12 WRI markers / 0 DeerFlow / 0 Galaxy, `/login`+`/setup` WRI-branded, 2931 `WRI AI` in bundle, `/showcase/not-a-demo` 404, `/api/models` 401, `/docs` 404, loopback bind, public 401.
- **Carried patches:** i18n 30/29, nav 0, hero 0 Galaxy, deleted sections absent, redis-strip (compose + deploy.sh) intact, `.env` intact, all 3 instance `config.yaml` items present. Backup: `~/deerflow-syncbak-20260805-010133/`.

Earlier upstream sync: **2026-08-03** — **7 commits (`c0f1cfef`→`bf2cb19c`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0010`), 36 files.** Merge `b46bac1d`.

- **`#4638` `feat(checkpoint): checkpoint history cache` was the one commit worth real scrutiny** — it lands on our persistence path, ships a `checkpoint_cache/redis.py` (we are redis-stripped), and edits `config.example.yaml`. Exactly the shape of the trap in item 9 ("a new-package commit is NOT automatically additive — diff the SHARED files"). **INERT for us, verified four independent ways:** (1) the gate is real in code, not just the comment — `async_provider.make_checkpointer` wraps only `if mode == "delta"`, and its fallback when nothing is frozen is literally `"full"`; **our runtime mode is `full`**. (2) `config/database_config.py` is **PURELY ADDITIVE — 0 removed/changed lines**, so no pre-existing default moved. (3) the redis client is imported **lazily inside `_create_client`**, never at module level, and `REDIS_URL` / `DEER_FLOW_CHECKPOINT_CACHE_REDIS_URL` are unset in both `.env` and the container. (4) ⚠ **the decisive check — `database.checkpoint_cache` DOES now materialize with its default `type: memory`** (the new `CheckpointCacheConfig` has defaults), which reads alarmingly in a config dump; so rather than reason about it I asserted the live object: **`make_checkpointer(cfg)` yields a raw `AsyncPostgresSaver`, NOT a `CachedHistorySaver`.** 📌 **A materialized config default is NOT evidence a feature is active — instantiate the real object.**
- **`config_version` 31→32** — `_check_config_version` only WARNs when the user's version is lower; we have sat at `config_version: 9` for months, so this is a pre-existing no-op, not a new condition.
- **`#4647`** (keep inline-code `<think>` pairs in content, restore copy for reasoning-only turns) touches `core/messages/utils.ts` — **genuinely useful to us**: our qwen models emit `reasoning_content`, and a reasoning-only turn previously lost its copy button. **`#4634`** scopes artifact full-previews to their thread (a real cross-thread leak fix). **`#4639`**/**`#4643`** are composer/chat-sort UX. **`#4645`**/**`#4644`** are test-only — `#4645` is mildly notable in that a backend test was reading the real local `config.yaml`; test isolation only, no runtime effect.
- **Verified (all green):** 3 containers, **0 tracebacks**, startup complete → **3b** `schema in sync`, head **`0010_run_cancel_request`**, `consolidation_enabled False`, `injection_enabled False`, `retrieval_adapter ''`, `authz.enabled False`, `scheduler.enabled False`, sandbox `1.11.0`, ownership unset→memory, **`checkpoint_channel_mode: full`**, **live checkpointer `AsyncPostgresSaver` (unwrapped)**, 7 models / `models[0]=deepseek-v4-pro` / **`qwen3.8-max` present** → **3c** thread-id accept(64)+reject(65), `chat()` ×3 `CHAT_OK`, **UAE e2e `UAE_THREAD_OK`**, sandbox bash `COUNT=3` + `2:beta`, **qwen3.8-max re-smoked (thinking off/on + a sandbox tool turn)** → landing 200 / 12 WRI markers / 0 DeerFlow / 0 Galaxy, `/login` + `/setup` 200 WRI-branded, 2918 `WRI AI` in the built `.next`, `/api/models` 401, `/docs` 404, loopback bind, public **401**.
- **Carried patches:** i18n 30/29, nav 0, hero 0 Galaxy, 3 deleted sections absent, no redis service, `.env` intact, and **all 3 instance-only `config.yaml` items** (both pins + the `qwen3.8-max` entry). Backup: `~/deerflow-syncbak-20260803-130337/`.

Earlier upstream sync: **2026-08-02 (later)** — **2 commits (`cd8825b0`→`c0f1cfef`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0010`), 6 files / +266−29.** Merge `32bed127`. The quietest range in weeks.

- **`#4633` `fix(channels)`: offload outbound attachment file IO** (feishu/telegram/wecom) — **inert: channels are `<none / disabled>` at runtime**, confirmed by loading the real config rather than reading `config.yaml`.
- **`#3396` `fix(frontend)`: hide stale follow-up chips while a turn is streaming** — composer-only (`input-box.tsx`). A genuine web-chat fix (a message sent before the previous response finished left the old chips overlapping the input box, and a user-stopped turn no longer generates follow-ups). The LGI pipeline uses the embedded `chat()` path, so it never sees this.
- **Clean merge-tree was CORROBORATED, not trusted** (per the `#4618` lesson): `git diff main..local-fixes` is **empty for all 4 touched source files**, so none of them carries a WRI patch and there is no re-skin surface for a semantic conflict to hide in. Yesterday's conflict surfaces (`landing/`, i18n locales) are not in the range at all. No `.env`/compose/`config.example.yaml` changes either, so neither the `PORT`-expansion trap nor the silent-default rule applies.
- **Verified (all green):** 3 containers up, **0 tracebacks**, `Application startup complete` → **3b** `schema in sync — no missing columns`, head **`0010_run_cancel_request`**, `consolidation_enabled False`, `injection_enabled False`, `retrieval_adapter ''`, `authz.enabled False`, `scheduler.enabled False`, sandbox pinned **`1.11.0`** → **3c** thread-id accept(64)+reject(65), `chat()` ×3 **`CHAT_OK`**, **UAE e2e `UAE_THREAD_OK`** (the `#4589` regression guard — now a permanent 3c assertion), sandbox bash **`COUNT=3` + `2:beta`** → landing 200 / **12 WRI stat markers, 0 DeerFlow, 0 Galaxy**, `/login` + `/setup` 200 WRI-branded, **2918 `WRI AI` in the built `.next`**, `/api/models` 401, `/docs` 404, loopback-only bind, public **401** through Caddy.
- **Carried patches:** i18n **30 en / 29 zh**, nav 0 hits, hero 0 Galaxy, 3 deleted sections still absent, no redis service, `.env` + both `config.yaml` pins intact. Instance backup: `~/deerflow-syncbak-20260802-020307/`.

Earlier upstream sync: **2026-08-02** — **10 commits (`8234370a`→`cd8825b0`), ⚠ 6 CONFLICTS (all our carried WRI landing re-skin vs `#4622`), MIGRATION-FREE (head stays `0010`), 153 files.** Merge `5012a0e0`.

- ⚠⚠ **`#4589` thread-id validation BROKE THE LGI PIPELINE — caught and fixed BEFORE merging.** New `backend/packages/harness/deerflow/utils/thread_id.py` enforces `^[A-Za-z0-9_-]{1,64}$` via `validate_thread_id()`, called from `DeerFlowClient._stream_without_trace_context()` — i.e. the path **both `chat()` and `stream()` take** (`chat()` → `stream()` → `_stream_without_trace_context()`). **Confirmed empirically, not by code reading:** ran the real upstream module against **320 recorded thread ids** → **315 pass / 5 fail, every failure United Arab Emirates** (65–66 chars, because `lgi-pipeline-{iso}-united-arab-emirates-{model}-{epoch}` overruns). It fails **every run, deterministically**, and raises `ValueError` on the first turn — loud, not silent, so the blast radius is one country's Stage 1, re-runnable after a fix. Fixed in `~/lgi-pipeline` **first** (`7c62f99`): trim the **country slug, never the tail** (the epoch is what makes each launch a fresh thread; the model name separates concurrent model runs). Re-verified with the real validator: **126/126 ids (42 economies × 3 models) pass, max length exactly 64, 124 byte-identical to the old ones, no slug-prefix collisions**. **Post-sync end-to-end: a real `chat()` on the exact 64-char UAE id returned `UAE_THREAD_OK`, and the 65-char form raises `ValueError` — both directions asserted against the running gateway.** 📌 **LESSON: a new upstream validator is a contract change for every EXTERNAL caller — replay real recorded inputs through it before merging, don't just read the regex.**
- ⚠ **6 conflicts, all our carried landing re-skin vs `#4622` (perf: bound delivery/bundles/long-running UI).** Resolved **keep-OURS**, and unusually the upstream grafts had **nothing to attach to** — verified file by file rather than assumed: `page.tsx` (upstream's `<Header locale={DEFAULT_LOCALE}>` exists to feed `getI18n`, which our header never calls → passing it would be a dead prop, so **not** grafted); `header.tsx` (ours is a **sync** server component with no i18n at all — the WRI header is always English — so `getI18n(locale ?? DEFAULT_LOCALE)` is inapplicable); `hero.tsx` (ours is a static gradient + WRI stats with **no Galaxy and no FlickeringGrid**, so the `dynamic(ssr:false)` + `useRenderActivity` gating has no target). The 3 deleted sections (`case-study`, `skills`, `whats-new`) resolved by **`git rm`** — modify/delete, they stay deleted. ⚠ **`landing/sections/` is now a recurring conflict surface alongside the i18n locales.**
- **`#4540` authz Phase 3 (model authorization at Gateway routes + runtime) is INERT for us — verified in code, not from the changelog.** `_authorize_model_name()` opens with `if authz_config.enabled is not True: return model_name`, and we set **no `authorization:` block** (`authz.enabled: False` confirmed at runtime). Its one unconditional line — resolving `model_name=None` to `models[0].name` — **matches `create_chat_model`'s own `if name is None: name = config.models[0].name`**, so it changes nothing; and the LGI pipeline passes `model_name` explicitly on **both** turns anyway. It does touch `client.py`, so `chat()` was re-smoked ×3.
- **`#4617` MCP stdio arg/env constraints: write-path only.** Every `HTTPException` lives in `update_mcp_configuration` / `update_mcp_server_state` / `_validate_mcp_update_request` — validation runs when config is **POSTed**, never at load, so a running server is untouched. Moot regardless: **no `mcp_config.json` exists on this instance** (`cfg.mcp` is `None`).
- **`#4623` sandbox audit middleware is a net RELAXATION** — command substitution is now judged by *position*, so `x=$(curl u)` / `echo $(curl u)` (value position, output capture only) pass, while command position, `eval`/`source`, and interpreter code-string flags block. ⚠ **It has NO config gate** (`_build_runtime_middlewares` appends it unconditionally, lead agent + subagents), so it was smoked directly: sandbox bash `n=$(wc -l < f)` → **`COUNT=3` + `grep -n beta` → `2:beta`**, i.e. value-position substitution is not blocked.
- **Verified (all green):** build OK → `Application startup complete`, 0 boot errors, 3 containers up → **3b** `schema in sync — no missing columns`, alembic head **`0010_run_cancel_request`** unchanged, `consolidation_enabled False`, `injection_enabled False`, `retrieval_adapter ''`, `authz.enabled False`, `scheduler.enabled False`, sandbox image pinned **`1.11.0`**, `sandbox.ownership` unset → effective **memory** mode (single-instance — this is what validates the redis-strip), provider `AioSandboxProvider`, 6 models / `models[0]=deepseek-v4-pro` → **3c** thread-id accept+reject, `chat()` ×3 **`CHAT_OK`** (kimi-k3 / qwen3.7-plus / deepseek-v4-pro), UAE e2e **`UAE_THREAD_OK`**, sandbox bash + grep OK → landing 200 with **12 WRI stat markers, `bg-white`, 0 DeerFlow, 0 Galaxy, 0 deleted sections**, `/login` + `/setup` 200 and still WRI-branded with 0 DeerFlow, **`WRI AI` present in the built `.next` chunks** (bundle, not just source).
- **Carried patches verified post-merge:** i18n **30 en / 29 zh** `WRI AI` with only the 3 deliberate `officialWebsite`/`githubTooltip`/`visitGithub` DeerFlow credits; nav de-branding 0 hits; redis-strip intact (only 3 *comment* mentions in `docker-compose.yaml`, no service); `.dockerignore`, `backend/Dockerfile`, `.env` (`PORT=2026`, `UV_EXTRAS=postgres`, `GATEWAY_ENABLE_DOCS=false`) and both `config.yaml` pins unchanged. Instance backup: `~/deerflow-syncbak-20260802-010014/`.

Earlier upstream sync: **2026-08-01** — **13 commits (`133a82c6`→`8234370a`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0010`), 113 files / +6934−625.** Merge `bb357783`. Reviewed with a 40-agent risk analysis (27 CONFIRMED / 4 OVERSTATED / 4 UNDERSTATED).

- ⚠⚠ **`#4618` REQUIRED AN `.env` CHANGE AND `merge-tree` COULD NOT SEE IT — the conflict was SEMANTIC, not textual.** Upstream changed the compose port line to `"${BIND_HOST:-127.0.0.1}:${PORT:-2026}:2026"`. We bound to loopback via the trick **`PORT=127.0.0.1:2026`** (old OPS item 2), which under the new line expands to a **MALFORMED `127.0.0.1:127.0.0.1:2026:2026`** — `make up` would have failed and taken the site down. Upstream now does natively what the trick did, so **`.env` is now `PORT=2026` with `BIND_HOST` unset** (safe `127.0.0.1` default). **Verified post-merge: `deer-flow-nginx 127.0.0.1:2026->2026/tcp`, `ss` shows `127.0.0.1:2026` only, local `/` 200, `https://app.worldresearch.org/` 401 through Caddy.** ⚠ **Set `BIND_HOST=0.0.0.0` ONLY behind a TLS/auth front door — the agent can execute commands.** `.env` backup: `scratchpad/env.bak-20260801`. **LESSON: a clean `merge-tree` exit does NOT mean a compose/env change is safe — read the changed line and expand it against our actual `.env`.**
- ⚠ **`#4604` adds a FAIL-CLOSED scope gate inside deermem `_apply_updates`, our LIVE extraction path.** A fact is stored only if the extraction model labels it `scope=user` + `durability=durable` + `authority=descriptive`; **a MISSING label is a rejection.** Expect extraction write volume to **drop sharply** — our corpus is visibly task-scoped, and that is the intent. **Existing facts are NOT migrated/backfilled/pruned/reformatted** (`storage.py` untouched across the range) — **verified post-sync: 45 facts on disk, all still `schemaVersion: 2`.** We are NOT exposed to the un-migrated-template failure mode (`prompts_dir` unset → bundled prompt). Residual risk is model compliance: if kimi-k3 omits the labels every fact is rejected — **but injection is OFF, so facts are write-only and nothing consumes them: a tolerable degradation, NOT a rollback trigger.** 📌 **WATCH ITEM (not yet exercised):** the smoke's trivial turns produce nothing extractable, so the gate has NOT fired yet — after real usage, grep the gateway log for `Memory scope-gate metrics` / `scope-gate rejection rate`. ~100% rejection means the model isn't emitting the labels.
- **`#4178` rewrites AioSandboxProvider skills mounts onto a materialized `skills_view/` projection** — our provider, our acquire path. **Public skills are NOT hidden** (empty `skills` map = default-ENABLED) and the `ls`/`read_file`/`grep` path is untouched, but `/mnt/skills/legacy` and `/mnt/skills/integrations` now mount **unconditionally** and a projection failure fails **CLOSED** (empty `public` while the prompt still lists skills). **Verified post-sync: `ls /mnt/skills` → `custom integrations legacy public`, and `public` is POPULATED** (`academic-paper-review bootstrap chart-visualization`). Adds per-acquire projection work on the hot path.
- **`client.py`: ONE hunk, inside `update_skill()`.** AST-extracted `chat`, `stream`, `__init__` and every event emitter hash **IDENTICAL** before/after → event contract, per-id dedup and the returned string byte-for-byte unchanged.
- **Both carried-patch files verified via the MERGED BLOB, not the upstream diff:** merged `scripts/deploy.sh` has **zero redis refs** plus every upstream addition (diff vs upstream = exactly our one `services=` line); merged `docker-compose.yaml` has no redis service, no `redis-data` volume, no `DEER_FLOW_STREAM_BRIDGE_REDIS_URL`, no `depends_on`. **i18n is a PURE ADDITION** (2 new key groups) — merged blobs hold exactly **30 en / 29 zh** `WRI AI` lines and the 3 deliberate `DeerFlow` credits; **no re-skin file touched**.
- `#4590` seed-checkpoint-history writes only append-only `run_events` rows, never checkpointer tables, and our LGI threads are unreachable from it (embedded path). `#3183` context-window usage adds no tokenizer, no extra LLM call (`models[*].context_window` code default `None` == our unset). `#4596`'s new artifact-write route provably skips the sandbox branch for our config and does not bypass the read-before-write gate. `#4575` DOES touch shared `aio_sandbox/ownership/factory.py` — flagged, checked, benign. `#4607` scheduler + `#4598` wizard inert.
- **Verified (all green):** `✓ Compiled successfully in 58s` → `upgrade head (0010)`, 0 boot errors, no extra containers → 3b `schema in sync`, consolidation `False`, retrieval `''`, **45 facts / `schemaVersion: 2` intact** → **3c** sandbox `838c7068` `SYNC801_SANDBOX_OK` + `GREP_DIR`/`GREP_FILE` + `READ_RANGE: OK` → `chat()` ×3 `CHAT_OK` → `/login` 17/0, `/setup` 10/0, landing 25 `WRI AI`, `/docs` 404, `/api/models` 401. Rollback tag `pre-sync-20260801` → `d24777d2` (⚠ also restore `.env` PORT from `scratchpad/env.bak-20260801`).

Prior sync **2026-07-31** — **4 commits (`0d8e11ad`→`133a82c6`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0010`), 29 files / +1016−140.** Merge `9753bda0`. Verified inline.

- **`#4587` security: harden auth next-path validation.** New `frontend/src/core/auth/next-path.ts` rejects a post-login `next` that doesn't start with `/`, starts with `//` (protocol-relative → external host), or contains `\` or `:` — classic open-redirect payloads — falling back to `/workspace`. ⚠ **It edits `(auth)/login/page.tsx`, our recurring conflict surface**, so rather than trust `merge-tree`'s exit code I extracted the MERGED BLOB and checked it: maroon `#7b1e2b` ×5 and `setupStatusPhase` ×6 (both matching `local-fixes`), **0 deerflow refs**, AND their new `next-path` import present. **The 3-way merge kept OURS-skin and grafted their fix — no manual resolution needed** (first time this surface merged clean rather than conflicting). Re-confirmed on disk post-merge.
- **`#4577` touches `client.py`** — but only `_atomic_write_json`, the MCP-config writer, now delegating to the shared `atomic_write_extensions_config` (same file-locking work as `#3565`). **`chat()` and `stream()` are BYTE-IDENTICAL across the range** (md5-compared before/after), so the embedded LGI path is untouched. `#4582` MCP oversized path-like text; `#4584` frontend artifact refresh.
- ⚠ **TESTING NOTE — my first `#4587` check was worthless and I corrected it.** I curled `/login?next=<payload>` and got **200 for every payload**, including `//evil.example.com` — because `/login` renders the page regardless; the validation runs at REDIRECT time, not page load. An assertion that cannot fail. **The real gate is the pure function**: extracted `validateAuthNextPath`/`resolveAuthNextPath` and ran 9 payloads — `/workspace` + `/account/library` ALLOW; `//evil.example.com`, `https://evil…`, `javascript:alert(1)`, `\\evil…`, `/\evil`, bare `workspace`, and `""` all BLOCK and resolve to `/workspace`. **9/9.** Same lesson as the paywall-marker and hydration bugs: assert on the thing that actually decides, not on a page that renders either way.
- **Verified (all green):** `✓ Compiled successfully in 53s` → `upgrade head (0010)`, 0 boot errors, no extra containers → 3b `schema in sync`, consolidation `False`, retrieval `''`, no index file, **MCP config intact (`['playwright']`)** → **3c** sandbox `784394a4` `SYNC731_SANDBOX_OK` + `GREP_DIR`/`GREP_FILE` OK + `READ_RANGE: OK` → `chat()` ×3 `CHAT_OK` → `/login` 17/0, `/setup` 10/0, `/docs` 404, `/api/models` 401. Carried patches + both pins intact. Rollback tag `pre-sync-20260731` → `5c238658` (drop post-push; plain `git reset`).

Prior sync **2026-07-30** — **13 commits (`4582a413`→`0d8e11ad`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0010`), 73 files / +4560−385.** Merge `485a76d7`. Reviewed with a 25-agent risk analysis (15 CONFIRMED / 3 OVERSTATED / 2 UNDERSTATED) **plus a LIVE IMAGE PROBE of the one medium.**

- ⚠⚠ **`#3824` pushes `read_file` ranges SERVER-SIDE with NO FALLBACK** — `aio_sandbox.py` passes `start_line`/`end_line` straight to the SDK's `v1/file/read`, wrapped only in `except Exception → return f"Error: {e}"`. **Upstream wrote a 404 capability probe for `bash.exec`/1.9.3 and did NOT write one here.** MILDER than `#4512` (which moved grep to a NEW route our frozen image 404'd): this adds two OPTIONAL fields to an endpoint we already call every turn, and the SDK omits them when `None`, so **non-ranged reads are wire-identical and cannot regress**. But image support was **not determinable from the repo**, and the harness actively steers the model into ranged reads (`tools.py:1618` emits *"Use start_line/end_line to read a specific range"* on any >50k read) — so this is NOT opt-in. **PROBED THE LIVE 1.11.0 IMAGE BEFORE MERGING** (`scratchpad/rangeprobe.py`, calling the SDK directly): full=60 lines, `(0,5)`→`line1..line5`, `(10,15)`→`line11..line15` — **0-based start, exclusive end, exactly as documented. HONOURED → safe as-is.** ✅ **The ranged read is now a PERMANENT part of the 3c smoke** (`READ_RANGE`), same as grep after `#4512`. Had the image ignored the fields the failure would have been SILENT (whole file returned, head-truncated at 50 000 chars). ℹ️ The `read_before_write` gate is unaffected either way — it does its OWN unranged read (`tools.py:2125`), so the stamped hash is always the full-file hash (pinned upstream by `test_ranged_read_stamps_full_file_hash`).
- **`#4384` "route subagents by net benefit" is PROMPT TEXT ONLY** — no routing code, no middleware, no tool-arg schema. Fully gated on `subagent_enabled`, so the **embedded LGI path gets a byte-identical system prompt and tool list**. Ultra mode's fan-out flips from default-on to opt-in (should reduce subagent count/tokens).
- **`#3442` custom postgres schema — inert.** `postgres_schema` code default is `""` and we set only `backend` + `postgres_url`: no `search_path` SET, no schema-qualified DDL, no `CREATE SCHEMA`, no existence check. A verifier ran the new `normalize_libpq_dsn()` against our real DSN — returns the identical string. (Our legacy `checkpointer:` block stays authoritative for the checkpointer and also defaults to `""`.)
- **`#4248`/`#4505`** teardown-ordering fix is reachable ONLY after readiness already failed — timeout stays 60 s, success path untouched, so acquire latency and cold starts are unchanged. **`#4570` is NOT inert and is a free win:** it fixes a live latent `AttributeError` on the slash-skill activation path in our tree. `#4564` cost-reporting guard can't trip (we set no `pricing` blocks). `#4452` scheduler inert. `#4482` test-only.
- **Frontend: only THREE production files change and ZERO are under `frontend/src/core/`** — the i18n rebrand and every re-skin file are byte-identical in the merged tree. `#4580` persists panel state to **sessionStorage**, not the DB (no migration).
- **Verified (all green):** `✓ Compiled successfully in 62s` → `upgrade head (0010)`, 0 boot errors, no extra containers → 3b `schema in sync`, consolidation `False`, retrieval `''`, no index file → **3c** sandbox `c6d7ca84` `SYNC730_SANDBOX_OK` + `GREP_DIR`/`GREP_FILE` OK + **`READ_RANGE: OK` (full=60, ranged=5, first `line11`)** → `chat()` ×3 `CHAT_OK` → `/login` 17/0, `/setup` 10/0, landing 25 `WRI AI`, `/docs` 404, `/api/models` 401. Carried patches + both pins intact. Rollback tag `pre-sync-20260730` → `40c7a67a` (drop post-push; plain `git reset`).

Prior sync **2026-07-29 (later)** — **6 commits (`4e449385`→`4582a413`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0010`), 24 files / +1261−175.** Merge `9b762282`. Verified inline. **`client.py` untouched (0 matches in range); root `.dockerignore` untouched** — ⚠ the carried-patch grep flagged a `dockerignore` hit but it was the NEW `docker/lark-cli-broker/Dockerfile.dockerignore` for an image we never build (check WHICH file the pattern matched, not just that it matched). `merge-tree` exit 0.

- **`#3565` offload blocking FS IO in `update_skill` + serialize writes — the one that applies to us.** It moves the read-modify-write of `extensions_config.json` off the event loop, and adds a `threading.Lock` **acquired inside the worker** because the offload alone would introduce a lost update: the skills router and the MCP router both RMW that same file, and once a writer is on a worker thread the loop can interleave the other writer inside the read→write window, silently dropping the first's change. Deliberately NOT an `asyncio.Lock` — one held around `await asyncio.to_thread(...)` releases on cancellation while the worker keeps writing. Relevant here because we run **one MCP server (playwright)** and skills in that same file. Same lost-update family as `#4489`'s `threads_meta` row-lock.
- `#4410` batch main-thread stream updates (frontend `hooks.ts`) — perf win for the web chat; `#4559` one workspace-change card per run; `#4163` stamp elapsed duration once per run; `#4556` panel drag-collapse state; `#4558` CI-only (publishes lark-cli-init/broker images we never build).
- **Verified (all green):** `✓ Compiled successfully in 53s` → `upgrade head (0010)` (no new migration), 0 boot errors, no extra containers → 3b `schema in sync`, consolidation `False`, retrieval `''`, no index file, **plus an `#3565`-specific check: `extensions_config.json` still valid JSON on disk and `ExtensionsConfig.from_file()` loads `mcp_servers: ['playwright']`** (⚠ the field is `mcp_servers`, snake_case — the JSON key is `mcpServers`) → **3c** sandbox `a0184bda` `SYNC729B_SANDBOX_OK` + `GREP_DIR`/`GREP_FILE` OK → `chat()` ×3 `CHAT_OK` → `/login` 17/0, `/setup` 10/0, `/docs` 404, `/api/models` 401. Carried patches + both pins intact. Rollback tag `pre-sync-20260729b` → `64960200` (drop post-push; plain `git reset`).

Prior sync **2026-07-29** — **8 commits (`c24bf383`→`4e449385`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0010`), 47 files / +2656−194.** Merge `47566ec6`. Verified inline. ⚠ **Recon lesson: my first-pass gates called `#4528` (mem0 backend) "not our backend" — but it REFACTORS `memory_middleware.py`, our every-turn path** (`after_agent` split into `_resolve_add_args` + a new async `aafter_agent`; same queue-write, properly async on async graphs) and adds a `ClassVar` + non-constructing resolver to `manager.py`. **A "new backend" commit is not automatically additive — always diff the SHARED files in the range, not just the new package dir.** Resolved benign: 0 new packages in `uv.lock`, and the 3c chat smoke exercises the refactored write path directly (3 chats → 0 memory errors). Other items: `#4429` moves the sandbox `Overwrite`-unwrap helper to `sandbox/overwrite.py` + applies it to three read-only `tools.py` call sites (defensive, our path); `#4521` tool-mode recall is gated on `mode=="tool"` (we run `middleware`, injection off — double-inert); `#4405` pnpm/Corepack wrapper touches host-side Makefiles only (`deploy.sh` untouched; Docker builds unaffected); `#4552` OpenViking hardening (not our backend); 3 dependabot bumps (setuptools 83 / pyasn1 / postcss 8.5.24, version-only). `config.example` additions are comments only. **client.py, i18n and every re-skin file untouched.** **Verified (all green):** `✓ Compiled successfully in 64s` → `upgrade head (0010)`, 0 boot errors, no extra containers → 3b `schema in sync`, consolidation `False`, retrieval `''`, no index file → **3c** sandbox `57bfea63` bash + `GREP_DIR`/`GREP_FILE` OK → `chat()` ×3 `CHAT_OK` + **0 memory-subsystem errors through the refactored middleware** → `/login` 17/0, `/setup` 10/0, `/docs` 404, `/api/models` 401. Carried patches + both pins intact. Rollback tag `pre-sync-20260729` → `833774d9` (drop post-push; plain `git reset`).

Prior sync **2026-07-28 (later³)** — **10 commits (`9a43d827`→`c24bf383`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0010`), 116 files / +6947−1177.** Merge `8f86b91f`. Reviewed with a 21-agent risk analysis (15 CONFIRMED / 1 UNDERSTATED-nit). **`docker-compose.yaml` was touched for the FIRST time since the redis-strip and merged CLEAN** — upstream's whole delta is two env-line hunks (`openviking` appended to the gateway `NO_PROXY` hostname list from `#4509`; `LARK_CLI_BROKER_IMAGE=${LARK_CLI_BROKER_IMAGE:-}` default-empty on the **provisioner** service from `#4501`). **No new service/volume/depends_on; `scripts/deploy.sh`, `backend/Dockerfile` and `Makefile` unchanged.** The OpenViking service lives only in the new opt-in `-f` overlay `docker-compose.openviking.yaml` (on no Makefile/deploy path — do NOT add it); the lark broker is K8s-provisioner-only, its probe triple-gated off for us (no `provisioner_url`, no Lark pack, no `lark-cli` commands). **`client.py`: one commit (`#4516`), 6 constructor-plumbing hunks — `chat()`/`stream()`/event contract byte-identical**; new nested key `database.checkpoint_delta.snapshot_frequency` (example 10 == code default 10, delta-only; the old code-only 1000 default is gone — irrelevant in our `full` mode). **`#4538` identity: verified empirically post-sync — embedded no-identity `get_effective_user_id()` still returns `'default'`**, so the LGI on-disk layout under `users/default/` is unmoved. `#4509` OpenViking backend is additive (deermem diffs EMPTY; the backend registry eagerly imports the package but it is definition-only, httpx already core, no lockfile change). `#4536` `sandbox.thread_data_mounts` default `None` = behaviour identical (`config_version` 30→31). `#4535` adds only `Access-Control-Expose-Headers: Content-Location`. i18n +1 key (`sandboxRuntimeBroker`), far from the rebrand. ⚠ **WATCH ITEM `#4497` (Ultra mode):** parent `RunJournal` callbacks no longer leak into the isolated subagent loop (fixes duplicate event accounting + "Future attached to a different loop" — net positive), **but subagent skills are now LAZY** — SKILL.md bodies are no longer eagerly injected into subagent prompts and the static allowed-tools clamp is replaced by the lead-style activation middlewares. If Ultra-mode output changes character around skills, this is why. **Verified (all green):** `✓ Compiled successfully in 61s` → `upgrade head (0010)` (no new migration), 0 boot errors, **NO redis/provisioner/openviking containers** → 3b `schema in sync`, consolidation `False`, retrieval `''`, no index file, **identity `'default'` confirmed** → **3c** sandbox `4eb39a68` bash + `GREP_DIR`/`GREP_FILE` OK → `chat()` ×3 `CHAT_OK` → `/login` 17/0, `/setup` 10/0, `/docs` 404, `/api/models` 401. Carried patches + both instance pins intact. Rollback tag `pre-sync-20260728d` → `68371b2b` (drop post-push; migration-free — plain `git reset`).

Prior sync **2026-07-28 (later²)** — **6 commits (`88f9f818`→`9a43d827`), CLEAN merge (0 conflicts), 53 files / +3685−223, ⚠ MIGRATION `0009`→`0010_run_cancel_request`.** Merge `e38ec466`. Verified inline (scoped checks — migration read in full, security fix traced to its predicate, cancel gating confirmed in the diff):

- **`0010_run_cancel_request` (`#4500`)** — two nullable `runs` columns (`cancel_action`, `cancel_requested_at`) via the idempotent `safe_add_column` helpers; clean `downgrade()`. Applied at bootstrap (`Running upgrade 0009_webhook_dedupe -> 0010_run_cancel_request`), **verified via SQL: `alembic_version=0010_run_cancel_request`, both columns present.** ⚠ **Code rollback past this sync needs `alembic downgrade 0009_webhook_dedupe`.** The cross-worker cancel machinery itself is **gated on `heartbeat_enabled`** (False for us — the gating conditionals are visible in the diff) → single-worker cancel behaviour unchanged.
- **`#4448` security hardening — ZERO exposure for us, taken gladly:** Gateway run admission now **422-rejects any run whose metadata carries the legacy `auth_token` key** (`secret_context.py::validate_run_metadata_secrets`) and `redact_metadata_secrets` strips it from API-returned historical metadata; callers are pointed at `config.context.secrets`. Our frontend never sends it, the embedded LGI path bypasses Gateway admission entirely, and **our single MCP server (playwright) is stdio with `env: {}`** — no credentials anywhere.
- **`#4534`** edit-rerun replay from a settled checkpoint (Gateway-only); **`#4510`/`#4525`** frontend streaming step-text/list-marker stability (web-chat wins); **`#4537`** vLLM cumulative stream usage — our only vLLM refs are **comments** (config.yaml:501-504) → inert, and the `config.example.yaml` delta is **2 comment lines** (no new keys).
- **`client.py`, i18n locales and every re-skin file untouched; `merge-tree` exit 0.** Carried patches + both instance pins verified intact post-merge.
- **Verified (all green):** `✓ Compiled successfully in 55s` → migration applied, 0 boot errors, NO redis/provisioner → 3b `schema in sync`, consolidation `False`, retrieval `''`, no index file → **3c** sandbox `25b008b2` bash + **`GREP_DIR`/`GREP_FILE` OK** → `chat()` ×3 `CHAT_OK` → `/login` 17/0, `/setup` 10/0, `/docs` 404, `/api/models` 401. Rollback tag `pre-sync-20260728c` → `c782b0a8` (drop post-push; ⚠ + `alembic downgrade 0009_webhook_dedupe`).

Prior sync **2026-07-28 (later)** — **5 commits (`6456c356`→`88f9f818`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0009`), 22 files / +1105−55, frontend-heavy.** Merge `b55066e4`. Small enough to verify INLINE (three targeted checks) rather than a full agent fan-out: **(1)** the one new `config.example.yaml` key `suggestions.max_suggestions: 3` has CODE default `3` (`suggestions_config.py::DEFAULT_MAX_SUGGESTIONS`) — equal, and we set no `suggestions:` block → no silent-default divergence; **(2)** `#4527`'s `ask_clarification` change is pure input normalization (flattens dict-shaped option payloads, strips XML tags from option text) on the middleware chain — LGI never elicits clarifications, web chat just gets cleaner options; **(3)** `merge-tree` exit 0, and **no migrations / no `client.py` / no i18n locales / no re-skin files** — the quietest batch on carried-patch surfaces in weeks. Batch: `#4513` preserve message order during long runs (+302 in `threads/hooks.ts` message-merge — a real web-chat fix), `#4486` citation links from React children, `#4539` keep manual rename through edit-and-rerun (Gateway router only), `#4533` suggestions count, `#4527` above. **Verified (all green):** `✓ Compiled successfully in 49s` → bootstrap `upgrade head (0009_webhook_dedupe)` (no new migration), 0 boot errors, NO redis/provisioner → 3b `schema in sync`, consolidation `False`, retrieval pin `''` + no index file, both config pins intact (`retrieval_adapter`/`sandbox.image 1.11.0`) → **3c** sandbox `9aa851c9` `SYNC728B_SANDBOX_OK` + **`GREP_DIR`/`GREP_FILE` OK** (the grep smoke is now standard) → `chat()` ×3 `CHAT_OK` → `/login` 17/0, `/setup` 10/0, `/docs` 404, `/api/models` 401. Rollback tag `pre-sync-20260728b` → `0209374c` (drop post-push; plain `git reset` — migration-free).

Prior sync **2026-07-28** — **12 commits (`62b73fd2`→`6456c356`), CLEAN merge (0 conflicts), 93 files / +7497−465, ⚠ FIRST MIGRATION since 0008: head `0008`→`0009_webhook_dedupe`.** Merge `ef2f4f27`. Reviewed with a 29-agent risk analysis (20 CONFIRMED / 1 OVERSTATED / 3 UNDERSTATED). **Two instance-config changes shipped WITH this sync (both in the gitignored `config.yaml` — a droplet rebuild loses them, restore by hand):**

- ⚙ **`memory.backend_config.retrieval_adapter: ""` — PINNED OFF.** `#4360` (FTS5/BM25 retrieval) flipped the DeerMem CODE default `""`→`"fts5"`, a genuine silent-default flip for a gitignored config: unpinned, the next boot builds+maintains a derived sqlite index (`.deer-flow/.retrieval/memory-fts5.sqlite3`, startup rebuild + per-write upkeep). With `injection_enabled: false` + middleware mode, retrieval SEARCH never runs here → the index would be pure derived overhead, so we pin the pre-sync behaviour. **Verified:** effective `retrieval_adapter=''`, NO index file, consolidation still `False`. ℹ️ The startup line **"Memory retrieval index rebuilt successfully" still appears WITH the adapter disabled** — `warm_retrieval` returns True as a no-op when storage has no `rebuild_index` (`deer_mem.py:497-499`); benign, don't chase it. Remove the pin only if injection/tool-mode is ever enabled.
- ⚙ **`sandbox.image: ...all-in-one-sandbox:1.11.0` — PINNED (was unset → code-default `:latest`).** ⚠⚠ **THE 3C GREP SMOKE CAUGHT A REAL BREAK:** `#4512` rewrote `AioSandbox.grep` to the server-side `grep_files` endpoint with **NO fallback**, and our `:latest` image — **pulled 7 months ago and frozen** (the same "`:latest` is not latest" trap the code itself documents for `bash.exec`/1.9.3) — **404'd it**, breaking the agent's `grep` tool while bash still worked. Fixed: pulled `1.11.0` (upstream's config.example reference), pinned the tag, restarted; grep now returns matches for BOTH a directory root and a single-file root (the newly allowed case). **Standing rule: when a sync moves a sandbox tool onto a new server endpoint, the 3c smoke MUST exercise that tool** — bash-only smoke would have shipped this broken. When bumping the image: pull FIRST, then restart, then re-run the grep smoke.

Batch detail: **`#4210`** webhook dedupe — migration `0009` creates one empty `webhook_deliveries` table + index (purely additive, idempotent `has_table` guard, clean `downgrade()`); the dedupe store IS constructed at startup (`dedupe_storage=auto` INFO line is expected) but is lazily inert with zero channels; table verified present + 0 rows via SQL. ⚠ **Code rollback past this sync needs `alembic downgrade 0008_thread_operation_kind`.** `config_version` 29→30 (`dedupe_storage` code default == example value → no divergence). **`#4494`** artifact-delivery enforcement is **ALWAYS-ON**: a Gateway/UI run that writes `/mnt/user-data/outputs` files without calling `present_files` now ends **`status=error` ("Artifact delivery incomplete")** — ⚠ **if an output-producing web-chat run streams fine but ends error, it's THIS, not infra** (embedded LGI path unaffected — no RunJournal). **`#4489`** row-locks `threads_meta` merges (`SELECT … FOR UPDATE`) — net-positive, closes a real lost-update race for the web chat. **`#4377`** edit-and-rerun is Gateway+frontend only. Tenki additive (optional extra, not in `UV_EXTRAS`); browserless/crawl4ai unconfigured; postcss bump = lockfile no-op (real delta: dev-only rollup). **`client.py`: ZERO commits in the range.** Carried patches all intact (i18n 30/29 + 4 new keys in all 3 locale files, none saying "DeerFlow"; redis-strip 0/0; `.env` pair; Dockerfile ×8; login graft ×6; nav 0). **Verified (all green):** `✓ Compiled successfully in 53s` → bootstrap **`Running upgrade 0008_thread_operation_kind -> 0009_webhook_dedupe`** → 0 boot errors, NO redis/provisioner → `alembic_version=0009_webhook_dedupe` + `webhook_deliveries` 0 rows (SQL) → 3b `schema in sync`, consolidation `False`, retrieval `''`, no index file → **3c** sandbox `a90433a7` `SYNC728_SANDBOX_OK` + **`GREP_DIR: OK` + `GREP_FILE: OK` on 1.11.0** → `chat()` ×3 `CHAT_OK` → `/login` 17 WRI / 0 deerflow, `/setup` 10/0, `/docs` 404, `/api/models` 401. Rollback tag `pre-sync-20260728` → `0a2ee4ad` (drop post-push; ⚠ + `alembic downgrade 0008`).

Prior sync **2026-07-27 (later)** — **2 commits (`b22f85c6`→`62b73fd2`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0008`), 11 files / +1721−11, backend-only.** Merge `35d5d236`; local `main` marker → `62b73fd2` (**not pushed** — see the fork-auto-sync note above).

- ⚠ **`#4439` `6091ce75` derive Gateway route permissions from AuthorizationProvider — touches `auth_middleware.py`, which runs on EVERY authenticated request.** It replaces a constant with an await: `request.state.auth = AuthContext(user=user, permissions=_ALL_PERMISSIONS)` becomes `permissions = await resolve_route_permissions(user, is_internal=...)`. **Proven equivalent for us, empirically — not by code reading:** `resolve_route_permissions` (`app/gateway/authz.py:205-207`) opens with `config = _get_route_authorization_config()` / `if config.enabled is not True: return list(_ALL_PERMISSIONS)`, i.e. it early-returns *before* provider resolution, principal construction, or any async permission evaluation. Our runtime is `authorization = enabled=False fail_closed=True default_role='user' provider=None`, and a **direct probe on the running image returned 6 permissions == `_ALL_PERMISSIONS` (6), sorted-equal `True`**. The config lookup is the already-cached `get_app_config().authorization` (`authz.py:139-150`) — the same object Gateway deps read every request — so **no new I/O on the hot path**; the only delta is one list allocation per request instead of passing a constant. ⚠ If authz is ever ENABLED, note `fail_closed=True` is our default: a provider failure would then return `[]` (deny) rather than all-permissions.
- **`#4423` `62b73fd2` DingTalk inbound file/image attachments — INERT.** Confined to `app/channels/dingtalk.py` + tests (the only other file is `backend/AGENTS.md`). We configure **no `channels:` block at all**, so no DingTalk channel ever starts.
- **`config.example.yaml` is touched but its ENTIRE delta sits inside a commented-out `#   provider:` example block** (adding `routes:` alongside `tools:` in the RBAC role samples); the live `authorization: enabled: false` is unchanged. **No new keys → no silent-default exposure this sync.**
- **`client.py`, the i18n locales and every re-skin file are UNTOUCHED.** Carried patches verified intact: i18n **30/29**; the 2026-07-27 branding fixes still present (`WRI AI backend` ×2, `WRI AI chat` ×1, `WRI AI AI` ×0); redis-strip 0/0; `.env` `UV_EXTRAS=postgres` + `GATEWAY_ENABLE_DOCS=false`; Dockerfile ×8; login graft ×6; nav 0.
- **Verified (all green):** `make up` exit 0 (backend-only batch, so the frontend Next.js stage was CACHED — no `Compiled successfully` line is expected here, and its absence is not a failure) → bootstrap `upgrade head (0008_thread_operation_kind)`, **0 boot errors**, NO redis/provisioner → `/` `/login` `/setup` `/health` 200, `/docs` + `/openapi.json` still **404**, and **`/api/models` → 401 (not 500)** which is the direct check that `#4439`'s new per-request await did not break the auth path → **3b `schema in sync`**, `consolidation_enabled=False`, `checkpoint_channel_mode=full`, `heartbeat_enabled=False`, **`resolve_route_permissions` ≡ `_ALL_PERMISSIONS`** → **3c Aio smoke** sandbox `b8325947` `SYNC727B_SANDBOX_OK / Linux / gem` → **`chat()` kimi-k3 / qwen3.7-plus / qwen3.7-max all `CHAT_OK`**. Rollback tag `pre-sync-20260727b` → `11d9daf7` (drop post-push).

Prior sync **2026-07-27** — **8 commits (`244ce773`→`b22f85c6`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0008`), 77 files / +7769−539.** Merge `2a1ebe61`; `main` ff'd → `b22f85c6`. Reviewed with a 37-agent parallel risk analysis (5 dimensions, refute-by-default verify): **23 CONFIRMED / 8 OVERSTATED / 1 REFUTED, nothing medium or high.**

- ⚠ **`client.py` WAS touched — the first time in many syncs — and it is a NON-EVENT.** Exactly one commit does it (`e01173d8` `#4467`, the *benchmark* commit) and the diff is **2 lines**: an import, plus `freeze_delta_snapshot_frequency(self._app_config.database.checkpoint_delta_snapshot_frequency)` in `DeerFlowClient.__init__`. **`chat()`, `stream()`, the event constructors, the `messages-tuple` type values, the per-id dedup, the accumulation and the returned string are byte-identical.** The frozen global is read only behind `mode == "delta"`, which we never take. The LGI call site (`DeerFlowClient()` no-args, two `chat()` calls, one client per `docker exec` process) is unaffected — no new raise/hang/empty-return path. ⚠ Its two `raise` paths are unreachable for us: `frequency <= 0` is rejected by `Field(ge=1)` at config load, and the reconfiguration raise needs two freezes with DIFFERENT values in one process (we construct exactly one client per process).
- **`#4431` `090e80c1` fail-stop runs when lease ownership cannot be confirmed — UNREACHABLE for us.** Every path that sets the new `RunRecord.ownership_lost` fence is gated on `RunManager.heartbeat_enabled`; our `config.yaml` contains **zero** `run_ownership` entries so it falls back to `RunOwnershipConfig()` with `heartbeat_enabled=False`, and `start_heartbeat()` returns before creating the loop — so `_renew_leases()`, the only place that fences a *running* run, never executes. **Empirically confirmed at 3b: `run_ownership = lease_seconds=30 grace_seconds=10 heartbeat_enabled=False`.** It also never reaches the embedded path (`RunManager` is constructed only at `app/gateway/deps.py:458`; `client.py` imports nothing from `deerflow.runtime.runs`). **Its 5 added `config.example.yaml` lines are ALL COMMENTS — no new keys, no silent-default drift.** The one live change is `RunRepository.update_run_completion` becoming a conditional UPDATE (Postgres), which only alters a Gateway cancel-vs-complete race and cannot stop a run. ⚠ **STANDING ADVISORY: do NOT set `run_ownership.heartbeat_enabled: true` while `GATEWAY_WORKERS=1`** — this commit makes that combination newly hazardous.
- **`#4444` `2e5c8da2` bypass proxies for local AIO traffic — DOES land on our sandbox path, and is proven equivalent.** It adds a pure-function classifier `sandbox_http_trust_env()` and sets `trust_env=False` on the three clients that talk to the AIO control plane. Our sandbox URL is `http://host.docker.internal:<port>`, which matches the `.docker.internal` branch, so **we take the new direct path on every sandbox call**. **Verified live at 3b: `trust_env("http://host.docker.internal:8080") = False`, `trust_env("https://example.com") = True`.** Not a no-op by construction, but proven equivalent for us: with only our compose `NO_PROXY` set, httpx's `trust_env=True` path builds mounts that all map to `None` and returns the same transport. Residual deltas (`trust_env=False` also stops honouring `SSL_CERT_FILE`/`SSL_CERT_DIR`/`REQUESTS_CA_BUNDLE`/`.netrc`) are irrelevant on a plain-HTTP loopback-class URL where we set none of them. ⚠ **One finding was REFUTED here:** the claim that the new `requests.Session()` was for keep-alive is wrong — it exists *solely* so `session.trust_env` can be set. No lifecycle, timeout, ownership or config-key changes.
- **`#4426` `1cd5dea3` signal replay history gaps** — adds a genuinely NEW SSE control event `gap` plus a `StreamGap` dataclass on the **bridge-subscriber** path. It does NOT add, rename or alter any `values` / `messages-tuple` / `custom` / `end` payload, so `chat()`'s accumulation loop is untouched — **the embedded client never constructs or subscribes to a StreamBridge at all** (it iterates `self._agent.stream(...)` directly). It DOES touch our *memory* bridge (not redis-only) but only inside `subscribe()`, reached exclusively from `sse_consumer` / `wait_for_run_completion` / the IM-channels watcher — Gateway-HTTP paths (Web UI). Live consequence there: a subscriber that falls behind now terminates rather than silently skipping.
- **`#4406` `1baa8ad6` structured form fields for human-input cards** — ⚠ **the one change that genuinely reaches our embedded path**: it slightly enlarges the model-visible `ask_clarification` tool schema (adds a `fields` parameter). Legacy v1 wire format preserved. **`#4480`** is a single 9-line hunk in one regenerate-only Gateway route (does not touch `TitleMiddleware` or the worker fallback-title write; zero effect on fresh runs). **`#4443`** is genuinely E2B-only (`warm_pool_lifecycle.py` and `aio_sandbox/ownership/*` untouched across the whole range). **`#4467`/`#4484`** are bench + changelog.
- 📌 **New code-only key `database.checkpoint_delta_snapshot_frequency`** (`database_config.py:56`, default `1000`, `ge=1`) is **absent from `config.example.yaml`**, so we inherit the code default — which is **byte-equal to the previously hardcoded `DeltaChannel(..., snapshot_frequency=1000)`**. Inert (delta-only). This is the *benign* end of the gitignored-config silent-default class: the test is always **code default vs the value in `config.example.yaml`** — equal means no divergence.
- **Carried patches all intact:** i18n **30/29** `WRI AI`; the 4 new keys (`streamReplayGap` from `#4426`; `humanInput.requiredError`/`requiredA11yLabel`/`selectPlaceholder` from `#4406`) landed in `en-US.ts` + `zh-CN.ts` + `types.ts`; **yesterday's branding fixes survived** (`WRI AI backend` ×2, `WRI AI chat` ×1, `WRI AI AI` ×0); redis-strip 0 refs in compose and `deploy.sh`; `.env` `UV_EXTRAS=postgres` + `GATEWAY_ENABLE_DOCS=false`; Dockerfile ×8; login `setupStatusPhase` ×6; nav 0 deerflow refs.
- **Verified (all green):** `make up` exit 0, both images rebuilt → frontend **`✓ Compiled successfully in 51s`** (the real TS gate for the 4 new keys) → bootstrap `upgrade head (0008_thread_operation_kind)`, **0 boot errors**, **NO redis/provisioner**, `/` `/login` `/setup` `/health` 200 **and `/docs` + `/openapi.json` still 404** (the `GATEWAY_ENABLE_DOCS=false` from `.env` survived the rebuild) → **3b `schema in sync`**, `consolidation_enabled=False`, `queue_max_depth=1000`, `checkpoint_channel_mode=full`, `checkpoint_delta_snapshot_frequency=1000`, `heartbeat_enabled=False`, sandbox trust_env classifier correct → **3c Aio smoke** sandbox `56b920d2` `SYNC727_SANDBOX_OK / Linux / gem` (exercises the `#4444` path) → **`chat()` kimi-k3 / qwen3.7-plus / qwen3.7-max all `CHAT_OK`** → rebuilt bundle: 38 files with `WRI AI`, **0** with `WRI AI AI`, 6 with `WRI AI backend`; `/login` 17 WRI / 0 deerflow, `/setup` 10 WRI / 0 deerflow. Rollback tag `pre-sync-20260727` → `488fa421` (drop post-push).

Prior sync **2026-07-26 (later⁴)** — **7 commits (`04b7e693`→`244ce773`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0008`), 71 files / +4701−385.** Merge `b7fa0cfe`; `main` ff'd → `244ce773`. Reviewed with a 21-agent parallel risk analysis (5 dimensions, refute-by-default adversarial verify): **14 CONFIRMED / 2 OVERSTATED / 0 refuted, nothing medium or high.**

- **`#4447` `8145d66a` feat(memory): message processing** — the commit that needed the most scrutiny (deermem `queue.py` +147, `updater.py` +348, `manager.py` +46, **+7 lines to `config.example.yaml`**). ⚠ Our `config.yaml` is gitignored → new example keys are a SILENT-DEFAULT risk. **Resolved: of those 7 lines only ONE is a real key — `queue_max_depth: 1000` — and the CODE default is identically `1000`, so we inherit zero divergence** (`watermark_max_keys`, default 4096, is code-only and never written to the example file). **Consolidation untouched:** default still `False` (`deermem/config.py:178`) and BOTH gates (`updater.py:1045` prompt-build, `:1706` apply-time) are byte-identical — no hunk in the commit touches either line. Real changes (per-thread watermark that feeds only messages added since the last successful extraction; truncation changed head-1000 → head-500+tail-500; trivial-ack filter; 6-class signal patterns) land on the **extraction/write** path only. With `injection_enabled: false` those facts are never read back, so LGI output is unaffected and the net effect is *fewer, smaller* memory-extraction LLM calls competing with our qwen/kimi quota. ⚠ **Expect NEW log lines**: the host `extraction_callback` default IS injected for us (`backend_config: {}` does not opt out) → an INFO `Memory extraction metrics: …` per extraction and a WARNING when rejection rate >60%. **That WARNING is cosmetic for us — not an incident.** ⚠ **Do NOT set `patterns_dir`** — missing files there become a startup `FileNotFoundError`.
- **`#4460` `244ce773` linearize delta-mode checkpoint resume** — the delta-repair machinery is hard-gated on `accessor.mode != "delta"` and **we run `full`** (verified at runtime: `database.checkpoint_channel_mode = full`; code default `database_config.py:47-48`, key absent from our `config.yaml`). ⚠ **ONE change IS unconditional and executes on our full-mode path**: run start now wraps `_capture_rollback_point` in `async with _checkpoint_thread_lock(thread_id)` (`worker.py:660`) so a prior run still persisting duration metadata cannot interleave. Serialization/timing, not semantics; no re-entrancy so it cannot deadlock. ⚠ **Keep `checkpoint_channel_mode` OUT of `config.yaml`** — switching to `delta` is restart-required and effectively one-way.
- **`#4472` `bb9f67aa` close cancelled replacement admission** — **unreachable for us**: the cleanup only fires from a loop populated exclusively under `multitask_strategy in ("interrupt","rollback")`; ours is `"reject"` everywhere and the frontend sends no multitask field.
- **`#4365` `1c753124` terminal artifact delivery receipts (slice 1 of `#4272`)** — writes ONE extra row per **Gateway** run into the EXISTING `run_events` table (`run.delivery` / category `outputs`); no new table, column, migration, or config key. ⚠ **Hidden side effect worth knowing:** `RunJournal.run_inline = True` moves journal callbacks onto the run's event loop, which **activates two previously-dead paths** (incremental flushing every 20 events, run-progress DB writes every 5s) → steadier write traffic on UI runs. **Zero on the embedded path** — `RunJournal` is built only in `worker.py`, so `chat()` never creates one. "Slice 1" implies a follow-up that may need a migration later.
- **`#4442` pin recent chats** (pin flag rides the EXISTING `threads_meta.metadata_json` — no migration/endpoint/localStorage; **+3 additive i18n keys** `pinChat`/`unpinChat`/`pinChatFailed`), **`#4469` panel resize** (confined to `chat-box.tsx`, not a re-skinned file), **`#4471` dev-origins** — **DEFINITIVELY dev-server-only**: `allowedDevOrigins`' only consumer is Next's `blockCrossSite`, both call sites gated on the development bundler; our prod trust surface (`DEER_FLOW_TRUSTED_ORIGINS` → better-auth) is untouched.
- **`client.py` is UNCHANGED across all 7 commits → `chat()` and the LGI Stage-1 path are untouched.** No `RunStatus`/`stop_reason` changes (`runtime/runs/schemas.py` has a zero-byte diff across the range).
- **Carried patches all intact:** i18n **30/29** `WRI AI` (the 3 new keys inserted ~20 lines from our nearest rebrand line → clean auto-merge, as the dry run predicted); redis-strip 0 refs in compose AND `deploy.sh`; `UV_EXTRAS=postgres`; Dockerfile readabilipy+Playwright ×8; login `setupStatusPhase` graft ×6; nav-menu 0 deerflow refs.
- **Verified (all green):** `make up` exit 0, BOTH images rebuilt → frontend **`✓ Compiled successfully in 48s`** (the real TS gate proving all 3 new keys landed in `en-US.ts` + `zh-CN.ts` + `types.ts` — a missing key is a hard build failure, not a runtime fallback) → bootstrap `upgrade head (0008_thread_operation_kind)`, **0 boot errors**, **NO redis / NO provisioner**, `/` `/login` `/setup` all 200 → **3b `schema in sync`**, **`consolidation_enabled = False`**, `queue_max_depth = 1000` and `watermark_max_keys = 4096` both matching the expected defaults, `patterns_dir`/`prompts_dir` `None` → **3c Aio smoke** sandbox `7bac70d1` `SYNC726D_SANDBOX_OK / Linux / gem` → **`chat()` kimi-k3 / qwen3.7-plus / qwen3.7-max all `CHAT_OK`** → built bundle carries the 3 new keys (11 files) and 29 files with `WRI AI`; `/login` 17 WRI / 0 deerflow, `/setup` 10 WRI / 0 deerflow, landing 25 `WRI AI`. Rollback tag `pre-sync-20260726d` → `959fb30b` (drop post-push).
- ⚠ **BUNDLE-GREP GOTCHA (cost me a false negative):** the frontend build lives at **`/app/frontend/.next`**, NOT `/app/.next`. A grep against the wrong path returns `0` and *looks* like a clean pass. Always confirm the path resolves before trusting a zero.
- ✅ **THREE PRE-EXISTING BRANDING GAPS — FIXED in `ae42266a` (post-sync, separate commit; none were caused by this sync):** (1) `frontend/src/core/agents/api.ts:101` + `:113` — user-facing error **"Could not reach the DeerFlow backend."**; (2) `frontend/src/core/sidecar/context.ts:162` — sidecar system prompt says "the user's current DeerFlow chat"; (3) `en-US.ts:576` / `zh-CN.ts:553` — **"WRI AI AI bot"** double-AI from a `DeerFlow`→`WRI AI` substitution (⚠ the line numbers first reported, 573/550, were the *feishu* siblings — the defect is on the **`wecom`** key; grep the string, don't trust a remembered line number). (1) and (2) are **hardcoded TS strings outside the locale files**, which is exactly why the i18n rebrand never caught them — a locale-file-only rebrand audit is INCOMPLETE by construction; sweep `frontend/src/**/*.{ts,tsx}` too. Verified in the rebuilt bundle: 6 files carry each new string, 0 carry `WRI AI AI` or `DeerFlow backend`. **Deliberate retentions that must STAY:** `officialWebsite`, `githubTooltip`, `visitGithub`, and the Settings→About MIT credit — those correctly point at bytedance/deer-flow.
- 📌 **Deliberately NOT rebranded (assessed during the same sweep):** `components/landing/mobile-nav.tsx` and `components/landing/progressive-skills-animation.tsx` still say "DeerFlow" but have **zero importers** — dead upstream components our WRI landing re-skin replaced (`app/page.tsx` imports only Header/Hero/Capabilities/HowItWorks/Trust/CTA/Footer). And `frontend/src/content/**` (upstream's nextra docs, served at `/en/docs`, title "DeerFlow Documentation") carries **514 `DeerFlow` mentions across 72 of 88 files** — rebranding it would be a large permanent conflict surface for no gain. ⚠ **Context that makes both low-priority: the ENTIRE deployment is behind Caddy HTTP basic auth — `https://app.worldresearch.org/` and `/docs`, `/redoc`, `/openapi.json`, `/en/docs` ALL return 401 to the public.** Note `GATEWAY_ENABLE_DOCS` is unset → the FastAPI Swagger/ReDoc/OpenAPI endpoints are ENABLED (upstream's `backend/AGENTS.md` advises `false` in production); they are not publicly reachable today, so setting it false is optional defence-in-depth, not a live exposure.

Prior sync **2026-07-26 (later³)** — **1 commit (`e646188a`→`04b7e693`), DOCS-ONLY, fully INERT.** Merge `22b18847`; `main` ff'd → `04b7e693`. `#4397` fixes two links in `docs/superpowers/specs/2026-07-01-scheduled-tasks-mvp-design.md` that pointed at a contributor's absolute local worktree path (`/Users/nowcoder/Desktop/...`), replacing them with relative repo paths. **1 file, 2 lines, no code / config / migration / Dockerfile / compose.** `docs/` is excluded by our `.dockerignore` (line 50), so **neither image can change** — and we don't run the scheduler anyway. **Deliberately NO rebuild and NO 3a/3b/3c run:** the verification chain exists to catch behavioral regressions, and a markdown link fix outside the build context cannot produce one; the running stack was left up. Merge scope re-confirmed post-merge (`git diff 07c24db2..local-fixes` = that one doc file) and carried patches spot-checked intact (redis-strip 0 service refs, `UV_EXTRAS=postgres`, i18n 30/29 `WRI AI`, login `setupStatusPhase` graft ×6). No rollback tag cut — nothing to roll back.

Prior sync **2026-07-26 (later²)** — **2 commits (`dd3c5a17`→`e646188a`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0008`), backend-only, NO CVE.** Merge `7c563ff7`; `main` ff'd → `e646188a`. Zero carried-patch overlap (no compose / Dockerfile / i18n / login / setup / nav-menu / `config.example`); `git diff pre-sync..local-fixes -- frontend/` is **empty**, so the re-skin and the 49-string i18n rebrand were untouched by this merge.

- **`#4468` `e646188a` accept the SDK's default `stream_resumable=false`** — a **regression fix for `#4430`**, which *we merged 2026-07-24*. `#4430` tightened run-option validation, but `langgraph_sdk` drops only `None` from its payload, so `stream_resumable=False` reaches every request; the strict validator 422'd it. Upstream's own note says this **"422'd every IM channel run" (`#4466`)**. **We were never hit, for two independent reasons:** (1) our frontend's `core/api/stream-mode.ts` shim *deletes* `streamResumable` before sending (it is set `true` in `threads/hooks.ts` and stripped with a warning), so the field never reached the validator; (2) **we run no IM channels**. Taken anyway — it closes the exposure for any raw-SDK client. `run_models.py` now accepts `Literal[False] | None` and rejects only an explicit `True`.
- **`#4309` `2f60bee3` surface length-capped model responses** — new `ModelLengthFinishReasonMiddleware` + `model_length_termination_detectors.py`, added **unconditionally** to the lead chain (NOT config-gated) → live code on our run path, so it was read line-by-line rather than trusted: **every `_apply` path returns `None`**, it never returns a state update, never mutates messages, and never reparses text into tool calls. Its only effect is stamping `ctx["stop_reason"] = "model_length_capped"` (only if unset) + an INFO log. **`worker.py:772` still calls `set_status(run_id, RunStatus.success, stop_reason=...)` — a length cap does NOT flip the run to failed**, the reason rides alongside success. Detectors: `openai_compatible_length` (`finish_reason == "length"` — **covers our qwen/kimi**), `anthropic_max_tokens`, `gemini_max_tokens`. **`client.py` UNCHANGED and does not read `stop_reason` at all → `chat()` and the LGI Stage-1 path are behaviourally identical.** ⚙ **Genuinely useful to us:** all our active models run `max_tokens: 32768` (one at 8192) and LGI Stage-1 parses JSON out of long qwen responses — a length-capped response previously surfaced only as a downstream JSON parse error with no explanation; now it leaves a `Provider model length cap detected` log line naming the detector and run.
- ⚠ **CONFIG-SHAPE NOTE (not from this sync, found during 3b): `MemoryConfig.consolidation_enabled` NO LONGER EXISTS.** The 2026-07-15 memory restructure abstracted the backend, moving every DeerMem-private field into `memory.backend_config` (`config/memory_config.py::_LEGACY_DEERMEM_FIELDS` auto-migrates old top-level keys on load). **The old probe `MemoryConfig().consolidation_enabled` now raises `AttributeError` — it is no longer a valid check.** The correct probe is `DeerMemConfig(**(cfg.memory.backend_config or {})).consolidation_enabled`. Verified this sync: our `config.yaml` has `backend_config: {}`, the DeerMem default is still `False`, and the **effective runtime value is `False`**. Consolidation remains OFF.
- **Verified (all green):** `make up` exit 0 (gateway image rebuilt, Playwright/readabilipy layer CACHED → Dockerfile patch intact) → bootstrap `branch=versioned -> upgrade head (0008_thread_operation_kind)` (no new migration) → **0 boot errors/tracebacks**, **NO redis / NO provisioner**, `:2026` 200 → **3b `schema in sync — no missing columns`** + **effective `consolidation_enabled=False`** + `stream_bridge = None` (memory backend — validates the redis-strip) → **`chat()` kimi-k3 / qwen3.7-plus / qwen3.7-max all `CHAT_OK`** → **3c Aio smoke** sandbox `1b905e9b` `SYNC726C_SANDBOX_OK / Linux / gem` → **new middleware confirmed in the LIVE chain** (25 middlewares; neighbours `TerminalResponseMiddleware` → `ModelLengthFinishReasonMiddleware` → `SafetyFinishReasonMiddleware`, matching upstream's documented order) → **`/login` 200 (17 WRI refs, 0 deerflow), `/setup` 200 (10 WRI refs, 0 deerflow)**, landing bundle carries 25 `WRI AI` strings. Rollback tag `pre-sync-20260726c` → `8377d61f` (drop post-push).

Prior sync **2026-07-26 (later)** — **2 commits (`d1aeea2c`→`dd3c5a17`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0008`), NO CVE.** Merge `179f36a7`; `main` ff'd → `dd3c5a17`. Tiny follow-up batch: `#4383` fix(checkpoint) unwrap `Overwrite` first writes into empty channels (+ `backend/tests/test_checkpoint_patches.py`), and **next 16.2.6→16.2.11** (frontend patch bump, worth taking). `client.py` UNCHANGED; no consolidation commit → OFF; `config_version` unchanged. **All carried patches intact — incl. yesterday's `#4371` graft on the re-skinned login page** (`setupStatusPhase` present alongside the WRI `#7b1e2b` skin) and the nav de-branding (0 deerflow refs). **Verified (all green):** frontend build **`✓ Compiled successfully`** (also exercises the Next bump) → bootstrap `upgrade head (0008_thread_operation_kind)` (no new migration) → 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b `schema in sync`** + consolidation OFF → **`chat()` kimi-k3/qwen3.7-plus/qwen3.7-max all `CHAT_OK`** → **3c Aio smoke** sandbox `e178c737` `SYNC726B_OK` → **`/login` + `/setup` 200, WRI-branded, 0 deerflow refs**. Rollback tag `pre-sync-20260726b` → `17562e8d` (drop post-push).

⚙ **FEISHU/LARK CLI — decision: KEEP, do not strip.** Feishu (飞书) is ByteDance's Slack/Teams competitor; "Lark" is the same product's international brand, and deer-flow (a ByteDance project) ships a managed Lark integration whose CLI `#3971` now bakes into `backend/Dockerfile`. **We do not use it** (no IM channels configured; our deer-flow serves `DeerFlowClient.chat()` for LGI Stage-1 + the outreach discovery worker). Kept anyway because stripping it would add a THIRD carried patch to a Dockerfile upstream actively edits — a permanent conflict surface — to save **41 MB of a 3.31 GB image (~1.2%)**; for scale our own Playwright/chromium patch is **656 MB**. It never runs at runtime unless the integration is configured. ⚠ **It IS a new build-time network dependency**: `npm install -g @larksuite/cli@1.0.65 && lark-cli --version` — if that ever fails, the image build fails; remember this when diagnosing a broken rebuild. **NO impact on Playwright — verified in the running image: `lark-cli 1.0.65`, `playwright 1.62.0`, `chromium-1234`, `@playwright/mcp` all present.** The one plausible interaction is that the Lark step runs `npm config set registry` **when `NPM_REGISTRY` is set**, which persists to later layers and would redirect our Playwright install too — but `NPM_REGISTRY` is unset in our build, so it is a no-op. Only relevant if a registry mirror is ever introduced.

Prior upstream sync: **2026-07-26** — **14 commits (`b41a8d44`→`009b4ffc`), ⚠ 3 CONFLICTS (first conflicted sync since 07-19), MIGRATION-FREE (head stays `0008`), NO CVE.** Merge `ffddc017`; `main` ff'd → `009b4ffc`.
- **⚠ THE 3 CONFLICTS were all OUR WRI RE-SKIN vs REAL upstream logic — resolved keep-OURS-skin + GRAFT-upstream-logic (never a blind "keep ours"):**
  1. **`(auth)/login/page.tsx`** ← `#4371`. Grafted: `setupStatusChecked: boolean` → **`setupStatusPhase: "checking"|"ready"|"unavailable"` + `setupStatusAttempt`**; the registration gate becomes `checked: setupStatusPhase === "ready"` — a **security-relevant fix** ("a failed probe must not expose registration while the system's setup state is unknown"); the effect is **SPLIT** so retrying a slow Gateway no longer refetches SSO provider config (`}, [setupStatusAttempt]` + a separate SSO effect). Added upstream's retry banner **restyled to the WRI skin** (amber, to stay distinct from our maroon setup notice).
  2. **`(auth)/setup/page.tsx`** ← `#4371`. Added `"unavailable"` to `SetupMode`, `useI18n`, a retry counter, `setMode("loading")` on (re)probe, and **`.catch` → `setMode("unavailable")` instead of `router.replace("/login")`** — a slow Gateway used to bounce silently to login, hiding a real outage. New panel rendered in OUR `PageShell` + `BrandHeader`.
  3. **`workspace/workspace-nav-menu.tsx`** ⚠ **THIS FILE IS PART OF OUR CARRIED RE-SKIN AND WAS NOT PREVIOUSLY DOCUMENTED** — we de-brand the nav menu (remove deerflow.tech / GitHub / issues / mailto links, the About item, and the Bug/Globe/Info/Mail/Github icons + a `DropdownMenuSeparator`). Upstream refactored `SettingsDialog` local state → the **`useSettingsDialog()` hook** (`openSettings(section)`). Resolved by starting from THEIRS (mechanical refactor) and re-applying our deletions; note **the About item carried upstream's `openSettings("about")` call site**, so only `openSettings("appearance")` remains.
- **⚠ `#3971` Lark CLI is now installed into OUR production image** — `backend/Dockerfile` gained a global `npm install -g @larksuite/cli@1.0.65` + `lark-cli --version` build step (auto-merged; **our readabilipy + Playwright patch survived, verified**). It is a **new build-time network dependency for a Feishu/Lark feature we do not use** — if that npm install ever fails, our image build fails. Watch for it on a future rebuild.
- **`client.py` UNCHANGED. NO consolidation commit → OFF. `config_version` unchanged. Migration-free (head stays `0008`).**
- **Rest positive/inert:** frontend perf (`#4425` coalesce streaming renders to a frame budget, `#4441` stop re-deriving message content per chunk, `#4411` index tool-call results), `#4101` case-insensitive email accounts, `#5d073991` widen boxlite/aio tenant hash + verify identity on reclaim, `#4361` summarize with the run model + fall back on summary-provider failure, `#4381` unwrap Overwrite-wrapped sandbox state, `#4459` scope branch-history seed run ids, `#4367` browser-extra detection for indentless YAML, `#4453` frontend hook tests in a DOM env, postcss 8.5.6→8.5.18.
- **Verified (all green):** frontend Docker build **`✓ Compiled successfully`** (the real typecheck for the 3 resolutions — `pnpm` is not on the host) → bootstrap `upgrade head (0008_thread_operation_kind)` (no new migration) → 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b `schema in sync`** + consolidation OFF → **`chat()` kimi-k3/qwen3.7-plus/qwen3.7-max all `CHAT_OK`** → **3c Aio smoke** sandbox `9abb4953` `SYNC726_SANDBOX_OK` → **`/login` + `/setup` both HTTP 200, WRI-branded, 0 deerflow refs**. Rollback tag `pre-sync-20260726` → `0ea4c4bb` (drop post-push).

Prior upstream sync: **2026-07-25** — **9 commits (`58befaf2`→`735f67a5`), CLEAN merge (0 conflicts), NO CVE. head `0007`→`0008`.** Merge `6388dcf5`; `main` ff'd → `735f67a5`. Scope: 60 files, +5021/−374. **Runtime/checkpoint robustness; nothing touches our operational path.**
- **⚠ MIGRATION `0008_thread_operation_kind` — additive, safe.** `down_revision="0007_scheduled_run_active_index"`; `upgrade()` is a single `safe_add_column` on `runs`: `operation_kind VARCHAR(32) NOT NULL DEFAULT 'run'` — the server default backfills existing rows, so no table rewrite and no data loss (`drop_column` is downgrade-only). **VERIFIED at the DB:** bootstrap logged `Running upgrade 0007_scheduled_run_active_index -> 0008_thread_operation_kind`, `alembic_version` = `0008_thread_operation_kind`, and `runs.operation_kind` exists with default `'run'::character varying`. ⚠ **code rollback now needs `alembic downgrade 0007`.**
- **⚠ `client.py` touched by `#4422` `0f0955bf` fix(client): preserve ToolMessage artifacts — but NOT `chat()`.** The change is in STREAM-event serialisation (`StreamEvent(type="messages-tuple")`), adding an optional `"artifact"` key to tool-result events when the source `ToolMessage` carries one. Purely additive, on the `stream()` path. **`chat()` VERIFIED kimi-k3 + qwen3.7-plus + qwen3.7-max, all `CHAT_OK`.**
- **Robustness (inert-positive):** `#4421` linearise checkpoint message-write merging, `#4437` serialise checkpoint writes with active runs, `#4427` lease-aware orphan reconciliation (follow-up to the `#4434` work already taken), `#4450` guard pending-run startup cancellation, `#4432` keep completed subtask cards stable after reload. **Inert:** `#4391` E2B replica capacity (we use Aio), `#4456` MCP malformed path-like text, `#4392` Telegram inbound attachments (no Telegram).
- **NO consolidation commit → OFF. `config_version` unchanged. `#4174` tool-schema fix intact.** Carried patches intact — ⚠ upstream made LARGE edits to `frontend/src/core/i18n/locales/en-US.ts` (runDuration/browser/voiceInput blocks) and the **`AI can make mistakes` disclaimer re-skin SURVIVED the merge** (verified). **Verified (all green):** rebuild → bootstrap `upgrade head (0008_thread_operation_kind)` → 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b `schema in sync`** + consolidation OFF → **`chat()` ×3 `CHAT_OK`** → **3c Aio smoke** sandbox `8e6fbbbe` `SYNC725_SANDBOX_OK`. Rollback tag `pre-sync-20260725` → `ecacfc83` (⚠ also needs `alembic downgrade 0007`; drop tag post-push).

Prior upstream sync: **2026-07-24 (later)** — **7 commits (`159b7749`→`16b612cf`), CLEAN merge (0 conflicts), NO CVE. head `0006`→`0007`.** Merge `d2096f1b`; `main` ff'd → `16b612cf`. **LOW-RISK — one additive index migration + robustness fixes; nothing touches our operational path.**
- **⚠ MIGRATION `0007_scheduled_run_active_index` (`#4105` scheduler dup-dispatch fix) — additive + inert for us.** `down_revision="0006_agents"`; adds a PARTIAL UNIQUE index on `scheduled_task_runs` ("only one ACTIVE scheduled run") with a dedupe-then-index step. The table exists (created by `0003_scheduled_tasks`); **we don't run the scheduler** (no `scheduler` block in `config.yaml` → disabled), so the table is empty → dedupe is a no-op and the unique index creates trivially. **The whole scheduler feature (`#4105` + `app/scheduler/service.py`) is INERT for us.** Applied CLEANLY by bootstrap (`Running upgrade 0006_agents -> 0007_scheduled_run_active_index`), `schema_sync` green after. ⚠ **code rollback now needs `alembic downgrade 0006`.**
- **INERT:** `#4167` skills non-string frontmatter keys, `#4081` subagent-limit clamp (we use `subagent_enabled=False`), `#3563` skills FS-IO offload, `#4440` docs (subagent runaway guards), `#4133` GitHub-channel follow-up buffering (no GitHub channel), `#4446` frontend image maxWidth.
- **`client.py` UNCHANGED → chat intact. NO consolidation commit → OFF. `config_version` unchanged.** Carried patches intact (incl. disclaimer re-skin). **Verified (all green):** rebuild → bootstrap `upgrade head (0007_scheduled_run_active_index)` (0006→0007 applied) → 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b `schema in sync`** + consolidation OFF → **`chat()` kimi-k3/qwen3.7-plus/qwen3.7-max all `CHAT_OK`** → **3c Aio smoke** sandbox `6e641296` `SYNC724B_SANDBOX_OK`. Rollback tag `pre-sync-20260724b` → `fe3158cd` (⚠ code rollback also needs `alembic downgrade 0006`; drop tag post-push).

Prior upstream sync: **2026-07-24** — **6 commits (`959f0527`→`c7538cfb`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0006`), NO CVE.** Merge `15d8d6d0`; `main` ff'd → `c7538cfb`. **LOW-RISK — all robustness/CI fixes, nothing touches our operational path.**
- **`#4434` `80c06414` lease-aware orphan reconciliation** + **`#4420` `c7538cfb` terminate orphaned streams after lease recovery** — sandbox/stream cleanup robustness (relates to the `#4221`/`#4206` ownership work; we're single-instance memory-ownership → inert-positive; 3c Aio smoke unaffected).
- **`#4430` `a4ede80d` reject unsupported run options / stream modes** — the one worth a chat recheck (validates run-option/stream-mode enums). Our `chat()` uses only supported options (`model_name`/`thinking_enabled`/`subagent_enabled`/`recursion_limit`) → **VERIFIED `chat()` kimi-k3 + qwen3.7-plus + qwen3.7-max all `CHAT_OK`**.
- **INERT:** `#4358` preserve regenerate state in branched threads; `#4438` GIF support in `view_image`; `#4435` lock ruff version (CI-only).
- **`client.py` UNCHANGED → chat intact. NO consolidation commit → OFF. `config_version` unchanged.** Carried patches intact (incl. the `AI can make mistakes` disclaimer re-skin). **Verified (all green):** rebuild → bootstrap `upgrade head (0006_agents)` (no new migration) → 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b `schema in sync`** + consolidation OFF → **`chat()` all 3 models `CHAT_OK`** → **3c Aio smoke** sandbox `d9a8ef54` `SYNC20260724_SANDBOX_OK`. Rollback tag `pre-sync-20260724` → `be0139fa` (migration-free — plain `git reset`; drop post-push).

Prior upstream sync: **2026-07-23 (later)** — **12 commits (`70fb9165`→`5f0108f5`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0006`), NO CVE.** Merge `4463714f`; `main` ff'd → `5f0108f5`. **Mostly frontend/gateway/streaming fixes; one auth feature, INERT-by-default.**
- **`#4370` `7857fa0c` feat(authz): enforce tool authorization at assembly and runtime — OFF BY DEFAULT** ("authorization is disabled by default"). Adds `authz/` (tool_filter/enforcement/adapter/rbac) that filters denied tools before the model + re-checks before each business-tool execution — BUT all gated on `authorization.enabled` (we have NO `authorization` block in `config.yaml` → defaults False), and `filter_visible_tools` is a no-op when `provider is None`. **⚠ this touched `client.py`** — authz-identity plumbing inside `_ensure_agent` (`if self._app_config.authorization.enabled:` … `build_principal_from_context`; a new `*, context=None` kwarg) + a tool-assembly reordering that RESTORES legacy ordering when authz is off. **`chat()` PUBLIC API unchanged → VERIFIED `chat()` works kimi-k3 + qwen3.7-plus + qwen3.7-max (all `CHAT_OK`)** with the full toolset — the tool-assembly change is safe with authz off. (`DeerFlowClient.stream()` treats its in-process caller as trusted, accepts identity kwargs — the LGI pipeline uses `chat()`, unaffected.)
- **`#4394` `b7933d18` fix(safety): backfill empty content-filter responses so they don't poison the thread** — robustness (inert-positive for the research path).
- **INERT:** gateway branch-fork run-events (`#4385`), webhook 200-delivery (`#4307`), run-event stream contract (`#4342`); frontend run-duration display, orphan tool-message visibility, `<current_uploads>` tag parse; streaming custom-events (`#4403`) + subgraph-frame fix (`#4407`); a new `first-principles` skill workflow (`#4398`); a checkpoint bench (`#4395`).
- **NO consolidation commit → consolidation VERIFIED OFF.** `config.example.yaml` config_version UNCHANGED (29→? no change). `#4174` list_uploaded_files fix still present (chat toolset binds). Carried patches intact. **Verified (all green):** rebuild → bootstrap `upgrade head (0006_agents)` (NO new migration, head stays 0006) → 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b `schema in sync`** + consolidation OFF + 6 models (incl **kimi-k3**) → **3c Aio smoke** sandbox `59a6f1e6` `SYNC20260723B_SANDBOX_OK` → **`chat()` kimi-k3/qwen3.7-plus/qwen3.7-max all `CHAT_OK`**. Rollback tag `pre-sync-20260723b` → `36f5d72b` (migration-free — plain `git reset` rollback, NO `alembic downgrade` needed; drop tag post-push).

Prior upstream sync: **2026-07-23** — **24 commits (`cd862756`→`a38b1dae`), CLEAN merge (0 conflicts), NO CVE. ⚠ FIRST SCHEMA CHANGE SINCE 0005 → head `0005`→`0006`.** Merge `1a1aca80`; `main` ff'd → `a38b1dae`. **This is the batch that was BLOCKED 2026-07-22 by `#4174` and rolled back — NOW UNBLOCKED.**
- **✅ `#4174` blocker FIXED by `#4375` `7b330101` fix(tools): exclude injected runtime from list_uploaded_files schema.** The bug was `runtime: Annotated[Runtime, InjectedToolArg] | None = None` (InjectedToolArg nested in the `| None` union → LangChain didn't strip it → the `Runtime` callable leaked into the tool JSON schema → `bind_tools` failed for EVERY `chat()`). Fix = plain `runtime: Runtime` (LangChain auto-injects `Runtime`-typed params, excluding them from the schema). **VERIFIED — `chat()` works across `kimi-k3` + `qwen3.7-plus` + `qwen3.7-max` (all returned OK), full lead-agent toolset binds.**
- **⚠ MIGRATION `0006_agents` (`#4359` `0d4d0cb1` db-backed custom-agent storage) — first alembic revision since 0005.** ADDITIVE: `down_revision="0005_run_stop_reason"`, `upgrade()` only `create_table("agents")` + `ix_agents_user_id` index (drop is downgrade-only). Applied CLEANLY by bootstrap (`Running upgrade 0005_run_stop_reason -> 0006_agents`), `schema_sync` green after. **UNUSED for us — `agent_storage.backend` defaults to `file`** (db opt-in; startup validation only fires if you set `backend: db`), so the `agents` table is created but empty. ⚠ **ROLLBACK NOW NEEDS `alembic downgrade 0005` first** (DB at 0006 would be ahead of pre-0006 code).
- **⚠ `#4279` `4bf028d0` memory v1→v2 Markdown storage migration** present but LAZY (first-read) — did NOT trigger (we run `injection_enabled: false`); our `.deer-flow` memory UNTOUCHED (0 `.v1.bak`, `memory.json` intact). Snapshot at `~/deerflow-memory-premigration-20260723.tgz` (+ scratchpad copy), 4.1MB — precaution per upstream ("one-way; snapshot storage root before upgrading").
- **`client.py` changed** — checkpoint-mode plumbing (`freeze/inject_checkpoint_mode` from `#4292` `42baed8c`) + a middleware-build arg refactor. **`chat()` public API unchanged → LGI pipeline unaffected (empirically verified above).**
- **INERT/opt-in:** `#4347` per-agent model settings (agent-config layer), `#4292` dual-mode checkpoint (default `full` = current behavior), `#4326` pluggable MemoryManager (default stays DeerMem), E2B sandbox fixes (we use Aio), `#4240` mcp OAuth threading lock, `#4267` transient-image cleanup, frontend/TUI/Feishu/docs/AI-disclaimer. **NO consolidation commit → consolidation VERIFIED OFF** (`consolidation_enabled=False`, manager=DeerMem). **`config.example.yaml` config_version stays 29.** Carried patches intact (Dockerfile/`.dockerignore`/`UV_EXTRAS`/WRI re-skin/kimi-k3). **Verified (all green):** rebuild → bootstrap `upgrade head (0006_agents)` (0005→0006 applied) → 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b `schema in sync`** + consolidation OFF + DeerMem → **3c Aio smoke** sandbox `13976566` `SYNC20260723_SANDBOX_OK` → **`chat()` kimi-k3/qwen3.7-plus/qwen3.7-max all OK**. Rollback tag `pre-sync-20260723` → `26143719` (⚠ code rollback also needs `alembic downgrade 0005`; drop tag post-push).

Prior (blocked/rolled-back) attempt: **2026-07-22** — attempted the same batch (then 17 commits, `3c0a45ad`→`8c78d1f4`) but ROLLED BACK: `#4174` `list_uploaded_files` tool leaked its injected `Runtime` into the JSON schema → `bind_tools` broke `chat()`. Restored `local-fixes` to `26143719`, verified `KIMI_K3_OK`; memory never touched. Resolved above by the `#4375` fix.

Prior upstream sync: **2026-07-21** — **10 commits (`97ca7f88`→`3c0a45ad`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `e59af04e`; `main` ff'd → `3c0a45ad`. **LOW-RISK batch — nothing touches our operational path (Aio sandbox / `chat()` / memory / DB schema all unaffected).**
- **`#4187` `fa496c0c` feat(browser): agentic browser control — OPT-IN, OFF BY DEFAULT.** A Playwright `navigate→observe→click/type` tool group (`browser_navigate`/`browser_snapshot`/`browser_click`/…, `group: browser`) shipped as an OPTIONAL `uv --extra browser`; you must UNCOMMENT the browser tools in `config.yaml` AND install the extra to use it. We don't → no Playwright dep, no startup change (Gateway only fails-fast if browser control IS configured but Playwright missing; `/api/features` `browser_control.enabled` gates the UI). ✓ verified `browser_navigate` NOT in our `config.yaml`, startup clean. **A genuinely useful LATENT capability for the [[lgi_pipeline]] research path** (stateful, SSRF-screened, `[ref]`-addressed snapshots — more than the read-only `web_fetch`/`web_capture`); ⚠ requires `GATEWAY_WORKERS=1` if ever enabled (process-local browser sessions).
- **`#4325` `da3feb38` + `#4329` `d2116d86` sandbox fixes — E2B ONLY** (`community/e2b_sandbox/*`); we run the **Aio** sandbox → **inert** (3c smoke verified `AioSandboxProvider` sandbox `34434a95` unaffected).
- **`#4117` `97ca7f88` frontend artifact/markdown rendering hardening** (inert-positive). **Dep bumps:** pillow `12.2.0→12.3.0` (routine, likely a security patch), mcp `1.27.0→1.28.1` (minor, `uv.lock` only — rebuild clean). **Inert:** `#4303` workspace-changes diff-line counting, `#4337` /goal length validation, `#4335` Feishu send_file guard (no Feishu), `#4321` Langfuse skill-scan metadata (no Langfuse).
- **`client.py` UNCHANGED → `chat()` intact → LGI pipeline unaffected. NO memory/consolidation commit → consolidation VERIFIED OFF** (`consolidation_enabled=False`, `prompts_dir`=None). **`config.example.yaml` config_version stays 29.** **Carried patches intact** (Dockerfile readabilipy+Playwright ✓ — the browser feature did NOT modify the base Dockerfile since it's an optional extra; `.dockerignore` ✓; `UV_EXTRAS=postgres` ✓; WRI login/setup re-skin ✓). **Verified (all green):** `make down && make up` → bootstrap `upgrade head (0005_run_stop_reason)` (NO new migration) → 0 boot errors (no Playwright/browser errors), NO redis/provisioner, `:2026` 200 → **3b "schema in sync"** + **6 models** (incl **kimi-k3**) → **consolidation OFF** + **browser NOT enabled** → **3c Aio smoke** sandbox `34434a95` / `SYNC20260721_SANDBOX_OK / Linux / python3.10` → `DeerFlowClient.chat(model_name="kimi-k3")` → `KIMI_K3_OK` (clean). Rollback tag `pre-sync-20260721` → `88a2ac36` (drop post-push).

Prior upstream sync: **2026-07-20 (later²)** — **16 commits (`09e25b8a`→`b565e6c0`, i.e. everything after `1a1c5def`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `54c9a2b6`; `main` ff'd → `b565e6c0`. Scope: 43 files, +7563/−143 (mostly tests). **A bigger, feature-heavy batch — every new-behavior feature is INERT-BY-DEFAULT and verified from the diffs.** Highlights:
- **`#4294` `ac5fd462` feat(backend): bound LLM concurrency + shed burst-rate (429) retries.** ⚠ **NUANCE relevant to the LGI Stage-1 qwen primary path — my first read was WRONG and an adversarial verify corrected it:** the burst-shed tight budget is NOT gated on the (default-OFF, `max_concurrent_calls: 0`) internal limiter — it's assigned by **pattern-matching the PROVIDER's 429 text/code** against `_BURST_PATTERNS = {limit_burst_rate, "rate increased too quickly", "burst rate", 请求速率增长过快, 突发速率}`. Those Chinese phrases are **Alibaba Bailian/Dashscope** burst signals, and Bailian is the **LGI Stage-1 qwen3.7-plus/max provider**, so a qwen Bailian burst-rate 429 now gets a **tightened retry budget (3→2 attempts, +5000ms backoff) then sheds** — fail-FASTER to cross-family escalation (defensible: retrying into a burst-throttle worsens the slope; the orchestrator has escalation fallback). **A kimi/Moonshot/OpenRouter upstream 429 ("rate limit exceeded" + `Retry-After`) does NOT match `_BURST_PATTERNS` → stays `transient` → full `retry_max_attempts` budget → recovery preserved** (empirically `KIMI_K3_OK` this sync). The limiter wraps a single attempt (not the retry loop) and is off by default anyway.
- **`#4230` `39493406` harden Postgres async engine (`pool_recycle` + `command_timeout`) — BENEFICIAL to us:** kills stale-connection 504s on our managed-PG backend. `persistence/engine.py` + `database_config.py`, defaults, no required key.
- **`#4221` `5eb59cb1` + `#4206` sandbox orphan-reconcile peer-kill fix — VALIDATES our redis-strip.** The refactor adds an explicit startup message: *"Sandbox ownership store cannot coordinate across processes (`sandbox.ownership.type: memory`). Safe for a SINGLE gateway instance only — multi-worker/load-balanced … must set `sandbox.ownership.type: redis`, or peers … idle-destroy each other's live sandboxes."* **That is exactly us** — the in-memory ownership backend is a first-class single-instance mode; redis is only needed for multi-worker. Our redis-strip carried patch stands (touches `ownership/redis.py` +214 and `ownership/memory.py`, merged clean, our non-redis path smoke-verified).
- **`#4260` `92c8f2f0` feat(authz): RBAC provider + factory — OFF BY DEFAULT** (`AuthorizationConfig(enabled=False)` → `if not config.enabled: return None`; no import). Inert unless explicitly enabled.
- **`#3964` `ca16b64b` feat(agent): config-declared lead middlewares — OPT-IN** (`extensions.middlewares` in config; we don't set it). ⚠ **This is the commit that touched `client.py` — but ONLY the MCP/skills config-WRITE helpers (`config_data = current_config.to_file_dict()` so the new field survives a write), NOT `chat()`.** `DeerFlowClient.chat()` (LGI pipeline hot path, `stage1_country_research.py:260,292`) is byte-for-byte unchanged → **pipeline unaffected.**
- **3 memory commits — consolidation VERIFIED OFF:** `#4216` `cd0f1e22` (memory config-reload) was **REVERTED in-batch by `#4320` `1073393e`** = net-zero; `#4225` `8511fa6a` consolidated-facts inherit `expected_valid_days` (behavior INSIDE consolidation, only active if ON); `#4208` `9eebc6a9` `_memory_config`/AppConfig auto-reload sync (config plumbing). **No default flip** — re-verified `consolidation_enabled=False`, `prompts_dir`/`patterns_dir`=None.
- **Inert:** `#4057`/`#4315` SkillScan security hardening (AST shell=True bypass, PEP 695 alias), `#4319` serper malformed-URL guard, `#4306` TUI `clear`, `#4197` Slack mrkdwn escape (no Slack), `#4170` workspace-changes symlink-vs-delete classification.
**`config.example.yaml` config_version 28→29** (new OPTIONAL sections: authz/sandbox/database/`llm_call`); **our instance `config.yaml` stays v9 and is unaffected** (as always — the instance version doesn't track the template; no new REQUIRED key blocks startup, empirically confirmed by bootstrap). **Carried patches intact:** Dockerfile readabilipy+Playwright ✓, `.dockerignore` ✓, `UV_EXTRAS=postgres` ✓, WRI login/setup re-skin (maroon `#7b1e2b` + remember-me) ✓. **Verified (all green):** `make down && make up` → bootstrap `branch=versioned → upgrade head (0005_run_stop_reason)` (NO new migration) → 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b "schema in sync — no missing columns"** + **6 models** (incl **kimi-k3**) → **consolidation VERIFIED OFF** → **3c Aio bash smoke** sandbox `b6e4d6bb` / `SYNC20260720C_SANDBOX_OK / Linux / python3.10` → `DeerFlowClient.chat(model_name="kimi-k3")` → `KIMI_K3_OK` (clean, no 429 this run). Rollback tag `pre-sync-20260720c` → `138f8969` (drop post-push).

Prior upstream sync: **2026-07-20 (later)** — **3 commits (`16377b12`→`1a1c5def`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `0106c99f`; `main` ff'd → `1a1c5def`. Scope: 6 files, +617/−1 (mostly tests). **⚠ HEADLINE — `#4314` `1a1c5def` fix(agents): classify web_fetch ERROR PAGES as errors, not successful evidence — GENUINELY RELEVANT to the LGI research path.** Previously a fetched 404/5xx/gateway **error shell** could be handed to the model as successfully-retrieved page content, i.e. Stage-1 research could cite an error page as if it were a real source. Adds `agents/middlewares/tool_result_meta.py` (+365-line fixture test) that classifies error shells by status and attaches category metadata — 500/501 → *stop*, gateway/5xx → *try_alternative* (a different source), keeping the classification identical to `_classify_error_text`. Gate is `_PAGE_CONTENT_TOOL_NAMES = {"web_fetch"}` (all first-party fetch providers normalise to `web_fetch`, so it's provider-agnostic); `web_capture` is deliberately excluded (its dead-target signal is the provider warning suffix). **Complements the [[lgi_pipeline]] Stage-2 verifier: Stage-2 catches bad citations AFTER the fact; this reduces them AT SOURCE.** **The other 2 are INERT:** `#4312` `16377b12` frontend encode uploaded filenames in delete requests; `#4316` `b02308bb` DingTalk drop inbound messages with no conversation identity (no IM channels configured). **Memory subsystem UNTOUCHED — consolidation STILL OFF** (no memory commit in range; re-verified `consolidation_enabled=False`, `prompts_dir`/`patterns_dir`=None). **`config.example.yaml` UNTOUCHED** (config_version stays 28). **`client.py` UNCHANGED → `DeerFlowClient.chat()` intact → LGI pipeline unaffected.** **Carried patches intact:** Dockerfile readabilipy+Playwright ✓, `.dockerignore` `.deer-flow` ✓, `UV_EXTRAS=postgres` ✓, WRI re-skin (login/setup incl. remember-me graft) ✓. **Verified (all green):** `make down && make up` → bootstrap `branch=versioned → upgrade head (0005_run_stop_reason)` (NO new migration) → "Application startup complete", 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** + **6 models** (deepseek-v4-pro/**kimi-k3**/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **consolidation VERIFIED OFF** → **3c Aio bash smoke** sandbox `b05db291` / `SYNC20260720B_SANDBOX_OK / Linux / python3.10 / uv0.8.9` → **BONUS** `DeerFlowClient.chat(model_name="kimi-k3")` → `KIMI_K3_OK`. ⚠ **OBSERVED (benign): kimi-k3 returned a transient upstream 429** ("moonshotai/kimi-k3 is temporarily rate-limited upstream", provider Moonshot AI, `Retry-After: 1`) on attempts 1–2; **the harness retry recovered on attempt 3** — so OpenRouter's free-tier kimi can rate-limit under load; the LGI cross-family escalation should tolerate a retry (it does). Rollback tag `pre-sync-20260720b` → `d20d6651` (drop post-push).

Prior 2026-07-20 — **12 commits (`5b65d543`→`cd34a1a5`), CLEAN merge (0 conflicts — login/setup UNTOUCHED), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `b1c7605b`; `main` ff'd → `cd34a1a5`. Scope: 59 files, +4236/−480. **⚠ HEADLINE — `#4286` `de024646` feat(memory): template externalization** (the only memory-subsystem commit): a REFACTOR that moves the DeerMem prompts/patterns to YAML (`core/prompts/*.yaml`, `core/message_patterns/*.yaml`) and adds two OPTIONAL `DeerMemConfig` fields `prompts_dir`/`patterns_dir` (default `None` = bundled = pre-externalization behavior). **It does NOT touch `consolidation_enabled`** → consolidation stays OFF; **rigorously re-verified under the new code** (see 3b): `DeerMemConfig.from_backend_config({}).consolidation_enabled=False`, field default `False`, and `prompts_dir`/`patterns_dir` both resolve to `None` (bundled). **Security hardening:** `#4236` `0cd55067` reject colon in zip member names (NTFS ADS smuggling on skill install) + `#4265` `a8bf54cb` skillscan detects exfil through instance/dataflow network clients (both matter for the untrusted-content/skill path). **Small robustness for the research path:** `#4239` `d075be02` surface web_fetch target-page error status (the LGI research web_fetch tool), `#4301` `a9a57fb7` handle null `config.configurable` in gateway `_resolve_thread_id`. **Config robustness:** `#4275` `3ed2e1f1` #4124 follow-ups (shared signature helper `config/file_signature.py`, `resolve_config_path` None contract). **Frontend (inert for the pipeline):** `#4282` `39cc26dd` per-thread composer drafts, `#4302` encode thread IDs. **Inert:** `#4287`/`#4274` channel dedupe (no IM channels), `#4289` webhook doc, `#4252` skills tracing. **⚠ `client.py` NOT changed → `DeerFlowClient.chat()` interface intact → LGI pipeline unaffected.** **`config.example.yaml`** = `config_version 27→28` + two COMMENTED optional memory keys (`prompts_dir`/`patterns_dir`, default `None` = bundled) → inert; instance `config.yaml` governs; the bump caused NO startup warning/block (bootstrap clean). **Carried patches intact:** Dockerfile readabilipy+Playwright ✓, `.dockerignore` `.deer-flow` ✓, `UV_EXTRAS=postgres` ✓, WRI re-skin (login/setup incl. remember-me graft) ✓. **⚠ INSTANCE NOTE (not part of sync):** `config.yaml` carries the 2026-07-19 model rename **`kimi-k3`** (`moonshotai/kimi-k3`) — verified working post-rebuild. **Verified (all green):** `make down && make up` → bootstrap `branch=versioned → upgrade head (0005_run_stop_reason)` (NO new migration) → "Application startup complete", 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0005`) + **6 models** (deepseek-v4-pro/**kimi-k3**/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **consolidation VERIFIED OFF** (`DeerMemConfig.consolidation_enabled=False`; `prompts_dir`/`patterns_dir`=None; mode middleware; injection false; backend_config {}) → **3c Aio bash smoke** sandbox `0ce136c4` / `SYNC20260720_SANDBOX_OK / Linux / python3.10 / uv0.8.9` → **BONUS** `DeerFlowClient.chat(model_name="kimi-k3")` → `KIMI_K3_OK`. Rollback tag `pre-sync-20260720` → `cfca2237` (drop post-push).

Earlier 2026-07-19 (later²) — **8 commits (`90d511f3`→`d2f8f61e`), CLEAN merge (0 conflicts — login/setup UNTOUCHED, no re-skin collision this time), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `cb2a064d`; `main` ff'd → `d2f8f61e`. Scope: 28 files, +2036/−90. **The 8:** `#4295` `4746a257` fix(loop-detection): clear the per-tool frequency counter on evict/reset — **RELEVANT** (our long qwen research runs have tripped the tool-frequency hard limit); `#4293` `dd2f73c1` fix(config): normalize the `postgres://` short scheme for the async ORM engine (benign robustness); `#4297` `d2f8f61e` fix(skills): add `security_fail_closed` for moderation-model outages (opt-in — `skill_evolution` is OFF in our instance → INERT); `#4262` `90d511f3` + `#4298` `271a921b` refactor(sandbox): E2B client lifecycle helpers/kill-reuse — **INERT** (we run the AIO sandbox, not E2B; the "consolidate" in #4262's title is E2B lifecycle, NOT memory consolidation); `#4288` `bc9c027a` fix(uploads): claim the converted-markdown filename before writing — ⚠ touches `client.py` but ONLY the file-upload→markdown path; **`DeerFlowClient.chat()` interface UNCHANGED → LGI pipeline unaffected** (re-verified post-rebuild); `#4278` `65792c20` fix(frontend): encode artifact URL path segments (inert); `#4025` `86723538` Monocle trace-based behavioral tests (**TEST-ONLY** — new `backend/tests/monocle/`). **Memory subsystem UNTOUCHED — consolidation STILL OFF** (no memory-consolidation commit in range; `DeerMemConfig.consolidation_enabled=False` re-confirmed via `from_backend_config({})`). **`config.example.yaml`** = `config_version 26→27` + new `skill_evolution.security_fail_closed: true` (defaults SAFE/fail-closed; `skill_evolution` disabled in our instance → inert) — ⚠ upstream added **config-version enforcement** (`test_config_version.py`), but the bump caused **NO startup warning/block** against our instance `config.yaml` (bootstrap clean). **Carried patches intact:** Dockerfile readabilipy+Playwright ✓, `.dockerignore` `.deer-flow` ✓, `UV_EXTRAS=postgres` ✓, WRI re-skin ✓ (login/setup incl. the prior-sync remember-me graft, untouched). **⚠ INSTANCE NOTE (not part of this sync):** the gitignored `config.yaml` also carries a same-day model rename **`kimi-k2.6`→`kimi-k3`** (`moonshotai/kimi-k3`, OpenRouter) — verified working post-rebuild. **Verified (all green):** `make down && make up` → bootstrap `branch=versioned → upgrade head (0005_run_stop_reason)` (NO new migration) → "Application startup complete", 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0005`) + **6 models** (deepseek-v4-pro/**kimi-k3**/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **consolidation VERIFIED OFF** (`DeerMemConfig.consolidation_enabled=False`; mode middleware; injection false; backend_config {}) → **3c Aio bash smoke** sandbox `76e55524` / `SYNC20260719C_SANDBOX_OK / Linux / python3.10 / uv0.8.9` → **BONUS** `DeerFlowClient.chat(model_name="kimi-k3")` → `KIMI_K3_OK`. Rollback tag `pre-sync-20260719c` → `ad75ed56` (drop post-push).

Earlier 2026-07-19 (later) — **5 commits (`e89edb39`→`0f088033`), 2 conflicts (login+setup re-skin — kept OURS skin, grafted upstream remember-me), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `6e13117a`; `main` ff'd → `0f088033`. Scope: 34 files, +1469/−80. **⚠ HEADLINE — `#4255` `a028dfd5` feat(auth): "keep me signed in" — the FIRST login/setup re-skin conflict in weeks.** Upstream adds a `RememberSessionOption` control + a `remember_me` field on every auth submit path (password login/signup, SSO OAuth URL, `/api/v1/auth/initialize` + change-password). **All the LOGIC auto-merged** (rememberMe state, the fetch payloads, `saveRememberLoginPreference`, and the new files `backend/app/gateway/auth/session_cookie.py`, `core/auth/remember-login.ts`, `components/auth/remember-session-option.tsx`); only the JSX conflicted where it overlapped our WRI re-skin. **Resolved keep-OURS-skin + graft-upstream-logic:** kept the maroon `#7b1e2b` buttons, uppercase field labels, the admin-setup callout, and OURS' skinned SSO block; grafted `<RememberSessionOption>` above each submit button (login form + BOTH setup forms) and appended `&remember_me=${rememberMe}` to OURS' SSO OAuth URL; took THEIRS `remember_me` in the initialize payload. **The other 4 (all backend/infra — none touch the embedded `DeerFlowClient` research path used by LGI pipeline + outreach):** `#4284` `e89edb39` fix(gateway): reject non-positive read limits (query validation); `#4281` `75fa028e` fix(artifacts): serve inline binary artifacts via FileResponse for Range support; `#4242` `283cea56` fix(scripts): broaden support-bundle secret-key redaction denylist (**security hardening**); `#4283` `0f088033` fix(gateway): prefer `X-Trace-Id` over `metadata.deerflow_trace_id`. **Memory subsystem UNTOUCHED — consolidation STILL OFF** (no memory commit in range; `DeerMemConfig.consolidation_enabled=False` re-confirmed via `from_backend_config({})` + field default). **`config.example.yaml` UNCHANGED** (not among the 34). **Carried patches intact:** Dockerfile readabilipy+Playwright ✓, `.dockerignore` `.deer-flow` (root, lines 71-72) ✓, `UV_EXTRAS=postgres` ✓, WRI re-skin ✓ — **⚠ UPDATED: login/setup now carry the grafted "keep me signed in" control; future syncs, that IS OURS now.** **Verified (all green):** `make down && make up` → bootstrap `branch=versioned → upgrade head (0005_run_stop_reason)` (NO new migration) → "Application startup complete", 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0005`) + **6 models** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **consolidation VERIFIED OFF** (`DeerMemConfig.consolidation_enabled=False`; mode middleware; injection false; backend_config {}) → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=sync-smoke-20260719b)` → sandbox `a4f1d670` / `SYNC20260719B_SANDBOX_OK / Linux / python3.10 / uv0.8.9` (no-gem — benign all-in-one-sandbox image drift, as since 2026-07-15). **BONUS — auth pages verified LIVE post-recreate:** `/login` + `/setup` render **200** carrying BOTH the WRI skin (`7b1e2b`, "World Research Institute") AND the grafted **"Keep me signed in"** control. Rollback tag `pre-sync-20260719b` → `53572337` (drop post-push).

Earlier 2026-07-18 (later) — **5 commits (`c9b6131f`→`f8bef42a`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `3aac842f`; `main` ff'd → `f8bef42a`. Scope: 13 files, +1052/−33; NO landing/login/setup/i18n/Dockerfile/redis/consolidation touched → no re-skin conflict (merge-tree 0). **⚠ nginx config touched** (`docker/nginx/nginx.conf` + `nginx.local.conf` + helm configmap) but nginx is **NOT a carried patch** (upstream-tracked in local-fixes — only merge commits touch it) → clean merge, and `:2026` verified **200** post-recreate. **The 5:** `#4268` `a0e1d82e` fix(workspace-changes): offload blocking filesystem IO in the text-cache lifecycle (backend blocking-IO robustness); `#4277` `7757e38b` fix(nginx): allow long chat prompts through `/api/langgraph/` without a raw 500 — **LOW relevance** (LGI pipeline + outreach use the EMBEDDED `DeerFlowClient` via docker exec, NOT the HTTP path); `#4250` `5994fdf3` fix: avoid forcing frontend nginx upgrades; `#4280` `f8bef42a` fix(wechat): validate timing config (INERT — no IM channels); `#4270` `208df493` doc(changelog). **Memory subsystem UNTOUCHED — consolidation STILL OFF** (`DeerMemConfig.consolidation_enabled=False` re-confirmed: default + `backend_config: {}` + runtime). **`config.example.yaml`** = COMMENT-ONLY (tidies the commented-out WeChat channel example: `polling_timeout`/`polling_retry_delay`/qrcode comments) → NO key/default change; instance `config.yaml` untouched. **Carried patches intact:** Dockerfile readabilipy+Playwright ✓, `.dockerignore` `.deer-flow` ✓, `UV_EXTRAS=postgres` ✓, WRI re-skin ✓. **Verified (all green):** `make down && make up` → bootstrap (NO new migration, head `0005`) → "Application startup complete" ~3s, 0 boot errors, NO redis/provisioner, `:2026` 200 (nginx serves post-config-change) → **3b sentinel "schema in sync — no missing columns"** (head `0005`) + **6 models** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **consolidation VERIFIED OFF** (`DeerMemConfig.consolidation_enabled=False`; mode middleware; injection false; backend_config {}) → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=sync-smoke-20260718b).get(sid).execute_command(...)` → sandbox `c9d97cb9` / `SYNC20260718B_SANDBOX_OK / Linux / python3.10 / uv0.8.9 / gem`. Rollback tag `pre-sync-20260718b` → `3906071a` (drop post-push).

Earlier 2026-07-18 — **3 commits (`9a4c72db`→`c9b6131f`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `9f560434`; `main` ff'd → `c9b6131f`. Scope: 14 files, +1096/−27; NO landing/login/setup/i18n/Dockerfile/redis/consolidation touched → no re-skin conflict (merge-tree 0). **The 3:** `#4246` `5a5c661e` fix(middleware): recover malformed tool-call ids in dangling repair — robustness for strict OpenAI-compat providers, **RELEVANT to the qwen DeerFlowClient research path** (LGI pipeline + outreach); `#4241` `1ae02913` fix(skills): cap archive entry count in `safe_extract_skill_archive` (zip-bomb/entry-count hardening on skill install — defensive, not the research path); `#4264` `c9b6131f` fix(skills): reload mounted skills without restarting Gateway (additive skills feature; harmless here). **Memory subsystem UNTOUCHED — consolidation STILL OFF** (no memory commit in range; `DeerMemConfig.consolidation_enabled` re-confirmed default `False` + `backend_config: {}` + runtime-resolved). **`config.example.yaml`** = COMMENT-ONLY (expands the `skill_scan.enabled` doc comment to spell out deterministic-analyzer vs always-on safe-extraction coverage) → NO key/default change; instance `config.yaml` untouched. **Carried patches intact:** backend/Dockerfile readabilipy+Playwright ✓, `.dockerignore` `.deer-flow` ✓, `UV_EXTRAS=postgres` ✓, WRI re-skin ✓ (all UNTOUCHED — merge-tree 0). **Verified (all green):** `make down && make up` (gateway+frontend rebuilt) → bootstrap (NO new migration, head `0005`) → "Application startup complete" ~6s, 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0005`) + **6 models** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **consolidation VERIFIED OFF** (`DeerMemConfig.consolidation_enabled=False`; mode middleware; injection false; backend_config {}) → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=sync-smoke-20260718).get(sid).execute_command(...)` → sandbox `3860de06` / `SYNC20260718_SANDBOX_OK / Linux / python3.10 / uv0.8.9 / gem`. Rollback tag `pre-sync-20260718` → `8c77d3df` (drop post-push).

Earlier 2026-07-17 — **13 commits (`b3a0dac8`→`9a4c72db`), CLEAN merge (0 conflicts), MIGRATION-FREE (head stays `0005`), NO CVE.** Merge `dc29032a`; `main` ff'd → `9a4c72db`. Scope: 76 files, +6075/−284; NO landing/login/setup/i18n/Dockerfile/redis/consolidation touched → no re-skin conflict (merge-tree 0). ⚠ **Dating note:** the system clock read **2026-07-17** for this sync although the entry below is labeled 2026-07-19; the sequence is authoritative **by code** — this continues exactly from the prior tip `b3a0dac8` — not by the calendar labels. **⚠ HEADLINE — authz Phase-1A scaffolding (`#4203` `10890e10`):** propagates a trusted authorization Principal context (new `deerflow/authz/principal.py` + `test_authorization_principal.py` + 3 planning docs under `docs/plans/`); **ADDITIVE/INERT** — Phase 1A provides only the trusted identity chain; automatic Layer-1 filtering + Layer-2 enforcement middleware remain separate future work, and no guardrail provider is configured → zero runtime gating. **Memory subsystem: consolidation STILL OFF** — NO memory-consolidation commit in range; the one `<memory>`-tagged commit (`#4209` `e7d7da9e`) is a FRONTEND streamdown fix (strips `<memory>` tags to avoid a React console error), unrelated to the consolidation subsystem. `DeerMemConfig.consolidation_enabled` re-confirmed default `False` in the merged code + our `backend_config: {}` + runtime-resolved `False`. **Security:** `#4253` `ae223199` escape MindIE tool-response content against a `</tool_response>` breakout (prompt-injection hardening — matters for the LGI-outreach untrusted-content path). **New middlewares (additive):** `agents/middlewares/skill_tool_policy_middleware.py` (`#4098` apply allowed-tools only to ACTIVE skills — passive/enabled skills no longer clamp the toolset) + `agents/middlewares/tool_output_synopsis.py` (`#3377` structured typed synopsis for oversized tool-output previews). **Other:** `#4245` preserve single tildes in markdown, `#4219` refuse empty SOUL.md updates in update_agent, `#4235` TUI interrupt an active run before /quit, `#4247` mcp passive-skill-tool-visibility test. **Inert (DeerFlowClient research path uses no IM channels / no provisioner):** `#4229`/`#4251`/`#4231` Feishu/connect-binding/WeChat channel fixes, `#3929`/`#4190` helm sandbox Services default ClusterIP. **`config.example.yaml`** = COMMENT-ONLY (tool_output synopsis doc + an optional `preview_head/tail` sampling note) → NO consolidation/memory-default change; our gitignored `config.yaml` governs. **Carried patches intact:** backend/Dockerfile readabilipy+Playwright ✓, `.dockerignore` `.deer-flow` ✓, `UV_EXTRAS=postgres` ✓, WRI re-skin ✓ (all UNTOUCHED — merge-tree 0). **Verified (hardened, all green):** `make down && make up` (gateway+frontend rebuilt) → bootstrap (NO new migration, head stays `0005`) → "Application startup complete" <3s, 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0005`) + **6 models** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **consolidation VERIFIED OFF** (`DeerMemConfig.consolidation_enabled=False` — default in merged code + `backend_config: {}` + runtime-resolved; mode middleware; injection false) → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=sync-smoke-20260717).get(sid).execute_command(...)` → sandbox `2ba39c90` / `SYNC20260717_SANDBOX_OK / Linux / python3.10 / uv0.8.9 / gem` (gem canary back). Rollback tag `pre-sync-20260717` → `14157fb4` (drop post-push).

Earlier 2026-07-19 — **7 commits (`45865e9f`→`b3a0dac8`), CLEAN merge (0 conflicts), + NEW MIGRATION `0005_run_stop_reason` (head 0004→0005), NO CVE.** Merge `b1c933a0`; `main` ff'd → `b3a0dac8`. Scope: 43 files, +2091/−375; NO landing/login/setup/i18n/Dockerfile/redis touched → no re-skin conflict (merge-tree 0). **⚠ HEADLINE — first new migration since 0004: `0005_run_stop_reason` (#4188)** = additive/safe (a single NULLABLE `runs.stop_reason` VARCHAR(50) via `safe_add_column`, no backfill/default); applied cleanly on `make up` bootstrap (`branch=versioned → upgrade head 0005`, log "Running upgrade 0004_run_ownership -> 0005_run_stop_reason"), sentinel confirms it. **Memory subsystem touched again (3 commits, consolidation STILL off):** `#4143` LLM-assigned per-fact expiry (new `backend_config` fields `staleness_max_lifetime_multiplier: 20.0` / `staleness_max_extension_days: 3650`; staleness review gains an EXTEND branch — our `backend_config: {}` → all DEFAULT, moot with injection off); `#4217` treat explicit null `backend_config` values as omitted in DeerMemConfig (robustness for a null `model:` key — WE DON'T HIT IT, ours is `{}` with no null model); `#3556` record effective memory identity per run. **Config re-verify (rigorous):** our RESTRUCTURED `config.yaml` (from 2026-07-15: `backend_config: {}` + explicit mode/manager_class/injection_enabled) went LIVE this recreate and resolves clean — `mode=middleware`, `injection_enabled=False`, `manager_class=deermem`, **`DeerMemConfig.consolidation_enabled=False` RESOLVED** (rigorously instantiated under the new #4217/#4143 code; new staleness fields default 20.0/3650). Other: `#4215` subagent checkpoint namespace, `1769b2de` run stop_reason from context. **Inert:** `#4222`/`#4218` channel/GitHub @mention+case fixes (no IM/GitHub channels). **Carried patches intact** (backend/Dockerfile readabilipy+Playwright, `.dockerignore` `.deer-flow`, `UV_EXTRAS=postgres`, WRI re-skin untouched; redis defn present but NO redis container post-`up`). **Verified (hardened, all green):** `make up` (gateway+frontend rebuilt) → bootstrap `upgrade head 0005` (NEW migration applied) → "Application startup complete", 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0005`, incl. new `stop_reason` col) + **6 models** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **consolidation VERIFIED OFF** (`DeerMemConfig.consolidation_enabled=False`; mode middleware; injection false; backend_config {}) → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=e778f372…).get(sid).execute_command(...)` → sandbox `3c4103ce` / `SYNC0716_SANDBOX_OK / Linux / python3.10 / uv0.8.9`. Rollback tag `pre-sync-20260719` → `cb7325ee` (drop post-push).

Earlier 2026-07-15: **17 commits (`656f6b36`→`45865e9f`), CLEAN merge (0 conflicts), migration-free (head stays `0004`), NO CVE.** Merge `ea1ff7d6`; `main` ff'd → `45865e9f`. Scope: 97 files, +8088/−3109; **NO landing/login/setup/i18n/Dockerfile/redis touched → no re-skin conflict** (merge-tree 0). **⚠ HEADLINE — memory-subsystem refactor `#4122` (pluggable memory abstraction + self-contained DeerMem backend):** reorganizes the `memory:` config — `consolidation_*`/`storage_path`/`model_name`/`staleness_*` MOVED under `backend_config:` (DeerMem-private); a new top-level `manager_class` backend selector (default `deermem`); `enabled`/`mode`/`injection_enabled` stay host-shared. **`MemoryConfig` has a back-compat auto-migration shim** — legacy top-level keys auto-migrate into `backend_config` with a warning, so our old-structure `config.yaml` `memory:` block (`storage_path: memory.json`, `model_name: null`, `injection_enabled: false`) loads unchanged. **Load-bearing re-verify — consolidation still OFF:** `DeerMemConfig.consolidation_enabled` RESOLVES to `False` (rigorously instantiated from the effective `backend_config`, not just unset), `mode=middleware`, our carried **`injection_enabled=False`** (LGI-batch anti-pollution, 2026-05-26) preserved, `manager_class=deermem`. **Notable (relevant):** `#4162` html-escape the conversation block in MEMORY_UPDATE_PROMPT (prompt-injection hardening — LGI-outreach untrusted-content path); `#3800` keep `create_thread` idempotent under an insert race (gateway robustness — LGI pipeline + outreach discovery both hit the gateway); `#4181` flush memory queue on graceful shutdown; `#4193` sanitize invalid tool-call arguments; `#4199`/`#4201` goal-continuation + tui-delta fixes; `#4160`/`#4166` skills/agent config guards. **Opt-in/inert:** `#4127`/`#4063` pluggable authz scaffolding (Phase 0 — no provider configured → inert), `#4104` GitHub-webhook dedupe (no GitHub channel), `#4175` helm CI, `#4211` h3 frontend dep bump, docs. **`config.example.yaml`** memory section restructured (consolidation under `backend_config`, still defaults `false`) — we carry no local delta on it. **Carried patches intact:** backend/Dockerfile readabilipy+Playwright, `.dockerignore` `.deer-flow`, `UV_EXTRAS=postgres`, WRI re-skin (hero+login+i18n UNTOUCHED). **Verified (hardened, all green):** `make up` (gateway+frontend rebuilt) → bootstrap `branch=versioned → upgrade head (0004_run_ownership)` (no new migration) → gateway clean start, 0 boot errors, **NO redis / NO provisioner**, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0004`) + **6 models** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **`memory.mode=middleware`, `injection_enabled=False`, `manager_class=deermem`, `DeerMemConfig.consolidation_enabled=False` VERIFIED OFF (under the new schema)** → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=e778f372…).get(sid).execute_command(...)` → sandbox `b743e4c3` / `SYNC0715_SANDBOX_OK / Linux / Ubuntu 22.04 / python3.10 / uv0.8.9`. ⚠ the old `gem` canary is now absent (`no-gem`) — a benign `all-in-one-sandbox:latest` image drift (config.yaml line 804), NOT the code sync; bash+python+uv all functional. Rollback tag `pre-sync-20260715` → `1302250f` (drop post-push).

Earlier 2026-07-14 (later): **15 commits (`41b137c4`→`656f6b36`), CLEAN merge (0 conflicts), migration-free (head stays `0004`), NO CVE.** Merge `3e08c3de`; `main` ff'd → `656f6b36`. Scope: 40 files, +3303/−289; **NO landing/login/setup/i18n touched → no re-skin conflict** (merge-tree exit 0). **Notable (relevant):** `#4182` html-escape the summary input blocks in the summarization prompt (prompt-injection hardening — matters for the LGI-outreach untrusted-content path); `#4072` **window the LoopDetection tool-frequency counter so long runs don't false-trip** (helps our long qwen research runs — outreach discovery + LGI pipeline have hit "tool frequency hard limit"); `#4080` drop orphan ToolMessages so strict OpenAI-compat providers (**qwen**) don't 400; `#4140` stop persisting base64 image data in checkpoint state (checkpoint-bloat); `#4118` persist run duration in checkpoints; `#4124` invalidate MCP tools cache on config content+path (not just mtime); `#4090` legacy-backfill creates missing Index objects (INERT — already versioned at `0004`); `#4161` prohibit task tool in general-purpose subagent prompt. **Inert:** firecrawl align `#4151` + its revert `#4165` (no firecrawl), `#4141` Volcengine Coding Plan (COMMENT-ONLY config.example example), `#4131` GitHub review-comment fan-out, `#4169` skills-review CI, `#4147` frontend branch-action. **Carried patches intact:** backend/Dockerfile readabilipy+Playwright, `.dockerignore` `.deer-flow`, WRI re-skin (hero + i18n UNTOUCHED — no conflict). **`config.example.yaml` change = COMMENT-ONLY Volcengine example → NO consolidation/memory-default change** (memory_config.py defaults reconfirmed on the new image: `mode` default `middleware`, `consolidation_enabled` default `False`; our `config.yaml` sets neither). **Verified (hardened, all green):** `make down && make up` (gateway+frontend rebuilt) → bootstrap `branch=versioned → upgrade head (0004_run_ownership)` (no new migration) → "Application startup complete", 0 boot errors, **NO redis / NO provisioner**, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0004`) + **6 models** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **`memory.mode=middleware` + `consolidation_enabled=False` (image defaults, unset in config.yaml) VERIFIED OFF** → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=e778f372…).get(sid).execute_command("echo SYNC0714B_SANDBOX_OK && uname -s && whoami")` → `AioSandboxProvider`/sandbox `7f30d1c2`/`SYNC0714B_SANDBOX_OK / Linux / gem`, released ok; log window clean (zero 5xx/traceback/consolidation). Rollback tag `pre-sync-20260714b` → `c119731a` (drop post-push).

Earlier 2026-07-14: **23 commits (`2bd0f56a`→`41b137c4`), 1 conflict (re-skin hero, kept OURS), migration-free (head stays `0004`), NO CVE — SECURITY-significant (4 prompt-injection/escape hardening fixes).** Merge `bc76175a`; `main` ff'd → `41b137c4`. Scope: 120 files, +7295/−1078. **Conflict:** `frontend/src/components/landing/hero.tsx` — upstream `#4092` tweaks the Galaxy/FlickeringGrid landing-hero background *positioning*; our WRI re-skin hero is a full custom maroon-gradient `<section>` using neither component, so **kept OURS** — nothing to graft. **The 23 — security (matter for the LGI-outreach untrusted-content path):** `#4155` block forged framework tags in the input guardrail, `#4157` html-escape subagent descriptions before `<subagent_system>`, `#4137` html-escape SOUL.md before `<soul>`, `#4128` escape untrusted skill metadata before the model prompt. **Sandbox/skill hardening:** `#4116` provisioner `/api/*` now requires `PROVISIONER_API_KEY` (opt-in; empty default → provisioner stays off), `#4153/#4130` skillscan recognizes more outbound network sinks, `#4154` validate MCP tool names at load, `#4108` output-mask regex single owner, `#4129` scope slash-skill whitelist to the run owner, `#4103` activate slash skill once/run, `#4146` scope OpenAI-compat rules to BaseChatOpenAI. **Robustness:** `#4065` context-compress bug, `#4064` cancel→lease takeover multi-worker (inert single-worker), `#4102` stream_chunk_timeout default on all BaseChatOpenAI subclasses, `#4136` load SOUL.md w/o config.yaml, `#4086` tool_search MAX_RESULTS cap off for `select:`. **Features (opt-in, OFF):** `#4024` Monocle observability (env-gated, process-global OTel — inert unless `MONOCLE_TRACING`), `#4115` subagent total-delegation cap (`subagents.max_total_per_run` default 6). **`#4034` memory = TEST-ONLY** (staleness/updater test additions; no consolidation/mode change). **`config.example.yaml` 22→24** (additive docs: Monocle/provisioner_api_key/max_total_per_run — our gitignored `config.yaml` governs → consolidation stays OFF, mode default middleware); **`docker-compose-dev.yaml`** +`PROVISIONER_API_KEY=${…:-}` passthrough (additive, empty default; redis service defn byte-unchanged pre=post, still not started — verified NO redis container post-`up`). **Carried patches intact:** backend/Dockerfile readabilipy+Playwright, `.dockerignore` `.deer-flow`, WRI re-skin (hero kept OURS); no i18n/auth re-skin files touched → no new re-skin strings. **Verified (hardened, all green):** `make down && make up` (gateway+frontend rebuilt) → bootstrap `branch=versioned → upgrade head (0004_run_ownership)` (no new migration) → "Application startup complete", 0 boot errors, **NO redis / NO provisioner** container, `:2026` 200 → **3b sentinel "schema in sync — no missing columns"** (head `0004`) + **6 models** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **effective `memory.mode=middleware` (image default, unset in config.yaml), `consolidation_enabled=False` (image default), `memory.enabled=True`** → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=e778f372…).get(sid).execute_command("echo SYNC0714_SANDBOX_OK && uname -s && whoami")` → `AioSandboxProvider`/sandbox `bcff13e3`/`SYNC0714_SANDBOX_OK / Linux / gem`, released ok; log window clean (zero 5xx/traceback/consolidation). Rollback tag `pre-sync-20260714` → `10d1ba8f` (drop post-push).

Earlier 2026-07-13: **4 commits (`897be7e0`→`2bd0f56a`), CLEAN merge (0 conflicts), migration-free (head `0004`), NO CVE — all minor sandbox/subagent fixes.** Merge `e4379880`; `main` ff'd → `2bd0f56a`. Scope: 8 files (local_sandbox.py, sandbox/tools.py, subagents/executor.py + 5 tests), +257/−31; NO frontend → no re-skin conflict. **The 4:** `#4051` allow bash after cwd setup failure + `#4110` guard the sandbox path-translation regex with a segment boundary (**both were the 2 DEFERRED from the 07-12-later sync — now cleared**), `#4058` use `os.sep` in the reverse-resolve containment check **on Windows** (INERT for us — Linux), `#4056` classify recursion-capped subagent LLM error fallbacks as failed (subagent run path). **Carried patches intact:** backend/Dockerfile readabilipy+Playwright, `.dockerignore` `.deer-flow`, WRI re-skin all present (185 local-only commits vs upstream). **Verified (hardened, all green):** `make up` (gateway+frontend rebuilt) → bootstrap `upgrade head (0004_run_ownership)` (no new migration) → "Application startup complete", 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync"** (head `0004`) + **6 models** → **`memory.mode=middleware`, `consolidation_enabled=False`, `enabled=True`** → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=e778f372…).get(sid).execute_command("echo SYNC0713_SANDBOX_OK && uname -s && whoami")` → `AioSandboxProvider`/sandbox `6bcad75c`/`SYNC0713_SANDBOX_OK / Linux / gem`, released ok; log clean. Rollback tag `pre-sync-20260713` → `e8bed30d` (dropped post-push). Deferred backlog now ZERO.

Earlier 2026-07-12 (later): **25 commits (`c143c041`→`897be7e0`), 1 conflict (re-skin, kept OURS), migration-free (head stays `0004`), SECURITY-significant (3 CVEs + 3 prompt-injection fixes).** Merge `18539c80`; `main` ff'd → `897be7e0`. Scope: 53 files, +2735/−188. **Conflict:** `frontend/src/components/workspace/settings/about-content.ts` — upstream `#4126` (show real project version on the About page) collided with our WRI re-skin title; **kept OURS** (`# About WRI AI`, no version, no `bytedance/deer-flow` title link — DeerFlow attribution stays in the "Built On" section); no upstream logic to graft. **Carried patches intact:** on the conflict surface upstream touched only `frontend/Dockerfile` (auto-merged clean, NOT a conflict); backend/Dockerfile readabilipy+Playwright, `.dockerignore` `.deer-flow`, WRI login/setup/landing re-skin all verified present (182 local-only commits vs upstream). **Security:** `#4125` CVE-2026-33128, `#4106` CVE-2026-35209, `#4093` CVE-2026-49477 + prompt-injection hardening `#4119` (html-escape memory context summaries rendered into the injection prompt), `#4097` (html-escape memory facts), `#4099` (neutralize prompt-injection tags in `web_capture` results) — the last three matter directly for the LGI-outreach plan (untrusted web-researched content → deer-flow). **Other:** memory null-confidence/parse-gating fixes (`#4074/#4075/#4076/#4073`), runtime/sandbox robustness (`#4077` serialize SQLite event-store writes, `#4085` drop silent streaming delta-discard, `#4082` re-buffer subagent batch on flush failure, `#4079` str_replace empty-file, `#4096` stop glob/grep surfacing disabled skills), `#4114` show assistant text during tool steps, `#4055` require_mention gating, `#4084` MCP per-server OAuth priming, `#4088` continuation-count race. **Verified (hardened, all green):** `make up` (gateway+frontend rebuilt) → bootstrap `upgrade head (0004_run_ownership)` (no new migration) → "Application startup complete", 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync"** (head `0004`) + **6 models** → **`memory.mode=middleware`, `consolidation_enabled=False`, `enabled=True`** → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=e778f372…).get(sid).execute_command("echo SYNC0712C_SANDBOX_OK && uname -s && whoami")` → `AioSandboxProvider`/sandbox `1639b4e6`/`SYNC0712C_SANDBOX_OK / Linux / gem`, released ok; log clean (NO orphan-recovery this time — DB already at `0004`, no inflight orphans); frontend Ready 227ms. Rollback tag `pre-sync-20260712b` → `3c6467a5` (dropped post-push). **⚠ Upstream advanced +2 DURING this sync (`897be7e0`→`c82fba41`): `#4110` guard the sandbox command path-translation regex with a segment boundary, `#4051` allow bash after cwd setup failure — both minor sandbox fixes, no CVE/migration. The `main` mirror was ff'd to `c82fba41`; local-fixes stays at the verified `897be7e0` merge → the +2 are DEFERRED to the next sync (didn't chase a moving tip).**

Earlier 2026-07-12: **2 commits (`1ebf59fe`→`c143c041`), CLEAN merge (0 conflicts), migration-free (head stays `0004`).** Merge `5a1ce4c5`; `main` ff'd → `c143c041`. **The 2:** `#3994` fix(config) checkpointer honors the unified `database:` config (backend sqlite|postgres) instead of needing a legacy `checkpointer` section — legacy section stays authoritative when present, so backward-compatible; in `checkpointer/provider.py`, our postgres run/persist path → warranted the smoke; `#4069` fix(wecom) null-quote guard in the WeChat-Work ws handler — **INERT for us (WeCom is commented out in config.yaml)**. 6 files, 4 tests. **Verified (hardened, all green):** `make up` → bootstrap `upgrade head (0004_run_ownership)` (no new migration) → "Application startup complete", 0 boot errors, NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync"** (head `0004`) + **6 models** → **3c Aio bash smoke** `execute_command("echo SYNC0712_SANDBOX_OK && uname -s")` → `AioSandboxProvider`/`dce3d225`/`SYNC0712_SANDBOX_OK / Linux`; `memory.mode=middleware`, consolidation `False`; log clean. Rollback tag `pre-sync-20260712` → `b062dec4` (drop post-push).

Earlier 2026-07-11 (later): **17 commits (`bbb3deb2`→`1ebf59fe`), CLEAN merge (0 conflicts), + FIRST NEW MIGRATION since 0003 (alembic head 0003→0004) + a CVE fix.** Merge `5a89a681` (no re-skin commit — 0 new "DeerFlow" i18n strings); `main` ff'd → `1ebf59fe`. Scope: 140 files, +9794 (test/skill/plans-heavy). **⚠ MIGRATION `0004_run_ownership` — VERIFIED SAFE + APPLIED:** additive only — `safe_add_column` two NULLABLE cols on `runs` (`owner_worker_id` varchar(128), `lease_expires_at` timestamptz) + idempotent indexes `ix_runs_lease` and the UNIQUE `uq_runs_thread_active` (one active run per thread); `down_revision=0003_scheduled_tasks`. Bootstrap ran `upgrade 0003→0004` on `make up` (advisory-locked), head now `0004_run_ownership`, cols+indexes confirmed present, schema sentinel "schema in sync". **The unique index did NOT trip on existing data (single-worker, no dup active runs).** **Benign boot WARNING: "Recovered 7 orphaned inflight run(s) as error"** — the NEW run-ownership reconciliation (`#3948`/`#4003`) cleaning up old inflight runs on startup and setting their STATUS to error; expected, not a failure. **The 17 commits — key ones:** `#4089` CVE-2026-49476 (3-line `uv.lock` transitive-dep bump, inert to code); `#4023` **memory tool sets** — adds `memory.mode: middleware|tool`, the new `tool` mode (model calls memory_search/add/update/delete) is EXPERIMENTAL OPT-IN, **`config.example.yaml` ships `mode: middleware` = our current passive extraction → VERIFIED effective `memory.mode=middleware` on the new image (our gitignored config doesn't set it), consolidation still False**; `#4067` guardrails empty-allowlist now DENIES all (was fail-open); `#4044` html-escape memory state in MEMORY_UPDATE_PROMPT (prompt-injection hardening, like #4028); `#4053` sandbox output-mask regex boundary; `#4078` read_file one-sided ranges; `#4071` SSE reconnect hang fix; `#3948/#4003` multi-worker run atomicity (the code side of migration 0004 — inert single-worker); `#4033/#6389` ensure visible response after tool runs (our run path); `#4037` new `skill-reviewer` public skill + quality gate (inert unless used); `#4050` CI nightly (inert). `config_version: 21→22` (informational). **Verified (hardened, all green):** `make up` (gateway+frontend rebuilt) → bootstrap `upgrade head (0004_run_ownership)` → "Application startup complete", NO redis/provisioner, `:2026` 200 → **3b sentinel "schema in sync"** + **alembic head `0004`** + new `runs` cols/indexes present + **6 models intact** → **effective config: `memory.mode=middleware`, `consolidation_enabled=False`, `memory.enabled=True`** → **3c Aio bash smoke** `get_sandbox_provider().acquire_async(user_id=e778f372…).execute_command("echo SYNC0711B_SANDBOX_OK && uname -s")` → `AioSandboxProvider`/sandbox `47e05ed4`/`SYNC0711B_SANDBOX_OK / Linux`. Log clean (only the benign orphan-recovery warning; zero 5xx/traceback/consolidation). Rollback tag `pre-sync-20260711b` → `5e5cbe39` (drop post-push).

Earlier 2026-07-11: **6 commits (`be637163`→`bbb3deb2`), CLEAN merge (0 conflicts), migration-free, backend-only.** Merge `a2c24c97`; `main` ff'd → `bbb3deb2`. Scope: 15 files, **8 of them tests** (807 insns, ~half tests); **0 migrations (head stays `0003`), 0 compose, 0 Dockerfile, 0 frontend, 0 i18n, 0 `docker/`** → zero carried-patch overlap (redis-strip, `.dockerignore` `.deer-flow`, `UV_EXTRAS=postgres`, Dockerfile readabilipy+Playwright, WRI re-skin, `read_before_write.enabled: true` all verified intact post-merge). **⚠ Recon note: `git diff --name-only local-fixes..upstream/main` is MISLEADING — it lists OUR divergence (landing re-skin, redis-strip, etc.) as "touched", which looks like a huge carried-patch collision. Use `main..upstream/main` (main = clean upstream tip) to see what the NEW commits actually change.** **The 6 commits:** `#4028` html-escape fact content in the memory prompt's staleness/consolidation sections (security / prompt-injection hardening — `memory/updater.py`, NOT the consolidation toggle); `#4042` classify LLM error fallbacks as failed (`subagents/executor.py` + `llm_error_handling_middleware.py`); `#4040` inject durable context before compaction (`subagents/executor.py`); `#3991` fix circuit-breaker wedging after a non-retriable half-open probe; `#4046` `llm_text` unit tests (inert); `#4045` ja/fr/ru README Langfuse docs (inert). Live-code sits in the subagent-executor + LLM/tool error-handling middlewares (the run path) → warranted the smoke. **Verified (hardened, all green):** `make up` (gateway rebuilt + recreated; frontend cached — no FE change) → "Application startup complete", `bootstrap: branch=versioned -> upgrade head (0003_scheduled_tasks)` → `bootstrap: complete`, 0 boot errors, **NO redis / NO provisioner**, app `:2026` 200 → **3b `schema_sync.py` sentinel "schema in sync — no missing columns"** → **6 models intact** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro; config.yaml byte-identical) → **3c Aio bash smoke** via `get_sandbox_provider().acquire_async(user_id=e778f372…).get(sid).execute_command("echo SYNC0711_SANDBOX_OK && uname -s")` → `AioSandboxProvider` → sandbox `32f520e2` → `SYNC0711_SANDBOX_OK / Linux` (no TypeError). Consolidation reconfirmed **OFF** (`MemoryConfig().consolidation_enabled=False`). Log window clean: zero 5xx / traceback / consolidation activity. Rollback tag `pre-sync-20260711` → `9119078b` (drop post-push).

Earlier 2026-07-10 (later): **8 commits (`90976426`→`be637163`), CLEAN merge (0 conflicts), migration-free, NOT inert (both images rebuilt).** Merge `1bb6d9e1`; local-fixes tip `c4fa271c` (+1 local re-skin commit, below); `main` ff'd → `be637163`. Scope: 21 files (7 tests, 2 new frontend voice modules); **0 migrations (head stays `0003`), 0 compose, 0 Dockerfile, 0 `docker/`** → every carried patch verified intact post-merge (redis-strip, `.dockerignore` `.deer-flow` ×2, `UV_EXTRAS=postgres`, Dockerfile readabilipy+Playwright ×5, WRI auth/landing re-skin; `read_before_write.enabled: true`). **The recurring i18n re-skin collision did NOT bite this time:** `#4036` (voice dictation) edits the same `en-US.ts`/`zh-CN.ts` as our WRI re-skin and `git merge-tree` flagged them "changed in both", but a real dry-run merge (hard-aborted before touching `local-fixes`) exited 0 — our re-skin hunks (lines 64/521/634/815) and upstream's voice strings (line 122) auto-3-way-merge. **NEW local re-skin commit `c4fa271c`:** the added `voiceInputStart` strings named "DeerFlow" → re-skinned to "WRI AI" in both locales (consistency with the standing re-skin). **The 8 commits:** `#4026` scrub abbreviated `*_PASS` + Postgres `PGPASSFILE` from skill env (security win, extends the #4018 pattern we carry); `#3992` UnboundLocalError in memory injection when facts empty; `#3993` KeyError in staleness review when a fact has no id; `#3989` AttributeError in ThreadDataMiddleware when `runtime.context` is None; `#4035` guard the sandbox reverse-path-translation regex with a segment boundary; `#4036` voice dictation input (Web Speech API mic button — inert unless clicked); `#3995`/`#4022` docs. **`config.example.yaml` change is COMMENT-ONLY** (documents `storage_path` behaviour — no new key/default, so the gitignored-config silent-default risk does NOT apply). Memory fixes are to injection/staleness, NOT consolidation — **consolidation stays OFF (default `False` on the new image, our `config.yaml` doesn't set it — reconfirmed).** **Verified (hardened, all green):** `make up` (gateway+frontend rebuilt + recreated) → "Application startup complete", 0 boot errors, **NO redis / NO provisioner** container, app `:2026` 200 → **3b `schema_sync.py` sentinel "schema in sync — no missing columns"** + alembic `upgrade head (0003_scheduled_tasks)` + **6 models intact** (deepseek-v4-pro/kimi-k2.6/qwen3.6-plus/qwen3.7-plus/qwen3.7-max/mimo-v2.5-pro) → **3c bash smoke**: full HTTP path exercised (register 201 → `/api/models` 200 → `POST /api/langgraph/threads` 200 [CSRF: `X-CSRF-Token` header echoing the `csrf_token` cookie, Origin `https://app.worldresearch.org` — the `GATEWAY_CORS_ORIGINS` value] → `/runs/wait` → run created + dispatched to worker) **AND the Aio sandbox executed bash end-to-end** via `get_sandbox_provider().acquire_async(...).get(sid).execute_command("echo SYNC0710B_SANDBOX_OK && uname -s && pwd")` → `AioSandboxProvider` → sandbox `3fcd9893` → `SYNC0710B_SANDBOX_OK / Linux / /home/gem` (exercises the #4035 path-translation subsystem; no TypeError). **⚠ 3c NOTE: the canonical `ts_team@sipmm.edu.sg` chat-run wasn't used — that password isn't in the gist (by design).** Instead a throwaway user (`smoke_sync_0710b@sipmm.edu.sg`, uid `4adf5034…`) drove the HTTP path; its run errored `Agent directory not found: …/agents/deerflow` because a fresh user has no provisioned agent (unrelated to the merge — it's upstream of sandbox execution), so the sandbox leg was proven directly via the provider against the real provisioned user `e778f372…`. **The throwaway user + its thread/run/checkpoint were REMOVED post-sync** (transactional delete via the gateway engine — `get_app_config()`→`init_engine_from_config(cfg.database)`→scoped `DELETE`s in FK-safe order [checkpoints→runs→threads_meta→users], guarded so exactly one `users` row disappeared and the target's email matched; 2→1 users. No better-auth session/account tables exist in this DB, and no on-disk `.deer-flow/users/<uid>` dir was ever created — the run failed before provisioning). Log window clean: the only traceback is that benign agent-dir error; zero 5xx, zero consolidation activity. Rollback tag `pre-sync-20260710b` → `4113a2a9` (dropped post-push).

Earlier 2026-07-10: **8 commits (`488ec178`→`90976426`), CLEAN merge, migration-free, but NOT inert (gateway image rebuilt).** Merge `3becab82`; `main` ff'd → `90976426`. Scope: 44 files, 16 of them tests; **0 migrations (head stays `0003`), 0 compose, 0 Dockerfile, 0 frontend, 0 `docker/`** → every carried patch untouched (redis-strip, `.dockerignore` `.deer-flow`, `UV_EXTRAS=postgres`, Dockerfile readabilipy+Playwright, WRI auth/landing re-skin; `read_before_write.enabled: true` preserved). Zero conflicts — pre-verified with a throwaway `git worktree add --detach` dry-run before touching `local-fixes`. **⚠ The commit to know is `#3996 feat(memory): memory consolidation`** — it lets the LLM merge fragmented facts into one synthesized fact, and upstream is explicit that this is **LOSSY: source fact content is permanently replaced, only the source IDs survive in `consolidatedFrom`.** It ships `consolidation_enabled: false` by default. **We do NOT set the key in our (gitignored) `config.yaml`, so we inherit `False` — verified against the NEW image**, and the code gates it twice (prompt-build time AND apply time, deliberately, so a config change racing a debounced update cannot silently merge facts). **Keep it off** unless a memory backup/audit story exists; `memory.enabled` is `true` here. Other commits inert or safe for our config: `#4019` MCP auto-promote is gated on `tool_search.enabled` (=`false` here, so `auto_promote_top_k: 3` never fires); `#4012` fixes malformed redis reconnect ids in the **redis** stream bridge (we run the in-memory bridge, single worker, no redis container); `#4018` scrubs `MYSQL_PWD`/`REDISCLI_AUTH`/`REDIS_AUTH` from the inherited skill env (exact-match, wildcards deliberately avoided so `PWD`/`OLDPWD` survive) — a straight security win; `#3990` full-res `image_search` URLs. **Live-code changes that warranted the full smoke:** `#4009` (subagents inherit summarization middleware + hardened step capture), `#4017` (tool-output tail truncation), plus `lead_agent/agent.py`, `utils/messages.py`, and the tool-output-budget / tool-error-handling middlewares — i.e. the path long `web_fetch` outputs take, which the LGI pipeline leans on. **Verified (hardened, all green):** `make up` (gateway+frontend recreated, new gateway image) → "Application startup complete", 0 errors, **NO redis / NO provisioner** container, app `:2026` 200 → **3b `schema_sync.py` sentinel "schema in sync — no missing columns"** + alembic `upgrade head (0003_scheduled_tasks)` → **effective-config probe on the new image: `consolidation_enabled=False`, `tool_search.enabled=False`** → **3c real-chat bash smoke** (`ts_team@sipmm.edu.sg` → `/runs/wait` `qwen3.7-plus` → `echo SYNC0710_OK` through Aio; log: Created sandbox `17ceb451` → Released to warm pool → **Run → success**; zero 5xx / zero TypeError; **zero consolidation activity in the logs**). Rollback tag `pre-sync-20260710` dropped post-push.

Earlier 2026-07-09 (later): **1 commit (`52418d60`→`488ec178`), CLEAN merge, fully INERT.** Merge `efe44f16`; `main` ff'd → `488ec178`. **`#4016 feat(provisioner): ClusterIP services + scoped skills PVC mounts`** touches ONLY `docker/provisioner/app.py` + its README + 2 backend tests — **the provisioner is the OPTIONAL Kubernetes-mode sandbox; we run `AioSandboxProvider` and no provisioner container ever starts**, so zero functional impact. **All 4 changed files are EXCLUDED from our Docker build context** (`.dockerignore` carries `tests/` + `docker/`) → gateway/frontend images unchanged. No migration → head stays `0003`. Zero conflicts, zero carried-patch overlap (redis-strip holds, `.deer-flow` dockerignore, `UV_EXTRAS=postgres`, Dockerfile readabilipy+Playwright, WRI landing/i18n all intact; `read_before_write.enabled: true` preserved). **Verified (hardened, all green):** `make up` (gateway+frontend recreated) → "Application startup complete" (0 errors) + **NO redis / NO provisioner container** + app `:2026` 200 + **3b `schema_sync.py` sentinel "schema in sync — no missing columns"** + alembic `upgrade head (0003_scheduled_tasks)` + gate on + **3c real-chat bash smoke** (`ts_team@sipmm.edu.sg` → `/runs/wait` `qwen3.7-plus` → `echo SYNC0709B_OK` through Aio; log: Created sandbox → Released to warm pool → **Run → success**; zero 5xx / zero TypeError). Rollback tag `pre-sync-20260709b` dropped post-push.

Earlier 2026-07-09: absorbed **39 commits** (`f6a910de`→`52418d60`) — **migration-free (alembic head STAYS `0003`)**; the batch held since 07-05 grew from 2 → 39 commits. Merge `local-fixes@fd3559f7` + `.dockerignore` fix `c360245f`. **Conflicts (4), all the WRI landing re-skin — resolved keep-OURS-skin + `git rm`:** `frontend/src/app/page.tsx` + `landing/header.tsx` + `landing/hero.tsx` (kept OURS = WRI light-theme / maroon `#7b1e2b` / stats-hero / "Insights ↗", vs upstream DeerFlow dark-theme / animated-hero / MobileNav+GitHub-star from `#3740` + others — pure branding, no logic to graft), and `landing/sections/case-study-section.tsx` (modify/delete → kept our deletion via `git rm`). i18n (`en-US.ts`/`zh-CN.ts`) auto-merged clean (WRI strings survived + upstream keys added → 836 lines). **⚠️ NEW build gotcha (handled): the Docker build-context sender hit EPERM on `backend/.deer-flow/.../.mcp/tmp` — a root-owned (mode 700) sandbox dir the July LGI runs created through the Aio sandbox.** `.deer-flow` (gateway runtime home; 481 thread dirs / 31M) was NEVER in `.dockerignore` — earlier builds only worked because no root-owned dir existed yet. **Fixed: added `backend/.deer-flow/` + `**/.deer-flow/` to `.dockerignore`** (runtime data is volume-mounted, never a build input; also −31M context) — **NEW carried patch**. **Carried patches ALL preserved (verified post-merge):** redis-strip holds (compose has only a header comment, deploy.sh 0 refs), `UV_EXTRAS=postgres`, Dockerfile readabilipy+Playwright (8 refs), WRI i18n. **POST-LGI: `#3911` read-before-write gate RE-ENABLED** (`config.yaml read_before_write.enabled: true` — was false for the LGI batch); `injection_enabled` left false (standing pipeline setting). **The 2 previously-held commits are now in: `#3945` per-run workspace-change review + `#3428` wizard-thinking.** Notable batch: `#3960` refuse multi-worker on non-Postgres (we're single-worker+PG ✓), `#4015` bake postgres extra into image, `#3860` memory staleness-review, `#4002` prompt-injection neutralization, `#3969` manual compaction, skills chips/SkillScan, dep bumps, Helm chart (k8s, N/A). **Verified (hardened, all green):** `make up --build` — the FIRST attempt failed on the `.deer-flow` EPERM while the OLD stack kept serving (no downtime); retry after the `.dockerignore` fix succeeded → gateway "Application startup complete" (no tracebacks) + **NO redis container** + app `:2026` 200 + **3b `schema_sync.py` sentinel "schema in sync — no missing columns"** + alembic head `0003` + config **6 models** intact + **3c real-chat bash-smoke** (`ts_team@sipmm.edu.sg` → `POST /api/threads` → `/runs/wait` `model_name=qwen3.7-plus` → `echo SYNC0709_OK` **executed through the Aio sandbox + echoed back**; gateway log: Created sandbox → Released to warm pool → **Run → success**; **zero 5xx / zero TypeError** — aio_sandbox healthy post-merge). Pre-sync `3015742b` (rollback tag `pre-sync-20260709`, delete post-push). `main` ff to `52418d60` separately.

Earlier 2026-07-05: absorbed 18 commits — **CLEAN merge (0 conflicts) + FIRST new migration since 0002 (alembic head 0002→0003)**
(merge `131914b5` → upstream tip `f6a910de`, OPS `next`). **⚠️ ALEMBIC HEAD IS NOW `0003_scheduled_tasks` (was 0002)** — `#3898` scheduled-tasks MVP added migration `0003` (down_revision `0002_runs_token_usage`; STRICTLY ADDITIVE — CREATE TABLE `scheduled_tasks`+`scheduled_task_runs`+indexes only, idempotent `has_table` guard, NO ALTER/DROP on any existing table, zero data-loss). On `make up` the versioned bootstrap ran `upgrade 0002→0003` cleanly; verified `alembic_version=0003_scheduled_tasks` + `scheduled_tasks` table exists + 3b sentinel "schema in sync". The scheduler poller stays OFF (`scheduler.enabled` default False, absent from our config) → tables exist but nothing runs. **Verified via a 3-agent analysis workflow that this batch is LGI-SAFE (run 07-06/07):** `#3790` model `api_base→base_url` normalize is a NO-OP for us (all 6 models use `base_url`/native providers; `api_base` only in commented examples) + the "warn on unknown keys" is warn-only/non-fatal (won't fire for our clean config) → same endpoints; `#3939` DeepSeek-v4 is wizard/docs-only (our config untouched); `#3942` web_fetch SSRF guard is wired ONLY into browserless/crawl4ai/fastcrw → our **Jina web_fetch + Tavily web_search UNTOUCHED** (and it blocks only private IPs anyway) → public research fetching unaffected; the AioSandbox bash path (`env=None`) is behaviourally identical (only a no-op `_validate_extra_env(None)` [#3754] + a `None` `identity_prefix` [#3926] added); `#3920` cost-accounting adds NO migration (sparse `cache_read_tokens` in the existing JSON col). New config sections all additive/safe-default (scheduler off, `skills.deferred_discovery` off, `agents.github` none). **Carried local state PRESERVED (verified post-merge):** `read_before_write.enabled=false` (our #3911 gate — still disabled pending the LGI run) + **redis NOT re-added** (our #3191 strip holds; compose+deploy.sh have 0 redis). Overlaps prompt.py `<language>` + i18n WRI-AI auto-merged. Other 13 inert (frontend/channels[Feishu/Wechat/GitHub]/langfuse/k8s-provisioner/BoxLite-scaffold/skills-secrets/deferred-discovery/upload-IO-offload). **Verified (hardened):** `make down && make up` → gateway "startup complete" (1×, `branch=versioned -> upgrade head 0003_scheduled_tasks`, no tracebacks) + **NO redis container** + app `:2026` 200 + **3b "schema in sync"** + `alembic head=0003_scheduled_tasks` + `/api/models` **6 intact** + `read_before_write.enabled==False` + **3c bash smoke** (`echo SYNC0705_OK` via Aio, **NO TypeError**), run persisted `status=success`, zero 5xx. Pre-sync `22922312` (rollback `rollback-presync-20260705`, delete post-verify). `main` ff to `f6a910de` separately.

Earlier 2026-07-04 sync absorbed 12 commits — **CLEAN merge (0 conflicts) + a LOCAL redis-strip customization**
(merge `61bf3ab4` → upstream tip `80e031dc`, redis-strip commit `08a1a242`, OPS `next`). **Verified via a 3-agent analysis workflow that ALL auto-merged build-critical overlaps stayed coherent:** backend/Dockerfile (our readabilipy+Playwright blocks + UV_EXTRAS asyncpg loop intact; upstream added a harmless `--extra redis` — the extra is defined so the build is fine, asyncpg still installs), `lead_agent/prompt.py` (our `<language>` block present exactly once + upstream's #3889/#3906 skill-cache/user_id changes integrated), i18n (WRI-AI rebrand survives + new `pleaseWaitStreaming` key), no new alembic migration → head `0002`. **LGI-SAFE (run 07-06/07):** `#3889`'s new file gate is scoped STRICTLY to `/mnt/skills` (`_is_disabled_skill_path`) → `/mnt/user-data/…` workspace I/O + bash exec (the LGI Stage-1 path) UNTOUCHED; `aio_sandbox.py` not touched; the #3911 read-before-write gate STAYS disabled (batch has zero read_before_write changes; our gitignored config.yaml never overwritten). **⚠️ THE ONE CATCH — handled: `#3191` (redis stream bridge) auto-merged an UNCONDITIONAL `redis:7-alpine` service + a HARD `gateway depends_on: redis(service_healthy)` into `docker-compose.yaml` + `services="redis …"` in `deploy.sh`.** We run a SINGLE worker with the default in-memory stream bridge (`stream_bridge` unset → `None` → memory), so redis is unused, and setting `type=memory` does NOT remove the COMPOSE dep. So I **STRIPPED redis** from our (locally-patched) compose + deploy.sh (removed the service, the gateway `depends_on`+`DEER_FLOW_STREAM_BRIDGE_REDIS_URL` env, the `redis-data` volume, and `redis` from deploy.sh's `services` list) — commit `08a1a242`, keeping our validated single-worker topology. ⚠️ **GOTCHA for next sync: any future compose/deploy.sh redis re-add will look like a conflict/overlap — keep stripping it unless we move to multi-worker (then set `stream_bridge.type=redis` + restore the service).** Other 10 inert/safe: `#3875` subagent loop-detection (ultra only), `#3927` Discord IO (INERT), `#3933` redis retention (INERT — no redis), `#3878`/`#3908` frontend fixes, `#3906` structured runtime metadata (emit-only), `#3924` skill-install security scan, `#3928` provisioner port (INERT), `#3812` MCP route-by-server (inert unless MCP), `#3917` limit upload manifest. **Verified (hardened):** `make down && make up` → gateway "startup complete" (1×, no redis/ImportError/tracebacks) + **NO redis container** (gateway/nginx/frontend only) + app `:2026` 200 + **3b "schema in sync"** + `/api/models` **6 intact** + `read_before_write.enabled==False` + `stream_bridge==None` (in-memory) + **3c bash smoke** (`echo SYNC0704_OK` via Aio, **NO TypeError**), run persisted `status=success`, zero 5xx. (Hiccup: a foreground `make up` hit the 2-min tool timeout mid-build → re-ran in background; harmless.) Pre-sync `f7429ddf` (rollback `rollback-presync-20260704`, delete post-verify). `main` ff to `80e031dc` separately.

Earlier 2026-07-03 (latest) sync absorbed 5 commits — **CLEAN merge + 1 INSTANCE-CONFIG toggle (disabled #3911 gate pending the LGI run)**
(merge `ccdde5fc` → upstream tip `48477d86`, merge commit `ccdde5fc`, OPS `next`). **The 5:** `#3911` feat(middlewares) **deterministic read-before-write version gate for file tools** — new `ReadBeforeWriteMiddleware` (default `enabled: True`) that BLOCKS a `write_file`/`str_replace` OVERWRITE of an EXISTING file unless the agent read it first (new-file creates always allowed). **We DISABLED it in the gitignored instance `config.yaml`** (`read_before_write: {enabled: false}`, added near `tool_search`) so the **2026-07-06/07 LGI June production run** uses the exact validated agent file-tool behaviour — the LGI Stage-1 research fallback writes JSON to `/mnt/user-data/outputs/…` (new-file creates, wouldn't be gated anyway, but zero-risk this way). ⚠️ **RE-ENABLE (remove the block / set true + `make down && make up`) AFTER the LGI run.** Other 4 all inert/safe: `#3922` fix(sandbox) AIO fail-fast when the image lacks `bash.exec` (**env-bearing/skill-secret path ONLY** — our normal bash is `env=None` → legacy `shell.exec_command`, untouched; auto-merged since aio_sandbox.py is now vanilla), `#3862`/`#3863` skills preserve `read_file` for lead skill loading (bug fix), `#3907` frontend citation-sources evidence panel (additive UI), `#3837` guardrails persist interventions as run_events (INERT — `guardrails.enabled` off; existing table, no migration). Merge-tree exit 0, zero conflicts, i18n auto-merged (WRI branding intact), **no new alembic migration** → head `0002`. **Verified (hardened):** `make down && make up` → gateway "startup complete" (1×, no tracebacks) + all 3 containers up + app `:2026` 200 + **3b "schema in sync"** + `/api/models` **6 intact** + **`get_app_config().read_before_write.enabled == False`** (gate confirmed OFF in the running container) + **3c bash smoke** (`echo SYNC0703D_OK` via Aio, **NO TypeError**), run persisted `status=success`, zero 5xx. Pre-sync `0addb22a` (rollback `rollback-presync-20260703c`, delete post-verify). `main` ff to `48477d86` separately.

Earlier 2026-07-03 (later) sync absorbed 5 commits — **CLEAN merge** (merge-tree exit 0, zero conflicts — cleanest in a while now the Aio shim is gone)
(merge `c34857db` → upstream tip `ddca8641`, merge commit `aa536bc5`, OPS `next`). **Small, mostly-docs batch, all INERT/additive for us:** `#3830`/`#3913`/`#3833` docs-only (production-DB guidance, stale-doc/typo fixes, docker mount-path clarification — the AGENTS.md scripts-list update + new `scripts/nginx.sh` helper rode in with these), `#3843` feat(mcp) **per-server `tool_call_timeout`** for MCP tool calls (additive `extensions_config` field + `mcp/tools.py`; INERT unless an MCP server sets it — we don't), `#3869` fix(sandbox) **normalize Windows backslash→forward-slash in RESOLVED virtual paths** (`sandbox/tools.py`+`local_sandbox.py`: `.replace("\\","/")` applied ONLY to the resolved host path of a matched `/mnt/...` virtual path, NOT to arbitrary command backslashes → **no-op on our Linux/Aio deployment**, forward-slash paths already). No conflict (aio_sandbox.py is now vanilla-upstream post-shim-removal so nothing to collide); i18n en-US/zh-CN auto-merged (WRI branding intact); no new alembic migration → head `0002`; only `extensions_config.example.json` touched (we don't consume it). **Verified (hardened):** `make down && make up` → gateway "startup complete" (1×, no tracebacks) + all 3 containers up + app `:2026` 200 + **3b "schema in sync"** + login 200 + `/api/models` **6 intact** + **3c bash smoke** (`echo SYNC0703C_OK` → marker returned via Aio, **NO TypeError**), run persisted `status=success`, zero 5xx. Pre-sync `c34857db` (rollback `rollback-presync-20260703b`, delete post-verify). `main` ff to `ddca8641` separately.

Earlier 2026-07-03 sync absorbed 13 commits — **1 conflict resolved TAKE-UPSTREAM (dropped our Aio shim — now redundant)**
(merge `c31a3a44` → upstream tip `25ea6970`, merge commit `9016eea8`, OPS `next`). **HEADLINE: our 06-30 Aio `timeout=` shim is REMOVED** — upstream `#3871` (request-scoped skill secrets) reworked `AioSandbox.execute_command` to `(self, command, env=None, timeout=None)`, which SUPERSEDES our shim (it now has `timeout` natively, plus a new `env=` for per-command secret injection). The ONLY merge conflict was `community/aio_sandbox/aio_sandbox.py` (our shim vs #3871) → resolved `git checkout --theirs` (take-upstream, drop shim); our fork divergence shrinks by one patch. This is exactly the "TAKE-UPSTREAM once #3864 is fixed" note we'd carried. Normal bash path is byte-identical (`env=None` → `del timeout; if env:` false → legacy `shell.exec_command`); `sandbox.py` base + `sandbox/tools.py` also gained `env=` (tools.py now calls `execute_command(command, env=injected_env, timeout=command_timeout)`). **The other 12 auto-merged clean** (i18n en-US/zh-CN auto-merged, WRI branding preserved; login/setup frontend pages untouched). **Notable, all verified SAFE via a 3-agent analysis workflow:** `#3904` fix(store) unified DB config = **no-op for us** (our `checkpointer.type=postgres` section takes precedence in the new `_resolve_store_config`, so the LangGraph Store stays on postgres via `$DATABASE_URL` — the fallback-to-`database`-section only fires when `checkpointer` is ABSENT); `#3903` recursion clamp ceiling defaults to **1000 = our value** → no-op; `#3872` fix(auth) csrf cookie now lives as long as the access_token (positive; we're HTTPS); `#4fcb4bc3` subagent step-history persists to the **EXISTING `run_events` table** (no new schema, best-effort/errors-swallowed → won't break ultra runs); `#3902` observability trace-id **OFF by default** (`logging.enhance.enabled` absent → inert, plain logs); `#3858` goal continuations opt-in via `/goal` (cheap post-run goal read returns None when unset); `#3757` agents-UI gate is a no-op (our `agents_api.enabled=true`); `#3821` Crawl4AI + `#3866` Brave image = INERT community providers. **⚠️ ONE OPERATIONAL NOTE:** `#3855` now requires **admin** for ALL skill-management endpoints (install/toggle/rollback) — if the operator login isn't admin, UI skill-toggling 403s (NOT on the chat path). **No new alembic migration** → head stays `0002`; config-schema changes (`app_config.py` logging+max_recursion_limit) are additive with safe defaults → gateway starts on our config.yaml unchanged (only a non-fatal config_version 9<17 warning). **Verified (hardened, all green):** `make down && make up` → `+ asyncpg==0.31.0` → gateway "startup complete" (1×, **no ImportError/tracebacks, no InMemoryStore fallback → `$DATABASE_URL` Store resolution fine**) + all 3 containers up + app `:2026` 200 + **3b "schema in sync"** + login 200 w/ csrf+access_token cookies + `/api/models` **6 intact** + **3c BASH-TRIGGERING smoke** (the take-upstream Aio `env=None` path): *"echo SYNC0703_OK"* → `[tool]` returned **`SYNC0703_OK`** (bash through Aio, **NO TypeError**), persisted `status=success` 25600 tokens, **zero 5xx**, logs plain (no trace_id). Pre-sync `c31a3a44` (rollback `rollback-presync-20260703`, delete post-verify). `main` ff to `25ea6970` separately.

Earlier 2026-07-01 (later) sync absorbed 6 commits — **CLEAN merge** (merge-tree exit 0; shim + our Dockerfile patch both survived)
(merge `b64ecc31` → upstream tip `2e15e3fe`, merge commit `2da621ba`, OPS `next`). **The 6:** `#3897` fix(docker) **production Postgres UV-extras detection** (⚠️ Dockerfile OVERLAP with our local patch — but our patch is readabilipy+Playwright, NOT the asyncpg area; text-merge CLEAN; #3897 reworks `UV_EXTRAS` with strict `[A-Za-z][A-Za-z0-9_-]*` validation + adds `.env`/config auto-detection to `deploy.sh` + new `detect_uv_extras.py`. **NET IMPROVEMENT for us** — our repo-root `.env` has `UV_EXTRAS=postgres` [valid token] AND `config.yaml` has `database.backend: postgres` + `checkpointer.type: postgres` [auto-detect triggers], so asyncpg is doubly-ensured; **build log confirmed `+ asyncpg==0.31.0` installed** via the new loop), `#3887` feat preserve **durable context across summarization** (LIVE — new `durable_context_middleware.py` + summarization/thread_state/input_sanitization changes + `summarization_config` fields; in-state, NO migration), `#3874` fix fallback title for interrupted first-turn runs (LIVE — extends the #3885 title path we run), `#3870` fix(frontend) stop rendering reasoning twice (LIVE, minor), `#3881` feat(community) **Browserless web_capture** screenshot tool (INERT — we use Tavily/Jina), `#3886` feat(scripts) redacted support-bundle generator (INERT — dev/support script). **CRITICAL pre-checks:** none touch `aio_sandbox.py`/`tools.py`/base `sandbox.py` → **Aio shim unaffected** (verified present post-merge); the only local-patch overlap is `backend/Dockerfile` and it merged CLEAN (our Playwright block + #3897's UV_EXTRAS loop coexist); **no new alembic revision** → bootstrap no-op (`branch=versioned -> upgrade head (0002)`); config.example.yaml + summarization_config add new fields (defaults apply; our config.yaml untouched). **Verified (hardened, all green):** `make down && make up` → build log shows #3897 UV_EXTRAS loop ran + **`+ asyncpg==0.31.0`** (the exact asyncpg-crash surface — now installed via the new mechanism) → gateway "Application startup complete" (1×, **no asyncpg ImportError**/tracebacks) + all 3 containers up + app `:2026` 200 + **3b sentinel "schema in sync"** + `/api/models` authed → **6 models intact** + **3c BASH-TRIGGERING smoke** (confirms the merged summarization/title/upload/durable-context chain + Aio shim): `ts_team@sipmm.edu.sg` → `/runs/wait` 200 with *"echo SYNC0701B_OK"* → `[tool]` returned **`SYNC0701B_OK`** (bash through Aio, NO TypeError), persisted `status=success` 25604 tokens, zero 5xx. Pre-sync `b64ecc31` (rollback `rollback-presync-20260701b`, delete post-verify). `main` ff to `2e15e3fe` separately.

Earlier 2026-07-01 (earlier) sync absorbed 4 commits — **CLEAN merge** (merge-tree exit 0, zero conflicts; our 06-30 Aio shim survived untouched)
(merge `8739e17b` → upstream tip `8fa6ed2b`, merge commit `2218e039`, OPS record next). **The 4:** `#3822` fix(gateway) oversized upload replacements deleting existing files (**LIVE + beneficial** — real data-loss bug in the upload path we use; `uploads/manager.py`+`uploads_middleware.py`+`routers/uploads.py`), `#3877` feat(subagents) system-maintained **delegation ledger** to stop redundant re-delegation (**LIVE in ultra/subagent mode**; new `delegation_ledger_middleware.py` + `thread_state.py` `merge_delegations` reducer — stored IN LangGraph thread-state, **NO DB table/migration**), `#3880` fix(frontend) keep orphan tool messages visible (**LIVE**, minor chat-render; `core/messages/utils.ts`), `#3883` feat(sandbox) **add E2B sandbox provider** (**INERT for us** — we run Aio, not E2B; new `community/e2b_sandbox/*` + makes `e2b-code-interpreter>=2.8.1` a **core dep** now installed in the image but never instantiated unless configured). **CRITICAL pre-checks:** none of the 4 touch `aio_sandbox.py` / `sandbox/tools.py` / the base `sandbox.py` interface → **our 06-30 Aio `timeout`-kwarg shim is unaffected** (verified `execute_command(self, command, timeout=None)` still present post-merge); no local-patch overlap; **no new alembic revision** → bootstrap no-op (`branch=versioned -> upgrade head (0002)`). **Verified (hardened, all green):** `make down && make up` (e2b dep installed: 218 pkgs in 9.5s; frontend+gateway rebuilt) → gateway "Application startup complete" (1×, no tracebacks/ImportError) + all 3 containers up + app `:2026` 200 + **3b sentinel "schema in sync"** + `/api/models` (authed) → **6 models intact** (deepseek-v4-pro, kimi-k2.6, qwen3.6-plus, qwen3.7-plus, qwen3.7-max, mimo-v2.5-pro) + **3c BASH-TRIGGERING smoke** (confirms the merged subagent-ledger/upload middleware chain + Aio shim still execute): `ts_team@sipmm.edu.sg` → `/runs/wait` 200 with *"echo SYNC0701_OK"* → `[tool]` returned **`SYNC0701_OK`** (bash through the Aio sandbox, NO TypeError), persisted `status=success` 25600 tokens, **zero 5xx/TypeError** in logs. `config.yaml` untouched. Pre-sync `8739e17b` (rollback branch `rollback-presync-20260701`, delete post-verify). `main` ff to `8fa6ed2b` separately.

Earlier 2026-06-30 sync absorbed 2 commits — **CLEAN merge + 1 WRI local shim** (for a stacked held commit)
(merge `a1b1f9aa` → upstream tip `2453718a`, merge commit `d26620ec`, shim commit `bebd0956`). **Context:** `fe825520` (#3864 sandbox bash-timeout) was DELIBERATELY HELD on 2026-06-30's earlier check because its shared `tools.py` calls `sandbox.execute_command(command, timeout=…)` for EVERY provider but only updates `LocalSandbox` — our community **`AioSandboxProvider`** (`config.yaml:764`) has no `timeout` kwarg → would `TypeError` on every agent bash call. The next day `2453718a` (#3885 fix(title): avoid default LLM call before stream end) stacked on top of it — a genuinely beneficial fix for us (our `title.model_name: null` previously fired an extra default-model LLM call per new chat; now the `null` path builds the title LOCALLY, no LLM call). To get `2453718a` we synced to the tip (which also brings `fe825520`) + added a **1-line local shim** to make the Aio provider safe. **Shim (`bebd0956`):** `community/aio_sandbox/aio_sandbox.py::execute_command` now accepts `timeout: float | None = None` (interface-compat; the AIO sandbox already bounds commands via its own `no_change_timeout`, so the param is accepted but not separately applied). Text-merge was CLEAN (merge-tree exit 0, no local-patch overlap), **no schema/migration** (alembic no-op at head `0002`), only `config.example.yaml` + new `sandbox_config.bash_command_timeout` field touched (our gitignored `config.yaml` untouched). **Verified (hardened workflow, all green):** `make down && make up` (frontend+gateway rebuilt) → gateway "Application startup complete" (1×, no tracebacks) + app `:2026` 200 + **3b `schema_sync.py` sentinel "schema in sync — no missing columns"** + **3c BASH-TRIGGERING smoke** (the shim's exact regression surface): `ts_team@sipmm.edu.sg` → `POST /api/langgraph/threads` 200 → `/runs/wait` 200 with *"use the bash tool to run `echo SHIM_OK_8842`"* → the `[tool]` result returned **`SHIM_OK_8842`** (bash executed through `AioSandbox.execute_command(command, timeout=…)` with NO `TypeError`), AI echoed it back; persisted run `status=success total_tokens=25618 token_usage_by_model={deepseek-v4-pro}`, **zero 5xx / zero TypeError** in gateway logs. `config.yaml` untouched (qwen/Bailian intact). ⚠️ **The shim is a local patch on a file upstream owns** — if upstream later fixes #3864 properly (updates the Aio provider signature), `aio_sandbox.py` WILL conflict on a future sync; resolve by taking upstream's version. Pre-sync `a1b1f9aa` (rollback branch `rollback-presync-20260630`, delete post-verify). `main` ff to `2453718a` separately.

Earlier 2026-06-28 (later) sync absorbed 3 commits — **2 conflicts resolved** (non-clean)
(merge `1e573400` → upstream tip `b3c312b7`, merge commit `0c4d27c0`). **Conflicts (2), both from `#3844` (fix auth setup redirects) colliding with our WRI auth re-skin — resolved keep-OURS-skin + adopt-upstream-logic:** (1) `frontend/src/app/(auth)/login/page.tsx` — kept our WRI re-skin (maroon `#7b1e2b`/cream gradient, "WRI AI / World Research Institute" logo header, white card, uppercase labels) and GRAFTED upstream's two real behaviour changes: the `{systemNeedsAdminSetup}` admin-setup notice (re-skinned to WRI maroon, not `border-blue-500`) and the `{regularSignupAllowed && (…)}` gate on the sign-up/sign-in toggle + the `handleSubmit` early-return guard — login no longer hard-redirects to `/setup`. The new `@/core/auth/setup` helper import + the 3 new i18n keys auto-merged clean. (2) `frontend/src/app/(auth)/setup/page.tsx` — kept our WRI skin; took upstream's 3 redirect bug-fixes (`fetchSetupStatus()` no-store/credentials, `router.push`→`router.replace` ×3, `isSystemAlreadyInitializedError`→`/login` guard). Also re-skinned the new `adminSetupRequiredDescription` i18n string "DeerFlow"→"WRI AI" (en-US + zh-CN). **The other 2 commits auto-merged clean:** `#3809` refactor(middlewares) declarative layered builder + chain-order tests (backend; IN our live lead path but a behavioural **NO-OP** for us — we run `lazy_init=True`, the fixed bug needs `lazy_init=False`), `#3854` fix(frontend) retain presented artifacts in header dropdown (continues the #3198 artifact lineage; live UX correctness). **No backend-schema/config/persistence change; no new migration** → alembic no-op (`branch=versioned -> upgrade head (0002)`). **Verified (hardened workflow, all green):** adversarial conflict-resolution review **PASS** (JSX valid, imports resolve, upstream behaviour adopted, WRI skin preserved, i18n keys present, no dup) → `make down && make up` (frontend + gateway rebuilt; frontend compiled clean = JSX valid) → gateway "Application startup complete" (no tracebacks) + app `:2026` `/`+`/login` 200 + **3b `schema_sync.py` (read-only sentinel) "schema in sync — no missing columns"** + **3c real-chat smoke** (`ts_team@sipmm.edu.sg` → `POST /api/langgraph/threads` 200 → `/runs/wait` 200 → AI reply **"pong"**; persisted run `status=success total_tokens=12673 token_usage_by_model={deepseek-v4-pro}`, **zero 5xx**) + `/api/models` 200 (6 models intact: deepseek-v4-pro, kimi-k2.6, qwen3.6-plus, qwen3.7-plus, qwen3.7-max, mimo-v2.5-pro) + rendered `/login` shows WRI branding ("World Research Institute"/"WRI AI"/`#7b1e2b`) with ZERO DeerFlow leftover (no `font-serif`/`border-blue-500`/`DeerFlow</h1>`). `config.yaml` untouched (gitignored; qwen/Bailian token-plan intact). Pre-sync `1e573400` (rollback branch `rollback-presync-20260628b`, delete post-verify). `main` ff to `b3c312b7` separately.

Earlier 2026-06-28 (earlier) sync absorbed 4 commits — **CLEAN merge** (merge-tree exit 0)
(merge `41cb1fbd` → upstream tip `22290c16`, merge commit `ce2ac0d1`). The 4 are all bug fixes: `#3825`/`#3826` fix(frontend) **preserve messages across context summarization** (`frontend/src/core/threads/hooks.ts` + a message-merge unit test — relevant to chat UX), `#3780` fix: **ignore middleware prompts in run-journal input** (`harness/deerflow/runtime/journal.py` + test), `#3810` fix(feishu) stop creating thread topics + throttle card updates (`app/channels/feishu.py`/`manager.py` + test — **INERT for us**, no Feishu configured), `#3828` fix: reap macOS nginx processes on stop (`scripts/serve.sh` + test — **INERT**, we're Linux/Docker). **No backend-schema/config/persistence change; ZERO overlap with our local patches** (prompt.py/login/Dockerfile/compose/nginx untouched — merge-tree exit 0, `ort` strategy, no conflicts). No new migration → alembic no-op (`branch=versioned -> upgrade head (0002)`). Rebuilt **`make down && make up`** (gateway + frontend images rebuilt): gateway "Application startup complete" (clean, no tracebacks), app `:2026` 200, **3b `schema_sync.py` (read-only sentinel) → "schema in sync — no missing columns"**, **3c HTTP smoke** (`ts_team@sipmm.edu.sg` → `POST /api/threads` → `/runs/wait` with `model_name=qwen3.7-plus` → reply **"pong"**; gateway log zero 5xx/tracebacks). `config.yaml` untouched (qwen/Bailian token-plan intact). Pre-sync `41cb1fbd` (rollback branch `presync-20260628`, deleted post-verify). `main` ff to `22290c16` separately.

Earlier 2026-06-27 sync absorbed 3 commits — **CLEAN merge** (merge-tree exit 0)
(merge `d85722c6` → upstream tip `3e2f1bbe`, merge commit `c24933af`). All 3 are FRONTEND artifact-preview fixes — `#3198` show filename for presented artifacts missing from `thread.values.artifacts`, `#3791` preserve artifacts during streaming updates, `#3805` markdown heading-anchors in artifact previews. **Frontend-only** (9 files: artifact-panel components + e2e/unit tests + **one new frontend dep** in `package.json`/`pnpm-lock.yaml`); NO backend/schema/config or local-patch overlap (prompt.py/login/Dockerfile/compose/nginx untouched). No new migration → alembic no-op (`branch=versioned -> upgrade head (0002)`). Rebuilt **`make down && make up`** (frontend rebuild + `pnpm install` pulls the new dep): gateway "Application startup complete" (clean), app `:2026` 200, **3c HTTP smoke** (`ts_team@sipmm.edu.sg` → `POST /api/threads` → `/runs/wait` → "pong"; run persisted, zero 5xx). `config.yaml` untouched (qwen/Bailian intact). Pre-sync `d85722c6` (rollback branch `presync-20260627`, deleted post-verify). `main` ff to `3e2f1bbe` separately.

Earlier 2026-06-26 (later) sync absorbed 1 commit — **CLEAN merge** (merge-tree exit 0)
(merge `630e71a3` → upstream tip `7a6c4a99`, merge commit `d29123b1`). Single commit `#3799` fix(channels): serialize per-chat thread creation to avoid duplicate threads — touches ONLY `backend/app/channels/manager.py` (+ its test); **INERT for us** (IM channels disabled, none configured). No config/.env/schema change, no new migration → alembic no-op at head `0002`. Rebuilt `make down && make up`: gateway "Application startup complete" (clean), app `:2026` 200, 3c HTTP smoke (`ts_team@sipmm.edu.sg` → `/runs/wait` → "pong", run persisted, zero 5xx). Pre-sync `630e71a3` (rollback branch `presync-20260626b`, deleted post-verify). `main` ff to `7a6c4a99`.

Earlier 2026-06-26 sync absorbed 9 commits — **CLEAN merge** (merge-tree exit 0, zero conflicts)
(merge `eb27e354` → upstream tip `71c5c4a0`, merge commit `d3c46752`). **Headline: `#3793` nginx `X-Forwarded-Proto` fix — directly relevant to our Caddy→nginx→gateway chain.** Our compose nginx (`docker/nginx/nginx.conf`, run upstream-verbatim) previously forced `proxy_set_header X-Forwarded-Proto $scheme` on all 10 location blocks → since Caddy→nginx is plain HTTP, the gateway saw `http` even for real HTTPS clients (drops the session-cookie `Secure` flag + risks a CSRF Origin-scheme 403). #3793 adds a `map $http_x_forwarded_proto $forwarded_proto { default $scheme; ... }` so nginx PRESERVES Caddy's `X-Forwarded-Proto: https`, falling back to `$scheme` only when no upstream proxy set it (the direct-:2026 path is unchanged). **Verified post-deploy:** a login to `:2026` with `X-Forwarded-Proto: https` now returns an `access_token` cookie WITH `Secure`; with `http` it correctly does NOT (control) — the gateway scheme now tracks the forwarded proto. **No alembic migration in this batch** → the bootstrap took the clean `branch=versioned -> upgrade head (0002)` no-op path (DB stays at head `0002`; first restart on the steady-state versioned path since the 06-25 legacy transition). **Verified (hardened workflow):** `make down && make up` → gateway "Application startup complete" (clean) + app `:2026` 200 + nginx reloaded with the `$forwarded_proto` map + `schema_sync.py` (read-only sentinel) "schema in sync — no missing columns" + **3c HTTP chat smoke** (login `ts_team@sipmm.edu.sg` → `POST /api/threads` → `/runs/wait` → reply "pong"; persisted run `status=success model=qwen3.7-plus token_usage_by_model={qwen3.7-plus, deepseek-v4-pro}`, zero 5xx). `config.yaml` untouched (qwen/Bailian token-plan intact). **Other commits (inert/low-impact):** `#3760` a new **Hermes-like `deerflow` terminal-workbench TUI** backed by DeerFlowClient (+ tests/docs/svgs — ~half the diff; inert, we don't use the TUI), `#3768` frontend notification-permission refresh, `#3764` block unresolved suggestion placeholders, `#3778` skills storage singleton lifecycle (empty skills map → inert), `#3772` isolate MCP tool-discovery failures (mild Playwright-MCP resilience), `#3786` allow valid heredocs in sandbox audit, `#3770` docs adopt `AGENTS.md` as source of truth (CLAUDE.md imports it; doc-only). Pre-sync state `eb27e354` (rollback branch `presync-20260626`, delete post-verify). `main` ff to `71c5c4a0` separately.

Earlier 2026-06-25 sync absorbed 12 commits — **CLEAN merge** (merge-tree exit 0, zero conflicts)
(merge `a9a96fe9` → upstream tip `30841c3b`, merge commit `5bdcaf13`). **Headline: alembic migrations wired (#3706 `debb0fd1`)** — replaces the bare `create_all` bootstrap with a hybrid lifespan bootstrap (empty→create_all+stamp head; **legacy→create_all backfill + stamp `0001_baseline` + upgrade head**; versioned→upgrade head; `pg_advisory_lock`'d). On our legacy DB the first `make up` logged exactly `branch=legacy -> create_all + stamp 0001_baseline + upgrade head (0002_runs_token_usage)` → DB is now **alembic-versioned at head `0002`**; the legacy→versioned transition is **one-time** (next restart logged `branch=versioned -> upgrade head`, no re-run, no re-warn). **This SUPERSEDES `schema_sync.py` as the schema manager** — alembic now OWNS DDL; `schema_sync.py` kept as a read-only drift sentinel (see step 3b). **One residual drift handled:** 0002's `safe_add_column` found `runs.token_usage_by_model` already present (added by the 2026-06-21 schema_sync fix) but **missing the model's `server_default '{}'`** (the type diff `JSON(astext_type=Text())` vs `JSON()` is a benign reflection artifact) → it WARNed and left as-is. Applied the one canonical manual ALTER `ALTER TABLE runs ALTER COLUMN token_usage_by_model SET DEFAULT '{}'::json` so the column now exactly matches the model (`nullable=NO` + `server_default '{}'`); `schema_sync.py` (read-only) → "schema in sync — no missing columns". **Verified (hardened workflow):** `make down && make up` → gateway "Application startup complete" (alembic bootstrap clean, no tracebacks) + app `:2026` 200 + **Bailian model live** (embedded `DeerFlowClient.chat(model_name=qwen3.7-plus)` → "pong", 8.7s) + **runs ORM round-trip** (INSERT/SELECT/UPDATE/DELETE on the live schema — the exact 2026-06-21 failure surface — all clean, count restored) + **3c canonical HTTP smoke** — logged in `ts_team@sipmm.edu.sg` (CSRF: `csrf_token` cookie set on the *login* response, `X-CSRF-Token` header on state-changing POSTs) → `POST /api/threads` (create) → `POST /api/threads/{id}/runs/wait` → reply "pong"; persisted run `c6df1718…` `status=success model=qwen3.7-plus total_tokens=12919 token_usage_by_model={qwen3.7-plus:…, deepseek-v4-pro:…}`, **zero 5xx** in logs — run/persist + token-usage verified end-to-end. `config.yaml` untouched (gitignored; qwen/Bailian token-plan intact). **Other notable commits:** `#3674` channel-config precedence (UI runtime channel config wins over `config.yaml` — *messaging* channels, NOT LLM model config, so our Bailian models unaffected), `#3711` coalesce SystemMessages before LLM request, `#3686`/`#3562` perf indexing (MemoryRunEventStore by run_id; MemoryRunStore by thread_id), `#3730` sandbox provider singleton lifecycle, `#3746` middleware ID-swap recursion fix, `#3551` artifact filesystem-IO offload, `#3733`/`#3557` frontend clickable chat rows + math rendering, `#3747`/`#3749` shared message→text helper + dead-code removal. Pre-sync state `a9a96fe9` (rollback branch `presync-20260625`, delete post-verify). `main` ff to `30841c3b` separately (default-branch push needs auth).

Earlier 2026-06-23 sync absorbed 35 commits — **2 conflicts resolved** (first non-clean sync)
(merge `cd34f7a0` → upstream tip `cefc53c7`, merge commit `e562f8b3`). **Conflicts:** (1) `agents/lead_agent/prompt.py` — ADDITIVE, kept BOTH our local `<language>` block AND upstream's new "System-Context Confidentiality (CRITICAL)" + user-input-boundary security block (#3630/#3661/#3662 prompt-injection / role-isolation hardening). (2) `frontend/src/app/(auth)/login/page.tsx` — kept OURS at merge, then **ADOPTED upstream's i18n + OIDC-SSO login in a follow-up (re-skinned with WRI branding)**: started from `upstream/main`'s login (keeps `useI18n` `t.login.*` copy, `/api/v1/auth/providers` SSO-provider buttons, the post-fail SSO hint), dropped the deer FlickeringGrid/useTheme, and re-applied the WRI identity (logo `/wri/android-chrome-192x192.png`, "WRI AI / World Research Institute" lockup, maroon `#7b1e2b` button, cream gradient bg, white card). Rebuilt with **`make up`** alone (frontend-only code change → build-while-serving, recreate changed). Verified: `/login` renders WRI branding + i18n title ("Sign in to your account") + maroon button; **email login still works + chat smoke 200/no-5xx**. **SSO buttons render only when an OIDC provider is configured** — none is yet, so the capability is present but dormant (configure a provider to surface the "Continue with …" buttons). **Verified:** `make down && make up` full recreate → gateway "Application startup complete" (clean, no tracebacks) + app `:2026` 200 + **direct Bailian `GET /models` 200** + 6 models intact (`deepseek-v4-pro, kimi-k2.6, qwen3.6-plus, qwen3.7-plus, qwen3.7-max, mimo-v2.5-pro`) + **3b `schema_sync.py` (read-only) → "schema in sync — no missing columns"** (none of the 35 added a missing column; `--apply` not run — agent blind-apply is permission-gated) + `config.yaml` byte-identical (gitignored; qwen/Bailian token-plan intact). **3c real-chat smoke DONE** — logged in (`ts_team@sipmm.edu.sg`) + sent a chat → model (DeepSeek V4 Pro) replied "ok"; `runs/stream` + `messages` + **`token-usage`** (the 2026-06-21 incident endpoint) all **200, zero 5xx** — run/persist path verified end-to-end. Rollback branch `rollback-pre-sync-20260623` deleted post-verify (pre-sync `cd34f7a0` still recoverable as `e562f8b3^`/reflog). **Notable upstream content:** security middleware (input sanitization #3662, system-context role isolation #3661), OIDC SSO #3506, GroundRoute web search/fetch #3675, TokenBudgetMiddleware #3412, perf (#3688 config index O(1), #3700 SSE resume O(1), #3687 subagent dedup), + many fixes. Pre-sync state `cd34f7a0` (rollback branch `rollback-pre-sync-20260623`, delete post-verify). `main` ff to `cefc53c7` separately (default-branch push needs auth).

Earlier 2026-06-21 sync absorbed 4 commits cleanly
(merge-tree clean, exit 0, zero conflicts; merge `f3621bc8` → `5ddf6988`, merge commit `0c268a7d`). **First sync run under the hardened workflow** (steps 3b/3c added after the 2026-06-21 `runs.token_usage_by_model` incident): rebuilt `make up`, then **`schema_sync.py --apply` → "schema in sync — no missing columns"** (confirms none of these 4 added a column) + run-persist round-trip smoke OK + gateway "Application startup complete" + app 401 + `config.yaml` byte-identical (qwen/Bailian intact) + version `2.1.0`. Commits: `#3673` frontend new-chat-reset-on-nav (minor), `#3663` persist AI turn duration (backend — **derives it from existing `runs.created_at/updated_at`, NO new column**), `#3585` fastCRW provider (inert — we run qwen/Bailian), `#3304` docs cleanup. No config/.env/schema change. Pre-sync state `5e75178e` (rollback branch `presync-backup-0621`, delete post-verify). `main` ff to `5ddf6988` separately (default-branch push needs auth).

Earlier 2026-06-20 sync absorbed 23 commits cleanly
(merge-tree + throwaway-worktree dry-run verified, exit 0, zero conflicts; merge `f3621bc8` → merge commit `2ee96e7b`). **This is the upstream 2.0.0 release** — but for us it's a routine sync, NOT a scary major upgrade: `local-fixes` already runs the 2.0 codebase (identical layout: `backend/packages/harness/`, `frontend/`, `contracts/`), so the `0.1.0 → 2.1.0` jump is just the release version-string flip (`#3603` is only a CHANGELOG + version bump). The **single** documented 2.0.0 ⚠ breaking change — `#2932` (runs hydrate from `RunStore`; cross-worker cancels now return 409) — is commit `88759015`, **already an ancestor of `local-fixes`** (predates this sync), so this sync introduces **zero new breaking changes**. **No config.yaml/.env/schema/Makefile change** (only a local-dev `nginx.local.conf` tweak); the gateway rebuild ships the dep bumps. Content is frontend-dominated (chat/workspace UI, threads hooks, +new e2e/unit tests) + 2 features + safe backend fixes/perf.

- **3 dependency bumps** (`backend/uv.lock`): **cryptography →≥48.0.1** (#3666, constraint match to lockfile), **pydantic-settings 2.14.0→2.14.2** (#3670), **langsmith 0.8.0→0.8.18** (#3669). Prebuilt wheels; shipped on the gateway rebuild.
- **Features:** `#3637` regenerate-latest-answer; `#3627` frontend "(thought for Xs)" thinking-duration indicator; `#3599`/`#3591` make AI follow-up suggestions optional (frontend stops fetching when disabled).
- **Backend fixes/perf (beneficial, inert-risk):** `#3658` attribute token usage to the actual model; `#3597` make stdio-MCP-produced files resolvable via virtual sandbox paths; `#3654` cache `Base.to_dict` column reflection; `#3647/#3648` cache LocalSandbox path-rewrite regexes; `#3657` faster `should_ignore_name` in glob/grep; `#3590` `make dev` works on non-root/NFS hosts; `#3631` strip base64 image data from streamed values events.
- **Verified after `make up` (compose up --build -d → builds new images while old containers serve, then recreates the two changed ones — minimal downtime):** gateway clean startup ("Application startup complete", Uvicorn on `:8001`, AsyncPostgresStore connected, no errors/tracebacks); **`config.yaml` byte-identical** (54026 bytes, mtime unchanged → qwen/Bailian model config intact); deployed **version = `2.1.0`** live in the gateway image; front door `https://app.worldresearch.org/` → **401** (auth challenge = stack serving, not 502/503); all 3 containers Up (gateway+frontend recreated, nginx unchanged). Rollback marker `presync-backup` @ `13d7cbc0` (deleted post-verify).

Earlier 2026-06-18 sync absorbed 25 commits cleanly
(merge-tree verified, exit 0, zero conflicts; merge `6044e5c5` → merge commit `8f8f0dcc`). **No config.yaml/.env/schema change; the gateway rebuild ships the backend dep bumps.** Mostly IM-channel hardening (inert here) + dependency maintenance + sandbox fixes.

- **5 dependency bumps** (`backend/uv.lock`): **cryptography 46.0.7→48.0.1**, **aiohttp 3.14.0→3.14.1**, **starlette 1.0.1→1.3.1**, **pyjwt 2.12.1→2.13.0**, **python-multipart 0.0.27→0.0.31**. Security/maintenance; prebuilt cp312 wheels (no C build). Ship on the gateway rebuild. ⚠️ starlette 1.0→1.3 is a minor-series jump — boot-verify after redeploy.
- **Sandbox fixes (we use aio):** `97dd9ecf` stop flagging string-literal path fragments as unsafe absolute paths; `6a4a30fa` actionable hint when `read_file` hits a binary file; `f212da9f` create shell session before retrying on a fresh id; `5851f825` make `setup-sandbox.sh` executable (now `100755`). Backend-only, beneficial.
- `05be7ea6` **fix(subagents): raise general-purpose max_turns to 150 + default timeout 30min (#3610)** — subagent behavior change; our LGI Stage-1 runs with subagents OFF (`--subagents` default off) so inert there, but applies to any subagent use.
- `c81ab268` stop stripping `__interrupt__` from channel values; `a72af8ea` Langfuse subagent-span attribution; `1896722e` MCP tools-cache-reset endpoint — backend resilience/observability, beneficial or inert.
- **Inert / no-op for us:** the IM-channel hardening batch (`525af0da` `2b301e82` `68ba4198` `8c0830ae` `e732a741` `926406e0` `43dba448` `0966131b` `ec16b665` — IM channels unconfigured); `0bbbbc06` Serper Google-Images `image_search` provider (we use Tavily/Jina); `65fab1d4` maintainer-orchestrator skill + `6044e5c5` bug-report.yml (docs/CI only).

Earlier 2026-06-15 sync absorbed 15 commits cleanly
(15-agent parallel behavioral triage + merge-tree sim; merge `d2cc991d`, exit 0, zero conflicts). **One deploy action — redeploy the gateway to apply the CLI-auth-mount security fix (`474c89ba`); no config.yaml/.env/schema change.** Upstream also cut a **`2.0.0-release` branch + tag `v2.0.0-rc0`** — a 2.0 release candidate is incoming; review before the next deep sync.

- `474c89ba` **fix(security): do not bind-mount host CLI auth dirs by default (#3521)** — drops the default `~/.claude` + `~/.codex` gateway bind-mounts (moved to an opt-in `docker/docker-compose.cli-auth.yaml` overlay). **ACTION: redeploy** (`scripts/deploy.sh`) — the live gateway (created 2026-06-13) still mounts our real `~/.claude`/`~/.codex` (credentials + shell history) into the sandbox container; we authenticate by API key (`ANTHROPIC_API_KEY`; no CLI-login provider, no `acp_agents`) so the mounts are dead weight → dropping them is a pure security win. `deploy.sh` will NOT add the cli-auth overlay (we don't use it). No `.env`/config change.
- `5d61718c` **fix(security): mount host Docker socket only in aio (DooD) sandbox mode (#3517)** — the `/var/run/docker.sock` mount is now gated on aio mode instead of mounted unconditionally. **Behavior-preserving for us:** config uses `AioSandboxProvider` (no `provisioner_url`) → `detect_sandbox_mode()=aio` → `deploy.sh`/`docker.sh` auto-append the new `docker/docker-compose.dood.yaml` overlay that re-adds the socket. Redeploy keeps the socket exactly as today. No action.
- `47e9570d` fix(subagent): isolate subagent from parent run checkpointer (#3559) — **real fix for us** (`checkpointer.type=postgres`): a subagent was inheriting the parent run's *sync* Postgres checkpointer via `copy_context()`, crashing the async path (`NotImplementedError` from `aget_tuple()`). 1-line `checkpointer=False` + test; subagents are one-shot (never resume) so no persistence lost. Backend-only.
- `8955b322` fix(sandbox): merge idempotent sandbox state updates (#3518) — new LangGraph `merge_sandbox` reducer so concurrent sandbox tools emitting the same `sandbox_id` in one step don't trip `INVALID_CONCURRENT_GRAPH_UPDATE` (fails closed on genuinely conflicting ids). Backend-only, beneficial.
- `25fbd25b` fix(frontend): cap deeply nested list indentation (#3570) — clamps >200-col leading whitespace before `marked` lexes it, preventing a chat-route render crash on pathological nested lists. **Applies to us** (every user hits the Streamdown renderer). Ships on the frontend rebuild.
- `34e126ee` fix(frontend): reset active chat after deletion (#3519) — deleting the open thread now resets to a blank `/chats/new` (and 404/403 thread URLs redirect to blank) instead of a stale/broken view. Frontend-only, no new endpoint. Applies.
- `f43aa781` fix(agents): sync `agent_name` across context/configurable + reject empty SOUL (#3553) — runtime fix for the custom-agent/`setup_agent` (per-agent SOUL.md) path under LangGraph ≥1.1.9; rejects empty/whitespace SOUL before any FS write. Backend-only, beneficial if we use custom agents.
- `d2cc991d` feat: make AI follow-up suggestion chips optional (#3591) — new `SuggestionsConfig` (defaults **on** via `default_factory`), `config_version 12→13`, backward-compatible; our v9 config keeps chips on. Inert — optionally set `suggestions.enabled: false` to hide them.
- **Inert / no-op for us:** `6e839342` Brave Search web-search tool (we use Tavily); `1783da42` Discord fd-leak fix + `c91dacc8` WeCom WS-failure logging (IM channels unconfigured); `ec520e64` makefile pre-commit-hook ergonomics (local dev only); `0fb2a75b` docker-config doc relocation + `554017a8` custom-AIO-image guide + `d23eac22` maintainer-SOP skill (docs only).

**Aside (pre-existing, surfaced by triage):** the live gateway also mounts `/var/run/docker.sock` (host-root-equivalent) — required for aio/DooD sandboxing and acceptable under single-operator basic-auth, but revisit if the instance ever ingests untrusted input. The `474c89ba` redeploy drops the credential mounts; the socket stays (via the dood overlay).

Earlier 2026-06-13 sync absorbed 7 commits cleanly
(4-agent parallel behavioral triage + merge-tree sim; merge `66e4b144`, exit 0, zero conflicts). **No config.yaml/.env action.**

- `09429644` fix(history): strip base64 image data from REST endpoint responses (#3535) — **beneficial behavioral fix.** New `runtime/serialization.py` helpers strip `data:` base64 `image_url` blocks **only from `hide_from_ui` messages** (ViewImageMiddleware internal model-context) in 6 REST endpoints incl. `get_thread_history`. **No rendering regression** — the frontend already drops `hide_from_ui` messages before render; user-uploaded/visible images are untouched. **Persisted checkpoints are NOT modified** (operates on a serialized copy), so existing image threads stay replayable. Fixes a UI freeze on image-bearing threads. LGI/embedded path unaffected. No config change.
- `3475f7cd` / `83bc2fb1` chore(deps): bump **starlette 1.0.0→1.0.1** (pure-python patch) + **aiohttp 3.13.5→3.14.0** (transitive) in `backend/uv.lock`. aiohttp is pulled in only by IM-channel SDKs + firecrawl (we use neither — our fetch path is httpx); **zero direct imports in the repo**. Ships a prebuilt cp312 wheel → no C build on `python:3.12-slim`. Verified live: running gateway reports `aiohttp 3.14.0 | starlette 1.0.1`, clean boot. No `pyproject.toml` change.
- `a17d2ff8` fix(mcp): surface admin-required state on the settings Tools page (#3533) — frontend resilience fix; the MCP-config admin gate (403 for non-admin) is **pre-existing backend behavior**, this just renders it instead of failing silently. We're single-operator-admin → page renders normally. Touches `tool-settings-page.tsx`, `core/mcp/api.ts/hooks.ts` + i18n (en/zh/types). No schema change.
- `839fa992` feat(telegram): stream replies by editing the placeholder message; `420a886e` fix(channels): offload inbound file-IO — **both channels-only → inert** (no IM channels). Touch `channels/manager.py`/`telegram.py` only.
- `cad6e89a` fix(scripts): `make stop` can't stop next-server — `scripts/serve.sh`, **dev-tooling only** (our prod path is `docker compose`; serve.sh never runs in-container). New `DEERFLOW_DAEMON_ROOT` is an internal serve.sh var, never set in our deploy.

Earlier 2026-06-12 sync absorbed 9 commits
(5-agent parallel behavioral triage + merge-tree sim; merge `d1a58aad`, **one real conflict resolved**) —
the big **user-owned IM channels** feature (inert for us) + an **authz hardening** + runtime perf. **No config.yaml/.env action.**

- `aa015462` feat(im): user-owned IM channel connections (#3487) — **96 files (+8588), but inert for us (NO IM channels configured) — and a net SECURITY hardening.** (1) **Internal-token authz rescoping:** internal-token callers were previously *fully exempt* from the stateless-run thread-ownership guard; now they're scoped to the owner carried in a new `X-DeerFlow-Owner-User-Id` header (`get_trusted_internal_owner_user_id`, honoured ONLY when `system_role == "internal"`). Every real better-auth request is `user`/`admin` (never `internal`), so the header is **ignored for all our traffic** and the prior `check_access` cross-user 404 guard is preserved verbatim — strictly tighter on the internal path, unchanged for us. **LGI batch unaffected** (embedded client bypasses HTTP/internal-token entirely). (2) `POST/DELETE /api/channels/{provider}/runtime-config` are now **admin-gated** (mirrors the MCP-config model); read-only GETs stay open. (3) `auth_disabled.py` `e2e-user`→`default` rename — dead-path (we're `DEER_FLOW_ENV=production`). **Startup side effects (benign, verified):** `start_channel_service()` runs every boot and logs all 7 providers `enabled:false/running:false` (inert idle service); **4 new ORM tables auto-create empty** in Postgres (`channel_connections`, `channel_credentials`, `channel_oauth_states`, `channel_conversations`) via idempotent `create_all` — no migration, no data. Adds an optional `channel_connections` config block (we leave it absent → disabled). **See new gotcha #21.**
- `76136d22` fix(channels): reload config.yaml on channel restart (#3514) — channels-only; `restart_channel()` re-reads the channel's config entry, `to_thread`-offloaded. Inert with no channels.
- `0d3bfe0a` perf(runtime): index runs by thread_id in RunManager (#3499) — **our per-worker run-manager path**; pure secondary-index optimisation (lockstep with the source dict), behavior-preserving (run lifecycle/ordering unchanged). Benign speedup.
- `579e4164` perf(runtime): index messages in `MemoryRunEventStore` (#3531) — **not our path** (we run `run_events.backend: db` → `DbRunEventStore`); the indexed store isn't even instantiated. Inert.
- `503eeac7` fix(frontend): render user messages as **plain text** + cap blockquote nesting (#3502) — **operator-facing UI change:** human messages now render verbatim (whitespace-pre-wrap, no markdown) instead of through the markdown renderer. Self-contained render-layer change; no rebrand collision.
- `b8f5ed36` fix(skills): keep skill archive installation off the event loop (#3505) — `to_thread` the skill-install IO; our skills map is empty → benign.
- `c002596a` chore(todo): remove an unused completion-reminder counter — no behavior change. `a838546a` blocking-io detector CLI shim — dev/CI-only. `bbce6c0a` docs(config): SearXNG/Browserless config examples — `config.example.yaml` only (bumps **example** version 12→13; live config is v9, warning-only/non-fatal — already fires; do NOT enable the example blocks).
- **The conflict — `settings-dialog.tsx`:** aa015462 adds a Channels settings tab (`CableIcon` + `ChannelsSettingsPage` import, `channels` section + render), which collided with our hide-About-tab patch (`72a02078`, which had removed the `InfoIcon` import + About sidebar entry). **Resolved:** keep all upstream Channels additions, keep our About removal (drop `InfoIcon`, no About sidebar entry; the unreachable `about` render + `AboutSettingsPage` import stay harmless). i18n `t.settings.sections.channels` shipped with the commit (en/zh/types). Frontend rebuilt + typechecked clean on deploy; verified live (auth 403, frontend 200, channels all `enabled:false`).

Earlier 2026-06-11 (later) sync absorbed 4 commits
(5-agent parallel behavioral triage + merge-tree sim; tree `201254b1`, **one real conflict resolved**) —
a **partial FIX for gotcha #14** plus the WRI-rebrand offline-banner merge:

- `f401e7ba` [codex] Fix stale AIO sandbox cache reuse (#3494) — **partially fixes gotcha #14** (see the updated gotcha #14 above). Adds an `is_alive` `docker inspect` health-check to the sandbox **acquire** paths (`_reuse_in_process_sandbox` + `_reclaim_warm_pool_sandbox`): a dead container is now evicted+destroyed+recreated, so **Window A (cross-run staleness) self-heals — no more manual gateway restart between runs**. **Window B (mid-run death) is NOT fixed** — the hot tool path (`provider.get()`) stays health-check-free for event-loop safety, so a container dying mid-run still hangs that run ~120 s. Works for us via the docker.sock DooD mount; `to_thread`-offloaded; `remote_backend.py` change inert (we run `LocalContainerBackend`). Beneficial for the LGI batch (sequential thread-reusing runs self-heal between runs). No config/.env change.
- `919d8bc2` fix(sandbox): persist lazily-acquired sandbox state via Command (#3464) — additive `wrap_tool_call`/`awrap_tool_call` on `SandboxMiddleware` that commit a lazily-acquired `sandbox_id` to LangGraph graph state (was an in-invocation `runtime.state` mutation invisible to the channel reducer). **Does NOT change acquire timing** (still lazy on first tool call) and **does NOT fix gotcha #14** (provider-level stale-handle issue). Mildly beneficial: sub-agents (`task_tool`) reliably see the parent's sandbox id. Applies to both gateway + embedded LGI path. No config change.
- `c733d3c9` fix(frontend): isolate new chat thread messages (#3508) — frontend-only; gates message rendering by `currentViewThreadId` so a new chat no longer shows the prior thread's messages after client-side `replaceState`. Disjoint from WRI rebrand files; clean merge. No batch interaction.
- `b6fbf0d1` fix(frontend): keep workspace interactive when SSR auth probe can't reach gateway (#3493) — **the conflict.** Replaces the dead-static-HTML `gateway_unavailable` fallback with `<GatewayOfflineFallback renderBanner>` (real AuthProvider + a client banner that silently re-probes `/api/v1/auth/me` every 10 s, applies the recovered user directly, reentrancy-guarded, 3-consecutive-401 → `/login`). **Conflicted with our WRI rebrand of that block in `(auth)/layout.tsx`.** Resolved by adopting upstream's `GatewayOfflineFallback` wrapper + import, grafting our WRI styling (gradient/maroon/heading) onto the inner div, and **dropping the now-redundant manual Retry `<Link>`** (banner auto-re-probes). The auto-added i18n keys (`gatewayUnavailable*`) merged in cleanly across en/zh/types. **Nice side benefit: a `/workspace` tab now stays interactive and the banner auto-clears within ~10 s during a gateway bounce** — exactly the gotcha-14 / redeploy restart window. Frontend rebuilt + typechecked clean on deploy; verified live (auth 403, frontend 200, sandbox-fix code present in running gateway).

Earlier 2026-06-11 sync absorbed 5 commits cleanly
(5-agent parallel behavioral triage + merge-tree sim; tree `11498269`, exit 0, zero conflicts;
`prompt.py` auto-merged — our `<language>` block (L369) + upstream's `use_tiktoken` kwarg (L596)
both preserved). **NONE required any config.yaml/.env action.**

- `ba9cc5e9` fix(gateway): enforce thread ownership on stateless run endpoints (#3473) — **the one to watch**, since the LGI batch drives stateless runs. Adds a `check_access(thread_id, user.id)` guard in `start_run()` (services.py, +15 lines) that 404s a run on **another user's** thread (cross-user IDOR fix). **Safe for us:** `check_access` returns True for own/NULL-owner/missing-row threads; the batch creates threads AND starts runs under the **same operator identity**, so it always passes. The only reject case — a thread owned by a *different* user — cannot occur in a single-user instance. **Invariant to preserve:** never reconfigure the batch to run unauthenticated or under a different user id than the one that created the threads, or foreign-owner 404s appear. Verified live: auth still 403 unauthenticated, guard present in running `services.py`. The next LGI Stage-1 batch exercises this guard naturally (in-process embedded client, operator identity).
- `167ef451` feat(memory): add `memory.token_counting` config (`tiktoken`|`char`) to avoid tiktoken's network BPE download; hardens default tiktoken path (LOADING sentinel + cached-failure cooldown); bumps `config_version` 11→12 — **dead-path for us** (`injection_enabled: false` short-circuits `_get_memory_context` before token counting runs). `token_counting` defaults to `"tiktoken"` and `AppConfig` is `extra="allow"`, so omitting it from our `config.yaml` is valid (no loading break). `config_version` check is **warning-only** (we already trip it at v9; v12 changes nothing). Optional: set `memory.token_counting: char` only if injection is ever enabled under network restriction.
- `b3c2cc42` fix(agents): require `config.yaml` in `resolve_agent_dir` to skip memory-only dirs (#3390) — **inert + protective.** `resolve_agent_dir` is only reached via a non-None `agent_name`; the LGI batch and embedded `DeerFlowClient` never set `agent_name` (default lead_agent → `load_agent_config(None)` short-circuits). Zero custom-agent dirs on disk. No-op today, exactly the fix we'd want if a custom agent + memory were ever introduced.
- `5819bd8a` fix(frontend): paginate workspace chat list beyond 50 threads (#3482) — **frontend-only, cosmetic.** Swaps `useThreads()` → `useInfiniteThreads()` (TanStack + IntersectionObserver). Backend `/threads/search` already owner-scoped via contextvar; only observable effect is the operator scrolling past 50 chats. 3 net-new generic i18n keys (no WRI-rebrand collision). No batch interaction.
- `2d5f0787` Update lint-check.yml — CI lint-workflow tweak, no runtime impact.

Earlier 2026-06-10 (latest) sync absorbed 1 commit cleanly
(2-agent triage; tree `da238bd6`, zero conflicts) — **a latent-bug FIX for us, not just an absorb**:

- `05ae4467` fix(docker): default Gateway to a single worker (#3475) — changes the compose default `${GATEWAY_WORKERS:-4}` → `${GATEWAY_WORKERS:-1}`. **We rode the `:-4` default = 4 workers, which silently broke run-cancellation + SSE-reconnect** (run state is per-worker in-process, nginx has no sticky sessions, no shared cross-worker bridge → ~75% of cancel/reconnect requests hit the wrong worker → HTTP 409 + heartbeat-only SSE hangs). Merging dropped us to **1 worker**, eliminating the race — verified live: `--workers 1`, gateway memory ~662 MB → ~175 MB, auth still 401, clean boot. Our 3 compose edits (`stop_grace_period`, `NO_PROXY`, the new `:-1`) all coexist. **See new gotcha #20** — keep `GATEWAY_WORKERS` unset/1 until upstream's shared stream bridge (#3191) lands. The LGI batch is unaffected (`docker exec` path). README + a regression test (`test_compose_default_workers.py`) came with it.

Earlier 2026-06-10 (later) sync absorbed 1 commit (auth-sensitive — full 3-agent
security triage before merge; clean, tree `23c74bea`) **+ 1 local security hardening**:

- `2b795265` fix: align auth-disabled mode and mock history loading (#3471) — adds an **auth-disabled dev/e2e mode** (anonymous requests run as a synthetic admin `id=e2e-user`, `system_role=admin`) gated behind env `DEER_FLOW_AUTH_DISABLED=1` AND a production kill-switch. **We are auth-ENABLED and do NOT set that flag**, so all new branches are dead code for us — verified at runtime: `is_auth_disabled()` returns `False` and unauthenticated `/api/v1/auth/me` still returns 401. Adversarial review confirmed `auth_middleware.py` is a pure branch-order refactor preserving the enabled-path contract byte-for-byte (junk/expired cookie→401, no-cookie→401, internal-token preserved); `csrf`/`langgraph_auth`/`routers/auth` changes are gated no-ops when auth is enabled. One benign enabled-path delta: `deps.py` now short-circuits to `request.state.user` within a single request (dedups a redundant JWT-decode+DB-lookup; result-equivalent for sessions, no spoofing vector — only AuthMiddleware writes that state). Frontend `hooks.ts` (+55) is gated by `?mock=true`; real authenticated thread-history loading unchanged. Clean merge, no local-patch overlap.
- **LOCAL HARDENING (`.env`):** set **`DEER_FLOW_ENV=production`**. This arms the upstream production kill-switch (`is_explicit_production_environment()`), so even if `DEER_FLOW_AUTH_DISABLED=1` were ever set on this box (accidentally or maliciously), auth-disabled mode + the synthetic-admin backdoor **cannot activate**. Verified safe before applying: `DEER_FLOW_ENV` is read in exactly 3 non-test places — the auth-disabled guard (intended) and two `inject_langfuse_metadata(environment=...)` trace-label calls (benign; just tags Langfuse traces `environment=production`, no behavior/feature/logging switch). Defense-in-depth only — auth-disabled was already off (flag absent). **Keep `DEER_FLOW_AUTH_DISABLED` absent and `DEER_FLOW_ENV=production` present.**

Earlier 2026-06-10 sync absorbed 7 commits cleanly
(4-dimension triage + merge-tree sim; tree `657641d8`, zero conflicts; `prompt.py` auto-merged —
our `<language>` block + upstream's slash-skill section both preserved):

- `16391e35` fix(skills): harden slash skill activation across chat channels (#3466) — **one all-entrypoints behavior change worth knowing.** Adds `SkillActivationMiddleware` to EVERY lead-agent turn (incl. our web UI). **Inert unless a user message starts with `/skill-name`** (strict regex; reserved words `help`/`memory`/`models`/`new`/`status`/`bootstrap` excluded). When triggered it injects the matching `SKILL.md` before the model call; since our `extensions_config.json` skills map is empty, a `/foo`-prefixed message returns "skill not found/disabled" instead of normal chat. **Normal non-slash chat is unaffected.** The channel-handler changes (slack/telegram/discord/feishu/etc) are inert (no channels configured).
- `a57d05fe` fix(runtime): journal run lifecycle events (#3470) — fixes spurious per-node `run.end` events; only the root run now journals one `run.end` (adds the symmetric `parent_run_id` guard to `on_chain_end`). Cleans up our db-backed event stream. Authoritative run status (`worker.py set_status`) + the `268fdd69` drain unaffected.
- `b62c5a7b` fix(agents): offload blocking FS IO in custom-agent router off the event loop (#3457) — wraps create/delete agent filesystem IO in `asyncio.to_thread`. We mount this router; same API outcomes (201/409/500), closes a small TOCTOU window. Benign responsiveness improvement.
- `ae9e8bc0` fix(sandbox): missing `sandbox.mounts` host_path → loud ERROR (#3244) — **triple no-op for us:** just a `warning`→`error` log escalation (NOT a raise; skip-and-continue preserved, wrapped in a swallowing try/except), only in `LocalSandboxProvider` (we run `AioSandboxProvider`→`LocalContainerBackend`), and our `sandbox.mounts` is commented out. No startup risk.
- `5b81588b` fix(frontend): fallback Streamdown clipboard copy (#3397) — touches `about-settings-page.tsx`/`memory-settings-page.tsx` but **no rebrand collision** (our About rewrite `b19d83cf` touched `about-content.ts`/`about.md`, different files); both settings pages had no local edits → adopt upstream cleanly.
- `18bbb82f` Fix 'make dev' on Windows (#3236) — adds `backend/sitecustomize.py`, which **does auto-import in our prod** (backend/ on sys.path via `cd backend && PYTHONPATH=.`) but is **a verified Linux no-op** (only action is `if sys.platform != "win32": return`). serve.sh/wait-for-port.sh are dev-tooling.
- `63ce88f8` fix(replay-e2e): key fixtures by caller (#3453) — test/CI/docs only.

Earlier 2026-06-09 sync absorbed 5 commits cleanly
(2-agent verify + merge-tree sim; tree `8cd654eb`, zero conflicts; no local-patch overlap):

- `8db16bb3` fix(config): coerce null config.yaml list sections to empty list (#3434) — `app_config.py` `field_validator(mode="before")` coerces `None`→`[]` for `models`/`tools`/`tool_groups` + warns when no models configured. **No-op for our `config.yaml`** (well-formed lists: models=5, tools=10, tool_groups=4 — verified booting in the running container). Backward-compatible robustness fix, no new required config.
- `0fb18e36` refactor(lead-agent): make `build_middlewares` public (#3458) — pure mechanical rename `_build_middlewares`→`build_middlewares` (drops a cross-module private import) + docstring. **Middleware list/order unchanged**; no behavior change. (Frontend `middlewares.mdx` 1-line docstring rename, no rebrand collision.)
- `90e23bfd` fix(ci): consolidate PR/issue labeling into `triage.yml` (#3455) — `.github`-only; removes the labeler/issue-triage/pr-labeler/pr-triage workflows we synced in `aca7acc1` (upstream-tracked, no local edits) → single `triage.yml`. No image impact/redeploy. Dormant for our ops (fires on `pull_request_target`/issues, not `local-fixes` push).
- `37337b77` feat(models): StepFun reasoning model adapter (#3461) — purely additive (`patched_stepfun.py` + commented `config.example.yaml`/`.env.example`). We don't use StepFun; `config.yaml` untouched. Inert.
- `93e3281c` fix(dev): create backend/sandbox before uvicorn reload-exclude (#3459) — dev-mode `uvicorn --reload` only; our prod gateway has no `--reload`. No-op for prod.

No local-patch overlap (none of the 5 touch Dockerfile, docker-compose.yaml, prompt.py, frontend rebrand, or config.yaml). Lowest-impact batch in a while — mostly robustness/refactor/CI/additive.

Earlier 2026-06-08 (later) sync absorbed 8 commits cleanly
(4-dimension triage + merge-tree sim; tree `975be3d2`, zero conflicts; **both local-patched
files auto-merged** — `docker-compose.yaml` and `lead_agent/prompt.py`, see below):

- `3c2b60aa` fix(threads): assign new checkpoint ID in update_thread_state (#2391) — **genuine correctness fix.** `update_thread_state` was re-`aput`ing with the *same* checkpoint id read from the latest snapshot → Postgres `ON CONFLICT DO UPDATE` **replaced** the row instead of appending, so thread-state history never grew (broke history/rewind/fork). Fix assigns a fresh time-ordered `uuid6`. Verified against the installed `langgraph-checkpoint-postgres` UPSERT SQL + the new regression test (23/23 pass). Composes with our `AsyncConnectionPool`. User-visible: editing thread state mid-conversation now appends a checkpoint instead of clobbering the latest.
- `f92a26d5` fix(web_fetch): proxy for Jina reader in restricted networks (#3418) — opt-in proxy on DeerFlow's Jina `web_fetch`; **inert when unset** (our case): `trust_env=True` equals httpx's existing default → our web_fetch is byte-identical. **LGI Stage 2 unaffected** (`stage2_verify.py` builds its own httpx client, doesn't import DeerFlow's JinaClient). Adds `NO_PROXY`/`no_proxy` env to the gateway compose service (safe `${NO_PROXY:-}` → empty when unset). **This is the second edit to `docker/docker-compose.yaml` — it auto-merged with our `stop_grace_period` patch; both present** (NO_PROXY at L112-113 in the gateway `environment:`, `stop_grace_period: 30s` at L127).
- `cd5bedaa` feat: MiniMax provider for image/video/podcast skills + music-generation (#3437) — MiniMax models/skills opt-in & unconfigured here → inert. **One all-deployments UX change:** `view_image_middleware` now tags the injected image-context message `hide_from_ui: True` — **the model still receives the full images**; it only stops the "Here are the images you've viewed:" bubble from rendering in the chat UI. Benign.
- `3b105d1e` fix(suggestions): strip inline `<think>` before parsing follow-ups (#3435) — defensive; **not a fix we need** (MiMo/DeepSeek emit reasoning in a separate `reasoning_content` field, not inline `<think>`; default suggestions model is deepseek with thinking off). No required config.
- `3b6dd0a4` feat(subagents): extend deferred MCP tool loading to subagents (#3432) — **inert** (gated behind `tool_search.enabled` = FALSE → no-op everywhere). The `prompt.py` edit is a function *relocation* (`get_deferred_tools_prompt_section` moved to `tools/builtins/tool_search.py`); **auto-merged with our `<language>` block, both preserved.**
- `67ad6e23` fix(dev): exclude runtime state from gateway reload (#3426) — dev-mode `uvicorn --reload` watcher only; our prod gateway has no `--reload`. No-op for prod.
- `799bef6d` fix(replay-e2e): match by conversation (#3436) — test/CI infra only (follow-up to `88759015`).

**Both local patches survived the merge** with no manual resolution: `docker-compose.yaml` (our `stop_grace_period` + upstream's `NO_PROXY`) and `prompt.py` (our `<language>` block + upstream's relocation). The compose `NO_PROXY` is harmless on our host (var unset → expands to just the internal-hostnames exemption list).

Earlier 2026-06-08 sync absorbed 7 commits cleanly
(4-dimension triage + merge-tree sim; tree `3e44f618`, zero conflicts; no fork divergence —
every touched non-test file was byte-identical to merge-base):

- `40a371b8` fix(security): harden MCP config endpoint (#3425) — **security improvement.** Adds an **admin-auth gate** (`system_role == "admin"`) on BOTH GET and PUT `/api/mcp/config`, plus a PUT-side stdio command allowlist (default `{npx, uvx}`, env-extensible via `DEER_FLOW_MCP_STDIO_COMMAND_ALLOWLIST`) that rejects path-separators/whitespace/shell-metachars. Secret-masking was already present (#2667). For our secret-less stdio Playwright (`env: {}`): GET masking is a no-op, PUT allowlist accepts `npx`. **The MCP config endpoint is now admin-only** — no practical impact (the WRI frontend never calls it, and we hand-maintain config files), but note it if any automation reads `/api/mcp/config` as a non-admin (would now 403).
- `f725a963` fix(runtime): protect sync singleton init and reset (#3413) — adds `threading.Lock` around the **sync** checkpointer/store singleton accessors (double-checked locking, fixes a double-init/leaked-CM race). Our production runs the **async** `AsyncConnectionPool` path on `app.state` (from `031d6fbc`), which this does NOT touch; composes cleanly with the `268fdd69` shutdown drain (separate singletons). No new config. Latent/defensive for us.
- `51920072` fix(middleware): offload memory injection off event loop / tiktoken blocking (#3402) — offloads tiktoken token-counting via `asyncio.to_thread` (5s bounded) + a startup `warm_tiktoken_cache()`; fixes a real cold-BPE-download event-loop-block risk (~26 min stall in network-restricted envs). **No memory content change.** Mostly latent for us (`memory.injection_enabled: false`), but the startup warm-up + date-injection offload still apply.
- `64d923b0` fix(middleware): externalize oversized tool output for non-mounted sandboxes (#3417) — `ToolOutputBudgetMiddleware` IS enabled here (defaults; no `tool_output:` section), but our sandbox is **MOUNTED** (`AioSandboxProvider` → `LocalContainerBackend`, no `provisioner_url`), so the new non-mounted branch never fires — existing host-disk behavior unchanged.
- `10c1d9f4` fix(search): DDGS Wikipedia region (#3423) — **no effect:** we use **Tavily** for web_search (DDG commented out); `image_search` uses a separate `ddgs.images()` path the fix doesn't touch.
- `3b4c9ff7` fix(setup): LLM provider wizard defaults (#3421) — setup-wizard-only; inert (we hand-maintain `config.yaml`).
- `88759015` test(e2e): record/replay front-back contract (#3365) — **test/CI infra only.** Adds `.github/workflows/replay-e2e.yml`, but it triggers on push to **`main`** + PRs (not `local-fixes`), so it **won't activate** on our normal ops push; no secrets required. Would only run if pushed onto `origin/main`.

Earlier 2026-06-07 (later) sync absorbed 6 commits cleanly
(4-dimension triage + merge-tree sim; tree `2e95ab85`, zero conflicts; one both-sides
file `lead_agent/prompt.py` auto-merged — kept our `<language>` block + upstream's edit):

- `d8b728f7` fix(mcp): close stdio sessions on their owning loop to avoid cross-task cancel-scope error (#3379) — **fixes a bug our Playwright-stdio deployment can actually hit.** The embedded sync-tool path runs each MCP call via `asyncio.run` (fresh loop/task per call); session eviction then awaited the anyio `__aexit__` on a *different* task than opened it → `RuntimeError: Attempted to exit cancel scope in a different task`. +397 in `mcp/session_pool.py`. Backward-compatible for our single stdio server, hot-path latency unchanged, doesn't alter gotcha #19 (HTTP/SSE still unpooled), composes with the shutdown drain.
- `d133b111` fix(summarization): tag summary LLM calls nostream (#2503) — stops phantom/duplicate streamed summary messages from our **enabled** summarization middleware. Model-agnostic (LangGraph `TAG_NOSTREAM` streaming tag, not a model API flag). **Does NOT change our 32K summarization trigger.**
- `88e36d96` fix: prevent write_file streaming timeout on long reports (#3195) — **one behavior change worth knowing:** adds a **default-on 80 KB cap on single non-append `write_file` tool calls** (`sandbox/tools.py:55`, env-overridable via `DEERFLOW_WRITE_FILE_MAX_BYTES`, 0 disables). Oversized single-shot writes get a structured rejection steering the model to `append=True`/`str_replace`; lead-agent + general-purpose prompts updated to teach this. **The LGI pipeline is UNAFFECTED** — its stage scripts write via direct Python FS (`report.md` 208 KB / `data_tables.json` 456 KB bypass the agent tool). Also adds a 240s `stream_chunk_timeout` default — **only for `langchain_openai:ChatOpenAI`-path models** (qwen3.6-plus/qwen3.7-max/kimi); DeepSeek/MiMo stay on langchain's 60s unless `stream_chunk_timeout` is added to their `config.yaml` entry. Caps `StreamChunkTimeoutError` retries at 1.
- `befe334f` fix(config): make the reload boundary discoverable from code (#3144) — introspection/docs only (new `config/reload_boundary.py` registry; `STARTUP_ONLY_FIELDS` = database/checkpointer/run_events/stream_bridge/sandbox/log_level/channels). **Does NOT change which keys hot-reload** — our `config.yaml`/`extensions_config.json` mtime reload is untouched.
- `8d2e55a0` fix(subagent): structured subagent_status field over text parsing (#3146) — reporting/parsing only; subagent execution unchanged; frontend falls back to legacy prefix parsing for old threads. Backward-compatible for our general-purpose subagents.
- `7679f21e` fix(frontend): truncate overflowing text in agent cards (#3391) — UI fix in `workspace/agents/agent-card.tsx`; no rebrand overlap (our rebrand touched workspace-header/workspace-container).

**New optional config knobs (none required):** `DEERFLOW_WRITE_FILE_MAX_BYTES` (env; raise/disable the 80 KB agent-write_file cap) and per-model `stream_chunk_timeout` in `config.yaml`. Neither is currently set; defaults accepted.

Earlier 2026-06-07 sync absorbed 1 commit cleanly
(verified via merge-tree sim + drain-bounds/deploy-path analysis; tree `46b6f6ba`, zero conflicts)
**+ 1 local compose hardening** (`stop_grace_period`):

- `268fdd69` fix(gateway): drain in-flight runs before closing checkpointer on shutdown (#3381) — **directly relevant to our frequent redeploys.** Chat runs execute in fire-and-forget background asyncio tasks that write checkpoints through the shared Postgres checkpointer. On SIGTERM (which every `compose up --build` recreate sends), the old shutdown closed the `AsyncConnectionPool` (from `031d6fbc`) while runs were mid-graph → langgraph's `_checkpointer_put_after_previous` hit `psycopg_pool.PoolClosed`, surfacing as "unhandled exception during asyncio.run() shutdown" and potentially **losing the run's final checkpoint**. The fix adds `RunManager.shutdown()` that cancels + bounded-awaits in-flight runs BEFORE the `AsyncExitStack` closes the pool, so the final checkpoint write lands while the pool is open. **Bounded** by `_RUN_DRAIN_TIMEOUT_SECONDS = 5.0` (drain await + interrupted-status persist share one deadline) and **shielded** against a 2nd SIGTERM, so it cannot hang shutdown. **Multi-worker safe** (`GATEWAY_WORKERS=4`): per-worker drain, no shared state, concurrent → ~5s wall-clock not 4×5s. Idle gateway = instant no-op. Additive +497/−0 (`gateway/deps.py`, `runtime/runs/manager.py`, tests).
- **LOCAL compose patch (`809dbd67`):** set `stop_grace_period: 30s` on the gateway service. The lifespan now runs **two sequential 5s shutdown hooks** — channel-stop then the new run-drain = ~10s worst case — which brushes Docker's default 10s SIGTERM grace; a both-hooks-max teardown could SIGKILL mid-drain and re-expose the truncated-checkpoint case #3381 prevents. 30s keeps the bounded drain comfortably inside grace on every redeploy. (This is the first local edit to `docker/docker-compose.yaml` beyond the bind-mounts.)

Earlier 2026-06-06 sync absorbed 3 commits cleanly
(verified via merge-tree sim + upload-contract behavioral analysis; tree `22122e74`, zero conflicts):

- `1aac408d` fix upload file size contract (#3408) — **despite the name, NOT a max-size limit change.** It's a response data-type fix: the `size` field in upload/list API responses goes from JSON string (`"13"`) → integer (`13`), with proper Pydantic response models (`UploadedFileInfo`/`UploadListResponse`) replacing the buggy `list[dict[str,str]]` that forced size-stringification. **Limit enforcement unchanged** (50 MB/file, 100 MB total, 10 files, server-measured streaming, 413 errors). Our PDF/docx/xlsx doc-parsing pipeline is unaffected — the new `UploadedFileInfo` model explicitly whitelists our `markdown_file`/`markdown_path`/`markdown_virtual_path`/`markdown_artifact_url` fields, so stricter validation won't strip them; our frontend already types `size: number`. Touches `gateway/routers/uploads.py`, `client.py`, `uploads/manager.py`, `frontend/core/uploads/api.ts` (+`skipped_files` type), tests. **Reference (pre-existing, unchanged):** upload limits are `config.yaml`-configurable via an `uploads:` section (`max_file_size`/`max_total_size`/`max_files`), exposed at `GET /uploads/limits`; default per-file ceiling **50 MB** — relevant for large WRI report PDFs (override there if needed).
- `9a5de8d6` fix(ux): remove Backspace shortcut for deleting prompt attachments (#3410) — frontend UX fix in `ai-elements/prompt-input.tsx` (−13). File is byte-identical to merge-base; our WRI rebrand never touched it. Removes an accidental-delete keybinding.
- `dd8f9bf5` chore: AI-assistance disclosure in PR template + CONTRIBUTING (#3398) — `.github/` + `CONTRIBUTING.md` docs only. Inert.

Earlier 2026-06-05 sync absorbed 1 commit cleanly
(verified via merge-tree sim + behavioral analysis; inert for us — see MCP note):

- `2bbc7879` refactor(tool-search): consolidate MCP metadata tag + harden deferred-tool setup (#3370) — follow-up to `d9f47249` (#3342). Adds `tools/mcp_metadata.py` as the single source of truth for the `"deerflow_mcp"` tag (dedup), and hardens `tool_search.search` against malformed model queries (empty/whitespace/bare-`+` now return `[]` instead of matching-everything or `IndexError`). Verified behavior-preserving: same tag string/predicate/call-sites, ranking + deferral gate untouched. **Doubly inert for us** — it's a behavior-preserving refactor *and* `tool_search.enabled: false` here so the whole subsystem is a runtime no-op (see "## MCP servers"). Merge-tree sim: clean (tree `c76cac69`, zero conflicts). Backend-only → redeployed to keep image in sync, though behavior is identical either way.

Earlier 2026-06-04 sync absorbed 1 commit cleanly
(no overlap with local patches; redeploy needed — backend ships in image):

- `28b1da21` fix(agents): harden `update_agent` null-like args (#3237) — adds a pydantic `BeforeValidator` to the `update_agent` builtin tool that coerces literal string `"null"`/`"none"`/`"undefined"` into an actual `None`, across `soul`/`description`/`skills`/`tool_groups`/`model`. Plus a one-line lead-agent prompt note. Relevant since users customise agents via the workspace — prevents the model accidentally writing the literal string `"null"` into agent config. Purely defensive; no behaviour change for well-formed calls. Touches `tools/builtins/update_agent_tool.py` (+35/-9), `agents/lead_agent/prompt.py` (+1), plus tests.

Earlier 2026-06-03 (latest) sync absorbed 6 commits cleanly
— pre-merge `git merge-tree` simulation confirmed the whole batch auto-merges
to a single conflict-free tree; redeploy needed (frontend + backend ship in image):

- `9a53f9df` fix(frontend): preserve chronological order of thread history after context compression (#3354) — **genuine fix for us.** `core/threads/hooks.ts`: forward iteration restores chronological order after compression + a bounded (cap-5) auto-continue past empty/summarized runs. Directly relevant since we run `DeerFlowSummarizationMiddleware` — fixes user-visible out-of-order / blank history after compression. Merged byte-identical to upstream (file is purely upstream-tracked; our rebrand never touched `core/threads/`).
- `8fca56cf` fix(mcp): accept `transport` field as alias for `type` (#3238) — purely additive alias in `extensions_config.py`; only fires when `transport` present AND `type` absent. Our Playwright `"type": "stdio"` config is untouched and still valid.
- `3fddc24c` chore: remove stale LangGraph server runtime remnants (#3344) — drops `EXPOSE 2024` from both Dockerfile stages (doc-only metadata for the standalone LangGraph server we don't run; gateway listens on 8001) + a stale `@-rm -rf backend/.langgraph_api` from `make clean`. **Verified our readabilipy (Dockerfile:57) + Playwright MCP/chromium (Dockerfile:95-102) additions survived intact** — upstream's edits were 13+ lines away.
- `0ffa995f` feat: upgrade MiniMax default model to M3 (#3357) — touches only `config.example.yaml` + MiniMax tests/docs. Our live `config.yaml` and active models (qwen/deepseek/claude/mimo) untouched; we don't use MiniMax. Inert.
- `89ae74d4` fix(skills): surface offending line + quoting hint on SKILL.md YAML error (#3335) — error-message-only; never reached for a valid SKILL.md. Inert.
- `0d0968a3` chore: add sandbox memory profiling tools (#3249) — unwired standalone kubectl-shelling script + docs; nothing imports it (we run embedded LangGraph, not k8s sandbox). Additive.

Earlier 2026-06-03 (later) sync absorbed 2 commits cleanly
— **`.github/`-only repo hygiene, no redeploy needed** (nothing ships in the image):

- `f97b0c0f` feat(issue-templates): structured bug/feature issue forms (#3359) — replaces `runtime-information.yml` with `bug-report.yml` + `feature-request.yml` + `config.yml`.
- `aca7acc1` feat(ci): PR/issue auto-labeling + declarative label sync (#3360) — adds `labeler.yml`, `labels.yml` (29 labels), `scripts/sync_labels.py`, and 4 workflows (label-sync, pr-labeler, pr-triage, issue-triage). **Note:** merging+pushing to `jtaynl/deer-flow` may activate these GitHub Actions in the fork — `label-sync.yml` self-bootstraps the 29 labels on push to the default branch; triage workflows fire on PRs/issues. Harmless for this deployment fork (no external PRs/issues); the `pull_request_target` workflows never check out PR code (API metadata only). Disable Actions in fork settings if the noise is unwanted.

Earlier 2026-06-03 sync absorbed 1 commit cleanly
(no overlap with local patches; pre-merge impact analysis run — see below):

- `3ae82dc6` fix(mcp): add auth interceptor with channel user_id and keep header propagation to mcp tools (#3294) — touches `channels/manager.py`, `gateway/services.py`, `gateway/internal_auth.py`, `config/paths.py` (+20), `mcp/tools.py`, plus regression tests. Because it changes how `user_id` is normalised for filesystem paths, it got a 4-dimension impact analysis before merge (data-continuity / live-user-inventory / MCP-forwarding / channel-gateway-auth). Findings:
  - **No data-continuity risk.** The new `make_safe_user_id()` helper in `config/paths.py` is purely additive and is **not** wired into the directory resolvers — `user_dir`/`thread_dir`/`host_thread_dir` still call `_validate_user_id` (returns the id verbatim). Its only production caller is `channels/manager.py:679` on the inbound-channel path, which this channel-free deployment never executes. Existing per-user dirs (`backend/.deer-flow/users/{default, <uuid>}/`) resolve to identical paths post-merge. No migration needed.
  - **MCP forwarding inert for us.** Playwright is `stdio` with no OAuth/interceptors, so `tool_interceptors` is empty and the modified `base_handler` is never constructed; our calls take the unchanged `else` branch. Pure hardening.
  - **`internal_auth.py`** = pure refactor (magic string `"internal"` → shared constant, identical value). **`services.py`** new branches are dead code for cookie-authenticated users (better-auth `system_role` is only `admin`/`user`, never `internal`).
  - **Security-positive side effect:** a client-supplied `context.user_id` in a `/runs` body **cannot spoof** the authenticated user — `merge_run_context_overrides` uses `setdefault`, then `inject_authenticated_user_context` unconditionally overwrites with the server-authenticated id.

Earlier 2026-06-02 (later) sync absorbed 2 commits cleanly
(no overlap with local patches):

- `5dc2d6cb` fix(sandbox): close `AioSandbox` HTTP client during provider teardown (#2872) (#3245) — **directly relevant to this 24/7 deployment**. Long-running services were leaking host-side sockets because the `httpx.Client` nested inside cached `AioSandbox` instances was never explicitly closed during `AioSandboxProvider.release/destroy/shutdown`. Two-stage fix: first attempt closed `wrapper.httpx_client` (which turned out to be the Fern wrapper without a `close()`), then a follow-up resolves the real `_client_wrapper.httpx_client.httpx_client` socket-owning client. Provider teardown now calls `close()` under a lock with use-after-close/double-close safety. Touches `community/aio_sandbox/aio_sandbox.py` (+52), `aio_sandbox_provider.py` (+33), tests +159. Should reduce slow socket accumulation in gateway over time.
- `d9f47249` fix(tool-search): reliably hide deferred MCP schemas by removing the ContextVar (#3342) — major refactor: replaces `ContextVar`-based `DeferredToolRegistry` with closures + graph state (`ThreadState.promoted`, hash-scoped). Build the deferred catalog + tool_search per-agent from the policy-filtered tool list, pass `deferred_names`/`catalog_hash` explicitly to `DeferredToolFilterMiddleware` and the prompt, record promotions via a Command-returning `tool_search`. Removes `DeferredToolRegistry` and `_registry_var`. Affects MCP-tool surfacing (we run Playwright MCP). Net +1006/-1265 across 21 files including new dedicated tests.

Earlier 2026-06-02 sync absorbed 1 commit cleanly
(docs-only, no operational impact):

- `74e3e80c` docs: clean gateway runtime transition remnants (#3334) — docs cleanup touching `backend/docs/AUTH_TEST_DOCKER_GAP.md`, `backend/docs/AUTH_UPGRADE.md`, `docs/CODE_CHANGE_SUMMARY_BY_FILE.md`, plus +14 lines in `test_gateway_runtime_cleanup.py`. No code paths changed.

Earlier 2026-06-01 (latest) sync absorbed 1 commit cleanly
(no overlap with local patches):

- `019bd16a` fix: load paginated run history messages (#3305) — fixes message loading for paginated run history. Adds `backend/app/gateway/pagination.py`, tweaks `routers/runs.py` and `routers/thread_runs.py`, and rewires `frontend/src/core/threads/hooks.ts` (+86) and `types.ts` to fetch + merge paginated message pages. No conflict with our WRI rebrand (rebrand touches `landing/`, `workspace/`, `(auth)/`, `i18n/`; pagination touches `core/threads/`).

Earlier 2026-06-01 (later) sync absorbed 1 commit cleanly
— **directly retired gotcha #17** (psycopg stale-connection):

- `031d6fbc` fix(checkpointer): use `AsyncConnectionPool` for postgres to prevent stale connection errors (#3223) (#3226) — replaces `AsyncPostgresSaver.from_conn_string()` with an explicit `AsyncConnectionPool` that has `check_connection` enabled, plus TCP keepalive probes on each connection. Dead idle connections are now detected and replaced on checkout instead of raising `psycopg.OperationalError: the connection is closed`. **Retires the manual `docker restart deer-flow-gateway` runbook step** after DO managed Postgres maintenance / resize / failover events. Touches `backend/.../runtime/checkpointer/async_provider.py` (+55/-12) and tests.

Earlier 2026-06-01 sync absorbed 1 commit cleanly:

- `d6a604d5` fix(makefile): extract setup-sandbox inline bash to script for Windows compatibility (#3326) — extracts the `setup-sandbox` target's inline bash from the `Makefile` into a standalone `scripts/setup-sandbox.sh` so it works under git-bash/WSL on Windows. Same behaviour, just refactored shape. No operational impact on this Linux deployment.

Earlier 2026-05-31 sync absorbed 2 commits cleanly
(no overlap with local patches):

- `79cc2279` fix(middleware): fix LLM fallback run status (#3321) — corrects how `llm_error_handling_middleware` reports run status during model fallback, and optimises maker extraction in the streaming path. **Mildly relevant** since LGI Stage 1 exercises the qwen3.6-plus → qwen3.7-max fallback path, so cleaner status reporting helps batch-summary attribution. Touches `llm_error_handling_middleware.py` (+44/-5), runtime `journal.py` (+22), `worker.py` (+88), plus tests.
- `46ddc346` fix(channels): preserve Feishu clarification thread continuity (#3285) — Feishu-specific channel work. Irrelevant to this deployment (no Feishu integration). Touches `backend/app/channels/feishu.py` (+197), `manager.py` (+65), `message_bus.py` (+3), plus tests.

Earlier 2026-05-30 sync absorbed 1 commit cleanly:

- `9f3be2a9` fix(agents): offload `UploadsMiddleware` uploads scan off the event loop (#3311) — adds an `abefore_agent` async hook so the per-message uploads-directory scan (`exists`/`iterdir`/`stat` + sibling `.md` outline reads) runs in a worker thread via `run_in_executor` instead of blocking the asyncio loop. Copies the current context so `get_effective_user_id()` still resolves correctly. Relevant for any thread with an uploads dir. Touches `backend/packages/harness/deerflow/agents/middlewares/uploads_middleware.py` (+14), new `tests/blocking_io/test_uploads_middleware.py` (+56), plus 9 lines of docs.

Earlier 2026-05-29 (overnight) sync absorbed 4 commits cleanly
(no overlap with local patches):

- `ca487578` feat(agent): add `ToolOutputBudgetMiddleware` for oversized tool output protection (#3303) — new opt-in middleware that caps per-tool-call output size, externalising oversized results to a thread-local `.tool-results/` dir (model can re-read via `read_file` with offset/limit), with head+tail truncation fallback. Adds new config keys under `tool_output:` in `config.example.yaml` (+30 lines) — not enabled in our `config.yaml`; safe to ignore until we want to tune.
- `4093c833` refactor(provider): share assistant payload replay matching (#3307) — pulls the common replay matching out of `patched_mimo.py`, `patched_deepseek.py`, `patched_openai.py` into a shared `assistant_payload_replay.py`. **Also fixes a `reasoning_content` silently-dropped bug** when an earlier assistant message is reordered/dropped during serialization — directly relevant since we run MiMo (5th active model) and DeepSeek paths exercise this hot.
- `052b1e21` test(runtime): Blockbuster runtime anchor for `JsonlRunEventStore` async IO (#3313) — test-only; locks `put`, `put_batch`, `list_messages`, `list_events`, etc. under the Blockbuster gate so any reintroduced blocking IO fails CI.
- `e8e9edcb` fix(channels): ignore hidden control messages when extracting replies (#3219) (#3270) — channel reply extraction now skips internal control messages; backend non-overlap.

Earlier 2026-05-29 (late) sync absorbed 1 commit:

- `e683ed6a` fix(runtime): guide malformed write_file recovery (#3040) — runtime middleware tweak that teaches the dangling-tool-call middleware how to redirect the model after a malformed `write_file` call. Touches `backend/agents/middlewares/dangling_tool_call_middleware.py` (+25/-2) and its test (+19). No config or API surface change.

Earlier 2026-05-29 (evening) sync absorbed 1 commit:

- `872079b8` docs: clean standalone LangGraph server remnants (#3301) — removes references to a deprecated standalone-LangGraph-server deployment mode. We run embedded LangGraph (gateway-hosted), so no operational impact. Touches `backend/docs/AUTH_TEST_PLAN.md`, `backend/CLAUDE.md`, `backend/app/gateway/routers/mcp.py` (7 lines), `mcp/cache.py` (3 lines), new `test_gateway_runtime_cleanup.py`, and `frontend/.env.example`.

Earlier 2026-05-29 (later) sync absorbed 1 commit:

- `cbf8b194` fix(runtime): harden JSONL async I/O and DB put_batch thread validation (#3084) — hardens the run_events persistence layer. We use `run_events.backend: db` per config tuning, so the DB-side validation is the relevant part for us; the JSONL changes are precautionary for the other backend.

Earlier 2026-05-29 sync absorbed 1 commit:

- `d46a5779` fix(chat): preserve messages after summarization (#3280) — relevant for long research threads where summarization fires at our raised 32K trigger; prior bug could silently drop post-summary messages from chat history

Prior sync **2026-05-28 (later)** absorbed 7 commits
cleanly (no conflicts on overlap-risk paths):

- `2ace78d1` fix(frontend): surface backend detail when agent name check fails
- `8330b244` docs: add blocking IO detection usage and maintenance (`backend/docs/BLOCKING_IO_DETECTION.md`)
- `44677c5e` **feat(provider): add patched MiMo reasoning content support** — new model adapter for Xiaomi's MiMo reasoning model, with thinking-content stripping. `config.example.yaml` includes sample entry; not added to active config in this deployment
- `2fdfff0d` fix(frontend): Mermaid preview failure in historical messages
- `737abc0e` fix(api-client): ignore stale run reconnect conflicts (SSE)
- `8decfd32` Fix custom skill install permissions (mostly test coverage)
- `02872407` fix(frontend): show new thread in sidebar immediately on creation

Earlier sync (**2026-05-28**) absorbed 4 commits:

- `a5599c10` fix(gateway): honour `on_disconnect` on `/wait` endpoints — fixes resource leak when a `/api/threads/.../wait` client disconnects mid-request (relevant for downstream pipelines that call `wait` endpoints)
- `3cb75887` fix(memory): parse wrapped memory update JSON responses
- `37451500` fix(gateway): split `stream_existing_run` into per-method routes for unique OpenAPI operationIds — internal refactor, URL paths unchanged
- `9e332c59` chore(deps): bump frontend `uuid` 10.0.0 → 14.0.0

Prior sync (**2026-05-27**) absorbed 6 commits:

- `162fb214` fix(mcp): skip session pooling for HTTP/SSE transports — see gotcha #19
- `b00749a8` fix(auth): share internal gateway token across workers — see gotcha #18
- `92905e9e` fix(todo): reuse thread state schema
- `e344be8d` feat(tests): add Blockbuster runtime gate for event-loop blocking IO
- `da41701f` Add static blocking IO inventory (script + tests)
- `e0280194` chore: add a pull request template

The original commits remain in history but the file contents now match
upstream. Everything else still on `local-fixes` vs `upstream/main` is
UI/branding/i18n tweaks plus two Dockerfile additions (readabilipy
node-deps install, Playwright MCP + chromium baking) — none are
behavior fixes, they're capability additions for this deployment.

## Maintainer hygiene

If you push commits from this server to your fork (e.g. when adding new
local patches or updating docs), configure git to use your GitHub no-reply
email — not your personal email — so the public commit history doesn't
expose it:

```bash
# Per-repo (preferred; doesn't affect other clones on the host)
git config user.email "<your-github-user-id>+<your-github-login>@users.noreply.github.com"
git config user.name  "<your-github-login>"
```

Find your numeric user ID via `gh api user --jq '.id'` or
`https://api.github.com/users/<login>`. Belt-and-suspenders: enable both
checkboxes at https://github.com/settings/emails:

- **Keep my email addresses private**
- **Block command line pushes that expose my email**

The second one would have prevented past mistakes by failing the push
with a clear error pointing at the no-reply address. If old commits with
a personal email are already pushed, rewrite the recent N commits and
force-push to `local-fixes`:

```bash
git rebase HEAD~<N> --exec 'git commit --amend --no-edit --reset-author'
git push --force-with-lease origin local-fixes
```

GitHub's events API may cache the old email briefly (usually purges
within a day); the Git history itself is corrected immediately. Anyone
who already cloned `local-fixes` keeps the old commits locally — usually
that's just the production server, where it doesn't matter.

## Quick health check

```bash
curl -sS -u <user>:<password> -o /dev/null -w "HTTPS / -> %%{http_code}\n" \
  https://<your-domain>/                                          # expect 200

sg docker -c 'docker ps --filter name=deer-flow \
  --format "{{.Names}}: {{.Status}}"'                             # expect 4x Up since 2026-10-03: nginx, frontend,
                                                                  # gateway (healthy), deer-flow-redis (healthy) — note 20a

sg docker -c 'docker logs --since 5m deer-flow-gateway 2>&1 \
  | grep -iE "error|traceback" | grep -v PendingDeprecation | head'
# expect no output (occasional Jina ReadTimeout warnings are non-fatal)
```

### 2026-08-16 sync — `main`@`8be08101` (20 commits), merge `a918bd5b` + fixes `e8d54ef5`
- **Merge:** one conflict (compose, redis-strip surface): kept strip, DROPPED upstream's `depends_on: redis: service_healthy`, GRAFTED the gateway healthcheck (nginx's new `service_healthy` dependency requires it). Dockerfile/.dockerignore auto-merged, carried content verified line-by-line. uv 0.7.20→0.11.1, `uv sync --locked` + `uv run --no-sync` (deterministic startup — `make up` now waits on a real `/health` probe). New `.dockerignore` un-ignores for `backend/extensions/sources/` coexist with our excludes.
- **Config:** `make config-upgrade` → v34; NEW sections both land safe: `run_ownership.heartbeat_enabled: false` (standing GATEWAY_WORKERS=1 rule holds), `authorization.enabled: false`. All instance items intact (retrieval_adapter '', sandbox 1.11.0 pin, qwen3.8-max, kimi-k3).
- **Schema:** alembic head → `0012_mcp_task_results` (additive; MCP tasks runtime still OFF). Sentinel: in sync.
- ⚠⚠ **3b PROBE API DIED AGAIN (2nd time):** `deerflow.config.load_config` is GONE → use **`from deerflow.config.app_config import get_app_config`**. Direct `DeerMemConfig(**backend_config)` is NO LONGER REPRESENTATIVE (our config's explicit `model: None` fails validation; the real path resolves a host LLM). **Canonical consolidation probe now:** `DeerMem.from_config(dict(cfg.memory.backend_config or {}), mode="middleware", host_llm_factory=lambda: "stub")._config.consolidation_enabled` (module `deerflow.agents.memory.backends.deermem.deer_mem` — the whole memory package moved under `deerflow.agents.memory`). Verified False + zero memory errors in the boot log.
- ⚠⚠ **BROWSER BROKE TWO WAYS this sync — both mechanisms PROVEN by paired spawn probes, not inferred:**
  1. **Registry-path env never reaches spawned MCPs.** The MCP SDK spawns stdio servers with a MINIMAL default env — the image's `PLAYWRIGHT_BROWSERS_PATH` is invisible to the child (empty-env spawn → `chrome-for-testing is not installed`; env-with-path → LAUNCH-OK). Why it ever worked pre-sync is UNKNOWN (old image gone — do not invent a story). **Fix (durable, Dockerfile `e8d54ef5`):** symlink `/root/.cache/ms-playwright → /ms-playwright` so env-less spawns find the browsers; belt: `PLAYWRIGHT_BROWSERS_PATH` in the server's `env` in extensions_config.json.
  2. **The session pool's TMPDIR pinning breaks chromium via the 108-char unix-socket limit.** `_prepare_stdio_workspace` pins TMPDIR to `<workspace>/.mcp/tmp` (~80+ chars); chromium's singleton socket then exceeds `sun_path` → `Target page, context or browser has been closed` at launch. Proven: `/tmp/m` OK vs `/tmp/xxx…(80 chars)` FAIL — length alone, same filesystem. **Fix (instance-only, extensions_config.json):** playwright server `env` sets `TMPDIR/TMP/TEMP=/tmp` — the pool's `setdefault` respects operator env, so no code patch. ⚠ extensions_config.json is bind-mounted `:ro`; a gateway RESTART picks it up.
  3. 📌 **LESSON (repeat of 08-12, now permanent): the agent-path smoke can print "PLAYWRIGHT OK" while the browser is DEAD** (model falls back to Jina). The ONLY trustworthy browser gate is `smoke_pw3` (PW_STRONG asserts TITLE + WRI + no 'not installed'). Tighten smoke_sub_pw's assertion or ignore its browser half.
- **3c final:** chat×3 (kimi/qwen/deepseek) OK, thread-id 64/65 OK, UAE e2e OK, sandbox bash+grep OK, present_files OK, subagent OK, **PW_STRONG PASS** (WRI login title via real browser), re-skin checklist 3+3 locale refs / login 200 / 0 deerflow.tech / api 401, post-restart chat OK.
- ⚠ NOTE: `extensions_config.json` playwright `env` block is now LOAD-BEARING (browsers path + short TMPDIR) — add to the instance-only rebuild-loss checklist.

### 2026-08-18 sync — `main`@`0debff98` (15 commits), merge `36cd0f70`
- **Merge:** clean, zero conflicts. No migrations, no Dockerfile/compose/config_version changes. i18n locales touched with NEW keys only (`modelLoadFailed`/`modelLoadRetry` for #4840's banner) — tally still 32 en / 31 zh, 3+3 upstream refs. Both playwright load-bearing bits (Dockerfile symlink + extensions_config `env`) verified present.
- **Range highlights:** #4789 hybrid fact-eviction (`fact_eviction_policy`, code default `confidence` = historical — **now a 3b invariant, verified `confidence` by instantiation**), #4804 bootstrap-fact scoping, #4783 Honcho validation (unused), #4667 dynamic-context middleware first-turn targeting (our every-turn path — chat×3 covers), #4827 authenticated frontend reads, #4825/#4830 skills projection copy + fail-closed, MiniMax Code ACP (commented example only), E2B bounds (unused).
- **3b:** sentinel in sync; head `0012_mcp_task_results` (unchanged); consolidation False, eviction `confidence`, retrieval_adapter '', sandbox 1.11.0, plugins [], authorization False, heartbeat False — all via `get_app_config` + `DeerMem.from_config(...)._config`; zero memory errors at boot. ⚠ alembic-head probe: sync `create_engine` fails (no psycopg2 in image) — read via **`asyncpg.connect(os.environ["DATABASE_URL"])`**.
- **3c:** chat×3 OK, thread-id 64/65 OK, UAE e2e OK, sandbox bash+grep OK, present_files OK, subagent OK, **PW_STRONG PASS**, login 200 / 0 deerflow.tech / api 401.

### 2026-08-21 sync — `main`@`a5acc25d` (4 commits), merge `5633d115`
- **#4853 ABSORBED our `.dockerignore` `.deer-flow` carry**: upstream now excludes `**/.deer-flow/` + `**/.env` + `backend/sandbox/` for our exact reason. Conflict resolved keep-THEIRS; remaining carry on that file is ONLY the `docs/` exclude. Carried-patch table: `.dockerignore` row now reads "excludes docs/" only.
- **#4898** moved `_MCP_TMP_SUBDIR` → `constants.MCP_TMP_SUBDIR` and excludes `.mcp/tmp` internals from workspace-change scans — the `session_env.setdefault("TMPDIR", …)` semantics our playwright `TMPDIR=/tmp` operator-env override rides on are UNCHANGED (verified in blob + PW_STRONG PASS live).
- **3a/3b:** healthy, 200/401/200; sentinel in sync; head `0012_mcp_task_results` (no migrations); consolidation False / eviction confidence / retrieval '' / sandbox 1.11.0 / plugins [] / authz False / heartbeat False — all by instantiation.
- **3c:** PW_STRONG PASS (run FIRST — #4898 touched the pinning path), chat×3, thread-id 64/65, UAE e2e, sandbox, present_files, subagent all PASS; re-skin 3+3, 0 deerflow.tech.

### 2026-08-24 sync — `main`@`cc6a2657` (31 commits), merge `237471b8`
- **Merge:** two conflicts, both on the re-skin surface: (1) `whats-new-section.tsx` modify/delete (#4970 casing vs our deleted landing) → kept DELETED; (2) `en-US.ts` disclaimer (#4970) → kept ours (`AI can make mistakes`). **4 NEW branded strings per locale rebranded to "WRI AI"** (MCP-task retry `#4833`/`#4963`, scheduler queue text `#4918`) → tallies back to 3+3; re-skin table now 29 en + 28 zh.
- **#4852 lands the `extensions_config.json` RW mount** (Gateway API writes it for MCP/skill toggles; EBUSY in-place fallback). Our instance file's md5 UNCHANGED through build+boot — but this is a NEW rewrite vector for the LOAD-BEARING playwright `env` block: **re-verify it after ANY MCP/skill toggle via UI/API** (repo-layout note updated). `config.yaml` stays RO.
- **#4911 authz Phase 3** (sandbox:execute at acquisition): `authorization.enabled: false` is a stated no-op — **verified False by instantiation**, sandbox tools smoke normally.
- **Schema:** three migrations applied automatically at boot — head `0012_mcp_task_results` → **`0015_scheduled_task_enqueue`** (0013 mcp_task_notifications, 0014 managed_subagents). Sentinel: in sync.
- **3b (all by instantiation via `get_app_config` + `DeerMem.from_config`):** consolidation False / eviction `confidence` / authorization False / heartbeat False / retrieval_adapter '' / plugins [] / sandbox image `all-in-one-sandbox:1.11.0` (⚠ pin lives in `cfg.sandbox.image`, no `version` attr) / alembic head 0015 via asyncpg. Zero boot errors.
- **3c:** **PW_STRONG PASS run FIRST** (#4852 touched extensions handling; real spawn with the extensions env → WRI login title, `frontend:3000` reachable in-network); chat×3 kimi-k3/qwen3.7-plus/deepseek-v4-pro OK; thread-id 64 OK / 65 rejected (#4589 contract intact — NOTE: DOTS are invalid in thread ids, `1-64 [A-Za-z0-9_-]`); sandbox bash OK (`smoke-42`) + present_files OK; subagent OK; re-skin login 200 + WRI / 0 deerflow.tech / api 401; gateway log clean.
- 📌 **Smoke lesson:** a minimal 1-turn chat now needs `recursion_limit` ≳100 (GraphRecursionError at 15–20 under the current middleware stack; pipeline's 500 unaffected). Use ≥100 in future smoke params.
- **Watch:** #4918 scheduler now ENQUEUES busy scheduled runs (was skip) — if the outreach reconcile ever runs long, queued occurrences fire back-to-back; check its log once after real usage. #4659 model-visible tool receipts — behavior watched via chat/tool smokes, nothing anomalous.

### 2026-08-25 sync — `main`@`2a261d22` (7 commits), merge `f88dd333`
- **Merge:** CLEAN, zero conflicts; locale changes are new keys only (branched threads #4983, batches UI) — **zero new branded strings**, tallies stay 3+3; all carries intact (backend/Dockerfile symlink :139, .dockerignore docs/, compose redis-strip; only docker-compose-DEV touched upstream, #4956).
- **Schema:** head `0015` → **`0016_subagent_batches`** (auto-applied). Config v34 → **v36**: new `subagent_runtime` (max_running 3, queue admission — shapes subagent traffic only; stage-1c runs subagents OFF) + `subagent_batches` (**`enabled: false` default — NEW 3b invariant, verified False by instantiation**; enabling needs sqlite/postgres backend and materially raises model usage per upstream).
- **Security:** #4987 restores sanitization in custom streamdown rehype chains (frontend render path) — taken.
- **3a/3b:** clean boot, :2026 → 200, extensions_config.json md5 UNCHANGED (RW-mount watch), sentinel in sync, all invariants by instantiation (consolidation F / eviction confidence / authz F / heartbeat F / retrieval '' / plugins [] / subagent_batches F / head 0016).
- **3c:** PW_STRONG PASS (first); chat×3 kimi/qwen/deepseek OK; sandbox bash `smoke-42` + present_files OK; subagent OK; thread-id 64 OK / 65 rejected; re-skin login 200 + WRI / 0 deerflow.tech / api 401; gateway log clean. (Smoke params per 08-24 lesson: recursion_limit 100, dot-free thread ids.)

### 2026-12-18 sync — pin B `55576b218` (538 commits past `a73a94a6a`), merge `516427a2d` + carry `7f807729d`; 14 migrations 0052 → 0066
- **The owner's word:** pin B chosen 10 Dec 2026 (the newest upstream before the January LGI run); "go ahead and sync"
  11 Dec 05:14 UTC. Launcher v4 `/home/brandon/wri-deerflow-sync-v4-launcher` (MD5SUMS md5 `7cbce24a…`; built, reviewed and
  verified GO 11 Dec). PREPARED 11 Dec 02:19:36–02:27:23 UTC, owner-run: merge `516427a2d` (17 conflicts gated: 11 content,
  6 kept deleted; 5 reviewed replacements; 1 new upstream file kept deleted; the carry-B tripwire test added; 21 auto-merged
  files as reviewed) + the chained-fetch carry `7f807729d` (the Firecrawl rung asks for `max_age=0`, with an SDK-level
  test); images `:sync-55576b21` (gateway `fb8dda907492`, frontend `0924dce3e0b7`); rollback marks `:pre-sync-55576b21`
  (= the running build: gateway `40ec3dcc755a`, frontend `94c8314c2e01`) + git tag `pre-sync-55576b21` (= `145f46643`);
  unit tests in the new image 847 passed / 30 skipped (as reviewed); next 16.4.5; the way back's database step probed
  read-only (at 0052; 14 steps down from 0066). PG 18.7 replica rehearsal 11 Dec 02:56 UTC = GO_WITH_NOTES (the replica
  byte-identical to production's 0052; the way back after = before, twice) → `state/replica_ok`. Tue 15 Dec's go was typed
  one minute after its window closed (refused, nothing changed); the backup day Fri 18 Dec was used.
- **GO 2026-12-18 08:59:55 UTC, owner-run** (log `run_20261218T085955Z_go.log`): gate ok (upstream 160 commits past the
  pin, no late revert unrecorded); database deerflow_app, 49 tables at 0052, PostgreSQL 18.7, read committed, no blocking
  session; pre-flight 1,701 thread folders, 0 symlinks, 0 ids with capitals; before-state alembic `0052_batch_continuation`,
  fingerprint `3fd12bcdcfe09946…`. config.yaml: the sync stanza appended in place (`4c1eaa6a` → **`253bbd7b`**, inode
  536614 kept): `voice_input:` (OpenRouter `openai/gpt-transcribe` through the existing OPENROUTER_API_KEY; the owner's yes
  of 4 Dec) and `projects.summaries_enabled: false`. **Restart** 09:00:29 → up after 43 s. **Route (a):** the folder-upgrade
  marker `backend/.deer-flow/.user-thread-directories-v1` was written before the first boot, so upstream #8829's one-time
  thread-folder move ran on nothing. Boot 0052 → 0066 in 14 steps, startup complete, no error line.
- **Verified:** 4 containers up (gateway + redis healthy) on the new images, nginx `nginx:1.31.2-alpine`; `/`, `/login`,
  `/setup` 200 with WRI branding, `/api/models` 401, the share page 200 with 'WRI AI', the anonymous shares API 404, the
  public edge 401; OWNERSHIP_OK. 3b: schema in sync; the 0066 probe ok (our loop text twice, `warn_and_stop`, no
  SandboxMiddleware model hooks, summaries / hitl / computer use off, voice input set, redis_mode standalone, Firecrawl
  max_age=0, versions; registration unchanged); db after-check 60 tables (the 11 new ones empty), the trigger on, no strict
  fencing, no run waiting for input.
- **Battery 4 of 5 → HELD (soft) 09:45:42 UTC, as predicted:** PW_STRONG PASS, MCP_POOL_OK, LANG_OK, FIRECRAWL_OK;
  `smoke_embedded_inside` failed twice on ONE check only — `chat:kimi-k3` "Model kimi-k3 not found in config" (0.0 s, no
  network): the smoke file (md5 `eaf86e97`, line 24) still names the model retired on 8 Dec (now `kimi-k3.1-pro`, which the
  0066 probe lists); every other smoke ok. **Next kit: rename it to kimi-k3.1-pro and re-pin the file.** The Firecrawl WARN
  ('no tier=jina outcome=ok line') is the 11 Nov false alarm by construction again (the smoke prints only the Firecrawl rung
  lines) — fix the smoke or the grep in the next kit.
- **3d, the chokepoint trio** (qwen3.7-plus, `--no-fallback`, concurrently; `stage1_outputs_smoke_20261218_chokepoint/`):
  Panama [OK] **1,490 s** (WARN: over the 1,044 s 'ran slow' limit), Suez [OK] 476.5 s, Hormuz [OK] 538.5 s, 8/8 blocks each.
  Panama's output is valid (0 validation issues, 8 sub-indexes, regime Auction-rationed), with no transient LLM error and no
  stream interruption logged: one slow run. **Watch the first January stage-1 times** (earlier trios: 14 Oct 696 / 721 /
  726 s, 11 Nov 900 / 902 / 470 s). 3d(a), Singapore / Norway / Morocco through the Stage-1 orchestrator: exit 0, 3 results,
  0 retries, ~12.5 min. After the research: 0 sandboxes, 0 owner keys; 0 quarantine / ownership / stop-timeout /
  HARNESS GUARD / enrollment / producer / Readability / stream-interrupted lines; 'hitl_approval is not enabled' 1 (expected).
- **Claude's look** 09:46–09:47 UTC (read-only: containers healthy, pages 200 with WRI branding, checkout `7f807729d`,
  config `253bbd7b`, the launcher's seal OK) → KEEP, recorded in `state/reconciled` (= `soft_hold.md5`). **ACCEPT
  11:02:15–11:02:31 UTC, owner-run** (log `run_20261218T110215Z_accept.log`; restarts nothing): nothing moved since the
  hold; db 0066; the site as right after the restart. **Step 9:** local-fixes fast-forwarded to `7f807729d` (the live
  checkout is on local-fixes); the local main marker → `55576b218`; extensions_config.json still `efba0945`. DONE 11:02:31.
- **The owner's look** 11:42–11:46 UTC: logged in; 'use Python to work out 17 × 23' → 391 (19 s; one `python -c` call in a
  new sandbox; `Sandbox ownership store: redis` once); a follow-up in Chinese in the same chat, **dictated with the
  microphone** (`POST /api/voice-input/transcribe` 200 at 11:45:28, OpenRouter 200) → checked by repeated addition and
  answered in Chinese (7 s); model glm-5.4 (Token Plan), Ultra mode; the per-turn token usage shows (input ≈36.7K). The
  gateway log 11:02–11:48 UTC: error / traceback / 500 0, failed runs 0, producer 0, enrollment 0, Readability 0,
  HARNESS GUARD 0, stream interruptions 0, transient LLM errors 0. One new WARNING at login, 'AUTH_JWT_SECRET is not set —
  using an auto-generated secret persisted to .jwt_secret': upstream's new log line about the existing setup (the persisted
  secret file is from 19 May 2026, unchanged, so sessions survive restarts); moving it into `.env` would be an owner-run
  `.env` change and is not needed. **ACCEPTED — the sync stands.**
- **Carried (the checklist; see 'Local patches'):** (a) the loop-warning carry, **variant B** (blob `42890c07`, tripwire
  test); (b) the SandboxMiddleware model-hook removal (a new conflict, blob `54f7301f`; 13 steps per round); (c) the chained
  `web_fetch` + `max_age=0` (`7f807729d`); (d) deployment files: Dockerfile and compose identical, deploy.sh = the tip plus
  our 3 hunks; (e) the WRI re-skin: 'WRI AI' **47 en / 46 zh**, keepers 'DeerFlow' 3 / 3, the share page in WRI branding.
  Instance config: voice input on (the microphone shows only with the `voice_input:` block; if it ever fails, the
  model `openai/whisper-large-v3-turbo`); project summaries off; harness_guard off; **self-registration unchanged (on)** — no
  change was chosen; the public app stays behind Caddy basic auth.
- **Thread ids stay lowercase.** Route (a) skipped upstream #8829's one-time thread-folder upgrade (the marker), so a thread
  id with capitals made later would need it: never create one by hand or by script (stage-1's `_san()` does not lowercase).
- **Rollback target** (Claude's word only): the database back to 0052 (`kit/rollback_downgrade_0066_to_0052.py`) + the
  `:pre-sync-55576b21` images + tag `pre-sync-55576b21`, through the v4 launcher's `rollback`; all kept until the next sync.
- **Upstream after the pin** (checked 18 Dec 06:41 UTC): main `d204b6612`, 160 commits past the pin, 0 reverts, 0
  advisories. It waits until after the January LGI release (new migrations 0067 + 0068, config_version 70; wanted:
  `77d15401d` model fallback chains).
- **Next, owner-run:** kimi-k3.1-pro → the Token Plan, + deepseek-v4.1-flash + qwen3.8-flash (config.yaml `253bbd7b` →
  `f7159406`, 10 models; the default stays deepseek-v4-pro).

### 2026-11-11 sync — 600 commits, merge `eee787dc8` (`main`@`a73a94a6a`; 12 migrations 0041 → 0052) + carry `67fd7694b`
- **GO 2026-11-11 07:34:49 UTC, owner-run** (`start_sync.sh go`; the owner's "Go ahead and sync, Wed 11 Nov" of 8 Nov), with the
  sync launcher v3 `/home/brandon/wri-deerflow-sync-launcher` (MD5SUMS md5 `e6756362…`; verifier 337/0 GO). PREPARED 10 Nov
  07:45:08–07:53:37 UTC (the owner's 2nd prepare; the 1st, 07:30, stopped on a false-positive 'late revert' `c738c5ef8`,
  reviewed and acknowledged in `state/ack_reverts.txt`): merge `eee787dc8` + the sandbox carry `67fd7694b` (drop
  SandboxMiddleware's no-op model hooks — the WRI carry of upstream `16d36ccd2`); images `:sync-a73a94a6` (gateway
  `40ec3dcc755a`, frontend `94c8314c2e01`); rollback marks `:pre-sync-a73a94a6` (= the running build: gateway `d83f584e547a`,
  frontend `0b4dc4a01068`) + git tag `pre-sync-a73a94a6`; unit tests 788 passed / 24 skipped; FE_NEXT 16.4.1; the way back's
  database probe ok (read-only, at 0041, 12 steps). Logs and state: `~/deer-flow-sync-backups/sync-a73a94a6a/`.
- **The database is PostgreSQL 18.6** (managed cluster, server_version_num 180006 — found at prepare; earlier rehearsals ran on
  PG 16.2). Exact-replica PG18 rehearsal `wf_f5c6fc22-09a` = **GO_WITH_NOTES**: a postgres:18.6 replica of production's 0041
  schema, full fingerprint byte-identical to production's (sha256 `caa129cc…`); the new image's boot 0041 → 0052 in 12 steps
  (0.63 s); the way back (`kit/rollback_downgrade_to_0041.py`, as run_sync.sh invokes it): WILL_DROP all 0, DOWNGRADED_TO 0041,
  after = before twice; the old build boots (0 upgrades); re-upgrade the same. **Drift on production, pre-existing, left
  alone:** `uq_channel_connection_active_identity` (0001 baseline's partial unique index on channel_connections, WHERE status
  <> 'revoked') has been MISSING since June (IM channels only — create it before IM channels are ever enabled, owner-approved
  maintenance later); PK names from migrations 0027/0034 (`pk_notification_deliveries`, `pk_run_event_thread_seq`) differ from
  create_all's `*_pkey`; 254 PG18 NOT NULL rows ('n') in pg_constraint; column order differs in 8 tables (incremental ALTERs).
  None is touched by 0042–0052. **Next sync:** re-base the PRECONDITIONS fingerprintA on PG18 (the `caa129cc` parts) and add
  the two PK names and the missing index to the migration-diff watch.
- **The go (log `run_20261111T073449Z_go.log`):** gate ok (day/hours, no send, no other launcher in the last hour, no job, no
  research run; upstream 58 commits past the pin, no late revert unrecorded); database deerflow_app, 37 tables at 0041, PG 18.6,
  read committed, no blocking session; the enrollment-shaped connection works (statement_timeout 5 s, no URL
  parameters). Before-state saved: alembic `0041_im_notice_preferences`, schema fingerprint `caa129ccef943483…` (the full
  fingerprint byte-identical to the owner's read-only production read of 10 Nov 08:05 UTC). config.yaml: the `harness_guard`
  stanza appended in place (md5 `b6c7df73`, inode 536614 kept; inert for the old build). **Restart** 07:35:17 (make down, up
  to 90 s) → deploy.sh start 07:36:50 → up after 127 s (≈2 min down); boot 0041 → 0052 in 12 steps, startup complete, no
  UndefinedColumn/UndefinedTable/error line.
- **Verified:** 4 containers up (gateway + redis healthy) on the new images, nginx `nginx:1.31.2-alpine`, init on; env counts as
  expected; `/`, `/login`, `/setup` 200 with WRI branding, `/api/models` 401; OWNERSHIP_OK. 3b: schema in sync; the 0052 probe
  ok (harness_guard off, no SandboxMiddleware model hooks, our loop-warning text, versions); db after-check 49 tables, the
  trigger on, its function owned by deerflow_app, no strict fencing; next 16.4.1. Battery 5/5: PW_STRONG PASS, MCP_POOL_OK,
  ALL_OK, LANG_OK, FIRECRAWL_OK. config.yaml `b6c7df73` / extensions_config.json `efba0945` after.
- **The one WARN is a false alarm by construction:** "the firecrawl smoke log shows no 'tier=jina outcome=ok' line" —
  `smoke_firecrawl_inside.py`'s ladder() prints only the Firecrawl rung lines (`fc_lines`), so run_sync.sh:1244 can never find
  a Jina line in that log. The ladder itself passed (good page 4,096 chars; denied page exhausted naming jina/firecrawl/tavily;
  5 ladder log lines, consistent with Jina serving the good page); `agent:web_fetch` FETCH_OK=2847. For the next sync: print
  the Jina rung line in the smoke (or grep the full ladder lines).
- **3d, the LGI chokepoint trio** (qwen3.7-plus, `--no-fallback`, concurrently; `stage1_outputs_smoke_20261111_chokepoint/`,
  07:43–07:58 UTC): Panama [OK] 900.3 s, Suez [OK] 901.9 s, Hormuz [OK] 470.4 s (14 Oct after the fix: 696 / 721 / 726 s), each
  8/8 blocks; below the 150 % 'ran slow' note. Two ended at ≈900 s: watch the first November stage-1 runs' times and depth
  (the sync adds per-subagent `thinking_enabled` / `reasoning_effort` overrides — docstring: None = default False — and leaves
  the subagent timeouts as they were: fallback 900 s, global default 1800 s). After the trio: 0 sandboxes, 0 owner keys;
  0 quarantine / ownership / stop-timeout / HARNESS GUARD / enrollment / producer / Readability lines; 'Summary chunk limit' 0,
  'Summary carry' 0, 'Transient LLM error on attempt' 0.
- **Step 9:** local-fixes fast-forwarded to `67fd7694b` (the live checkout; never reset, never forced); the local main marker →
  `a73a94a6a`; pushed with this record after the owner's look.
- **The owner's look:** 09:16–09:20 UTC, owner-run, three turns: 'use Python to work out 17 × 23' → 391 (16 s; one
  `python -c` call in a new sandbox, `Sandbox ownership store: redis` logged once); the follow-up 'now add 9' in the same chat
  → 400 (5 s); '用一句话介绍物流指数' → one sentence in Chinese (5 s; the reply follows the message's language, as before); the
  per-turn token usage shows (input ≈40.5K, output ≈100). **ACCEPTED — the sync stands.**
- **`check` (after DONE):** 1st, owner-run 09:11 UTC, before the look: error/traceback/500 0, run-event producer 0,
  skill enrollment 0, Readability 0, checkpoint retention 0, HARNESS GUARD 0 — over the gateway's whole log since its start
  07:36:56 UTC (restarts 0, healthy); 'Sandbox ownership store: redis' not yet (no use since DONE: the 848 log lines from
  07:58:31 to 09:12 UTC are all `GET /health/ready`). 2nd, after the look: the lead's read-only re-count at 09:21 UTC (the same patterns as `check`, on `docker logs`,
  without the launcher): error/traceback/500 0, producer 0, enrollment 0, Readability 0, retention 0, HARNESS GUARD 0;
  'Sandbox ownership store: redis' seen (1); 3 run requests since DONE (the owner's three turns); the sandbox container up
  (healthy).. **For the next sync:** the
  check's heading 'the new gateway's log since its start, HH:MM UTC' prints the time of the check, not the start — print
  the container's StartedAt and 'checked at HH:MM' instead.
- **Rollback (on Claude's word only):** `start_sync.sh rollback "OWNER-APPROVED deerflow rollback a73a94a6a"` — the database
  step `kit/rollback_downgrade_to_0041.py` (rehearsed on the PG18 replica), then the `:pre-sync-a73a94a6` images and tag.
- **Follow-ups:** the smoke's Jina line and the check's heading (above); watch the first November stage-1 runs' durations
  (two trio runs ended at ≈900 s); create `uq_channel_connection_active_identity` before IM channels are ever enabled
  (owner-approved maintenance); re-base the PRECONDITIONS fingerprintA on PG18; keep the `:pre-sync-a73a94a6` images and tag
  until the next sync. **Cleanup (owner's OK, 11 Nov ~09:40 UTC):** the older rollback images `:pre-sync-20261008`,
  `:pre-sync-20261014` and `:post-sync-20261014` (gateway + frontend) removed, ≈14 GB freed; the git tags stay.

### 2026-10-14 sync — 202 commits, merge `b448058b` (`main`@`4e9f6c68`; 8 migrations 0033 → 0041)
- **MERGED 2026-10-14 ~06:13 UTC on the owner's "go ahead and sync"** (after "any problem if we go ahead and sync now"; parents
  `16f940ed` + `4e9f6c68` — the tip PINNED by the review; upstream had moved to `000b5d8c`: its 3 newer commits (IM channel
  leases + migration 0042, E2B/BoxLite timeout marker, tencent-wsa) wait for the next sync after 7 Nov). Reviewed first by a
  6-agent read-only workflow (`wf_5b0ffd3c-0e3`: security GREEN; migrations, runtime, usage, re-skin AMBER; no RED). Prepared
  files + the full plan: `~/deer-flow-sync-backups/sync-4e9f6c68/` (SYNC_PLAN.md, OUTCOME.md, SHA256SUMS; a `.env` copy (LIVE
  credentials — see the private notes), config.yaml, extensions_config.json;
  resolved files, db_check, the
  0033 downgrade helper, rendered DDL, review JSON; before/after db checks, build/start logs, smoke battery log).
- **Conflicts:** 2 textual, the re-skin: `(auth)/login/page.tsx` → upstream's `useEffect, useContext, useState` import, the
  next-themes import dropped (blob `4c504e49`); `workspace/settings/settings-dialog.tsx` → upstream's typed items list, the
  admin-only Users entry and the activeId fallback, minus the About item (blob `75369b10`; 9 `dynamic(`). Auto-merged blobs as
  predicted (layouts, agents/api.ts, locales — keepers 3/3, tally 45 en / 44 zh). Carried patches unchanged (Dockerfile,
  .dockerignore comment, schema_sync, wri_chained_fetch). The merge commit carries the attribution lines (amended before any push).
- **Build** ~06:13–06:17 UTC while the old stack served (`✓ Compiled successfully in 68s`; 163 static pages). deploy.sh
  generated `backend/.deer-flow/.credentials_key` (600 brandon; NEW secret file — never printed, never in the gist or .env;
  if ever set by hand only a Fernet key: a malformed DEER_FLOW_CREDENTIALS_KEY stops the gateway at boot). Rollback marks: git
  tag + image tags `pre-sync-20261014` (= `16f940ed`; gateway `c3f50058`, frontend `b97388a7`), kept with `:pre-sync-20261008`
  until after 7 Nov. **Restart** 06:19:04–06:21:15 UTC (make down 92 s), ≈2 min down.
- **Pre-flight (as deerflow_app, inside the old gateway):** alembic 0033, 33 tables, 0 not owned, none of the new tables/columns,
  run_events 11,714 rows / 77 threads, all sessions idle, no locks.
- **Verified:** 4× Up (gateway + redis healthy); boot `revision=0033_batch_result_artifact -> upgrade head
  (0041_im_notice_preferences)` + eight `Running upgrade` lines in ~1 s AS deerflow_app (doadmin not needed); startup complete;
  env STREAM_BRIDGE 0, CREDENTIALS_KEY + AUTH_TRUSTED_PROXIES 2; `-H 'Host: localhost:2026'` → 200; app.worldresearch.org `/`,
  `/login`, `/setup` → 200 (WRI, 0 deerflow.tech), `/api/models` → 401; config.yaml `83cdcc63` / extensions_config.json
  `efba0945` UNCHANGED (inode 536614) → no config-copy refresh (the gist's notes file was refreshed 14:07 UTC); `OWNERSHIP_OK`. 3b: sentinel "schema in sync"; probe ok:true, fails []
  (pin → 0041, old copy `probe_3b_inside.py.pre-0041`; ownership redis; pii_redaction False; consolidation False; language
  overlay 1; 6 models; bash timeout 600; authorization False). db_check after: 37 tables, all owned by deerflow_app, the 4 tables
  + 4 columns present, watermark rows 77 = threads 77. Battery PW_STRONG PASS → MCP_POOL_OK (23 tools) → ALL_OK → LANG_OK →
  FIRECRAWL_OK. Web UI: the owner's code turn ('use Python to work out 17 × 23' → 391, 16 s) with `Sandbox ownership store:
  redis`; its sandbox start logged the known 'Port 8080/8081 rejected by Docker (already allocated), retrying with next port'
  (ports held by the smoke's sandboxes) → started on 8082.
- **LGI embedded smoke** — the 3-country recipe could NOT run (Stage 0 `recent_readings` absent for all 42 until the LGI lead
  re-runs Stage 0 — run_log item 5; never a sync step), so the chokepoint substitute: Panama Canal, Suez Canal, Strait of Hormuz,
  concurrently, qwen3.7-plus, `--no-fallback`, `stage1_outputs_smoke_20261014_chokepoint/` (06:28–07:00 UTC): Panama [OK] 1937 s,
  Hormuz [OK] 640 s; Suez `GraphRecursionError` (limit 500) after 1350 s; the retry model's re-run (qwen3.8-max,
  `fallback/`) also failed (3480 s; fetch thrash — Maersk 404s, Jina 503/timeouts, `pip install pypdf` — and it was never warned).
  **ROOT CAUSE (proven, ~08:30 UTC): upstream `80a71b09` (#6804), in the pinned range** — the warn-level loop messages changed from
  "Stop calling tools and produce your final answer now" to "Stop calling <tool> and wrap up … first write what you have collected
  so far to that file". Replaying the per-tool frequency check over the thread checkpoints (warn 30 / hard 50 in the last 50 calls;
  the warning is a transient HumanMessage, never in the checkpoint): 1 Oct Suez warned at 36 calls → 0 further calls → answer;
  14 Oct Suez warned at the SAME point → `write_file`, then 50 more `web_search` + 24 other calls → limit 500; Panama and Hormuz
  also wrote a file after the warning before answering (Panama 1937 s vs 889 s on 1 Oct). deepseek-v4-pro Suez: OK 710 s, 8/8,
  never warned (23 calls). Proof: the same qwen3.7-plus Suez run with the OLD text patched in-process (test only) → OK 453.5 s,
  warned after 40 calls → 0 further calls → answer. **FIX**: `git revert 80a71b09` → `05883116`, prepared on the side branch
  fix-loop-warning-20261014 at 08:26 (old-text proof 08:32); owner OK ~08:50 ("go ahead with both"); fast-forwarded into
  local-fixes 08:55 (carried patch — see "Runtime behaviour" above); built 08:55–08:56 while serving; restart
  08:57:12–08:59:18 UTC (~2 min down); 3a/3b
  (nginx `/` `/login` `/setup` 200 WRI + 0 deerflow.tech, `/api/models` 401; app.worldresearch.org 401 = Caddy basic_auth, as
  always), probe ok:true (0041, redis, 6 models; full output re-run 14:05 UTC with the new `loop_warning_text_ok` key →
  `sync-4e9f6c68/probe_after_fix.json`), schema in sync, OWNERSHIP_OK, PW_STRONG/MCP_POOL_OK/ALL_OK/LANG_OK/FIRECRAWL_OK;
  the running gateway prints the old warning text. **After-fix smoke** (same recipe as 06:28 — three concurrent,
  qwen3.7-plus, `--no-fallback`, `afterfix/`, 09:06–09:18 UTC): Panama [OK] 696 s (06:28: 1937 s), Suez [OK] 721 s (06:28:
  FAILED), Hormuz [OK] 726 s (06:28: 640 s), each 8/8 blocks, 0 validation issues; each warned (after 49 / 40 / 43 calls) → 0
  further tool calls → answer, as on 1 Oct; after it: 0 OwnershipBackendError / stop-timeout / quarantine / Traceback / ERROR
  lines in the gateway log, 0 sandboxes, 0 Redis owner keys, sandbox-quarantine absent. Later: ONE readiness-probe failure at
  10:06:42 UTC (database + checkpointer probes; psycopg OperationalError 'server closed the connection unexpectedly' — the
  managed Postgres dropped the connection), self-recovered; none since (checked 14:05 UTC; healthy, 0 restarts). Watch for
  more through the 23–27 Oct rehearsal. **Runbook step 3d** (the LGI embedded smoke) and the probe's `loop_warning_text_ok`
  were added after this sync. **Freeze:** no DeerFlow change from 23 Oct until after 7 Nov (pointer at the top of 'Upstream
  sync workflow').
  The owner also moved the chokepoint research's retry model qwen3.8-max → deepseek-v4-pro (lgi `28552b9`).
  After the 06:28 runs: 0 OwnershipBackendError / stop-timeout lines, 0 quarantine/deferral lines,
  sandbox-quarantine absent, 0 sandboxes, 0 owner keys.
- **New behaviour to know:** the login lockout lives in `login_throttle` (shared by everyone behind Caddy — 5 wrong passwords lock
  the UI login for 300 s — and it now survives restarts; to clear: wait 300 s or `DELETE FROM login_throttle` as deerflow_app
  inside the gateway); Settings → Users (admin) can disable accounts — a code rollback re-enables them; `?settings=about` now
  lands on Models (About stays hidden); after any UI MCP toggle extensions_config.json gains `mcpLifecycle` (md5 changes); never
  delete `sandbox-quarantine/` by hand while containers run; keep `firecrawl_base_url` null; never run `make dev-multi*` here.
- **Rollback of the 09:00 fix only (code-only):** `make down`; tag `deer-flow-gateway:post-sync-20261014` (+ frontend) back to
  `:latest`; `./scripts/deploy.sh start`; then a revert-of-the-revert commit on local-fixes (never reset).
- **Rollback past this sync:** first `alembic downgrade 0033_batch_result_artifact` (helper
  `~/deer-flow-sync-backups/sync-4e9f6c68/rollback_downgrade_to_0033.py`, UNTESTED; fallback = one-row alembic_version edit, the
  owner's call), then `git switch --detach pre-sync-20261014` + the image tags; past both syncs then 0028 (20261008-sync helper).
  Never restore DATABASE_URL from a .env backup made before 13 Oct (dead doadmin).

### 2026-10-08 sync — 212 commits, merge `523e5acd` (`main`@`89c9f087`; 5 migrations 0028 → 0033)
- **MERGED 2026-10-08 08:51 UTC on the owner's "go ahead and sync now"** (parents `d754dad9` + `89c9f087` — the tip PINNED by
  the review). Reviewed first by a 7-agent read-only workflow (`wf_6e9f04c9-fab`: infra / db / config / runtime / frontend
  AMBER, security GREEN, plan). Prepared files + the full plan: `~/deer-flow-sync-backups/20261008-sync/` (SYNC_PLAN.md;
  sha256 c938e02d a823fc40 937c0a1a 30803a1a b6e50785 607fd813).
- **Conflicts:** 2 textual, the locales: hunk A (#6378 scheduled-task form) → THEIRS; hunk B (#6081 QQ channel) → OURS
  buzz/telegram + THEIRS qq; plus 5 NEW 'DeerFlow' strings per locale from #6378 → "WRI AI" → keepers 3/3, **tally 45 en /
  44 zh**. 1 SEMANTIC (invisible to merge-tree): duplicate `stop_grace_period` in docker-compose.yaml → ours removed (see
  Absorbed upstream). `frontend/tests/unit/app/scheduled-tasks-page.dom.test.tsx` patched for the WRI wording.
- **Build** 08:52–08:57 UTC while the old stack served (`✓ Compiled successfully in 60s`). Rollback marks: git tag and image
  tags `pre-sync-20261008` (= d754dad9). **Restart** 08:57:38–08:58:39 UTC (make down 32 s), ≈1 min down. ⚠ The pre-flight
  `docker top deer-flow-gateway -eo args` FAILS ("Couldn't find PID field") — use `-eo pid,args`; the host driver check (0)
  and the sandbox count (0) covered it this time.
- **Verified:** 4× Up (gateway + redis healthy); boot `revision=0028_parked_attempts -> upgrade head (0033_batch_result_artifact)`
  + five `Running upgrade` lines in ~1 s; startup complete; 0 errors; STREAM_BRIDGE_REDIS env 0; `-H 'Host: localhost:2026'`
  → 200 (nginx #6158 now 301s a bare `127.0.0.1` Host — use that header in 3a); Host app.worldresearch.org `/`, `/login`,
  `/setup` → 200 (WRI, 0 deerflow.tech), `/api/models` → 401; public → Caddy basic-auth 401 (expected); config.yaml
  `83cdcc63` / extensions_config.json `efba0945` UNCHANGED (inode 536614) → no gist refresh; `OWNERSHIP_OK`. 3b sentinel
  "schema in sync"; probe ok:true, fails [] (pin → 0033, old copy `probe_3b_inside.py.pre-0033`; ownership redis;
  pii_redaction False; language overlay 1); jwt 2.15.0 / urllib3 2.8.0. Battery PW_STRONG PASS → MCP_POOL_OK (NEW, 23 tools)
  → ALL_OK → LANG_OK → FIRECRAWL_OK. LGI embedded smoke (Singapore, Norway, Morocco; concurrency 3; qwen3.7-plus;
  `stage1_outputs_smoke_20261008/`, 09:05–09:57 UTC): **Failures 0, Exceptions 0** — Singapore 558 s, Morocco 979 s; Norway attempt 1
  on qwen3.7-plus hit `GraphRecursionError` (limit 500) after 2185 s — the KNOWN qwen loop (6 countries on 5 Oct, 13 in the
  September forecast run, 8 in August, all pre-sync) — the ladder retried on deepseek-v4-pro → OK; turn1 + turn2 OK ×3, 0
  OwnershipBackendError / stop-timeout lines, 0 sandboxes and 0 owner keys after. One sandbox start logged 'Port 8080 rejected
  by Docker (already allocated), retrying with next port' — recovered; such lines appear in every past production run.
  Web UI: the owner's chat at 12:13 UTC (thread 356e0ff6…) — thread created, 2 runs, `runs/stream` 200, memory update queued,
  every request 200, 0 errors → the web run/persist path is verified. **Code turn 12:16 UTC** (owner: 'use Python to work out
  17 × 23'): gateway log `Sandbox ownership store: redis (ttl=180.0s, renewal=30.0s)` + the renewal thread, sandbox
  `f282afe9b073dc8f` started (port 8080), created for the thread, released to the warm pool; 1 owner key for 1 live sandbox;
  0 errors since the restart → **the sync is FULLY verified, 3c included.**
- **Security (no urgency — none reachable here):** pyjwt 2.13→2.15 (14 advisories), urllib3 2.7→2.8 (3), next 16.3.3→16.3.6
  (CRITICAL next/og RCE; sharp librsvg), source-map-js 1.2.2.
- **⚠ Rollback is no longer code-only:** the DB is at 0033 and the pre-sync build refuses a newer revision → first
  `alembic downgrade 0028_parked_attempts` (`20261008-sync/rollback_downgrade_to_0028.py`, UNTESTED), then `git switch --detach` to the tag (never reset/force-push local-fixes),
  re-tag the `:pre-sync-20261008` images and `deploy.sh start`. Never run `make config-upgrade`, `make start` or `make dev` here.

### 2026-10-02 sync — 82 commits, merge `fd295344` (`main`@`63e399f2`; 2.2.0-dev, config_version latest still 50) — DEPLOYED + verified 2 Oct (see its 3a bullet)
- **MERGED 2026-10-02 06:18 UTC on the owner's "go ahead and sync" (parents `0895a30f` + `63e399f2`), `git merge --no-edit` CLEAN; POST-MERGE VERIFIED on the working tree: keepers DeerFlow 3/3, tally WRI AI 41 en / 40 zh, Dockerfile / compose / deploy.sh / .dockerignore / schema_sync.py byte-identical to pre-merge, compose redis refs 0, auth pages 0 `deerflow.tech`, migrations 0027 + 0028 present, `#6013` helper present, tree clean. Deploy (`make down && make up`) is owner-run and PENDING; 3a/3b/3c below are filled after it. ⚠ Until then local-fixes is MERGED BUT UNDEPLOYED and UNPUSHED (push only after the deploy verification, runbook step 4). The fork-owned chained `web_fetch` module (fetch-plan item 3) is merged separately before the same rebuild — see its own entry.**
- **Forecast (read-only, before any merge): merge-tree exit 0 (tree `87746da8`), ZERO conflicts. TWO MIGRATIONS (first since 0026):
  `0027_notification_deliveries` (new table, `has_table`-guarded) → `0028_parked_attempts` (adds `parked_attempts INTEGER NOT NULL`,
  guarded by column inspection; temporary `server_default='0'` then `DROP DEFAULT`), chained LINEARLY after `0026_mcp_task_lease_tokens`
  — no re-parent, so the 17 Sep trap does not apply; expect the boot log `0026_mcp_task_lease_tokens -> 0028_parked_attempts`.
  Runtime-inert for us: `scheduler.enabled: false` and no `channel_connections` block → `_scheduled_task_notification_repos` returns
  `(None, None)`, no delivery worker. ⚠ BEFORE 3b: `~/deer-flow-sync-backups/probe_3b_inside.py` line 112 pins the head at 0026 —
  replace with the patched copy (`<scratchpad>/presync/probe_3b_inside.py`, one-line diff → `0028_parked_attempts`).**
- **Carried surfaces (blob-verified in the merge-tree result):** locales absorb +19 lines each (18 neutral `inputBox.mention*` keys from
  `#6063`, `runDuration.completedIn` reworded by `#6057`, `mentionRemoveSkill` added by `#6063` and removed again by `#6154`) with ZERO
  branding strings → keepers 3+3, tally 41 en / 40 zh, 0 `deerflow.tech`; EVERY other carried file byte-identical (backend/Dockerfile incl.
  all Playwright markers — upstream has none; compose keeps redis-strip, services nginx/frontend/gateway(+provisioner gated off);
  `scripts/deploy.sh` same blob `7e487b43`; auth pages / nav / landing / assets / schema_sync.py untouched). `extensions_config.json`
  md5 `efba0945`; `config.yaml` md5 `63227485` (post 2 Oct web_fetch 120 s edit) LOADS under upstream's config package by instantiation.
- **Behaviour changes judged for this instance (pipeline-relevant = invariant 7):** `#6058` bash_tool now prepends
  `export DEERFLOW_USER_ID=<id>; ` to EVERY sandbox command (AIO path: user_prefix + channel_prefix + `cd /mnt/user-data/workspace; ` + cmd;
  embedded LGI/PMI runs get the default user id) — identifier only, timeout 600/truncation untouched; `#6020` read-before-write gate
  tightened (in-band read_file contract results no longer stamp a read mark → a write after a failed/empty-range read is BLOCKED until a
  real read; block message now carries the line count + a start_line/end_line hint; range-error string reworded) — expect a few more gate
  blocks in long report-writing runs; `#6046` glob/grep patterns with `/` are now root-anchored and `**` spans zero-or-more dirs
  (`dir/*.ext` may return fewer, `**` more); `#6109`/`#6150`/`#6112` tool-output externalisation: deterministic
  `<tool>-<tool_call_id>.<ext>` names, exclusive temp file + `os.replace`, byte-exact sandbox check (host path unchanged for our
  LocalContainerBackend); `#5566` summarization anchors the profile model to the RUN model — with `model_name: null`, trigger tokens 32000,
  keep 10 messages it is byte-for-byte the previous choice (thinking stays off for summaries: all six roster models are `optional`);
  `#4541`/`#6105` authz Phase 3 + middleware-declared tools rewire lead/embedded assembly and the async tool-result path, but
  `authorization.enabled: false` → `resolve_skill_authorization` None, `narrow_declared_tools` strict no-op, `verify_declared_tool_view`
  skipped; `#6082` prompt gains `bash_available` (True for us: `bash` bound) → rendered prompt unchanged, overlay hook (prompt.py:1164)
  intact, template has 0 `<language>` → probe count stays 1; `#6088` null `max_total_subagents` → config default 6 (unchanged);
  `#6132` todo completion reminder survives a retried model call; `#6117` `exec < /dev/null` prefix only on the bash.exec transport
  (env-carrying calls; our bash tool stays on the persistent /v1/shell PTY); `#6083` subagent return_direct extraction (empty set for
  builtin subagents); `#6013` Firecrawl per-call client pool closed in `finally` (inert until the chained-fetch module lands);
  `#6126` MCP cache-reset marker `.extensions_config.json.mcp-cache-reset.json` written beside the config only on an admin reset
  (container FS, not persisted); `#5956` thread deletion now closes that thread's Playwright MCP session (net positive).
- **New config validators (contract change, invariant 8) — ALL PASS by instantiation on the live values:** `#6026` sandbox
  port(1..65535)/idle_timeout(ge 0)/boolean rejection on 10 numeric sandbox fields (ours: replicas 4, timeout 600, output caps
  20000/50000/20000, port/idle unset), summarization.trim_tokens_to_summarize ge 1 (32000), run_events.max_trace_content ge 1 (10240),
  model stream_chunk_timeout gt 0 + context_window boolean rejection (both unset on all 6 models), MCP tool_call_timeout /
  session_init_timeout gt 0 (playwright entry sets neither), OAuth refresh_skew ge 0 (no oauth), CircuitBreaker failure_threshold ge 1 /
  recovery_timeout_sec gt 0 (defaults 5/60); `#5850` stream_bridge recovered_stream_cleanup_delay le 86400 (no block);
  `#6017` loop_detection boolean rejection (ours 3/5/20/100/30/50 ints). `config.example.yaml` diff = comments only (no new/renamed keys).
- **Deps:** backend/pyproject.toml, uv.lock, frontend/package.json, pnpm-lock.yaml ALL unchanged → no CVE entries; CHANGELOG `#6121`
  (+2118 lines) carries no CVE/GHSA ids. `pii_redaction` untouched in range and still OFF (`enabled False` by instantiation);
  DeerMem `consolidation_enabled False`, `injection_enabled False` unchanged.
- **3a (07:39–07:41 UTC, owner ran `make down && make up`; images rebuilt, exit 0):** 3 containers (nginx, frontend, gateway healthy), `Application startup complete`, 0 tracebacks, 0 error lines; bootstrap `branch=versioned revision=0026_mcp_task_lease_tokens -> upgrade head (0028_parked_attempts)` with both upgrades logged (`0026 -> 0027_notification_deliveries`, `0027 -> 0028_parked_attempts`); `/` and `/login` 200; extensions md5 `efba0945`; config.yaml md5 `cace376e` (the owner's in-place switch of `web_fetch` to `deerflow.community.wri_chained_fetch.tools:web_fetch_tool` + `fallback_timeout: 60`, applied 07:3x UTC before the rebuild; gist refreshed 07:40:42 UTC, identical).
- **3b:** sentinel `schema in sync — no missing columns`; patched probe `ok: true, fails: []` — pii_redaction_enabled False, language_block_in_template False, language_overlay_rendered_count 1, language_overlay_at_end True, lead_prompt_overlay_append_set True, authorization False, plugins [], recursion 100 / max 1000, consolidation False, eviction confidence, alembic_head `0028_parked_attempts`, 6 models (deepseek-v4-pro, kimi-k3, qwen3.7-plus, qwen3.7-max, qwen3.8-max, mimo-v2.6-pro). Probe pin moved 0026 → 0028 (old copy `20261002-0538/probe_3b_inside.py.pre-0028`).
- **3c ALL GREEN (07:42–07:51 UTC):** `PW_STRONG PASS  WRI AI` FIRST; embedded battery `ALL_OK` (threadid contract, sandbox hostname closed by the daemon create event, present_files DONE, subagent SUB=1337); `LANG_OK` 4/4 (EN→EN, ZH→ZH on qwen + deepseek, EN-then-ZH switch); NEW fifth smoke `smoke_firecrawl_inside.py` → `FIRECRAWL_OK`: env key present (value never printed), firecrawl-py 4.23.0 + `#6013` helper present, provider fetch 4,124 chars with title, denied page → `Error:` string, config binds the chained module (timeout 120), ladder: good page 4,096 chars / denied page EXHAUSTED with the Firecrawl rung having RUN (`tier=firecrawl outcome=fail reason=target returned 403`), soft agent path `FETCH_OK=3276`. Gateway log sweep since boot: 0 lines (excluding the smoke's own intended 403 / no-content fallback lines). The pre-sync draft's 'delete the PW smoke thread' step is moot: `smoke_pw3_inside.py` spawns the MCP server directly over JSON-RPC and creates no gateway thread. **Real fallback case proven 08:1x UTC (owner's question):** the Drewry World Container Index page (a pilot Jina ReadTimeout host) → `tier=jina outcome=fail reason=ReadTimeout` at 120 s → `tier=firecrawl outcome=ok (59,092 chars)` → tool result 4,096 chars with the page title: the ladder delivers where Jina alone failed. Limits seen the same run: the SingStat Table Builder HTML page returns a 3,245-char JS SHELL ('Loading…' + banners) from Jina AND from Firecrawl direct — above the 500-char floor, so no reader renders that table; the tabledata API endpoints (which the ladder fetches fine) are the right citation targets, a signal-map matter, not a fetch one. UKMTO and MOM stats answered Jina directly this time (16 s / 15 s).

### 2026-09-29 sync — 176 commits, merge `5cc9b125` (`main`@`8a3a309d`; range includes the **v2.1.0** tag, main now 2.2.0-dev)
- **Merge CLEAN (merge-tree exit 0, zero conflicts), NO migrations (head stays `0026_mcp_task_lease_tokens`,
  bootstrap `0026 -> 0026` no-op), ALL carried surfaces intact:** locales +21/+19 lines with ZERO branding
  strings (keepers 3+3, tally 41 en / 40 zh unchanged); lead_agent `prompt.py` gains `#5794`'s overlay hook
  AFTER our `<language>` block (`language_block_in_template: true`); Dockerfile untouched (7 markers = 7);
  compose keeps redis-strip and gains `#5900`'s nginx launcher (strips the IPv6 listen only when the kernel
  lacks IPv6 — this host HAS IPv6, inert); `scripts/deploy.sh` gains `#5928`'s Compose-based `.env` secret
  probe (no-op: our BETTER_AUTH_SECRET / internal token live in the persisted `backend/.deer-flow/.*` files,
  not `.env`; Compose v5.1.4 supports the probe); auth pages 0 `deerflow.tech`; extensions md5 `efba0945`.
- **Behaviour changes judged for this instance:** `#4989` route permissions on threads/runs/memory/agents
  → no-op (`authorization.enabled: false` = legacy allow-all, by instantiation) and its per-user USER.md
  scoping had nothing to migrate (no global USER.md existed); `#5734` langgraph-checkpoint 4.1.1→**4.2.0**
  + postgres saver 3.1.1→**3.1.2** (installed, verified in-container; langgraph-owned tables, no new
  migration line at boot; our `checkpoint_channel_mode: full` so the delta fixes don't apply);
  `#5966` personal MCP connections are additive — the deployment-scope path our playwright MCP uses is
  unchanged (PW_STRONG green); new strict config validators (`#6009` pool/command_timeout, `#5997`/`#5944`
  sandbox timeouts, `#5920` upload limits, `#5838` request_admission) all pass on our integer values;
  `pii_redaction` STILL OFF (no block in config.yaml; the new `token_secret` requirement bites only when
  enabled — NEVER enable); `config_version` 46→50 upstream (ours 34 = warning only). Also in range:
  `#5981` Unbrowse web_fetch provider (opt-in, unused), `#5934` nginx location for project-document uploads
  (additive), `#5758` skill snapshots in answer details, 14 Security entries (owner isolation on threads
  with missing metadata rows, atomic first-admin claim, `model:use` on suggestions, thread-scoped image
  reads, external system/developer-role rejection carried from 09-22).
- **📌 OPTION — DONE the same night (2026-09-29 01:14 UTC, see the addendum at the end of this entry): retire the carried `<language>` source patch** by moving the
  block to `lead_prompt_overlay.append` in `config.yaml` (`#5794`, literal text wrapped around the
  assembled prompt). Would change the 3b probe from template-membership to overlay-rendering; owner's call.
- **3a:** 3 containers, `Application startup complete`, 0 tracebacks, bootstrap advisory lock → `0026 ->
  0026`, app :2026 → 200, `/login` → 200. **3b:** sentinel `schema in sync — no missing columns`; probe
  `ok: true` — pii_redaction False, language_block True, alembic head STRING `0026_…`, sandbox timeout
  600.0, authorization False, plugins [], recursion 100/1000, sandbox image `:1.11.0` network open; deep
  DeerMem: consolidation False, eviction confidence, relevance False; 7 models incl. qwen3.7-plus /
  qwen3.8-max / kimi-k3. **3c ALL_OK 9/9:** PW_STRONG PASS FIRST (WRI AI title via the real spawn); chat×3
  qwen/kimi/deepseek CHAT_OK (6.6/3.7/6.3 s) + deepseek-thinking DSK_THINK_OK; thread-id 65-char and dotted
  both rejected (ValueError); sandbox hostname `b4c6f7202bf4` = daemon `container create` event
  (role=sandbox, network open); present_files DONE; subagent `SUB=1337` clean. Gateway log clean.
- **⚙ Probe maintenance:** `probe_3b_inside.py` now imports DeerMem by the deep path
  (`deerflow.agents.memory.backends.deermem.deer_mem`) and reads `consolidation_enabled` directly — the
  shallow package export no longer exists; the old shallow branch reported a false DeerMem failure. **The
  three scripts (`probe_3b_inside.py`, `smoke_pw3_inside.py`, `smoke_embedded_inside.py`) now live
  PERSISTENTLY in `~/deer-flow-sync-backups/`** (they only ever existed in a session scratchpad under
  /tmp before). Backup: `~/deer-flow-sync-backups/20260928-2352/` (`ls -la` for `.env`).

- **ADDENDUM 2026-09-29 01:11–01:25 UTC — the `<language>` carry RETIRED** (owner: "before doing it, ensure you check
  it is safe … and not breaking anything"). Safety proof on the LIVE container before any change: our `prompt.py` diff vs
  upstream = exactly the 4 block lines; template-minus-block == upstream's template; the candidate `config.yaml` loads
  under the new code and differs from the live config in `lead_prompt_overlay` ONLY; rendering through the runtime's own
  `apply_prompt_template` with upstream's template + the overlay = the IDENTICAL 25,543-char prompt with the block moved
  to the very end (count 1); without the overlay the rule vanishes (→ LOAD-BEARING); `resolve_env_variables` rewrites
  only strings that START with `$` (block untouched); every renderer (lead agent + `DeerFlowClient`) goes through that
  one function. Stack idle (no sandboxes, no runs for 15 min, crons hours away).
  **Switch** (the owner ran the command — the auto-mode classifier refused my deploy call as a production deploy):
  backup `~/deer-flow-sync-backups/20260929-0111-overlay/` → `make down` → candidate config in → `git checkout
  upstream/main -- …/lead_agent/prompt.py` → `make up` (~6 min). **3a** clean (startup complete, 0 tracebacks,
  `0026 -> 0026`, :2026 + `/login` 200, extensions md5 `efba0945`). **3b** sentinel in sync; probe `ok: true` with the
  NEW invariants `language_block_in_template: false` / `language_overlay_rendered_count: 1` /
  `language_overlay_at_end: true` / `lead_prompt_overlay_append_set: true`, every prior invariant unchanged.
  **3c** PW_STRONG PASS first; battery ALL_OK 9/9 (sandbox `f4053775e667` = daemon create event; subagent
  `SUB=1337`); NEW `smoke_language_inside.py` **LANG_OK 4/4** — English→English, Chinese→Chinese on qwen AND deepseek,
  and an English-then-Chinese turn switch on ONE thread answered in Chinese (the "most recent message" semantics).
  Gateway log clean. `prompt.py` is upstream byte-for-byte (`git diff upstream/main -- prompt.py` empty): **no backend
  source file is carried any more.** Scripts persisted in `~/deer-flow-sync-backups/`: `probe_3b_inside.py`,
  `smoke_pw3_inside.py`, `smoke_embedded_inside.py`, `smoke_language_inside.py`.

- **ADDENDUM 2026-09-29 02:35–02:45 UTC — MODEL ROSTER CHANGE (owner): `qwen3.6-plus` REMOVED, MiMo
  `mimo-v2.5-pro` → `mimo-v2.6-pro` (`max_tokens` 8192 → 32768).** Pre-checks: nothing referenced qwen3.6-plus
  live (title/summarization/memory/suggestions all `model_name: null` → default; pipelines mention it only in
  historical comments; no cron/scheduled task; DB `runs.model_name` holds 21 historical rows on it + 4 on
  mimo-v2.5-pro — records only; a stale browser selection falls back to the default model in `input-box.tsx`;
  an explicit run request on a removed name → HTTP 400 "not in the configured model allowlist"). Xiaomi's API
  lists `mimo-v2.6-pro` (+ `-flash`, `-pro-ultraspeed`; v2.5-pro still served); direct probes: `thinking.type`
  toggle honoured, `reasoning_content` returned when enabled, `max_tokens` 32768/65536 accepted; Xiaomi's model
  page: 1M context, 128K max output, $0.435 / $0.87 per M tokens (cache hit $0.0036). `PatchedChatMiMo` is
  model-id agnostic. Candidate config validated on the live container (`from_file`; only `models` differs;
  factory `create_chat_model('mimo-v2.6-pro')` thinking off/on → `MIMO_OK`, reasoning_content present when on).
  Switch (owner ran it — classifier refuses my deploy calls): backup `~/deer-flow-sync-backups/20260929-0235-models/`
  → `make down` → candidate in → `make up` (images cached, ~1 min). **3a** clean (startup complete, 0 tracebacks,
  `0026 -> 0026`, :2026 + `/login` 200, extensions md5 `efba0945`). **3b** sentinel in sync; probe `ok: true`,
  models = deepseek-v4-pro, kimi-k3, qwen3.7-plus, qwen3.7-max, qwen3.8-max, mimo-v2.6-pro. **3c** PW_STRONG PASS
  first; NEW `smoke_models_inside.py` **MODELS_OK 4/4** (mimo-v2.6-pro thinking off + on → `MODEL_OK`;
  `qwen3.6-plus` and `mimo-v2.5-pro` rejected); battery **ALL_OK 9/9** (sandbox `d429f9093e75` = daemon create
  event; subagent `SUB=1337`). Gateway log clean. Gist: `config.yaml` copy refreshed (identical), models table +
  rebuild step 5 updated. Persistent scripts now five: `+ smoke_models_inside.py`.

### 2026-09-22 sync — 46 commits, merge `226ac537` (`main`@`c9043c25`)
- **Cleanest range in weeks: ZERO conflicts, NO migrations (head stays `0026_mcp_task_lease_tokens`),
  ALL carried surfaces untouched** (incl. lead_agent prompt.py; locale +87 lines carry no branding —
  keepers 3+3, tally 41 en / 40 zh unchanged). Example-config changes are docs-only (commented
  llama.cpp recipe, sandbox banner move, timeout documentation).
- **`#5651` security hardening WORKS FOR US:** gateway now rejects client-supplied system/developer-
  role messages with HTTP 400 (injection prevention; existing checkpoints not rewritten). Our
  embedded callers send user-role only — no-op, contract proven by the 3c chat replays.
- **`#5634` sandbox bash timeouts now SERVER-enforced** via `hard_timeout` on 1.9.3+ images (ours:
  1.11.0): resolved default recorded by the 3b probe — **`sandbox_bash_command_timeout: 600.0`**
  (new permanent probe line). Our sandbox commands are short; no impact observed.
- **`#5614` (stale-todo discard at compaction) looks to have quieted the `#5569` durable-context
  chatter**: this sync's subagent smoke returned a clean `SUB=1337` with no narration — WATCH
  downgraded, keep one eye on long runs.
- **Also in range:** `#5718` DeepSeek managed profiles (deepseek plain + thinking smokes green,
  1.7s/2.5s); `#5647` plugin APIs (inert, `plugins []` by instantiation); `#5643` MCP stdio cwd
  (our playwright config sets none — PW_STRONG green); skills cluster + drain-across-cancellation
  cluster (boot clean); `#5723` image-search filters (config additive).
- **3a:** 3 containers, boot clean (`0026 -> 0026`, no-op upgrade line), 0 tracebacks, :2026 → 200,
  extensions md5 `efba0945` unchanged. **3b:** sentinel in sync; all invariants by instantiation
  (pii_redaction False, language_block True, consolidation False, eviction confidence, relevance
  False, recursion 100/1000). **3c ALL_OK 9/9:** PW_STRONG first; chat×3 + deepseek-thinking;
  thread-id contract; sandbox hostname `f747234aaee3` = daemon create event (role=sandbox,
  `:1.11.0`); present_files; subagent clean. Gateway log clean. Backup:
  `~/deer-flow-sync-backups/` latest (`ls -la` for `.env`).

### 2026-09-20 sync — 39 commits, merge `b70be454` (`main`@`1e3bfa09`)
- **Merge:** 2 conflicts, BOTH the recurring locale surface (en-US/zh-CN: our rebranded settings
  `description` vs upstream's line + the new `models:` settings block) — resolved keep-OURS + graft.
  Re-skin absorbed **4 new branded strings/locale** (channels `nativeHint` + 3 WeChat-QR strings,
  `#5582`) → **tally 41 en / 40 zh, keepers 3+3**; dangling-test sweep clean.
- **⚠ CARRIED-SURFACE REWRITE, SURVIVED + NEWLY PROVEN:** `#4919` replaced lead_agent prompt.py's
  static clarification prose with `RunInteractionPolicy` template fields (−71 lines). AUTO-merged;
  our `<language>` block survived INSIDE `SYSTEM_PROMPT_TEMPLATE`. **NEW PERMANENT 3b PROBE:
  `language_block_in_template`** — asserts the block sits in the rendered template at runtime
  (template membership survives `.format()` by construction), not merely in the file.
- **⚠ NEW PERMANENT INVARIANT — `pii_redaction` OFF (`#5527`):** upstream added deterministic PII
  redaction for model-bound context (config `pii_redaction.enabled`, example default false; module
  passes text through unchanged when disabled — verified in code). Enabled, it would rewrite
  emails/phones in web_fetch results to `[EMAIL_1]` placeholders — corrupting research-brief
  fidelity and DESTROYING outreach contact discovery. Probe records
  `pii_redaction_enabled: false` by instantiation; NEVER enable on this instance.
- **Migration `0026_mcp_task_lease_tokens`**: linear from 0025, two idempotent `safe_add_column`s
  on `mcp_tasks` (feature off, 0 rows). Applied at boot (`0025 -> 0026`), sentinel in sync.
  **3b head expectation now `0026_mcp_task_lease_tokens`.**
- **`#5596` shared-models Settings surface**: writes `runtime_home()/managed-models/catalog.enc`
  (own encrypted file) — `config.yaml` untouched/RO. Joins the `#4852` watch class: re-verify
  after ANY Settings-UI model management. ⚠ NOTE: example config lives at REPO ROOT
  `config.example.yaml` (a `backend/`-pathed diff silently shows nothing).
- **3a:** 3 containers, boot clean, 0 tracebacks, :2026 → 200, extensions md5 `efba0945` unchanged.
  **3b:** sentinel in sync; all invariants by instantiation incl. the two NEW probes; deep DeerMem
  consolidation F / eviction confidence / relevance F. **3c ALL_OK 9/9:** PW_STRONG first;
  chat×3 + deepseek-thinking; thread-id contract; sandbox hostname `2ea514ba158f` matched to
  daemon create/start events (role=sandbox, `:1.11.0`, ≠ gateway); present_files; subagent
  `SUB=1337` — ⚠ WATCH: subagent reply narrated durable-context state (`already delegated…
  in_progress`, `#5569`/durable-context middleware surfacing) — correct result, new phrasing;
  watch longer runs for todo/durable-context chatter on the embedded path.
- **Also in range:** `#5578` embedded-upload symlink fix (client path, smoked); `#5563`
  content-less-message handling; `#5602` LLM circuit fencing; `#5546` sandbox probe subshell fix;
  `#5528` composer authz gate (no-op, authorization off); `#5545` MarkdownMemoryStorage (opt-in,
  inert — backend is DeerMem); `#5555` memory config errors by key name (our `model: None` loads
  fine, proven by instantiation); anyio 4.13→4.14. Backup: `~/deer-flow-sync-backups/` latest
  (`ls -la` to see `.env`).

### 2026-09-18 sync — 38 commits, merge `5bf7dbc3` (`main`@`f9f3127d`)
- **Merge:** CLEAN, zero conflicts; locales pure additions (+122 lines incl. required `types.ts`
  fields) — keepers 3+3 verified. ⚠ Tally note: "WRI AI" counts were ALREADY 37 en / 36 zh
  PRE-merge (the recorded 30/29 was stale — recount the baseline before reading a jump as a merge
  artifact). All carries intact (lead_agent `prompt.py` `<language>`, Dockerfile markers,
  compose redis-strip; the dormant `provisioner:` compose block predates this range — the
  operative invariant is the RUNNING container set, asserted at 3a).
- **Headline:** upstream `#5517` ships **`0025_repair_run_change_seq`** — the official repair for
  the EXACT 17 Sep re-parent trap (its docstring describes our scenario verbatim: DBs at
  `0023_user_preferences` skipped the inserted node; first thread deletion would crash on the
  missing `run_change_clock`). Our 17 Sep pre-apply used matching object names
  (`ix_runs_change_seq`, `ix_runs_user_change_seq` — verified in the live DB pre-merge), so 0025
  **no-ops cleanly**: boot log `0024 -> upgrade head (0025_repair_run_change_seq)`, sentinel
  "schema in sync". **3b head expectation is now `0025_repair_run_change_seq`.**
- **`#5080` provider-boundary response-recovery rework (~1,200 lines incl. `PatchedChatDeepSeek`)**
  — highest-risk commit for us (deepseek-v4-pro = stage-1 fallback + the new watch-brief
  moderation fallback). Smoked plain (`CHAT_OK` 2.2s) AND thinking-enabled (`DSK_THINK_OK` — new
  permanent battery line) — both green.
- **Config:** example UNCHANGED (stays v45). `#5251` retrieval relevance ranking verified opt-in
  OFF by instantiation (`retrieval_relevance_enabled False`, weight 0.5 inert); consolidation
  False / eviction `confidence` unchanged. ⚠ `probe_3b_inside.py`'s root-level DeerMem import is
  STALE (the class still lives at `backends.deermem.deer_mem`) — the deep-import probe is the
  valid check; ignore the probe's own ImportError line.
- **3a:** 3 containers (no redis/provisioner running), 0025 applied at boot, startup complete,
  0 tracebacks, :2026 → 200. extensions_config.json md5 `efba0945` unchanged.
- **3c (ALL_OK 9/9):** PW_STRONG PASS (first); chat×3 kimi/qwen/deepseek; deepseek-thinking;
  thread-id 65-char + dotted rejected (contract unchanged; `#5506`'s new pagination validator is
  on assistants-compat search, which none of our callers use); **sandbox hostname `3ad12b5ac56e`
  matched to the daemon's own events** (create/start 16:33:23Z, `deerflow.role=sandbox`, image
  `:1.11.0`, ≠ gateway) — unguessable-value close; present_files DONE (⚠ `ResponseFileReadResult`
  validation noise AGAIN — standing WATCH, non-fatal, file presented); subagent `SUB=1337`.
- **Also in range:** nginx read-timeout raises for `/api/threads` + `/api/` catch-all
  (`#5505`/`#5524`, upstream-owned); `#4063` Phase 4 skill-visibility authz (no-op with
  authorization off); scheduled-task fixes `#5330`/`#5348`/`#5355`; uploads symlink-deletion fix
  `#5547`; version 2.1.0-rc0. Backup: `~/deer-flow-sync-backups/` latest (⚠ `ls -la` to see `.env`).

### 2026-09-17 sync — 47 commits, merge `3a13dac4`
- ⚠⚠ **HEADLINE TRAP — UPSTREAM REWIRED AN ALREADY-APPLIED MIGRATION.** The range inserts
  `0023_run_change_seq` (runs.change_seq + run_change_clock + 2 indexes) BENEATH
  `0023_user_preferences` — which we applied 14 Sep with down_revision=0022. Post-merge, alembic
  treats the new node as an ancestor of our current version and **silently skips its DDL** while
  applying `0024_project_documents` on top. **Remedy (worked, proven): PRE-APPLY the skipped
  migration's DDL to the DB before the rebuild** — it is fully idempotent (safe_add_column /
  inspector-guarded) so plain `IF NOT EXISTS` SQL via the running gateway's asyncpg matches it;
  boot then upgraded `0023_user_preferences -> 0024` exactly as predicted and the **sentinel
  confirmed "schema in sync"**. 📌 LESSON: when upstream re-parents around an applied revision,
  diff EVERY migration file in the range (not just new names) and pre-apply the skipped DDL —
  the sentinel validates closure. **3b head is now `0024_project_documents`.**
- **Merge:** one conflict, `settings-dialog.tsx` (carried chrome × #5468 restructure): resolved
  keep-OURS (About stays out of the menu) + upstream's removals (skills/tools/integrations moved
  out of Settings). Locales: upstream added ONE branded string per locale (capabilities-section
  description) — rebranded to "WRI AI" (**tally 30 en / 29 zh; keepers back to 3+3**).
  📌 THIRD dangling-test-class find: `translations.test.ts` carried the un-rebranded
  `"DeerFlow is AI and can make mistakes"` disclaimer literal SINCE THE 24 AUG merge (`pnpm test`
  broken unnoticed — deploy path only runs build); patched to our carried string at merge time.
  deploy.sh/Dockerfile/prompt.py/compose all intact.
- **Config v43 → v45** (two bumps): `request_admission` per-model RPM pacing — absent unless
  configured in a model entry (ours have none; verified `<no attr>` at top level); `projects`
  section = limits-only (instructions_max_bytes 8192, shelf 50/4096, trash 30d — no enabled
  flag; UI-driven, inert unused).
- **Range highlights:** ⚠ **#5488 makes `create_deerflow_agent`'s subagent limit, SUMMARIZATION
  and TOKEN_BUDGET take effect** — previously partly inert on the embedded path; our configured
  `summarization 32000` is now genuinely live on long pipeline runs (intended config finally
  working — WATCH the first post-sync LGI/watch-brief runs for summarization behaviour);
  #5178 AIO subagent session eviction fix (our provider — subagent smoke green); #5474/#5478
  read_file truncation reworked (line-boundary cut + named next start_line — adjacent to the
  ResponseFileReadResult WATCH); #5444 browser teardown alive across cancellation (PW_STRONG
  first — PASS); #5479 client emit fix; #5459 model FIFO admission; Projects Phase 2 bulk.
- **3a/3b:** deploy clean; migration path exactly as predicted; 0 errors; :2026 → 200; sentinel
  IN SYNC (validates the pre-apply); extensions md5 unchanged; invariants by instantiation
  (recursion 100/1000, task_continuity F, consolidation F, eviction confidence, image :1.11.0,
  network open, head 0024_project_documents).
- **3c:** PW_STRONG PASS first; chat×3 (qwen 6.7s / kimi 10.8s / deepseek 1.9s); thread-id
  contract intact; sandbox hostname closed via docker events (`7de70a8441e6` =
  `deer-flow-sandbox-68c019d95b807a91` ≠ gateway); present_files exact; SUB=1337; re-skin 47/0;
  api 401 / docs 404 / public 401; log sweep 12m ZERO.

### 2026-09-14 sync — 38 commits, merge `a438b858`
- **Merge CLEAN, zero conflicts.** Carried surfaces auto-merged and blob-verified: deploy.sh (upstream
  refactored docker-socket handling to `read_dotenv_value`, Linux default preserved; redis-strip 0 refs +
  2 prune lines intact), prompt.py (10-line touch; `<language>` intact), locales (keepers 3+3, zero
  branded additions). Carried-patch table stays EMPTY.
- **Schema:** head `0022_scheduled_occurrence_seq` → **`0023_user_preferences`** (single additive step,
  #5397 browser-safe account preferences). Config v42 → **v43**: recursion-limit restructure — NEW
  `recursion_limit: 100` server default; **`max_recursion_limit: 1000` ceiling UNCHANGED — verified by
  instantiation (100/1000); the pipeline's client-supplied 400/500 stays safe.**
- **Range highlights:** #5375 gateway input-sanitization bypass closes (external-caller class; embedded
  smokes on real shapes green); embedded hot-path cluster #5408 (client streamed-tool-call emit-once —
  the literal `deerflow.client` we drive) + #5393/#5401 idempotent reuse + #5395 cancellation lock +
  #5374 write_file payload elision + #5410/#5424 goal/token-budget — chat×3/sandbox/subagent all green;
  **#5254 deterministic near-duplicate FACT GATE on the live memory write path** — boot + 15m sweep
  clean; WATCH: fact-write volume should DROP by design (pair with the #4604 scope-gate watch);
  **#5396 MCP pooled sessions isolated by owning event loop** — PW_STRONG run FIRST, PASS; #5429
  Unicode separators in JSONL events; #5431 SkillScan gate hardening (no custom skills); remote-provider
  sandbox fixes (not our AIO path); opt-in `read_conversation` tool dormant.
- **3a/3b:** clean boot, migration applied, 0 errors, :2026 → 200, no redis/provisioner; sentinel in
  sync; extensions md5 `efba0945…` unchanged; invariants by instantiation (authz F / plugins [] /
  scheduler F / task_continuity F / consolidation F / eviction confidence / image :1.11.0 / network
  open / recursion 100/1000 / head 0023_user_preferences / 7 models).
- **3c:** PW_STRONG PASS first; chat×3 qwen 5.7s / kimi 4.7s / deepseek 4.9s (64-char LGI-style id);
  65-char + dotted rejected; sandbox hostname closed via docker events (`b4222a215290` =
  `deer-flow-sandbox-b23397c541365599` ≠ gateway `4e348bc68fd6`) — qwen ran the probe properly this
  time (the 12 Sep refusal did not recur; deepseek fallback stays the documented plan B);
  present_files artifact exact; subagent SUB=1337; re-skin 47/0; api 401 / docs 404 / public 401;
  log sweep 15m ZERO (also covers the #5254 fact-gate boot).

### 2026-09-12 sync — `main`@`e20b36b3`-range tip (30 commits), merge `c6191a6d`
- **Merge CLEAN, zero conflicts.** Two carried files auto-merged and verified in the blob: `deploy.sh`
  (upstream added a Windows Git Bash DooD socket guard #5371 — inert on Linux; our redis-strip 0 refs +
  2 builder-prune lines intact) and `lead_agent/prompt.py` (#5367 subagent context guidance; our
  `<language>` block intact). Locales clean (keepers 3+3, zero new branded strings). Next 16.2.11→16.3.3
  (Dependabot) — re-skin built clean. Carried-patch table stays EMPTY.
- **Schema:** head `0019_thread_incarnations` → **`0022_scheduled_occurrence_seq`** (single additive step,
  chains directly from 0019_thread_incarnations — numbering sane again; applied at boot, branch=versioned).
  Config example v41 → **v42**: new `task_continuity` section (#5382 task notes + compacted-history recall)
  — **verified `enabled: False` by instantiation** (silent-default satisfied).
- **Range highlights:** event-loop refactor cluster on the embedded hot path (#5217 agent construction
  off-loop, #5224 tool assembly off-loop, #5335 starvation regressions) — exercised by chat×3 + sandbox +
  subagent smokes, all green; #5357 skill-toggle secret persistence (extensions_config write path —
  md5 `efba0945…` UNCHANGED); #5380 remote grep/glob failure reporting (remote providers only — e2b/
  boxlite/opensandbox/tenki, NOT our AIO path; ResponseFileReadResult untouched in range, WATCH stands);
  #5347 extension in-place upgrade + `make extension-upgrade` (no third-party extensions here); #5353 XML
  artifacts as attachments; authz Phase-4 UI gating (authz off); scheduled-tasks preview/history
  (scheduler off).
- **3a/3b:** clean boot, migration applied, 0 errors, :2026 → 200, no redis/provisioner; sentinel
  "schema in sync"; invariants by instantiation (authz F / plugins [] / scheduler F / subagent_batches F /
  mcp_tasks F / **task_continuity F (new)** / consolidation F / eviction confidence / image :1.11.0 /
  network open / head 0022_scheduled_occurrence_seq / 7 models).
- **3c:** PW_STRONG PASS first; chat×3 qwen 5.7s / kimi 4.7s / deepseek 2.2s (64-char LGI-style id OK);
  65-char + dotted rejected; present_files artifact on disk exact (the latent ResponseFileReadResult
  FileNotFoundError shape noise recurred — WATCH unchanged); subagent SUB=1337 (with a benign
  "Repetitive tool calls detected" warning + a durable-context mention — #5344/#5367 surface, answer
  correct); re-skin 47/0, login+setup 200/0, api 401, docs+openapi 404, public edge 401; log sweep 25m
  ZERO. ⚠⚠ **SMOKE LESSON: qwen REFUSED the sandbox `hostname` probe** ("cannot reveal system
  information", 1.8s, NO sandbox ran) while the battery still printed ok — the unguessable-value
  assertion caught it (no matching container event). Retry with deepseek-v4-pro + routine-infra-check
  framing PASSED and closed via docker events (`3e76c8cd07b8` = `deer-flow-sandbox-c50093ebcc081fa1`
  ≠ gateway). **Never accept a sandbox smoke without the docker-events match; keep deepseek as the
  sandbox-smoke fallback model.**

### 2026-09-11 sync — `main`@`3f0b6ecc` (45 commits), merge `bd7340e9`
- **Merge:** 2 conflicts, both re-skin surface. `landing/header.tsx` keep-OURS (upstream extracted its
  StarCounter into `star-counter.tsx`; our WRI header has no star button — the new file + its test ride
  along orphaned-but-passing, like `showcase/`). `workspace-container.tsx` keep-OURS imports (GithubIcon/
  Tooltip stay de-branded) + GRAFT upstream's `LINKABLE_SECTIONS` breadcrumb guard (the condition change
  itself auto-merged). Locales auto-merged, keepers 3+3, ZERO new branded copy. prompt.py `<language>`
  block, redis-strip (compose+deploy.sh), Dockerfile playwright/readabilipy patches, builder-prune cap —
  all intact. Carried-patch table stays EMPTY.
- **Schema: FOUR migrations, deceptively numbered but LINEAR** — `0018 → 0019_projects →
  0020_threads_meta_project_id → 0021_batch_acceptance → 0019_thread_incarnations` (#5216 lands LAST
  despite the "0019" name). All auto-applied at boot in chain order; **3b head expectation is now
  `0019_thread_incarnations`** — assert the string, not "0021". Config example v40 → **v41** (additive:
  `use_previous_response_id` doc note, Sofya web_search example); instance config untouched.
- **Range highlights:** #5265 project workspaces (bulk of the diff + 2 migrations, UI-opt-in, inert for
  embedded); #5338 gates `github_token`/`disable_clarification` to internal callers — GATEWAY-BODY
  contract only; the embedded `DeerFlowClient.chat()` kwargs (message/thread_id/model_name/thinking/
  subagent/recursion_limit) are untouched, confirmed by smokes on real LGI-shaped inputs; #4962 MCP
  session-pool capacity (PW_STRONG run FIRST — PASS); #5249 `summary_text` in embedded values events
  (additive; watch-brief unaffected); #5344 loop-detection state by run; #5288/#5291 scheduler additions
  (scheduler off); #5321 artifact PUT confinement; #5329 blocked-write payload elision; fa89a125 sandbox
  virtual-path masking; d8ed8160 list_dir failure reporting.
- **3a/3b:** clean boot, `branch=versioned 0018 -> upgrade head (0019_thread_incarnations)`, all 4
  migrations in order, 0 errors; :2026 → 200; no redis/provisioner; sentinel "schema in sync";
  extensions md5 `efba0945…` unchanged; invariants ALL by instantiation (authz F / plugins [] /
  scheduler F / subagent_batches F / mcp_tasks F / consolidation F (`consolidation_enabled` on
  DeerMemConfig — flat field, not a sub-object) / eviction confidence / image :1.11.0 / network open /
  head 0019_thread_incarnations / 7 models). ⚠ probe API note: `DeerMem` now imports from
  `deerflow.agents.memory.backends.deermem.deer_mem` (NOT re-exported at package root);
  `from_config(dict(cfg.memory.backend_config))`.
- **3c:** PW_STRONG PASS first (real MCP spawn, operator env, WRI title); chat×3 qwen3.7-plus 5.1s /
  kimi-k3 4.2s / deepseek-v4-pro 4.7s, first chat on a 64-char LGI-style thread id; 65-char + dotted
  ids rejected (ValueError — external-caller contract unchanged); sandbox unguessable-hostname CLOSED
  via docker events (`ab6ae07a6f80` = `deer-flow-sandbox-8d05464b79c2a41c`, :1.11.0,
  network_mode=open, ≠ gateway `2ba18856dbf0`); present_files artifact verified on disk with exact
  content; subagent SUB=1337; re-skin 47 WRI / 0 DeerFlow, login+setup 200 / 0 deerflow.tech;
  /api/models + /auth/me 401, /docs + /openapi.json 404, showcase 404; public edge 401; Caddy
  Authorization-strip present; log sweep 20m ZERO errors.
- **WATCH:** during the present_files smoke the sandbox file-READ error path emitted a pydantic
  validation error (`ResponseFileReadResult` missing `content`/`data.file` on a FileNotFoundError
  payload) on the embedded run's stderr — end state was correct and the agent recovered, but if file
  reads start failing loudly post-#5278/#5264, this response-shape mismatch is the first suspect.

### 2026-09-07 sync — `main`@`cbd6621d` (23 commits), merge `92525686`
- **Merge CLEAN, zero conflicts — first sync with an EMPTY carried-patch table.** No migrations (head stays
  `0018`), no config-example change, no dep changes; locales +44 lines archive/restore strings, ZERO branded
  copy (keepers 3). Includes the previously-skipped MindIE fix (#5195, inert).
- **Range highlights for us:** #5206 scopes the EMBEDDED client's agent-graph cache by effective user in every
  auth mode (our hottest path — LGI/outreach/watch); #4726 memory read-failure policy (OpenViking-centric,
  fail-closed on unknown policy; our injection off); loop hard-stop, journal-dedup, cancellation fixes;
  opt-in features dormant without config (chat archive/restore, per-channel custom agents, read-only LightRAG,
  Parallel Search MCP). #5185 "Playwright" = frontend's own test config, NOT our extensions path.
- **3a/3b:** clean boot, 0 errors; sentinel in sync; extensions md5 `efba0945…` unchanged; all invariants by
  instantiation (authz F / heartbeat F / retrieval '' / plugins [] / subagent_batches F / consolidation F /
  eviction confidence / image :1.11.0 / network open / head 0018).
- **3c:** PW_STRONG PASS first; chat×3 kimi-k3 8.3s / qwen3.7-plus 2.9s / deepseek-v4-pro 1.8s; thread-id 65
  rejected; sandbox hostname assertion closed via docker events (`ac62ec1456da` ≠ gateway `d4504f69dc36`);
  present_files; subagent SUB=1337; re-skin 17/0; api 401; edge Authorization-delete intact; log sweep 0.
- **App test (#5206 gate) — failed once, then PASSED; not a regression:** first post-sync watch-brief run
  produced invalid JSON on attempt 1 (same truncation signature as the PRE-sync 04:35 failure that day) and
  its retry ERRORED with the message swallowed (the retry ladder was same-day fresh code). Diagnostics added
  (retry errors now land in raw2 + meta), reproduction run PASSED attempt-1 (180s, 5 items) through the new
  client path. WATCH: if a retry fails again, raw2.txt now carries the actual error.

### 2026-09-05 sync — `main`@`3c36217a` (23 commits), merge `aa14d194` + carry-drop commit
- **HEADLINE: the FOWNER carry is RETIRED — upstream #5163 adds CAP_FOWNER officially** (default startup caps
  now CHOWN/FOWNER/SETUID/SETGID/DAC_OVERRIDE — exactly what we ran; regression-tested upstream against
  1.11.0). Merge was CLEAN, which silently left a duplicate `--cap-add=FOWNER` (ours + theirs) — removed in the
  follow-up commit. ⚠ LESSON: when upstream adopts a carry, a clean merge means DUPLICATION, not replacement —
  grep the merged blob for the carried line. **Carried-patch table now EMPTY** (config/env/edge remain instance-only).
- **Schema:** head `0017` → **`0018_oauth_identity_pg_partial`** (auto-applied at boot, branch=versioned, clean).
  Config example v39 → **v40**: additive only — documented sandbox `network:` block (default `open`) +
  `DEER_FLOW_DATE_TIMEZONE` runtime env (not a schema field); instance `config.yaml` unchanged.
- **#5152 sandbox egress: default `open` VERIFIED a no-op by instantiation** (`cfg.sandbox.network.mode ==
  "open"`, approval `prompt` inert in open mode) AND at container level (docker events show
  `deerflow.network_mode=open` on live sandbox containers). Restricted modes need Docker 28+ — do not enable
  without checking engine version.
- **3a/3b:** clean boot, :2026 → 200, no redis/provisioner; sentinel "schema in sync" (⚠ sentinel invocation
  now needs `-w /app/backend -e PYTHONPATH=/app/backend`, container python is `/app/backend/.venv/bin/python`);
  extensions_config.json md5 `efba0945…` UNCHANGED; invariants ALL by instantiation: authz F / heartbeat F /
  retrieval '' / plugins [] / subagent_batches F / consolidation F / eviction confidence / image :1.11.0 /
  network open / head 0018.
- **3c:** **PW_STRONG PASS run FIRST** (#5062 cross-loop MCP-cache lock + #5164 ToolRuntime injection touched
  the stdio-MCP path; real spawn with operator env → WRI title); chat×3 kimi-k3 9.6s / qwen3.7-plus 2.1s /
  deepseek-v4-pro 2.6s OK; thread-id 65 rejected; **sandbox-real PASS with the unguessable hostname assertion
  through the now-official FOWNER caps** (`2a2c9b50b986` = `deer-flow-sandbox-24af1db05d5f0821` in docker
  events, ≠ gateway `f23b9382da87`; die exitCode=137 on release = normal teardown); present_files DONE;
  subagent SUB=1337 (subagent_enabled=True path); re-skin 17 WRI / 0 deerflow.tech / api 401; edge Caddy
  Authorization-delete verified via admin API; log sweep 30m: zero 5xx/tracebacks (#4977 pydantic noise did
  not appear). Locales untouched by the merge (keepers 3).
- Bonus upstream in range: /health/ready DB-backed probe (#5166), summarization fraction-trigger crash fix
  (#4901), buffered memory-extraction cancel on delete (#5123), waiter-safe keyed locks (#5176), deferred
  tool-promotion persistence (#5183 — new audit middleware, no migration).

### 2026-09-02 sync #2 — `main`@`47f43f79` (7 commits), merge `ca1876c6`
- Same-day second sync (upstream active): **#5134 sandbox-lease subsystem** (34 files, ~3.9k lines — concurrent subagent shell-session isolation), #5145 SSH_AUTH_SOCK scrub, #5110 configurable login rate limits, #5111/#4995/#5120/#5143 minor. Carried files untouched; clean merge; locales 3+3; no migrations (head `0017`); no dep changes (rebuild only because backend source changed).
- **3a/3b:** clean boot, :2026 → 200, log clean, extensions md5 unchanged, sentinel in sync, invariants ALL OK.
- **3c:** chat×3 OK (kimi-k3 / qwen3.7-plus / deepseek-v4-pro); **sandbox-real PASS through the NEW lease subsystem** (container `23ead064186a`); **subagent OK — the concurrent-shell-isolation path #5134 rewrote**; present_files OK; thread-id 64/65 intact; PW_STRONG PASS; re-skin 17 WRI / 0 deerflow.tech. Notably: the #4977 pydantic stderr noise did NOT recur this run.
- Post-sync app test: Daily Watch brief PASSED vs the rebuilt gateway (valid run, items produced; artefacts discarded — the day’s record stays the 04:35 run).

### 2026-09-02 sync — `main`@`30788c79` (36 commits), merge `74761cd4`
- **Merge:** clean despite #5077 rewriting the mount handling in `local_backend.py` — the FOWNER carry's caps block untouched and auto-merged (upstream STILL lacks FOWNER: caps remain CHOWN/SETUID/SETGID/DAC_OVERRIDE — carry stays). Locales 3+3 (0 new branded strings); no migrations (head `0017`); rebuild required (`pyproject`/`uv.lock`).
- **3a/3b:** clean boot, :2026 → 200, log clean, `extensions_config.json` md5 `efba0945…` unchanged, sentinel in sync, all invariants OK by instantiation.
- **3c:** chat×3 OK; **sandbox-real PASS through #5077's modified mount path (container `d136715ed6f7`)**; present_files OK; subagent OK; thread-id 64/65 contract intact; **PW_STRONG PASS** (critical this sync — #5022 expanded the gateway MCP router that writes extensions_config by +649 lines; env survived); re-skin local login 200 / 17 WRI / 0 deerflow.tech; **edge check (new since 30 Aug): Caddy running config still deletes `Authorization` (admin API 127.0.0.1:2019), gateway still hard-401s a raw Basic header (unreachable via the edge).**
- Known benign: same client-side pydantic "Field required" stderr noise on a FileNotFoundError tool-error event as 30 Aug (#4977 watch item — still no gateway-side error, run unaffected).
- Post-sync app test: `lar_watch_brief.py --no-git --no-email` PASSED against the rebuilt gateway (319 s, 5 items, valid JSON — #4839 sanitization did not disturb the client path); test artefacts discarded so the day’s record stays the 04:35 run.

### 2026-08-30 sync — `main`@`8eda71fd` (29 commits), merge `dd668883`
- ⚠⚠ **POST-SYNC BREAKAGE (found by the owner within the hour): the web UI loops `/login?next=/workspace/…` after the Caddy basic-auth prompt.** Mechanism PROVEN: #5041/#4849 made ANY present `Authorization` header take precedence over the session cookie (`auth_middleware.py`: `authorization is not None and not is_auth_disabled()` → `authenticate_pat` → non-Bearer scheme → hard `401 {"detail":"Invalid token"}`, no cookie fallback). The browser re-sends the edge's `Authorization: Basic …` on every request, Caddy forwards it (nginx access log shows user `brandon` on every line), so `/api/features`, `/api/models`, `/api/threads/search` all 401 → the frontend treats it as logged-out → redirect loop. Local repro: `curl -H "Authorization: Basic Zm9vOmJhcg==" http://127.0.0.1:2026/api/features` → `Invalid token` (without the header → `not_authenticated`). **Fix at the edge, not in the app:** `/etc/caddy/Caddyfile` `reverse_proxy` block gets `header_up -Authorization` (the edge consumes the Basic credential; the app's cookie session and Bearer PATs are unaffected — PAT clients cannot reach the public domain without the basic-auth anyway; our pipelines call the gateway inside the container). Then `caddy validate` + `systemctl reload caddy`. APPLIED 2026-08-30 ~13:30 UTC (owner, root shell); running config verified via the admin API (`curl 127.0.0.1:2019/config/` shows the Authorization header delete). **Caddyfile is host config — add it to the rebuild/host-loss checklist** (basic_auth user `brandon`, `flush_interval -1`, `header_up -Authorization`).
- **Merge:** clean, zero conflicts; locales 3+3 (no new branded strings — #5025 outline nav, #5056 markdown artifact window, #5050 model-name truncation carry no "DeerFlow" copy); carried FOWNER patch (`local_backend.py`) untouched by the range. `config.example.yaml` → `config_version: 38` (only a version bump + new `stream_bridge.heartbeat_interval_seconds` default from #5017; instance `config.yaml` unchanged).
- **Image rebuilt** (required: #5087 renames the `tenki-sandbox` dep → `tenki` in `pyproject`/`uv.lock`; #5031 makes `make up/down` call `scripts/deploy.sh` through `$(BASH)` — our wrapper still runs). Rebuild-loss list re-verified: `config.yaml`, `.env`, `extensions_config.json` (md5 `efba0945…` unchanged), playwright symlink (PW_STRONG PASS).
- **3a/3b:** clean boot; :2026 → 200; alembic bootstrap ran `0016 → 0017_personal_access_tokens` (#5041; feature inert — `authorization.enabled: False` verified by instantiation); sentinel in sync; all invariants OK (consolidation off, eviction `confidence`, authz off, run_ownership off, plugins [], subagent_batches off, head `0017`); gateway log clean.
- **3c:** chat×3 OK; **sandbox-real PASS through the NEW acquire path (#5089 `acquire_serialization.py`/`identity.py`) — ran in container `11b5886c2a49`, gateway `eced90a9818f`**; present_files OK; subagent OK; thread-id 64 accepted / 65 rejected; PW_STRONG PASS; re-skin login 200 / 17 WRI / 0 deerflow.tech (the public domain answers 401 to anonymous curl — its basic-auth gate, expected). #5006 authz-recheck-before-sandbox-reuse = no-op with authz off (sandbox reuse exercised by the smoke).
- ⚠ **WATCH:** the smoke's stdout carried a client-side pydantic validation message (`data.content` / `data.file` "Field required", `input_value={'path': '/mnt/user-data/…', 'error': 'FileNotFoundError'}`) while the agent handled a missing-file read before writing `smoke.txt`; the run completed and the gateway log has no error. Likely #4977 (Command-wrapped tool-result normalisation) changed the shape of a tool-error event that `deerflow.client` parses. Harmless so far; if Daily Watch briefs or stage-1 runs start truncating tool errors, this is the first suspect.
- Post-sync: `lar_watch_brief.py --no-git --no-email` (DeerFlowClient chat with thinking + web tools, 330 s, 3 items, valid JSON, live-page check coherent) PASSED against the rebuilt gateway — the #4977 tool-result change did not disturb the application path.

### 2026-08-28 sync — `main`@`0d97fdc7` (15 commits), merge `08527675` + carry `47fbb879`
- **Merge:** clean, zero conflicts, zero new branded strings (3+3), no migrations (head stays `0016`), no compose/Dockerfile/dockerignore changes, config.example adds only a commented RAGFlow example.
- ⚠⚠ **#4986 sandbox hardening BROKE the Aio sandbox — root cause PROVEN by direct `docker run` reproduction, then fixed with a one-line carry:** upstream keeps CHOWN/SETUID/SETGID/DAC_OVERRIDE for the image's startup but the shipped `all-in-one-sandbox:1.11.0` entrypoint also `chmod`s `/run/user/1000` after chowning it → `Operation not permitted`, container exits 1 within a second (docker events: create/start/die(1)/destroy on EVERY acquire); adding **CAP_FOWNER** alone boots it. Seccomp is NOT the issue (upstream keeps `seccomp=unconfined` by default for the Chromium image). No upstream env hatch ADDS capabilities (`DEER_FLOW_SANDBOX_IMAGE_STARTUP_CAPS=0` only drops all) → **carried patch `--cap-add=FOWNER`** in `deerflow/community/aio_sandbox/local_backend.py` (carried-patch table updated; candidate upstream PR). **Verified on a LIVE sandbox container after the fix:** CapDrop=[ALL], CapAdd=[CHOWN DAC_OVERRIDE FOWNER SETGID SETUID], no-new-privileges + seccomp=unconfined, 2 GiB / 2 CPU / 512 pids, and the port bound to **172.17.0.1:8080 only** (`ss` confirms — the unauthenticated exec API is no longer on external interfaces; `host.docker.internal` resolves to 172.17.0.1 inside the gateway via `host-gateway`, so DooD reach is intact). Sandbox smoke back to 15 s.
- ⚠⚠ **SMOKE LESSON (permanent, same class as PW_STRONG):** the sandbox smoke printed OK with `smoke-42` while every sandbox was dying — qwen FABRICATED the expected echo output when the tool failed (`allow_host_bash: false`, so nothing ran anywhere). Only an UNGUESSABLE assertion is trustworthy: `hostname` → a 12-hex id ≠ the gateway's hostname that matches a running `deer-flow-sandbox-*` container (`smoke_chat3.py` now does this). Also: sandbox containers are named `deer-flow-sandbox-*` — a `grep -v deer-flow-` filter hides them; and backgrounding `sg docker` inside a `( … & )` subshell silently runs nothing — use the tool's background mode.
- **3a/3b:** clean boot, :2026 → 200, extensions_config.json md5 unchanged, sentinel in sync, all invariants by instantiation (incl. subagent_batches False, head 0016), gateway log clean.
- **3c:** PW_STRONG PASS; chat×3 OK; **sandbox-real PASS (ran in container 36efc706fcf3, gateway d479b263cc3c) + present_files OK**; subagent OK; thread-id 64/65 contract intact; re-skin login 200 + WRI / 0 deerflow.tech / api 401.
- Other range items inert as predicted: #5018 stdio reconnect (PW_STRONG covers), #5030 authz on stateless endpoints (authz False verified), #5010/#4955/#5057 config surfaces off, #5063 CI-only.

## 2026-09-11 — BuildKit cache cap in deploy.sh (housekeeping)

The host's disk hit 82% (378GB): `docker system df` showed **347.7GB of BuildKit build cache** (783
entries) accumulated across sync/rebuild cycles since July. One-off `docker builder prune -af` reclaimed
the full 347.7GB (disk → 12%); stack verified healthy after (all containers up, gateway healthy, :2026 →
200 — build cache pruning never touches running containers or tagged images; the sandbox pin is safe).
**Permanent guard:** `deploy.sh` now runs `docker builder prune --force --keep-storage 20GB` after BOTH
build paths (build-only and default build+start), so cache is capped at ~one stack build's worth. If a
rebuild ever feels slow after a long gap, that is this cap working as intended.
