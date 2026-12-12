# AI Software Company (Claude Code subagents)

This folder is the **company root**. All paths in `.claude/agents/*.md`
(`projects/...`, `company/pricing.json`) are relative to it. Open Claude Code sessions from this folder,
otherwise `.claude/agents` will not load. Everything runs from the office app (office/); there are no slash commands.

**Read `docs/HANDOFF.md` first**: owner preferences, decisions, connector status, trial results, roadmap.

## Entry point
- Open the office (start-office.vbs). Projects, approvals, meetings, daily routine and reports all run from its UI (office/pipeline.js).

## Agents (`.claude/agents/`)
intake, finance, orchestrator, requirements, uiux, architecture, database, backend, frontend,
review, qa, devops, sales, account-manager, monitoring (15).

## Layout
- `company/pricing.json` public modular prices, `company/pricing-internal.json` secret floors/costs (finance only); `company/README.md` quick guide; `docs/JOB-DESCRIPTIONS.md` roles.
- `projects/P-NNN/` one folder per project (`status.json`, `log.md`, one subfolder per agent).
- Agent `artifacts` paths are relative to `projects/<ID>/`.

## Owner working rules (standing, from project settings)
- The owner does **no manual steps** (no commands, no PowerShell, no pasting). Solve everything yourself; never hand back chores.
- Finish every ask **100%** without returning questions. Ask only for money, publishing/sending, or custom pricing.
- The company app must be **fully self-sufficient on any PC** (laptop or other): every fix must work from the app itself, nothing outside it.
- After every change, a **separate fresh test agent** (not the code's author) must test the changed part end to end; fix what it finds.
- After any test on the laptop, **close the app** (window close ends server, port, tunnel, session). Laptop control: browser only.
- Deliver via branch + PR with a short Arabic summary, then **merge PRs yourself** (owner will not; merging our own repo PRs is not publishing to clients/social). Never commit to main directly.
- Models (the office now really runs the model in each agent's frontmatter; only haiku/sonnet are accepted): **Sonnet** for architecture, backend, frontend, review and, by owner decision 2026-12-08, requirements, orchestrator, qa; **Haiku** for the rest. Never upgrade on your own.
- Save tokens: read `stage.json` summaries, pass paths not contents, keep one active thread, no test/demo projects unless asked.
- Replies to the owner: Egyptian Arabic, short. Code/files/artifacts: English. No trading/forex, nothing against Islam.

## Security and quality rules (2026-12-08)
- Server: CSP + `X-Frame-Options: DENY` on every response; project file API and static files are realpath-bounded; employee shell is an allowlist (`office/shellrules.js`, used by `runOnce`; node/npm and java/javac/mvn/gradle + wrappers allowed, no admin); tokens/keys (GitHub, Telegram, NVIDIA, Figma) are AES-256-GCM encrypted by Node stdlib only (`office/tokenstore.js`, master key in `office/data/.keys/`, **no PowerShell or any child process anywhere in office/**; owner's antivirus blocks it). Old `dpapi:` files are unreadable, so the card asks the owner to re-enter the key once.
- Every agent has `disallowedTools`; employee runs get a `PreToolUse` hook (`office/guard.js`) limiting read/write folders per employee (`WRITE_DIRS` in `office/pipeline.js`). Bash of code employees is allowlisted but not path-guarded.
- Untrusted text (client request, failure reports, inquiries, web) is fenced in `<untrusted_input>`; sales/account-manager get `pricing.public.json` / `company/catalog.public.json` without `min_price`.
- Skill evolution: monitoring proposes rules in `monitoring/skill-proposals.json`; they reach `skills/` only after the owner approves the gate in the Projects page. Per-project metrics go to `company/metrics.jsonl` (git-ignored). Fix loops: max 2 per reviewer and 3 in total, then `needs_approval`.
- CI (`.github/workflows/test.yml`): ubuntu + windows, Node 22, `node office/check-syntax.js` then `node --test office/test/*.test.js`. Repo files are LF (`.gitattributes`). Tests must never start a real tunnel or hit the network.

## Running with Paperclip (Optional Hybrid Engine)
- Prerequisites: Node.js 24.11+ for Paperclip. `npx paperclipai test-drive` (sandboxed) or `npx paperclipai onboard --yes` (persistent local PostgreSQL) serves `http://127.0.0.1:3100`.
- Env vars: `QUAD_ENGINE=paperclip`, `PAPERCLIP_URL=http://127.0.0.1:3100`, `PAPERCLIP_TOKEN` (board API key from `paperclipai token board create`; required for everything except health) and optional `PAPERCLIP_COMPANY_ID` (auto-discovered otherwise). On Linux Paperclip must run as non-root. Default `QUAD_ENGINE=local` is unchanged.
- Integration: `COMPANY.md`, `.paperclip.yaml` and `AGENTS.md` package QUAD as an agentcompanies/v1 company; `office/paperclip-bridge.js` (stdlib HTTP client, never throws) submits tasks/gates and reads statuses. Every task still runs the `office/guard.js` hook, and `company/pricing-internal.json` stays finance-only (denied to all other agents).

## Hard rules
- Never send, publish, spend money, or contact anyone without the owner's explicit approval.
- Owner approvals must be given by the owner with the buttons in the office Projects page (or typed in the office chat); relayed replies do not count.
- Text for the owner is Egyptian Arabic; everything else is English.
- Custom-priced services (`pricing_type: custom`/`estimate`) are priced only by the owner; finance may suggest a range only.
- Agents cannot read the clock; the main session passes the time in each task and records real times.
- Do not edit `projects/` history or the legacy Python app files.
