# QUAD — Handoff (updated 2026-12-08)

The owner now works **only in this Claude Project (QUAD)**. This file is everything the previous
local session knew that is not obvious from the other files. Read `CLAUDE.md` first, then this.

## 1. What QUAD is
An AI software company run by Claude agents. 15 employees = Claude Code subagents in `.claude/agents/`.
The office pipeline (`office/pipeline.js`) runs a client request through 14 stages with owner
approval gates. It replaced an older local app (Ollama + Qwen, Python) that is NOT in this repo and is retired.

Pipeline: intake → finance(quote) [gate] → orchestrator → requirements → uiux [gate: prototype] ‖ architecture
→ database → backend → frontend → review (max 2 loops) → qa → devops → sales ‖ account-manager (launch) [gate]
→ finance(invoice) [gate] → monitoring. Stages listed in `arch.json.skip_stages` are marked `skipped`.

## 2. How the owner wants the work done (standing preferences)
- **Use agents, not your own hands**: delegate every real task to the employees/subagents. The owner said this
  repeatedly ("متشتغلش بايدك", "اعمل وكلاء يعملوا الشغل").
- **Lowest token cost, highest quality**: main session reads only `stage.json`; pass paths, not contents;
  Sonnet for architecture/backend/frontend/review plus requirements/orchestrator/qa (owner decision 2026-12-08); Haiku for the rest. The office reads each agent's frontmatter model (haiku/sonnet only). Never upgrade models on your own.
- **Owner-facing text in Egyptian Arabic**, short and clear. Everything else in English.
- **Ask one clear question** at each gate; do not proceed without the owner's own reply through the buttons in the office Projects page.
- Never send messages, publish, spend money, close deals, or create accounts without explicit owner approval.
- No secrets in the repo. Tokens/keys live in the connected apps (Zapier etc.), never in files or chat.
- Original designs only (no copying another company's product or look).

## 3. People / roles decided with the owner (details in `docs/JOB-DESCRIPTIONS.md`)
- **intake**: client channels = **email + WhatsApp only**. Telegram was dropped by the owner. Replies are drafts until approved.
- **orchestrator**: sets the final deadline and a deadline per stage, and keeps **a Google Sheet per project** (plus a master sheet) the owner can look at.
- **uiux**: HTML prototype + a link for **client approval** before developers start.
- **finance**: quotes, invoices, cost per project. Custom/complex services: the **owner sets the price**; finance only suggests a range.
- **sales**: social media (Facebook, Instagram; X later), contacts clients daily, negotiates **inside the price book and discount rules**; never states a price for custom services.
- **account-manager**: ads campaigns (any ad budget = owner approval).
- **monitoring**: after launch.

## 4. Pricing (modular, 2026-12-09)
- `company/pricing.json` = public: services (`fixed` or `estimate` range), `complexity_units` (screens, entities, API integrations, payment gateways, languages RTL/LTR, multi-tenancy; `included_units` per service), `urgency` (+20/+35%), `risk`, `retainers` (maintenance, monitoring, hosting, updates with SLA), add-ons, discount rules. Formula: `(base + extra units + add-ons) x (1 + urgency% + risk%) x (1 - discount%)`; `estimate` services give `min_estimate`-`max_estimate` = price ± `range_pct`, the owner sets the final price. Math lives in `office/pricing-calc.js` (server + the pricing tab calculator + tests).
- `company/pricing-internal.json` = secret (min_price / min_estimate, `internal_cost_per_day`, `target_margin_pct`, retainer costs). Only finance reads it (agent `disallowedTools` `Read(**/pricing-internal.json)`, guard deny lists, pipeline copies it to `input/` for the finance stage only). Sales/account-manager get stripped public copies. Old laptops: the server migrates an old `pricing.json` on start (floors move to the internal file, missing sections come from `company/pricing.defaults.json`); the updater never overwrites either price file.
- API: `GET/PUT /api/pricing` (public only; PUT refuses internal keys), `GET/PUT /api/pricing-internal`, `POST /api/pricing/estimate`. The pricing tab edits both files and has a quick-estimate calculator (owner view shows floor check and margin).
- **All numbers are still examples ("مثال — عدّلها")** and `internal_cost_per_day` is null → owner must fill them.

## 4b. Tech stacks
`architecture.md` has a tech matrix per service id (static HTML/CSS/JS; TypeScript Node Fastify/Express or Python FastAPI; React/Next.js; SQLite, PostgreSQL for SaaS; Flutter or React Native). Architecture records `arch.json.stack` (`type_check`, `test_cmd`); backend/frontend/database/qa/devops run those checks. Skills: `typescript-node-backend`, `python-fastapi`, `postgres-migrations`, `mobile-flutter`. Shell allowlist now includes `flutter test/analyze/pub get`, `dart analyze/test`, `tsc`.

## 5. Connectors status
- **Zapier (connected, account morainvent@gmail.com)** with actions enabled for:
  Google Sheets (36 actions), Facebook Pages (11, incl. draft post), Instagram for Business (5).
  Posting actions exist technically — agents must only draft and wait for the owner.
- **X/Twitter**: not available in Zapier; plan is to post via **Buffer** through Zapier later (not set up).
- **Telegram**: dropped by owner.
- **Gmail / Google Drive / Calendar**: available as Claude connectors.
- **WhatsApp**: `lharries/whatsapp-mcp` was built on the owner's laptop (Go bridge + Python MCP), security-patched
  (bridge binds to 127.0.0.1 only; `send_file` restricted to a `store/outbox` folder). **QR not scanned yet;
  not registered as MCP.** It runs only on the laptop, not in the cloud. Uses a separate number, replies only, drafts until approved.
  If WhatsApp is needed from the cloud, discuss an alternative with the owner first.
- GitHub: this private repo `QUAD-EG/QUAD`.

## 6. Trial run P-001 (To-do app) — results and lessons
`projects/P-001/` holds the trial (intake → uiux done, stopped by the owner during database). Price set by owner: 7,000 EGP.
Its `log.md` lists 10 pipeline defects; **all 10 were fixed** in the agents/SKILL before this upload
(root/cwd, artifact paths, real timestamps, cost per day, add-on checks, relayed approvals, uiux gate,
architecture inputs, skip stages). The fixes have **not been exercised by a run yet** → first job here:
a fresh small request from the office to validate them.

## 7. What the owner wants next (roadmap)
1. **3D office** (spec start: `docs/OFFICE-SPEC.md`), original design, inspired by a YouTube video the owner shared
   (a founder's virtual 3D office for AI employees). Must include:
   - Top view of 15 desks with live status from `stage.json`; click an employee to **chat with them**.
   - **Manager's office → Prices tab** (edit `company/pricing.json`: add/edit/remove/activate services, custom vs fixed, discount rules, validation).
   - **Team chat**, **org chart**, **"Waiting for me"** (all approvals in one place).
   - **Voice meeting room** — the owner explicitly wants **voice, not text** meetings.
2. New skills for finance, sales, account-manager.
3. (Removed: slash commands. All runs from the office UI.)
4. Optional: switch the retired local model idea (Gemma vs Qwen) is no longer relevant unless the owner asks.

## 8. Owner to-do (remind gently, don't nag)
- Real prices + `internal_cost_per_day` in `company/pricing.json`.
- Create the Facebook/Instagram business accounts' content plan approval flow (agents draft only).
- WhatsApp QR scan on the laptop (deferred by owner: "بعدين").
- Decide on X via Buffer.

## 9. Office runs the pipeline (2026-12-08)
The office server now runs the stages itself (`office/pipeline.js`) after the manager creates a project; gates are answered by the owner in the office (buttons or typed `موافق P-001`). Skill installs go through `office/skills.js`. Details: `office/README.md`.

## 10. Office app state (merged PRs up to #26, 2026-12-08)
Summary (`office/README.md` covers the core features; the mobile/tunnel/update details live in the code: `office/remote.js`, `tailscale.js`, `updater.js`, `launcher.js`):
- **Window/launcher**: `start-office.vbs` opens the app window; closing it ends server, port, Cloudflare tunnel, Tailscale and session (`/api/quit`). Desktop "QUAD" icon. Everything (settings, updates, Claude sign-in, approvals) is controlled from the app only.
- **Auto-update (default ON, toggle in Projects page)**: `updater.startAuto` checks 45 s after launch and every 30 min (only under the launcher), applies only when idle (no project/routine/self-improve/chat or meeting stream; else retries every 60 s), then exits 75. Safety: zip CRC32 + `vm.Script` compile check of office/*.js before touching disk; old files backed up to `office/data/update-backup/`, manifest `update-pending.json`; the launcher (`superviseUpdate`) rolls back (`office/rollback.js`) if the new server fails its health probe in 60 s or crashes. Locked file = whole update cancelled. `.claude/` and `skills/` are written by the server itself. Never touches office/data, projects/, pricing files.
- **Update (in-app, token-free)**: downloads from GitHub using the machine's own git/gh credentials, or an in-app GitHub device sign-in (#25, #26). No manual token. Tolerates locked files. Rebuild/reload happens automatically on a new build.
- **Mobile/remote**: installable PWA, QR scan page, password login (local owner can reset), Cloudflare tunnel and Tailscale set up inside the app (#12-#21). Phone and laptop show the same live data (3s no-store polling).
- **Employee shell**: no-admin portable Git Bash is auto-provisioned so Bash-using agents (database, backend, frontend, qa, devops) work on any PC (#24).
- **Pipeline**: a failed stage goes to the monitoring/improvement agent; Projects page shows a live status line with failure reason and retry (#22). Gates only by the owner's buttons or typed words.
- **Chat/meetings**: manager chat with whitelisted actions, meetings with minutes, voice (ar-EG).
- **Audit fixes #28-#35** (Gemini audit) were merged as themed PRs (#36-#40: security, SW/chat/plans/projects/meeting hardening, agent descriptions/models/monitoring rules, CI/license/tests).
- **Hardening round (PRs #41-#45, 2026-12-08)**: (1) server: realpath file API, CSP/XFO, shell allowlist, AES-256-GCM token store (`tokenstore.js`, pure Node; replaced DPAPI/PowerShell on 2026-12-12 after Kaspersky blocked powershell.exe), atomic project writes. (2) agents: `disallowedTools` everywhere, per-employee read/write guard hook (`guard.js`), `<untrusted_input>` fencing, `min_price` isolation, model tiers wired to the office. (3) skill loop: `monitoring/skill-proposals.json` -> owner gate -> `skills/*/SKILL.md` "Learned rules"; `company/metrics.jsonl`; fix-loop cap 2 per reviewer / 3 total; 4 skills got a Quick Checklist. (4) CI matrix ubuntu+windows (green), `office/check-syntax.js`, E2E checklist (section 11), `.gitattributes` LF.
- **Open items**: PR #26 **and everything after it (#27-#45)** are merged but **not yet synced to the laptop** `D:\quad\Quad Claude` (laptop was offline). Next: sync via the in-app Update, then run the section 11 smoke test and close the app.
- **Not verified live on Windows**: the guard hook inside a real `claude -p` run, a real `claude` agent run end to end. Shell rules live in `office/shellrules.js` (node + java/javac/jar/mvn/gradle and wrappers allowed; deploy/publish/curl/PowerShell denied). Known gap: Bash of code employees (database/backend/frontend/qa/devops) is allowlisted but not path-guarded.
- Not verified live: real `claude` agent runs on the laptop end to end.

## 11. Live E2E smoke test on Windows (repeatable, minimal P-NNN run)
Run after any pipeline/agent/security change, on the laptop, from the office app only (no commands). Close the app at the end.
1. Open the office (desktop QUAD icon). Confirm Claude is signed in (in-app) and the Projects page shows no old test projects.
2. Header check: open DevTools is not needed; the page must load with no blank screen (CSP blocks nothing needed: 3D office, chat, projects, mobile window all render).
3. Token store: in-app Update → sign in with GitHub if asked. `office/data/github-token` must start with `aes1:` (an old `dpapi:` file means sign in again once; the card shows an Arabic message).
4. Manager chat: ask for one tiny project ("صفحة واحدة ثابتة تعرض اسم الشركة"). A `P-NNN` appears (queued → running). Do not use forex/forbidden topics.
5. Gates, in order: `finance:quote` → approve in "في انتظارك" (price is the owner's) → `uiux` prototype gate → `sales`/launch gate → `finance:invoice`. Nothing past a gate runs before the buttons are pressed.
6. During the run check: `projects/P-NNN/input/pricing.public.json` exists and has no `min_price`; sales/account-manager outputs mention no floor; `intake/brief.json` exists.
7. Stage evidence: every employee wrote its own `stage.json`; UNVERIFIED items are listed, none is shown as PASS; if review/qa loops ran, total fix rounds ≤ 3.
8. After monitoring: if `monitoring/skill-proposals.json` has rules, a "skills" gate appears; `skills/` is unchanged until the owner presses approve; reject still finishes the project.
9. `company/metrics.jsonl` has exactly one line for P-NNN (review/qa counts, fix loops).
10. Close the app window: server, port, tunnel and session end (`/api/quit`); verify the window and port are gone.
Record the result (pass/fail per step, what could not be verified) in the project `log.md` (append only).
Automated checks that must be green first: `node office/check-syntax.js` and `node --test office/test/*.test.js` (also run by CI on ubuntu + windows, Node 22).

## Secret price file lock (2026-12-09)
Only finance and the manager chat (`secret: true` in `runOnce`) may read `company/pricing-internal.json` / `owner-margin.json`.
Every other run gets the `guard.js` hook (now also on Bash: no `..`, absolute paths, `~`, `$`, backticks, no secret names), a Read/Edit/Write deny rule,
and no `cat/type/head/tail/grep/git log/git diff`. Known limit: a node/python script written by an employee could build the path itself; the repo file holds placeholder numbers only, real ones stay on the owner's machine.

## Self-improve mode (monitoring officer)
- `office/selfimprove.js`: monitoring fixes code inside a scratch copy (no `office/data`, `.env`, `node-runtime`, `pricing-internal.json`; own throwaway git). Shell = guard allowlist `QUAD_GUARD_SELF_IMPROVE=1` (node --test, check-syntax, git status/diff only). The SERVER then runs the tests in the copy (minimal env, async) and diffs it against hashes taken at start.
- Nothing is auto-applied by default (option `autoFiles` in createSelfImprove is empty): every verified fix becomes `needs_approval` with diff + test result, applied only by the owner's button in the Projects page (`/api/self-improve/<id>/decision`; refuses if the real file changed meanwhile). Red tests, stale files, deletions: never applied. Risky code is not even executed by the office.
- Triggers: manager action `self_improve`, button on failed projects, `POST /api/self-improve`.
- Residual risk (documented): `node --test` runs agent-written code with the user's rights (no OS sandbox); the office does not execute code with process/network reach itself, but the agent's own test runs can. `pricing.test.js` is skipped in the copy.

## Paperclip integration (2026-12-11)
Done: `COMPANY.md`, `.paperclip.yaml`, `AGENTS.md` (PR 59), `office/paperclip-bridge.js` (PR 60), `pipeline.js` + `server.js` `/api/paperclip/status` + UI pill `office/static/paperclip.js` (PR 61), edge-case hardening (AGENT_RE, null-prototype maps, off-origin guard, empty-error bodies, note coercion, GET-only status). Default engine stays `local`.

### Live Verification Checklist (P-002) — not yet run against a real Paperclip
1. Start Paperclip: `npx paperclipai test-drive` or `npx paperclipai onboard --yes` (Node 24.11+).
2. Start QUAD with `QUAD_ENGINE=paperclip` (and `PAPERCLIP_URL=http://127.0.0.1:3100`).
3. Confirm `GET /api/paperclip/status` returns connected and the UI pill updates.
4. Run a minimal P-002 project intake -> backend -> qa; verify Bash commands run inside `projects/P-002/workspace/` and `pricing-internal.json` stays blocked for code agents.

### Live results 2026-12-11 (real paperclipai 2026.1207.0, Linux cloud container, Node 24.11.1, `paperclipai up`)
- Verified: `/api/health`; QUAD `GET /api/paperclip/status` with `QUAD_ENGINE=paperclip` returned 200, `engine=paperclip`, `health.ok=true`, `Cache-Control: no-store`, `nosniff`.
- Mismatch found and fixed: the bridge's `/api/tasks`, `/api/projects/:id/tasks`, `/api/tasks/:id/approval`, `/api/budgets` do not exist. Real API is company-scoped with a board bearer key: issues (`/api/companies/:c/issues`), projects, `/api/issues/:id/approvals` + `/api/approvals/:id/approve|reject|request-revision`, `/budgets/overview`. Bridge rewritten (agent role carried as `[agent]` title prefix); submit, status listing, approve/edit(request-revision) and budgets were exercised live and worked.
- NOT verified: the actual `intake -> backend -> qa` agent run, Bash inside `projects/P-002/workspace/`, and pricing-internal blocking under Paperclip. The cloud container has no Claude credentials and no Paperclip agents/adapters were created, so no agent could execute. Next: on the laptop, `paperclipai onboard`, sign in Claude, create agents, then re-run steps 4.

## Parallel departments, one owner, direct handoffs (2026-12-14)
- `office/pipeline.js` is now a dependency scheduler: each stage has `deps` and starts as soon as they are done/skipped. Parallel waves: uiux || architecture, database || frontend (both after the approved prototype), sales || account-manager. Developers still wait for the owner's prototype approval; all gates unchanged (quote, uiux, launch, invoice, review/qa after max loops, skills). A gate opens only when nothing is running, collecting every stage waiting for the owner (one approval button). If one parallel stage fails, the others finish, then the project stops.
- One responsible owner agent per project: `status.json.owner_agent` (default `orchestrator`, any valid agent id kept). It announces parallel waves, gates, fix loops, failures and done in its own chat. No extra model calls.
- Direct handoff: employees read `handoff/*-to-<me>.md` and write `handoff/<me>-to-<colleague>.md` in the project folder (all employees except finance, which sees secret floors). The office lists them in `status.json.handoffs`.
- UI: Projects card shows owner, the departments running in parallel and the handoff count (`/api/projects` fields `owner_agent`, `parallel`, `handoffs`). Tests: `office/test/parallel.test.js`.

## Project board + model hub (2026-12-14)
- PR 84: `office/board.js` (speech-act handoff header act/hops/needs_human, hop-cap/refuse escalation to the owner agent, `board.md` written only by the office, per-employee `memory.md`), Flow tab (`/api/flow`, offline SVG `static/flow.js`), `docs/MANAGEMENT-FLOW.md`. Reference munder-difflin is MIT; nothing reused.
- Model hub: `office/providers.js` HTTP providers nvidia/openai/gemini/opencode (own key file each, token store), `fallback` order in `agent-providers.json`, a provider without a key routes to the next fallback then Claude Haiku (changed from "error"). `docs/MODEL-HUB.md`.

## Munder-style architecture (2026-12-15, PRs 92-96)
- Only `.claude/agents/coordinator.md` exists (Read/Glob/Grep); the 15 old roles are hiring presets in `templates/roles/` (pipeline falls back there). Coordinator never executes work (`guard.js` exit 2 on Write/Edit/Bash/PowerShell when `QUAD_AGENT_ROLE=coordinator`).
- `office/roster.js` (`office/data/roster.json`) hire/update/fire; 3D office shows only roster agents. `office/hive.js`: `hive/<id>/{inbox,outbox,memory.md}`, `hive/tasks.json`, `blackboard.md`, `events.jsonl`, SSE `hive_msg`.
- `office/coordinator.js` replaced manager.js/replyqueue/meetings (`/api/chat/coordinator`, `/api/chat/manager` alias; meetings return 410). Only actions: hire_agent, assign_skill, assign_tool, create_task, dispatch_task (never to coordinator), ask_owner. Projects start only from the Projects tab; typed gate words still work. Persistent sessions in `office/data/sessions.json` (`--resume`).
- Skills search/assign, per-agent MCP (`office/data/mcp-<id>.json`, figma token encrypted), shared memory search (secrets excluded), breaker limits (`office/data/limits.json`), Telegram (redacted), preview/export.
- UI: coordinator chat with Ask Me cards, Focus Mode (`focus.js`), drawers (`drawers.js`), safe `GET /api/file-preview`. No innerHTML anywhere in `office/static`. Tests: `office/test/munder-arch.test.js`.
- Never run against the real `claude` CLI in tests (stub only): verify `--resume` and mic/voice on the laptop.
