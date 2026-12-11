---
schema: agentcompanies/v1
name: QUAD
slug: quad
description: AI software company with a 15-agent SDLC pipeline and 3D virtual office.
---

# QUAD

QUAD is an AI software company run by 15 Claude agents (`.claude/agents/`) and a 3D virtual office (`office/`). The owner (Manager) approves every gate; agents never send, publish or spend on their own.

## 14-stage delivery pipeline

1. `intake` – turns the raw client request into a brief and screens forbidden work.
2. `finance` – quote (from `company/pricing.json`).
3. `orchestrator` – sequenced plan, owners, dependencies, deadlines.
4. `requirements` – testable requirements and user stories.
5. `uiux` + `architecture` – in parallel: design/prototype and technical blueprint.
6. `database` – schema migrations.
7. `backend` – server code.
8. `frontend` – client UI.
9. `review` – read-only code and security review.
10. `qa` – real tests and honest PASS/FAIL/UNVERIFIED report.
11. `devops` – launchers, Dockerfile, README, release notes (never deploys).
12. `sales` + `account-manager` – in parallel (launch mode): drafts for owner approval.
13. `finance` – invoice mode.
14. `monitoring` – SLOs, alert designs, incidents, lessons learned.

Daily routine mode: `sales` and `account-manager` run in `daily` mode (drafts only, owner approves).

## Company invariants

- `company/pricing-internal.json` is readable ONLY by `finance` and the owner. All other agents are strictly forbidden from reading it.
- Never require PowerShell to run any generated client product (`.cmd` and `.sh` launchers only).
- Forbidden work screening: reject forex/trading, gambling, interest-based (riba) products, or anything conflicting with Islam (`needs_approval`).
