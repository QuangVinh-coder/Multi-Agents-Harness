---
name: agent-plan-executor
description: Step-by-step Specialist/Executor playbook for Pre-Execution Impact Audit, scoped implementation, and mandatory 2-layer REAL_RUNTIME verification on Multi-Agents-Harness.
---

# Agent Plan Executor — Step-by-Step Playbook

- **Authoritative rules (MUST read `L1..EOF` first):** [harness-execution-contract.md](../../rules/harness-execution-contract.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md).
- **Desktop Electron UAT skill (MUST read when touching Electron/preload/IPC/frontend UI):** [ao-desktop-dev](../ao-desktop-dev/SKILL.md).

## Execution Checklist

1. **Pre-Execution Read & Impact Audit (Before First Edit):**
   - Read `AGENTS.md`, `todo.md`, `findings.md`, `progress.md`, `harness-execution-contract.md`, the locked `QualityContract` (`harness_contract_get`), and guild `ExperienceMemory` (`L1..EOF`, zero `< 800`-line slicing).
   - Read every target source, contract, and test file `L1..EOF` + 1-hop callers/callees. Confirm Git branch `!= main/master`, check `ProtectedVerificationGlobs`, and apply `Step 0 Split` before adding `> 30` lines to any file `>= 700` lines.
   - Confirm Phase 2 lock (`QualityContract` for `standard`/`full-studio`; approved Grant `PHASE_2` for `quick`).
2. **Scoped Implementation & Lease Discipline:**
   - Edit strictly inside `Allowed Files` (never touch `.agents/packs/**`, `.harness/policy/**`, protected verification files, or external Holdout suites).
   - Keep `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), PowerShell 5.1 syntax (`;` + `$LASTEXITCODE`), `GOTOOLCHAIN=auto`, short SQLite transactions with atomic `InsertHarnessChangeLog`, and synchronized `npm run sqlc` / `npm run api`.
   - Under `IN_PLACE_BRANCH_LEASE`, hold required hardware mutexes, invoke Tier 2 Unity/Blender MCP through the Harness-configured MCP channel (via daemon `ao-mcp` proxy once enabled in `2A.2`) honoring `MANUAL_GRANTS` vs `ZERO_TOUCH_DEV_LEASE`, never read `.env` or inspect/print raw `HARNESS_LEASE_TOKEN`/`.dev.vars`, and run Unity tests via `unity_run_tests_live`.
   - If genuinely blocked by a missing prerequisite or conflicting spec, attach verifiable on-disk evidence and submit `POST .../harness-review/report-blocked` (`BLOCKED_WITH_EVIDENCE`) instead of guessing or faking `PASS`.
3. **Mandatory 2-Layer Verification (Before Reporting `[done]`):**
   - Guarded test runs (Windows): start every `go test`, `vitest`, mutation, or `-overlay` run with `python scripts/guarded_run.py -- <command>`, one at a time. Hitting a limit is a FAIL to investigate; never raise a limit to get a green result.
   - **Layer 1 (Isolated):** Run `go build ./...`, `ao-spike.exe`, `go test -count=1`, `npx tsgo --noEmit`, `vitest`, and `vite build`; prove 2-way **Negative Proof** (injected violation -> RED) **AND Positive Regression Proof** (valid baseline -> GREEN) with `total > 0` and zero skipped/deleted baseline tests.
   - **Layer 2 (`REAL_RUNTIME` — Never Skip):** Execute real runtime verification matching the changed surface on the integrated build (real Electron desktop app + `ao-spike.exe` for Electron/preload/IPC/UI via `ao-desktop-dev`; live `ao-spike.exe` on isolated `AO_DATA_DIR` for daemon/API/CLI; Pack runtime + `sha256` multimodal evidence for 12-Guild Studio). Visually inspect every captured screenshot (`read_file`) and live log (capture BOTH GREEN valid flows and RED Negative Proof rejections) and prepare Owner visual report evidence.
4. **Clean Handoff:**
   - Terminate **only run-owned child processes** started during testing (matching PID + start time, leaving Owner-opened apps untouched), update `progress.md` with exact `file:line` references and fresh command output, and stop before `git commit`/`git push` (zero AI `git commit`, `git push`, or global `git reset`).
