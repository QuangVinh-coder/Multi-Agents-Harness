# Harness Execution Contract — V2 (*Thin Rules, Thick Verifiers*)

Canonical execution contract for Specialists and Engineers working on **Multi-Agents-Harness V2** and **12-Guild Studio**: full creative freedom to design the optimal solution, subject to 100% compliance with pre-execution gates, the 5 V2 Anti-Bypass Hinges + Security Decision #6, and mandatory 2-layer verification below.

## 1. Pre-Execution Impact Audit, Full-File Reads & Phase 2 Lock

1. **Full-File Reads (`Smart L1..EOF` + 1-hop) & No Arbitrary Slicing:** Read `AGENTS.md`, `todo.md`, `findings.md`, `progress.md`, `QualityContract` (`AC-1..N` + `Rubric`), and `ExperienceMemory` (`.harness/experience/<guild_id>.md`). Read every in-scope source, contract, and test file continuously from `L1..EOF` (+ 1-hop callers/callees) — **never pass `StartLine`/`EndLine` slices smaller than `800` lines** (closed exemption list: auto-generated `schema.ts`/`openapi.yaml`/`gen/*`/lockfiles). Keep new files `<= 500` lines (hard ceiling `<= 800`, `.agents/**/*.md <= 600`); when adding **`> 30` lines** or a new feature/handler to a file **`>= 700` lines**, you **MUST split (`Step 0 Split`)** (`0` behavior change, preserving signatures & `.meta` GUIDs).
2. **`Pre-Execution Impact Audit` (`studio_impact_audit.go`):** Before writing the first file, audit all cross-cutting impacts (DTO/OpenAPI/TS, SQLite tx/lock/CDC, mutex/cleanup, branch `!= main/master`, `ProtectedVerificationGlobs`). If requirements have `>= 2` interpretations affecting behavior or UX: ask the Owner directly in interactive chat; ONLY in unattended automated runs when genuinely blocked by conflicting/missing requirements, submit `BLOCKED_WITH_EVIDENCE` (`SPEC_AMBIGUOUS`/`NEEDS_CLARIFICATION`) with verifiable on-disk evidence (never use it as a shortcut to avoid difficult work).
3. **Shift-Left Lock by `preset`:**
   - **`preset=standard` / `full-studio`:** Phase 2 `QualityContract` MUST be locked before any specialist file write (`Grant PHASE_2` does not substitute).
   - **`preset=quick`:** Write only after Grant `PHASE_2` is approved.
   - Every written file must stay strictly inside the node/guild `Allowed Files` scope (forbid `scope = "."`; `.meta` sidecars are auto-paired).
4. **`InPlaceBranchLease` & Hardware Mutexes:** Confirm Git branch `!= main` and `!= master` (no silent branch rename), hold required mutexes (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`), and match `HARNESS_LEASE_TOKEN` against `Library/AntigravityBridgeV2/harness_lease.json`. Run Unity tests via the open Editor (`unity_run_tests_live`) to stay under `~37.5 GiB` Virtual Commit.

## 2. 5 V2 Anti-Bypass Hinges + Security Decision #6

- **Hinge 1 + Decision #6 (`ProtectedVerificationGlobs` & Holdout):** Never edit verification files matched by `ProtectedVerificationGlobs` (`DENY > ALLOW` overrides `Allowed Files`; hard-locked at guild level with YAML AST rejection of `allowProtectedVerificationWrite`). Sole exception: per-session Owner-loopback `allow_protected_verification_write` (forced `0` under Auto-Approve/Zero-Touch; never unlocks `.agents/packs/**` or `.harness/policy/**`). Never create or touch Holdout Suites outside `projectRoot`.
- **Hinge 2 (Sandboxes, Red-Team & `POL-02`):** Respect read-only/sandbox boundaries, keep `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), and never touch Antigravity OAuth tokens.
- **Hinge 3 (Trusted Evidence `producer` & `sha256`):** Never spoof `producer` (`403 EVIDENCE_PRODUCER_SPOOF_FORBIDDEN`); physical Layer 2 runtime artifacts (builds, test outputs, HTTP/DB checks, real screenshots) MUST be stamped on disk with real `sha256` by `harness_runner` (`independent_qa` verifies and submits verdicts; `executor`-only evidence is rejected with `ANTIMOCK_UNTRUSTED_EVIDENCE_PRODUCER`).
- **Hinge 4 (`BLOCKED_WITH_EVIDENCE`):** When genuinely blocked by a missing environment prerequisite or conflicting spec, submit `POST .../harness-review/report-blocked` (`ENV_BLOCKED` | `SPEC_AMBIGUOUS` | `NEEDS_CLARIFICATION`, `0` penalty) WITH verifiable on-disk evidence proving the blocker — never fabricate `PASS` and never submit empty-evidence blocks.
- **Hinge 5 (`SliceLimits`):** Keep changes focused within the Pack's `maxFilesPerNode` and `maxDiffLines` budgets; split into thin vertical slices rather than monolithic edits.

## 3. Anti-Mock, Negative Proof & Multimodal Evidence

- **Anti-Mock (`antimock.go`), Negative Proof & `0 = FAIL`:** Forbid `[Ignore]`, `t.Skip`, `.skip`, `.only`, empty/constant-assertion tests (`expect(true).toBe(true)`), deleting or weakening **any pre-existing baseline test** (even inside `Allowed Files`; only brand-new tests authored in the current node may be edited), mocks/fakes/stubs inside `PlayMode`/`Live`/`UAT`, or `total == 0`. Every guard/verifier must prove 2-way behavior (injected violation -> RED; removal -> GREEN); any check scanning `0` files or running `0` tests is **FAIL**.
- **Hard Guild Evidence (`harness_evidence_register`, matching `sha256` & `verified_revision`):** `03`/`04` (`contact_sheet_6view`, `wireframe`/`uv_checker`, `blender_viewport_8view` Blender `5.2.6 LTS`, rest-pose `0°`, 1 `LODGroup`, 3 `combatWindows`); `05` (`urp_filmstrip_8frame`, offscreen `Camera.Render()` `SRP Batcher == 0`); `06` (`audio_sync_report` `FFmpeg ebur128` + `librosa`); `07`/`10` (`playmode_screenshot` & `vram_fps_profile` `1920x1080` focused VRAM `< 3.5 GiB`); `08` (`acid_race_report` 16-thread `SERIALIZABLE` Python `3.12+` `uv`); `10`/Phase 5 (`redteam_poc` strictly from `SurfaceManifest.json`).

## 4. Go / SQLite / Shell Standards & Mandatory 2-Layer Verification

- **Shell & SQLite/API:** On Windows PowerShell 5.1, use `;` + `$LASTEXITCODE` only (forbid `&&`, `||`, `rm -rf`, `head -n`, `grep`); always set `GOTOOLCHAIN=auto` for Go. Never hold `writeMu`/SQLite tx across external I/O; verify `(session_id, run_id, qa_round_id, revision)` and write `change_log` inside the same short tx; never modify merged migrations (`shippedMigrations` + `npm run sqlc`); run `npm run api` after DTO/route changes.
- **Mandatory 2-Layer Verification (never substitute Layer 1 for Layer 2):** Every UI/UX, Orchestrator/DAG, Board/Inspector/Settings, Daemon, Packs/AccessGate, or CLI/IPC change MUST pass **BOTH**:
  1. **Layer 1 (Isolated):** `go build ./...`, `ao-spike.exe`, `go test -count=1`, `npx tsgo --noEmit`, `vitest`, `vite build` + Anti-Mock (`total > 0`, `0` skip/only) + Negative Proof.
  2. **Layer 2 (`REAL_RUNTIME` UAT E2E — Surface-Locked, Zero Downgrade):**
     - `Multi-Agents-Harness` Electron/preload/IPC/desktop UI changes MUST run on **real `ao-spike.exe` + real Electron desktop app** (`AO_DATA_DIR` isolated, `POL-02`, screenshots + live logs + live SSE without F5 — NEVER downgrade to `-Web`/browser or `ao preview`).
     - `Multi-Agents-Harness` pure daemon/HTTP/CLI/Packs changes MUST run live against real `ao-spike.exe` on an isolated `AO_DATA_DIR` (`POL-02`) with live HTTP/SSE logs.
     - External domain-pack targets (e.g., `unity-3d-studio`, web-app repos) MUST run that Pack's real engine/app/DB runtime end-to-end.
     - Missing Layer 2 = **`BLOCKED`**; never report `PASS`.
- **Git Safety:** Update `progress.md` honestly, clean up all temporary processes, and **never** run `git commit`/`git push` without explicit Owner approval.
