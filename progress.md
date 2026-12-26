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

### Package `2A.1` `[2-LAYER UAT COMPLETE — PENDING OWNER COMMIT]` (`2026-12-22`)

- **Delivered scope on `Vinh_dev` (uncommitted, awaiting explicit Owner commit approval):**
  - **Live Bugs `1A` & `1B`:** Fixed `phase 2 SPEC_QA failed: ACP MCP server "unity-antigravity-v2" requires a command` (`acp/session_setup.go`, `daemon/connectors_wiring.go`, `daemon/lifecycle_wiring.go`) and `batch run not found` (`daemon/harness_studio_unified_bridge.go`, `harnessloop/unified_runner.go`, `controllers/harness_studio*.go` -> clear `HTTP 400 HARNESS_BRIEF_REQUIRED`, root prompt fallback, and original brief preservation across 0-node Continue/Replay).
  - **MCP Trust Lock (`RCE Guard`):** Auto-loads `<project>/.agents/mcp_config.json` (path/symlink confined, `<= 1 MiB`) as disabled `pending_approval` (`trusted: false`, `0` spawn during discovery/probe/session/launch); SHA-256 target fingerprint (including normalized `auth`) auto-relocks to `changed_reapproval_required` (`0` spawn) and clears stale OAuth state whenever disk config changes; loopback-only Owner `POST /api/v1/connectors/{id}/approve-trust` (`403` on LAN/agent); synced `openapi.yaml` + `frontend/src/api/schema.ts` + `Settings -> Connectors` approval UI + 10 i18n locales.
  - **Pack Scope Conflict Detection (`DENY > ALLOW`) & Builtin Cleanup:** Load-time rejection (`400 HARNESS_PACK_INVALID`) when a guild's `allowedWriteGlobs` is 100% shadowed by `protectedVerificationGlobs` (while allowing partial carve-outs like `gameproject3d-unity.yaml`); cleaned dead grants and replaced `Assets/Scripts/Netcode/**` with `Assets/Scripts/Networking/**` in builtin packs & default SQLite guild seeding.
  - **Write Guard (`Option 4.1-A`) & Pack-Scoped `Anti-Prior Linters`:** Strictly blocks any modified/deleted lines (`0` tolerance) in pre-existing baseline tests while scanning purely appended lines and brand-new test files for Anti-Mock (`t.Skip`, `.skip`, `.only`, `[Ignore]`); blocks modifying merged migrations and `DROP TABLE`; enforces declarative fail-closed `antiPriorLinters` (`Assets/Scripts/Netcode/` in Unity pack including `.json`/`.asset`/`.prefab`/`.unity`; `&&` strictly in `**/*.ps1`).
  - **Owner UX Additions:** Removed the `Giờ (0 = hết)` Overnight hours input from both Unified Run popovers (no `durationHours` sent from frontend), morphed the existing Orchestrator composer Play button (`orchestrator-unified-submit-btn`) into an enabled Square Stop button while a Unified Run is active, and un-gated `Settings -> Connectors` (plus Cmd+K / Settings search) from `Developer mode` so Owners can approve `.agents/mcp_config.json` immediately on a clean install.
- **Independent Blind Audit & Scoped Hardening (`codex-cli 0.170.0`, `gpt-6.3-astra ultra`):**
  - Read all 61 non-generated files `L1..EOF`; Coordinator verified all 8 target Go files `L1..EOF`, filtered out 4 over-engineered suggestions, and applied 10 lean scoped backend fixes within a closed 16-file allowlist (verified `0` out-of-scope file edits, max file length `798 <= 800`, `0` real `t.Skip`/`t.Skipf`).
- **Layer 1 (Isolated) Evidence:**
  - `go build ./...` (exit 0), `go vet ./...` (exit 0), rebuilt `ao-spike.exe` (79.7 MB), Go targeted suites PASS (incl. 42 main + 43 subtests, `0` skip, 2-way Negative + Positive Proofs for `Assets/Scripts/Netcode/` and MCP tamper-relock `0` spawn), `npm run typecheck` (`tsgo --noEmit` = 0), touched `vitest` 90/90 PASS (`palette-registry` 17 + `ConnectorsSection` 22 + `SettingsDialog` 38 + `HarnessUnifiedRunBar` / `OrchestratorUnifiedRunComposer` 13), `npx vite build --config vite.renderer.config.ts --outDir .vite/renderer/main_window` (exit 0), `git diff --check` (0).
- **Layer 2 (`REAL_RUNTIME` UAT E2E on Real Electron Desktop App + Real `ao-spike.exe`, isolated `AO_DATA_DIR`, `POL-02`):**
  - **24/24 checks PASS (`UAT_EXIT=0`, `0` errors)** with `Developer mode` OFF by default: verified live `window.ao` preload IPC bridge (`app://renderer/index.html`) + isolated `ao-spike.exe` (`PID 24040`, `/readyz 200`), `Connectors` immediately visible without `Developer mode`, clean `unity-3d-studio` pack (`200`) + shadowed pack Negative Proof (`400 HARNESS_PACK_INVALID`), 3-step MCP trust lifecycle (`pending_approval` `403` + `0` spawn -> Owner Approve + `Connected · 1 tool` -> on-disk tamper auto-relock `changed_reapproval_required` `403` + `0` spawn), Overnight popover without hours input, `Standard` & `Full Studio` empty brief (`400 HARNESS_BRIEF_REQUIRED`, zero `404 batch run not found`), live `Full Studio` Overnight start (zero `durationHours`, Play button morphed to enabled `Dừng Unified Run`, clicked Stop -> `STOPPED`), live `Standard` start (`202`, reached Phase 2 with zero `requires a command` and zero `batch run not found` in runs and `daemon.log`), all 7 screenshots visually inspected directly via `read_file`, zero leftover UAT processes.

### Package `2A.2`, slice 1 `[2-LAYER VERIFIED & FROZEN — COMMITTED 53b2e0b]` (`2026-12-23`)

- **Delivered on `Vinh_dev`:** allowlisted environment for every verification command (`harnessloop/verification_env.go`), no more copying of `.dev.vars` (its values are only registered for masking, `dev_vars.go`), one masking package for output, traces, evidence, and `daemon.log` (`secretredact/`), and `MANUAL_GRANTS` that stays manual (`workspace_lease*.go`).
- **Last repair (two points):** text files in the Windows code page without a known extension (`.csv`, `.out`, none) are masked; the rest of an unregistered token with 40-41 characters including Base64 padding is masked on the next line.
- **Layer 1:** `go build ./...` and `go vet` clean; `secretredact` 45/45, `harnessloop` 120/120, `sqlite/store` 633/633; `daemon` and `controllers` show only the 9 tests that were already red on `ddb1177` ([findings.md](findings.md) section 7).
- **Layer 2 (real `ao-spike.exe`, isolated `AO_DATA_DIR`, `POL-02`):** the same two live cases on both builds: the old build leaves 79 places readable in files, HTTP answers, and database, the new one `0`; accented text stays readable; PNG, ZIP, and EXE files stay byte-identical. On 16,242 real files old and new results are identical.
- **Frozen:** accepted limits are listed in [findings.md](findings.md) section 7.

### Package `2A.2`, slice 2 = `S1.1` `[2-LAYER VERIFIED — COMMITTED 2acc784]` (`2026-12-24`)

- **Delivered on `Vinh_dev`:** the raw lease token is gone from prompts, tool lists, tool output, and verification commands; the `ao mcp` relay asks the daemon at every call and adds the token itself; calls of an ended, stopped, or pre-restart task are refused; tool servers start with a clean environment. No migration, no frontend change.
- **Process:** one Worker, one Verifier. First verdict `FAIL` on one point (Stop of one run ended the live lease of another run of the same session), one repair turn, re-check `PASS`.
- **Layer 1:** `go build ./...` and `go vet` clean; `harnessloop`, `mcpserver`, `secretredact` green; `daemon`, `httpd/controllers`, `service/connectors`, `storage/sqlite`, `session_manager` show only tests that were already red at `53b2e0b` ([findings.md](findings.md) sections 7 and 8). `httpd`, `storage/sqlite`, and `session_manager` ran before the repair, which did not touch them.
- **Layer 2 (real `ao-spike.exe`, isolated `AO_DATA_DIR`, `POL-02`):** real Codex, Claude, and Antigravity turns wrote through a stand-in token tool; a search of every database cell and file finds `0` tokens in the new build and finds them in the old one; the next call after Stop was refused and never reached the server; same after a killed daemon; a real Blender 5.2.6 write was accepted under the lease and refused after it; the game's C# verifier accepted the lease file; the four suite connectors list the same tools. Extra time per token tool call: about 2 ms.
- **Not run:** a live call into Unity, `-race` (no C compiler), the desktop app (no frontend change).

### `S1.2` part 1, one engine and one undo `[2-LAYER VERIFIED — COMMITTED b4e4e0e]` (`2026-12-24`)

- **Delivered on `Vinh_dev`:** `Quick` runs on the `Standard` engine; one snapshot and one undo for every preset; Restore through the API; a corrected check command always leads to a new check. No migration, no new dependency; in `frontend/` only the generated `schema.ts`.
- **Process:** contract approved by the Owner, one Worker (`xhigh`, risk of data loss), one Verifier (`high`): `PASS` at the first verdict, no repair turn, three advisories ([findings.md](findings.md) section 9).
- **Layer 1:** `go build ./...`, `go vet` clean; `harnessloop` 159/159; the 16 cases of trial 1 with line-ending conversion on and off, in `Quick` and `Standard`: 64 of 64 red on the old code, 64 of 64 green now, Restore included. `daemon`, `httpd`, `storage/sqlite` show only tests that were already red ([findings.md](findings.md) sections 7 and 8). Tests that existed before changed only in the ranges the Owner approved.
- **Layer 2 (real `ao-spike.exe`, isolated `AO_DATA_DIR`, `POL-02`, real Codex, Claude, and Antigravity turns):** a rejected `Quick` task: 16 of 16 older files byte-identical and the rejected version restored byte for byte, while the old build lost 5 older files and damaged 2; two accepted tasks in one folder without a commit; wrong check command corrected, with and without Restore; daemon killed between undo and Restore; tokens and an AI session refused with `403`.
- **Speed on a copy of the game (5.5 GB):** first snapshot 15.8 s cold (one measurement), 2.3–4.2 s warm; later ones 1.2–1.9 s; undo 1.7 s.

### `S1.2` part 2, undo and Restore on the orchestrator's screen `[2-LAYER VERIFIED — COMMITTED a2fc6e2]` (`2026-12-24`)

- **Delivered on `Vinh_dev`:** the card with the undone and restored files, "Khôi phục", "Làm lại", and "Kiểm lại" in the status strip and the Trace sheet; a read-only route and the orchestrator tool `harness_undo_list`; the worker comes first after an undo and is told which files were taken back; the unused journal copy is gone. No migration, no new dependency.
- **Process:** contract approved by the Owner, one Worker (`xhigh`), one Verifier (`high`). First verdict `FAIL` on two points (after a restart the app started a review by itself and took restored files away again; functions without a meaning comment), one repair turn, re-check `PASS` without a blocking defect.
- **Layer 1:** build, `go vet`, `gofmt`, and typecheck clean; `harnessloop` 444/444 (subtests counted); review starts after an undo 40/40 worker first; the restart tests red before the repair and green now. `daemon`, `httpd`, `storage/sqlite`, and `access` show only tests that are red at the base too. All `vitest` tests ran before the repair, the files around the changed ones again after it; every red file is red at the base, needs Electron's Node, or hit a time limit under load and passes alone.
- **Layer 2 (real Electron app, real `ao-spike.exe`, isolated `AO_DATA_DIR`, `POL-02`, real Codex and Claude turns):** six scenarios with valid and refused cases, compared with the old build; Restore byte for byte; after closing and reopening app and daemon the same card, files, and trace for more than 90 s; then "Kiểm lại" without a worker turn and "Làm lại" with the worker first, both accepted.

### `S1.3`, one folder, and every role knows it `[2-LAYER VERIFIED]` (`2026-12-26`)

- **Delivered on `Vinh_dev` (built on `272d426`):** all tasks of a run and of the board work one after another in the project folder, on the checked-out work branch, with one queue per folder; every role except `RED_TEAM` and the screen get the same sentence about folder, branch, and older files; a worker's file edit outside its folder is refused, also with Full Access; copies, merge, integration session, and the `Worktree`/`In-Place` switch are gone from the runs. No migration, no new dependency.
- **Process:** contract approved by the Owner, one Worker (`xhigh`), an independent Verifier from another vendor (Antigravity). Round 1 `FAIL` on three points (a time limit used up by a `git` start; hooks that found no `ao` under `ao-spike.exe`; one comment), round 2 `FAIL` on one point (after a change of vendor in a running chat the new vendor was not checked), round 3 `PASS`. Two repair turns, the second with the Owner's approval.
- **Layer 1:** `go build ./...`, `go vet`, and typecheck clean; `harnessloop` 459/459 (subtests counted); every other package and the frontend suite show no red test that `272d426` lacks ([findings.md](findings.md) section 11); `-race` 0 races, and a broken lock is caught. The new tests are red on the old code, and broken versions of the write check are caught by a test. Old tests changed only in the ranges the Owner approved, plus one outdated comment in `doctor_login_shell_unix_test.go`.
- **Layer 2 (real Electron app, real `ao-spike.exe`, isolated `AO_DATA_DIR`, `POL-02`, real Codex, Claude, and Antigravity turns):** task B (Claude) used the uncommitted code of task A (Codex) in `Standard`, and Phase 4 tested the joined code (in this run the contract writer and the checkers were scripted); a second board task waited and started by itself; `HEAD`, branches, and staging area unchanged; on `main` refused in words; writes outside refused for each vendor and not on disk, inside allowed; the same after a change from Antigravity to Claude, in a side chat, and after an edited message. The old build put the board tasks into copies without the older files and let the outside writes through.
- **Test accident:** a new test started its own program again and again and used up the memory of the computer; repaired, the general guard is a later package ([findings.md](findings.md) section 10).

### Roadmap v4 (`2026-12-23`)

- [todo.md](todo.md) rewritten with the Owner's approval (amendment 11); the old text is kept in [docs/archive/todo-v3-2026-12-23.md](docs/archive/todo-v3-2026-12-23.md). Four small trials on copies settled the open points; results are in the table at its end.
- **Next priority:** the small guard against test programs that start themselves ([findings.md](findings.md) section 10), then S1.4 (a real run that reaches the end), each starting with its contract.
