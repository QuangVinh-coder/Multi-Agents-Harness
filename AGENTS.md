# AGENTS.md

Operational guidance for coding agents working in **Multi-Agents-Harness** (a custom multi-agent harness derived from Agent Orchestrator commit `3bb5062fc20b`; see [NOTICE](NOTICE) and [LICENSE](LICENSE)). Keep changes surgical, match the Go daemon / SQLite CDC / React supervisor architecture, and respect every boundary below.

## Owner communication & documentation language

- **Chat with Owner:** Reply concisely in plain language — in **Vietnamese** whenever the Owner writes in Vietnamese — grounded in what the Owner actually sees and experiences in the app. Avoid dumping raw function names, internal routes, or jargon without explaining their practical impact. For each proposed item or change, structure it briefly as: **Current problem** (real symptom/gap) → **Expected outcome** (visible result after the fix) → **Decision needed** (clear trade-off + recommended default), and end decision prompts with a short 1-line summary.
- **Markdown files (`.md`):** Write and maintain all active Markdown documentation, roadmaps, rules, skills, and progress/findings logs in **English** (keeping historical files under `docs/archive/`, `docs/plans/`, `docs/research/`, and `docs/owner_review/` as-is unless explicitly updated).

## Repo layout

- `backend/`: Go daemon, Cobra `ao` CLI, loopback HTTP/SSE/WS API, SQLite storage (`goose` migrations + `sqlc`), `harnessloop` Unified DAG orchestration (`Coordinator`, `unified_runner`, `studio_dag`, `runner`, `worktree_diff`, `watchdog`), `packs/` (Declarative Domain Packs), `review` launcher, `session_manager`, GitHub SCM/Tracker, Cua, and 3 supported agent/reviewer/chatdriver adapters (`claude-code`, `codex`, `agy`).
- `frontend/`: Electron + React supervisor wired to the daemon through the generated typed client (`frontend/src/api/schema.ts`) and Harness Board/Inspector/Settings UI (`HarnessGrantPanel`, `HarnessUnifiedRunBar`, `HarnessUnifiedRunPopover`, `HarnessBatchTracePanel`, `HarnessRoleRoutingSection`, `harness-grant-api.ts`). Treat it as a thin supervisor/UI surface; do not move daemon logic into it.
- `scripts/`: Dev launcher (`scripts/dev-harness.ps1`), guarded test runner (`scripts/guarded_run.py`), migration helper, and boundary/CI scripts.
- `docs/`: Core architecture & backend/CLI references, ADRs (`docs/adr/`), Harness plans/research/UAT records (`docs/plans/`, `docs/research/`, `docs/owner_review/`), and archived V1–V2 planning/progress logs (`docs/archive/`).
- `.agents/`: Repository-local Harness rules (`.agents/rules/`) and agent skills (`.agents/skills/`).
- `packages/`, `contracts/`, `test/`: Workspace packages (`product-ui`, `shared`), `contracts/session-start-interface.json`, and external smoke/e2e assets. *(AO Cloud, `packages/mobile`, `packages/cloud-client`, `packages/ao*`, GitLab, phone simulators, PostHog, Sentry, and 41 unused AI adapters have been pruned.)*

## Commands

From the repo root unless noted (on Windows PowerShell, set `$env:GOTOOLCHAIN = "auto"` and `$env:HARNESS_ENABLE_AGY_ACCOUNTS = "0"`):

```powershell
# Launch Multi-Agents-Harness locally (isolated data dir, POL-02 enabled)
.\scripts\dev-harness.ps1            # Electron desktop app
.\scripts\dev-harness.ps1 -Web       # Go daemon (ao-spike.exe serve) + Vite web UI (sets VITE_AO_API_BASE_URL to connect to the real daemon instead of mock preview data)
```

```bash
npm run lint                         # backend go test ./... (guarded, needs Python 3) + golangci-lint v2.14.0
npm run frontend:typecheck           # frontend TypeScript check
npm run sqlc                         # regenerate backend/internal/storage/sqlite/gen from queries/schema
npm run api                          # regenerate OpenAPI spec + frontend TS types (see API contract changes)
```

Guarded test runs (Windows): start every `go test`, `vitest`, mutation, or `-overlay` run with `python scripts/guarded_run.py -- <command>`, one at a time. Hitting a limit is a FAIL to investigate; never raise a limit to get a green result.

Backend checks (run inside `backend/` with `GOTOOLCHAIN=auto`):

```bash
go build ./...
go build -o ../ao-spike.exe ./cmd/ao
go test -count=1 ./internal/storage/sqlite/store -run TestHarness
go test -count=1 ./internal/harnessloop/...
go test -count=1 ./internal/httpd/controllers -run TestHarness
go test -count=1 ./internal/daemon/... -run TestHarness
go test -count=1 ./internal/httpd -run TestEvents
go test -count=1 ./internal/skillassets/...
go vet ./...
```

Frontend checks (run inside `frontend/`):

```bash
npm run typecheck                    # npx tsgo --noEmit
npm test                             # npx vitest run --config vite.renderer.config.ts
npx vite build --config vite.renderer.config.ts
npm run build
```

When showing or demoing frontend changes from an AO-managed session, `ao preview [url]` is strictly for quick in-session demos — it **never** replaces Gate G10 `REAL_RUNTIME` verification against real `ao-spike.exe` + real Electron desktop app for Electron/preload/IPC/UI changes (or live `ao-spike.exe` for pure daemon/HTTP/CLI changes). For launching or troubleshooting the real Electron app in an isolated worktree, follow [.agents/skills/ao-desktop-dev/SKILL.md](.agents/skills/ao-desktop-dev/SKILL.md) and always isolate data with `AO_DATA_DIR` (never touch the user's real `~/.ao` data).

## Where to look first

- [README.md](README.md): Project overview, features, and local quickstart.
- [todo.md](todo.md): Single source of truth for the Harness master roadmap, milestones (Milestones 1–4), and active checklist.
- [findings.md](findings.md): Verified P1 gaps and resolved/preserved invariants (regression guard list).
- [progress.md](progress.md): Active engineering, test, and `REAL_RUNTIME` handoff log (from Milestone 1/2 onward; V1–V2 history archived in `docs/archive/`).
- [docs/architecture.md](docs/architecture.md): Backend mental model, lifecycle, persistence/CDC, and status derivation.
- [docs/backend-code-structure.md](docs/backend-code-structure.md): Go backend package ownership rules.
- [docs/cli/README.md](docs/cli/README.md): Thin Cobra CLI design over daemon HTTP.
- [docs/development.md](docs/development.md), [docs/daemon-environment.md](docs/daemon-environment.md), [docs/stack.md](docs/stack.md): Local dev setup, environment variables, and stack details.
- [DESIGN.md](DESIGN.md) & [ICONS.md](ICONS.md): UI design system and editorial icon rules (read before visual/UI changes).
- [docs/coding-examples.md](docs/coding-examples.md): Concrete Write/Avoid examples for Go and TypeScript (full explicit names with zero abbreviations, plain straightforward control flow, business numbers, scoped dedup, stored/wire names) and the **Comment standard** for readers who have only the code. Read before writing, editing, or reviewing code; comment breaches listed there are fixed before PASS, the other topics are `ADVISORY` unless contract-required or causing a bug.
- [CLAUDE.md](CLAUDE.md): Compatibility pointer for Claude Code.

Key code entry points:

- Harness orchestration loop & packs: `backend/internal/harnessloop/` (`coordinator_*.go`, `unified_runner.go`, `studio_dag.go`, `studio_impact_audit.go`, `runner.go`, `worktree_diff.go`, `watchdog.go`) and `backend/internal/packs/`.
- Harness daemon wiring: `backend/internal/daemon/daemon.go`, `harness_wiring_*.go`, `harness_first_turn.go`, `harness_workplace*.go`, `chat_launch_check.go`.
- QA / CTO reviewer launcher & prompts: `backend/internal/review/` (`launcher.go`, `prompt.go`, `prompt_studio*.go`).
- Session prompts & lifecycle: `backend/internal/session_manager/` (`manager.go`, `prompt.go`, `skill_bridge.go`).
- CLI commands: `backend/internal/cli/*.go` (including `harness_review.go`, `spawn.go`).
- HTTP controllers & DTOs: `backend/internal/httpd/controllers/` (including `harness_grants.go`, `harness_review.go`, `harness_unified_runs.go`, `harness_packs.go`, `harness_studio*.go`, `dto.go`).
- Services, domain, ports: `backend/internal/service/`, `backend/internal/domain/`, `backend/internal/ports/`.
- SQLite migrations, queries, stores, generated code: `backend/internal/storage/sqlite/` (`migrations/`, `queries/`, `store/harness_*.go`, `gen/`).
- Embedded runtime CLI skills: `backend/internal/skillassets/` (`using-ao/`, `bug-triage/`).

## Coding conventions

- Keep every change surgical and directly tied to the task. Avoid drive-by cleanup, broad renames, formatting churn, speculative abstractions, and unrelated refactors.
- Follow existing Go package boundaries. CLI code calls daemon HTTP routes through shared CLI client helpers; it must not open SQLite, spawn runtimes, or call adapters directly.
- **Pre-Execution 1-Hop Impact Check:** Before editing any file, read `L1..EOF` + 1-hop callers/callees and check cross-cutting impact (DTO/OpenAPI/TS, SQLite tx/CDC, mutex/cleanup, Git branch `!= main/master`, `ProtectedVerificationGlobs`).
- **Linked Places:** Before editing and again before the final report, search the whole repository, not only your write scope, for every value, name, or key you change, the folder name of every file you add, rename, or remove, and a neighbour of every entry you add to a list (skip `Library/`, `node_modules/`, `bin/`, `obj/`, and other build or cache folders). Update each place that your change breaks or leaves out of step. If it is outside your scope or protected, never stay silent: write `LINKED CHANGE LEFT: file:line - what breaks - who must change it` in the final report or summary, but leave out old defects that your change does not touch. Planners set write scopes from this search, and reviewers repeat it.
- Mirror response/request DTOs in the CLI instead of importing HTTP controller packages into CLI code.
- Return CLI usage errors as `usageError` (exit 2); runtime/daemon failures exit 1 (`3`: unknown catalog action, `4`: grant/token refused, `5`: waited session asks for input, `124`: wait timed out).
- Preserve API error envelopes and request IDs when surfacing daemon errors.
- Pass `context.Context` as the first argument for I/O or blocking functions.
- Never hold SQLite `writeMu` or open transactions while waiting on external processes, reviewer cleanup, or agent turns; verify state transitions inside short atomic transactions.
- **Smart `L1..EOF`, File-Size Ceilings & No Keyhole Auditing:** Read investigated, answered (`Side Question`), edited, or audited source, test, contract, and plan files continuously from `L1..EOF` (+ 1-hop callers/callees/partials) — **do not pass arbitrary sub-800-line `StartLine`/`EndLine` slices** (e.g. `#L1-120`, `#L70-130`); omit `StartLine`/`EndLine` on the first `read_file` call so files `<= 800` lines are read whole in one call, and paginate sequentially in 800-line chunks to `EOF` only when larger. Never certify `PASS` from partial line slices (`Keyhole Auditing` = `BLOCKED`). Keep new source/doc files targeting **`<= 500` lines** with a hard **`<= 800`-line ceiling** (`.agents/**/*.md` `<= 600` lines). Exempt auto-generated files (`frontend/src/api/schema.ts`, `backend/internal/httpd/apispec/openapi.yaml`, `backend/internal/storage/sqlite/gen/*`, lockfiles). When adding **`> 30` lines** or a new feature/handler to a file **`>= 700` lines**, you **MUST** extract the extension into a focused sibling file (`Step 0 Split`, `0` behavior change, preserving public signatures/re-exports) instead of bloating the legacy file.

## Testing policy (mandatory 2-layer verification & permanent CI tests)

Every bug fix or behavior change requires **2-layer verification** (never substitute Layer 1 for Layer 2):
- **Layer 1 (Isolated):** Compile/build + targeted unit/integration tests + Anti-Mock (`total > 0`, `0` skip/only/UAT-mock).
- **Layer 2 (`REAL_RUNTIME` UAT E2E — Surface-Locked):** Mandatory for any UI/UX, Orchestrator/DAG, Board/Inspector/Settings, Daemon, Packs/AccessGate, or CLI/IPC change — verify Electron/preload/IPC/desktop UI changes on real `ao-spike.exe` + **real Electron desktop app** (never downgrade to `-Web`/browser or `ao preview`), and verify pure daemon/HTTP/CLI/Pack changes live against real `ao-spike.exe` on an isolated `AO_DATA_DIR` (`POL-02`), on the exact integrated build (no F5). Both Verifier and Coordinator/Orchestrator MUST visually inspect every captured screenshot (`read_file`) and live daemon/SSE log (existence/`sha256` alone = `BLOCKED`), capture BOTH GREEN valid flows and RED Negative Proof rejections, and deliver an Owner visual report embedding screenshots, scenario table, and live HTTP/log excerpts. Missing Layer 2 = **`BLOCKED`** (never report `PASS`).
- **2-Way Proof (`Negative Proof` + `Positive Regression Proof`) & Zero-Scan Fail:** Every guard/verifier must prove BOTH failure on an injected violation (Negative Proof -> RED) AND pass on a valid baseline sample (Positive Regression Proof -> GREEN, preventing self-blocking rules); any check scanning `0` files or running `0` tests is **FAIL**.

Add or extend a permanent regression test (failing RED before the fix and passing GREEN after) for every bug fix or behavior change covering security/auth/sandbox boundaries, data/worktree/SQLite/merge safety, concurrency/races (`-race`), core Harness orchestration/state machines (`QARoundID`, revision fencing, restart recovery, Unified DAG / unattended locks), or primary user journeys. Omit a new test only when the Go compiler, `tsgo`, linter, or an existing test already reproduces and catches the exact failure. Extend an existing test file instead of creating one-test file sprawl. Add `// @vitest-environment node` at the top of pure-logic `.test.ts` files that do not touch the DOM.

## Hard rules and boundaries

- **`POL-02` (Antigravity account boundary):** Keep `HARNESS_ENABLE_AGY_ACCOUNTS=0` by default (`backend/internal/daemon/daemon.go`). Never read local Antigravity OAuth token files directly (`os.read == 0`).
- **Read-only QA, CTO & `READ_ONLY` audit boundaries:** QA and CTO sessions must run in adapter-enforced read-only mode on the 3 supported reviewer adapters (`codex --sandbox read-only`, `agy acp --sandbox --mode plan` / read-only policy, `claude-code`); if an adapter cannot guarantee read-only enforcement, fail closed to `NEEDS_YOU`. Prompts in `backend/internal/review/prompt.go` are adapter-aware (`agy`/`claude-code` use built-in read/search tools only with no shell commands; `codex` uses read-only inspection commands only inside `--sandbox read-only`, never edits, compilers/test runners, or outbound HTTP). `READ_ONLY` audit sessions clamp metadata and launch permissions away from `bypass-permissions` (`default`) and render a non-editable `Read-only` composer badge even when global `Full Access` is enabled.
- **Git, secrets & process safety:** Zero AI agents (including worktree workers) may run `git commit`, `git push`, or global `git reset` without explicit Owner approval (hidden checkpoints belong strictly to the Go daemon; never enforce artificial mid-turn token/% cutoffs on a progressing green node). Never force-delete dirty registered worktrees, never commit, merge, create or switch a branch, or change the staging area in the Owner's project folder during a run (its tasks only write files there, one after another, on the checked-out work branch), never read `.env` or print/log raw `HARNESS_LEASE_TOKEN` or `.dev.vars`, and terminate only run-owned child processes (matching PID + start time), leaving Owner-opened apps untouched.
- **Loopback listener:** The daemon's primary listener stays bound to `127.0.0.1` and unauthenticated. Opt-in agent/harness tokens (`Authorization: Bearer aoa_...`, `AO_TOKEN`, or `Grant.Harness`) are enforced by `backend/internal/httpd/access_gate.go`; callers without a token remain unrestricted on loopback.
- **Opt-in LAN listener (Connect Mobile):** Binds `0.0.0.0` only when explicitly enabled, behind bearer-password `authMiddleware`, excluding loopback-only control routes. Exactly two routes are exempt: `GET /api/v1/identity` ([ADR 0003](docs/adr/0003-unauthenticated-identity-probe.md)) and `POST /hooks/{key}` ([ADR 0007](docs/adr/0007-unauthenticated-automation-hook.md)). See [ADR 0001](docs/adr/0001-lan-listener-for-mobile.md) and [ADR 0008](docs/adr/0008-remote-computer-use.md).
- **Offline exception:** `ao triage` reads bounded diagnostics without starting the daemon or opening SQLite.
- **Derived status:** Do not store derived/display session status; compute it from durable facts (`activity_state`, `is_terminated`, PR/check/review facts, Harness grant/review state) at read time. Do not treat failed/unknown runtime probes as proof a session is dead.
- **SQLite migrations & codegen:** Never modify already-merged SQLite migrations. Create new migrations with `npm run migration:create -- <snake_case_name>` and append them to `shippedMigrations` in `backend/internal/storage/sqlite/migrate_burned_versions_test.go`. Do not hand-edit `backend/internal/storage/sqlite/gen/*`; update `queries/` or migrations and run `npm run sqlc`.
- **SQLite CDC (`change_log`):** Upstream table changes come from DB triggers; Harness events (`harness_grant_updated`, `harness_review_updated`, `harness_full_auto_updated`, `harness_dag_updated`, `harness_contract_updated`, `harness_evidence_updated`, `harness_lease_updated`, `harness_memory_updated`, `harness_unified_run_updated`, `harness_trace_appended`) must be written atomically inside the same SQLite transaction via `InsertHarnessChangeLog` and streamed via `/api/v1/events`.
- **App state under `~/.ao` (or `AO_DATA_DIR`):** All daemon data, `running.json`, worktrees, and Electron `userData` (`~/.ao/electron`) must resolve under `~/.ao` (overridable via `AO_DATA_DIR`/`AO_RUN_FILE`). Do not commit local run state, binaries (`ao-spike.exe`), daemon data, worktrees, or credentials.

## API contract changes

The daemon API is code-first. Edit the Go sources, then regenerate OpenAPI and frontend TypeScript types:

- **Sources:** `backend/internal/httpd/controllers/dto.go` and `backend/internal/httpd/apispec/specgen/build.go`.
- **Regenerate:** `npm run api` (runs `npm run api:spec` → `backend/internal/httpd/apispec/openapi.yaml`, then `npm run api:ts` → `frontend/src/api/schema.ts`).
- **Verify:** `cd backend && GOTOOLCHAIN=auto go test ./internal/httpd/...` and `cd frontend && npm run typecheck`.

Keep regenerated `openapi.yaml` and `frontend/src/api/schema.ts` synchronized together with Go API changes for explicit Owner commit approval.

## Harness skills & rules (Mandatory Role Routing)

Repository-local rules (`.agents/rules/`) are the **single source of truth** for Harness policies and gates; skills (`.agents/skills/<skill-name>/SKILL.md`) are concise step-by-step operational playbooks. Because `codex` and `claude-code` do **not** automatically load `.agents/rules/` or repository `.agents/skills/`, every agent session MUST explicitly read its role's files (`L1..EOF`) before taking action (and the Go daemon injects these exact paths into Harness prompts):

| Role / Task | Mandatory Rules (`L1..EOF`) | Mandatory Skills (`L1..EOF`) |
| --- | --- | --- |
| **Orchestrator / Lead** | [.agents/rules/harness-company-workflow.md](.agents/rules/harness-company-workflow.md), [.agents/rules/harness-review-scorecard.md](.agents/rules/harness-review-scorecard.md) | [.agents/skills/agent-orchestrate/SKILL.md](.agents/skills/agent-orchestrate/SKILL.md) |
| **Executor / Specialist** | [.agents/rules/harness-execution-contract.md](.agents/rules/harness-execution-contract.md) | [.agents/skills/agent-plan-executor/SKILL.md](.agents/skills/agent-plan-executor/SKILL.md) *(plus [.agents/skills/ao-desktop-dev/SKILL.md](.agents/skills/ao-desktop-dev/SKILL.md) for Electron/UI work, or [.agents/skills/bug-triage/SKILL.md](.agents/skills/bug-triage/SKILL.md) for bug reports)* |
| **Independent QA (`SPEC_QA` / `QA_VERIFIER` / `INTEGRATED_UAT`)** | [.agents/rules/harness-review-scorecard.md](.agents/rules/harness-review-scorecard.md), [.agents/rules/harness-execution-contract.md](.agents/rules/harness-execution-contract.md) | [.agents/skills/agent-qa-tester/SKILL.md](.agents/skills/agent-qa-tester/SKILL.md) |
| **CTO / Scorecard Reviewer** | [.agents/rules/harness-review-scorecard.md](.agents/rules/harness-review-scorecard.md), [.agents/rules/harness-company-workflow.md](.agents/rules/harness-company-workflow.md) | [.agents/skills/agent-review-scorecard/SKILL.md](.agents/skills/agent-review-scorecard/SKILL.md) |
| **Phase 5 `RED_TEAM`** | **FORBIDDEN** (never read `.agents/**`) | **FORBIDDEN** (`SurfaceManifest.json` only) |

Always keep `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), read [todo.md](todo.md), [findings.md](findings.md), and [progress.md](progress.md) before modifying code, and use conventional commit messages (`feat:`, `fix:`, `docs:`, `test:`, `chore:`) only after explicit Owner approval.
