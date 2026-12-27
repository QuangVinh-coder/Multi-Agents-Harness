# Multi-Agents-Harness

**Multi-Agents-Harness** is a local multi-agent coding orchestration system (each task works directly in the project folder, on the branch you have checked out, one writer at a time; only a task that names its own branch, an automation, a tracker issue, a fork, or a project with several repositories gets a separate Git worktree), built on a **Go daemon (`ao`) + SQLite CDC/SSE + Electron/React Kanban Board** architecture, derived from and extending `OrchestratorInc/agent-orchestrator` (base commit `3bb5062fc20b`, licensed under [Apache-2.0](LICENSE) — see [NOTICE](NOTICE)).

## Core Harness Capabilities

- **Focused, lean core:** Supports exactly **3 AI coding agents** (`Claude Code`, `Codex`, `Antigravity (agy)`), **GitHub**, **Connect Mobile**, and **Cua**; AO Cloud, GitLab, iOS/Android phone simulators, PostHog, Sentry, upstream auto-update fallback, and 41 unused AI adapters have been removed.
- **4-Role, 3-Tier Role Routing (`Settings -> Role Routing`):** Configures `Provider -> Model -> Effort` and fallback chains for `ORCHESTRATOR`, `EXECUTOR`, `QA` (filtered to adapters guaranteeing read-only enforcement), and `CTO`, inheriting along `App -> Project -> Session/Grant`, backed by 3 read-only MCP tools (`harness_role_configs_list`, `harness_grant_get`, `harness_review_get`).
- **2-Phase Assignment Grant (`PHASE_1 -> PHASE_2`):** Locks write scope (`AllowedFiles`), `base_revision`, approval code (`ownerOlId`), and the 4-role configuration upon approval. Also supports read-only audit sessions (`READ_ONLY` audit grant — automatically clamps permissions to `default` instead of inheriting `Full Access`, and renders a non-editable **`Read-only`** composer badge).
- **Automated Verification & Independent QA Loop (`LINT_TEST -> QA_REVIEW -> EXECUTOR_FIX`):**
  - Enforces `AllowedFiles` diff boundaries (staged, unstaged, untracked, deleted, and both rename paths) before `lint/test` and before `QA`.
  - Runs Owner-configured project-level `lintCmd` / `testCmd` / `realAppTestCmd` (serializing `realAppTestCmd` per `projectID` to prevent port/data collisions during parallel runs).
  - Launches a clean, **read-only** QA session (fail-closed adapter sandbox across all 3 supported adapters: `codex --sandbox read-only`, `agy acp --sandbox --mode plan`, `claude-code`; adapter-aware prompts — `agy`/`claude-code` use built-in read tools only with no shell commands, `codex` uses read-only inspection commands inside `--sandbox read-only`), returning a structured JSON verdict verified against the live Git revision.
  - Real-time worktree watcher after `QA_PASS`: automatically demotes cards from `Ready -> Needs you (STALE / re-verify required)` over SSE `/api/v1/events` on out-of-band edits; archives previous findings into `History`.
- **Automatic CTO Arbitration (`Escalation Cap = 2`):** After 2 consecutive `QA_FAIL` rounds, launches a read-only CTO session (`CTO_RUNNING`) with stagnation tracking (`CTOStagnationStats`, `HarnessMaxCTORetries = 3`) to decide `RETRY_FIX`, `CTO_APPROVE`, or `ESCALATE_OWNER`.
- **4-Mode Unified DAG & Declarative Domain Packs (`V2` + Milestone 1):** 4-mode Orchestrator chat (`Chat` / `Quick` / `Standard` / `Full Studio`, with `Step` / `Overnight` exclusively in `Full Studio`) synced with the unified Board run bar (`HarnessUnifiedRunBar` / `HarnessUnifiedRunPopover`, preserving `/harness-full-auto/*` compatibility aliases); YAML-based domain packs (`backend/internal/packs/`: `generic`, `go-daemon`, `unity-3d-studio` + `.agents/packs/*.yaml` overrides); one shared project folder for all tasks of a run, one writer at a time, and no worker file edit outside it (`InPlaceBranchLease` + Hardware Mutexes); Phase 2 `SPEC_QA` Pre-Execution Impact Audit; 5 V2 Anti-Bypass Hinges + Security Decision #6 (`ProtectedVerificationGlobs`, external Holdout suite, server-derived evidence `producer`, `BLOCKED_WITH_EVIDENCE`, `SliceLimits`); append-only `Batch Trace` & `Replay`; and safe daemon restart recovery.
- **`POL-02` Protection:** Antigravity account polling/management (`ProviderAgy`) stays disabled by default (`HARNESS_ENABLE_AGY_ACCOUNTS=0`), never reading local Antigravity OAuth token files on disk.

## Local Quickstart (Windows PowerShell)

### Prerequisites
- Go toolchain (`GOTOOLCHAIN=auto` fetches the version pinned in `backend/go.mod`)
- Node.js 24+ and npm
- Python 3.10+, reachable as `python` (for the guarded test runner and `npm run lint`)
- Git and at least one authenticated supported coding agent CLI (`claude-code`, `codex`, `agy`)

### One-Command Launch (`scripts/dev-harness.ps1`)

The launcher sets `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), `GOTOOLCHAIN=auto`, and an isolated data directory `%LOCALAPPDATA%\Multi-Agents-Harness-Dev` (overridable via `-DataDir`):

```powershell
# Launch the Electron desktop app
.\scripts\dev-harness.ps1

# Launch Web mode (Go daemon ao-spike.exe serve + Vite UI at http://127.0.0.1:5173; sets VITE_AO_API_BASE_URL to connect to the real daemon instead of mock preview data)
.\scripts\dev-harness.ps1 -Web
```

## Build & Verification

Start every test run on Windows through `scripts/guarded_run.py`, one at a time. It ends a run at 128 processes, 12 GB of memory, or 20 minutes, so a broken test cannot take the computer down. Outside Windows it runs the command unchanged.

### Go Backend (from `backend/`, with `$env:GOTOOLCHAIN = "auto"`)

```powershell
go build ./...
go build -o ..\ao-spike.exe ./cmd/ao
python ..\scripts\guarded_run.py -- go test -count=1 ./internal/storage/sqlite/store -run TestHarness
python ..\scripts\guarded_run.py --timeout 30m -- go test -count=1 -timeout 28m ./internal/harnessloop/...
python ..\scripts\guarded_run.py -- go test -count=1 ./internal/httpd/controllers -run TestHarness
python ..\scripts\guarded_run.py -- go test -count=1 ./internal/daemon/... -run TestHarness
python ..\scripts\guarded_run.py -- go test -count=1 ./internal/httpd -run TestEvents
python ..\scripts\guarded_run.py -- go test -count=1 ./internal/skillassets/...
```

### React / Electron Frontend (from `frontend/`)

```powershell
npm run typecheck
python ..\scripts\guarded_run.py -- npm test -- src/renderer/components/HarnessUnifiedRunBar.test.tsx   # name the test files around your change
npx vite build --config vite.renderer.config.ts
```

`npm test` without file names starts the complete suite (more than 800 files). On Windows it can need more than the 20 minutes of the runner; CI runs it in parts.

### API & SQLite Codegen Sync (from repo root)

```powershell
npm run sqlc    # regenerate backend/internal/storage/sqlite/gen from migrations/queries
npm run api     # regenerate backend/internal/httpd/apispec/openapi.yaml and frontend/src/api/schema.ts
```

## Key Directory Structure

| Directory / File | Responsibility |
| --- | --- |
| `backend/internal/harnessloop/` | Core orchestration engine (`Coordinator`, `unified_runner`, `studio_dag`, `studio_impact_audit`, `runner`, `worktree_diff`, `watchdog`, `workspace_lease`) |
| `backend/internal/packs/` | Built-in Declarative Domain Packs YAML (`generic`, `go-daemon`, `unity-3d-studio`) & `.agents/packs/*.yaml` loader |
| `backend/internal/daemon/` | Daemon bootstrap, Harness/QA/CTO/merge/restart-recovery wiring, and `POL-02` guard |
| `backend/internal/review/` | Read-only launcher & adapter-aware prompts for QA (`HarnessQASpec`), CTO (`HarnessCTOSpec`), and Red-Team |
| `backend/internal/session_manager/` | Orchestrator/Worker system prompts, session lifecycle, and `skill_bridge` |
| `backend/internal/storage/sqlite/` | Migrations (`goose`), queries (`sqlc`), stores (`harness_*_store.go`), and CDC `change_log` |
| `backend/internal/httpd/` | REST API `/api/v1`, SSE `/api/v1/events`, `access_gate`, and OpenAPI spec |
| `backend/internal/cli/` | Thin Cobra `ao` CLI (including `ao harness-review`, `ao spawn --read-only`, `ao report`) |
| `backend/internal/skillassets/` | Embedded `using-ao` & `bug-triage` CLI instructions bundled into the daemon binary |
| `frontend/src/renderer/` | Kanban Board UI, `HarnessGrantPanel`, `HarnessUnifiedRunBar`, `HarnessUnifiedRunPopover`, `HarnessBatchTracePanel`, `HarnessRoleRoutingSection` |
| `.agents/` | Repository-local rules (`.agents/rules/`) and skills (`.agents/skills/`) for coding agents |

## Reference Documentation

| Document | Contents |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Development conventions, build/test commands, hard rules, and Harness rules/skills catalog |
| [todo.md](todo.md) | Master roadmap (Milestones 1–4) and active checklist |
| [findings.md](findings.md) | Architectural invariants & regression guard list (detailed 36-item V1–V2 archive in `docs/archive/`) |
| [progress.md](progress.md) | Active progress & `REAL_RUNTIME` verification log (V1–V2 history archived in `docs/archive/`) |
| [docs/architecture.md](docs/architecture.md) | Core Go daemon architecture, lifecycle, SQLite CDC, and derived status |
| [docs/backend-code-structure.md](docs/backend-code-structure.md) | Go backend package ownership boundaries |
| [docs/cli/README.md](docs/cli/README.md) | Thin `ao` CLI design and daemon route mapping |
| [docs/development.md](docs/development.md) | Local development environment setup |
| [docs/daemon-environment.md](docs/daemon-environment.md) | Daemon configuration environment variables |
| [docs/stack.md](docs/stack.md) | Underlying technology stack overview |
| [DESIGN.md](DESIGN.md) & [ICONS.md](ICONS.md) | UI design system and editorial icon guidelines |
| [docs/telemetry.md](docs/telemetry.md) | Internal UI event catalog (PostHog removed; retained for registry tests) |

## License & Attribution

Released under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for upstream attribution to `OrchestratorInc/agent-orchestrator` and modifications introduced by `Multi-Agents-Harness`.
