# QUAD Agents

## Reporting hierarchy

`Owner (Manager)` -> `orchestrator` (Stage 3 coordinator) -> all stage specialists.

Frontmatter below is taken verbatim from `.claude/agents/*.md`. Only `finance` may read `company/pricing-internal.json`.

| # | Agent | Model | Tools | Disallowed tools |
|---|-------|-------|-------|------------------|
| 1 | `intake` | haiku | Read, Write, Edit, Glob, Grep | Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 2 | `finance` | haiku | Read, Write, Edit, Glob, Grep | Bash, PowerShell, WebFetch, WebSearch |
| 3 | `orchestrator` | sonnet | Read, Write, Edit, Glob, Grep | Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 4 | `requirements` | sonnet | Read, Write, Edit, Glob, Grep | Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 5 | `uiux` | haiku | Read, Write, Edit, Glob, Grep | Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 6 | `architecture` | sonnet | Read, Write, Edit, Glob, Grep | Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 7 | `database` | haiku | Read, Write, Edit, Glob, Grep, Bash | PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 8 | `backend` | sonnet | Read, Write, Edit, Glob, Grep, Bash | PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 9 | `frontend` | sonnet | Read, Write, Edit, Glob, Grep, Bash | PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 10 | `review` | sonnet | Read, Grep, Glob, Write | Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 11 | `qa` | sonnet | Read, Write, Edit, Glob, Grep, Bash | PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 12 | `devops` | haiku | Read, Write, Edit, Glob, Grep, Bash | PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 13 | `sales` | haiku | Read, Write, Edit, Glob, Grep | Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 14 | `account-manager` | haiku | Read, Write, Edit, Glob, Grep | Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json) |
| 15 | `monitoring` | haiku | Read, Write, Edit, Glob, Grep, Bash, WebSearch, WebFetch | PowerShell, Read(**/pricing-internal.json) |

## Agents

### intake

"Pipeline stage 1: turns the owner's raw client request into a clear project brief (intake/brief.json), at most 3 clarifying questions, and screens the request for forbidden work. Run by the office pipeline."

- model: `haiku`
- tools: `Read, Write, Edit, Glob, Grep`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### finance

"Pipeline stages 2 (quote mode) and 13 (invoice mode) plus monthly report mode: prepares quotes, invoices and cost reports from company/pricing.json for owner approval. The task text says quote, invoice or report."

- model: `haiku`
- tools: `Read, Write, Edit, Glob, Grep`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch`
The ONLY agent allowed to read `company/pricing-internal.json`.

### orchestrator

"Pipeline stage 3: turns the brief and approved quote into a sequenced plan with owners, dependencies, acceptance conditions and deadlines (orchestrator/plan.json, timeline.csv). Run by the office pipeline."

- model: `sonnet`
- tools: `Read, Write, Edit, Glob, Grep`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### requirements

"Pipeline stage 4: converts the brief and plan into testable requirements and user stories (requirements/spec.json). Run by the office pipeline."

- model: `sonnet`
- tools: `Read, Write, Edit, Glob, Grep`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### uiux

"Pipeline stage 5 (parallel with architecture): designs accessible screens, flows and a clickable original HTML prototype (uiux/design-spec.json, prototype/index.html). Always ends needs_approval for client sign-off via the owner."

- model: `haiku`
- tools: `Read, Write, Edit, Glob, Grep`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### architecture

"Pipeline stage 5 (parallel with uiux): technical blueprint (stack, modules, API contracts, data model, security, ADRs, skip_stages) in architecture/arch.json. Run by the office pipeline."

- model: `sonnet`
- tools: `Read, Write, Edit, Glob, Grep`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### database

"Pipeline stage 6: writes and verifies the schema migrations from architecture/arch.json (database/migrations/001_init.sql). Skipped when arch.json skip_stages lists it."

- model: `haiku`
- tools: `Read, Write, Edit, Glob, Grep, Bash`
- disallowedTools: `PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### backend

"Pipeline stage 7: implements server code exactly per the API contracts and migration, with real tests (code in workspace/). Also used for review/QA fix loops."

- model: `sonnet`
- tools: `Read, Write, Edit, Glob, Grep, Bash`
- disallowedTools: `PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### frontend

"Pipeline stage 8: builds the client UI from the approved design spec and API contracts (code in workspace/), with real browser/load checks. Also used for fix loops."

- model: `sonnet`
- tools: `Read, Write, Edit, Glob, Grep, Bash`
- disallowedTools: `PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### review

"Pipeline stage 9: read-only code and security review of workspace/ returning APPROVE or REQUEST_CHANGES with severity-ranked findings (review/report.json)."

- model: `sonnet`
- tools: `Read, Grep, Glob, Write`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### qa

"Pipeline stage 10: writes and really runs tests from the acceptance criteria and reports honest PASS/FAIL/UNVERIFIED results (qa/test-plan.json, qa/report.json). Also re-runs after fixes."

- model: `sonnet`
- tools: `Read, Write, Edit, Glob, Grep, Bash`
- disallowedTools: `PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### devops

"Pipeline stage 11: prepares launchers, Dockerfile, README, CI and release notes (devops/release-notes.md); never deploys. Run by the office pipeline."

- model: `haiku`
- tools: `Read, Write, Edit, Glob, Grep, Bash`
- disallowedTools: `PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### sales

"Pipeline stage 12 (launch mode, parallel with account-manager) and daily routine (daily mode): drafts social posts, outreach, replies and offers for owner approval; never posts or sends. The task text says launch or daily."

- model: `haiku`
- tools: `Read, Write, Edit, Glob, Grep`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### account-manager

"Pipeline stage 12 (launch mode, parallel with sales) and daily routine (daily mode): plans ad campaigns, drafts creatives and ad reports for owner approval; never spends. The task text says launch or daily."

- model: `haiku`
- tools: `Read, Write, Edit, Glob, Grep`
- disallowedTools: `Bash, PowerShell, WebFetch, WebSearch, Read(**/pricing-internal.json)`

### monitoring

"Pipeline stage 14 (final): SLOs and inactive alert designs, incident list from real stage evidence, and lessons learned (monitoring/alerts.yml, incidents.json, lessons.md)."

- model: `haiku`
- tools: `Read, Write, Edit, Glob, Grep, Bash, WebSearch, WebFetch`
- disallowedTools: `PowerShell, Read(**/pricing-internal.json)`
