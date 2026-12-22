# Progress — Active Engineering & Verification Log (`Multi-Agents-Harness`)

- **Working branch:** `Vinh_dev` (`D:\Multi-Agents-Harness`)
- **Master roadmap (Single Source of Truth):** [todo.md](todo.md)
- **Architectural invariants & regression guards:** [findings.md](findings.md)
- **Archived V1–V2 history (2026-12-08 to 2026-12-22):**
  - Legacy plan: [docs/archive/task_plan-2026-12-v1-v2.md](docs/archive/task_plan-2026-12-v1-v2.md)
  - Detailed 36-item V1–V2 findings: [docs/archive/findings-2026-12-v1-v2.md](docs/archive/findings-2026-12-v1-v2.md)
  - V1–V2 verification log: [docs/archive/progress-2026-12-v1-v2.md](docs/archive/progress-2026-12-v1-v2.md)
- **Logging rules:** Keep this file concise (`<= 500` lines), recording only Milestone 1/2+ engineering progress, 2-layer verification evidence (`Layer A` isolated + `Layer B` `REAL_RUNTIME`), and handoff state. Preserve `POL-02` (`HARNESS_ENABLE_AGY_ACCOUNTS=0`); never run `git commit` or `git push` without explicit Owner approval.

---

## Current Baseline — Milestone 1 `[UAT COMPLETE & COMMITTED]` (`2026-12-22`)

- **Baseline commit on `Vinh_dev`:** `c3f4ad9` (`feat(harness): add 4-mode orchestrator unified run, live workspace context, impact audit, and zero-loophole rules`).
- **Completed scope (`1.1`–`1.6a` in [todo.md](todo.md)):**
  - 4-mode Orchestrator chat (`Chat` / `Quick` / `Standard` / `Full Studio`) synced with the Board (only `Full Studio` exposes `Step / Overnight`).
  - Live Git branch status, branch mismatch warning + 1-click `defaultBranch` switch, `Worktree <-> In-Place` toggle, protected-branch `HTTP 409` block, and 7 In-Place lifecycle fixes.
  - Phase 2 `SPEC_QA` Pre-Execution Impact Audit (persisted contract, injected into Executor/QA prompts, rendered in Inspector).
  - Hardened Harness V2 & `GameProject3D` rules, passed 2-layer verification (`vitest 21/21`, `tsgo`, `go test`, `REAL_RUNTIME` Playwright 5/5 cases, 8 real screenshots, HTTP `409` Negative Proof), and packaged the Electron Desktop App.
- **Minor follow-ups remaining from Milestone 1:**
  - `1.6b`: Owner commits 5 rule/pack files on `dev-studio-goblin-e2e` (`GameProject3D`) + [todo.md](todo.md) in Harness when ready.
  - `1.6c` *(optional minor UX)*: Hide the green `Restart Orchestrator` banner when a project has never opened an Orchestrator session.
- **Documentation, deduplication & role-guidance injection (`2026-12-22`):**
  - Archived legacy `task_plan.md`, the full 36-item `findings.md`, and V1–V2 `progress.md` logs (~106 KB) into `docs/archive/`; compacted [findings.md](findings.md) & [progress.md](progress.md); refreshed [README.md](README.md) & [AGENTS.md](AGENTS.md); translated all 12 active Markdown docs/rules/skills to English (`0` Vietnamese diacritics).
  - Deduplicated the 4 Harness skills (`.agents/skills/agent-*/SKILL.md`, ~40–47% leaner playbooks referencing `.agents/rules/` as single source of truth), tightened ambiguous `"or"` wording, synced `backend/internal/skillassets/bug-triage/SKILL.md` with `.agents/skills/bug-triage/SKILL.md`, and logged 3 newly audited codebase gates into [todo.md](todo.md) (`2B.1` / `2B.2`).
  - Added `backend/internal/harnessguidance/` and wired role-specific `.agents/rules/` + `.agents/skills/` prompt injection into `session_manager/prompt.go`, `harnessloop/studio_dag_specialist.go`, `review/prompt_studio*.go`, and `review/prompt_studio_adversarial.go` (strictly excluding `RED_TEAM`).
  - **Layer 1 (Isolated):** `go build ./...`, `go vet`, `internal/harnessguidance` (3/3 PASS), `internal/review` (PASS + `RED_TEAM` Negative Proof), `internal/session_manager` (PASS), `internal/harnessloop` (PASS incl. `TestStudioSpecialistInjectsExecutorRoleGuidanceInPhase3`), `internal/daemon` (PASS), `internal/skillassets` (19/19 PASS).
  - **Layer 2 (`REAL_RUNTIME`):** Built isolated `ao-verify.exe` (79.5 MB), started daemon on isolated port `41948` / `AO_DATA_DIR` (`POL-02`: `claude,codex`), registered temp repo via `ao project add`, spawned real `codex` chat worker `uat-guidance-1` with a non-leading prompt -> live Codex read `.agents/rules/project-uat-rule.md` (`MAGIC_TOKEN_UAT_7731`) and `.agents/skills/agent-plan-executor/SKILL.md` (`LIVE_CODEX_READ_CUSTOM_RULE=True`, `LIVE_CODEX_SAW_EXEC_SKILL=True`, `LAYER2_REAL_RUNTIME_PASS=true`), then cleaned up all temp files and processes.

---

## Next Phase — Milestone 2 (Safety, Recovery, Trusted Evidence & Real Web/Game Runs)

- **Top priority:** **Package 2A** (`2A.1`–`2A.5` in [todo.md](todo.md)) — hard blocker before unlocking real `Overnight` runs (all of `2A–2D` must pass green first).
