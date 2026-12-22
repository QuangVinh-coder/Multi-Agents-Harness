# Findings — Architectural Invariants & Regression Guards (`Multi-Agents-Harness`)

> Concise reference loaded by every fresh agent session to preserve security boundaries and prevent previously fixed P1 bugs from regressing. The full 36-item V1–V2 historical record is archived at [docs/archive/findings-2026-12-v1-v2.md](docs/archive/findings-2026-12-v1-v2.md).

## 1. Security, `POL-02`, Decision #6 & LAN/Agent Isolation
- **`POL-02` invariant (`backend/internal/daemon/daemon.go`):** Keep `HARNESS_ENABLE_AGY_ACCOUNTS=0` by default; never read local Antigravity OAuth token files directly.
- **Security Decision #6 (`ProtectedVerificationGlobs` & Holdout):** `DENY > ALLOW` runs before `LINT_TEST`/`QA`. Guild/SQLite/YAML `allowProtectedVerificationWrite` flags are completely removed (`packs/loader.go` AST-rejects with `400 HARNESS_PACK_INVALID`). The sole exception is per-session Owner-loopback `allow_protected_verification_write` (forced `0` under Auto-Approve/Zero-Touch, never unlocking `.agents/packs/**` or `.harness/policy/**`). Holdout suites must live outside `projectRoot` (`400 HARNESS_HOLDOUT_DIR_INSIDE_PROJECT`).
- **Route authorization & QA token scoping:** Reject agent tokens and LAN callers (`403`/`404`) on Harness control routes (`access_gate.go`, `harness_grants.go`, `harness_unified_runs.go`, `harness_full_auto.go`). QA tokens (`Grant.Harness`) are restricted strictly to `qa-submit` for the exact `(session_id, run_id, revision)` and revoked immediately on completion.

## 2. Read-Only Boundaries (QA / CTO / `READ_ONLY` Audit) & Red-Team
- **Fail-closed read-only reviewers (`review/launcher.go`, `adapters/reviewer/*`):** If an adapter cannot guarantee read-only execution (`codex --sandbox read-only`, `agy acp --sandbox --mode plan`, `claude-code`), fail closed to `NEEDS_YOU`.
- **Adapter-aware prompts (`review/prompt.go`):** `agy`/`claude-code` forbid shell commands (built-in read tools only); `codex` allows read-only inspection commands inside `--sandbox read-only` (preventing blanket `QA_BLOCKED` on Codex).
- **`READ_ONLY` audit sessions never inherit `Full Access`:** Clamp permissions to `default` on seed/launch/resume (`session_manager/manager.go`, `chat_spawn.go`) and render a non-editable **`Read-only`** composer badge (`TurnSettingsBar.tsx`).
- **Isolated Phase 5 `RED_TEAM`:** Runs in a temp directory containing only `SurfaceManifest.json`, strips the `"ao"` MCP server (`review/launcher.go`, `adapters/agent/claudecode/reviewer_policy.go`), branches rules by `VerificationProfile` (`review/prompt_studio_adversarial.go`), and preserves `raw.Summary` on `REDTEAM_BLOCKED` (`harness_studio_review_bridge.go`).

## 3. Run Locking, `QARoundID` Fencing, CDC & Restart Recovery
- **Gapless single-run lock (`coordinator_loop*.go`, `coordinator_submit.go`, `harness_review_store.go`):** Hold one `active_run_id` continuously across `LINT_TEST -> QA_REVIEW -> EXECUTOR_FIX -> LINT_TEST -> QA_REVIEW`; duplicate triggers return `409 HARNESS_RUN_BUSY`.
- **Verify `QARoundID` before state mutation:** `SubmitQA` validates `(session_id, run_id, qa_round_id, expected_revision)` before `VerifyWorktreeRevision` or cleanup so late verdicts from round 1 cannot mark round 2 `STALE` or unlock it; identical duplicate submissions are idempotent, conflicts return `ErrHarnessVerdictConflict`.
- **Hold lock through Reviewer cleanup:** Use `MarkStaleKeepLock` / `MarkNeedsYouKeepLock` and call `ReleaseHarnessRunLock` only after confirming the Reviewer process has exited.
- **Boot order & restart recovery (`daemon.go`, `harness_wiring_stop_confirm.go`):** Capture `CaptureStartupRuns` before opening the HTTP API; run `ReconcileCapturedRuns` only after `reconcilePersistentChatHosts` and `RecoverChatReviewers`, checking both `HostPID` and `ActiveReviewerHandle`/`LaunchID` before releasing locks.
- **Single-source SQLite CDC:** Never publish events from in-memory counters; write all Harness events atomically inside the same SQLite transaction via `InsertHarnessChangeLog` and stream them over `/api/v1/events`.
- **CTO Arbitration (`coordinator_cto.go`, `harness_wiring_cto.go`):** Hook `tryCTOArbitration` even when verdicts arrive via external `/qa-submit`, avoid self-deadlock, and persist updated `grant.LockedRoleConfigs["EXECUTOR"]` in SQLite on `CTO_RETRY`.

## 4. Write Scope, Worktrees, `InPlaceBranchLease` & Integration
- **`AllowedFiles` enforcement (`worktree_diff.go`, `coordinator_gate_diff.go`, `harness_wiring_exec.go`):** Check staged, unstaged, untracked, deleted, and both rename paths before `LINT_TEST` and `QA`; preserve `violating_files` if the Executor reports blocked while cleaning up scope violations.
- **Post-`QA_PASS` `STALE` tracking:** Out-of-band worktree edits demote `Ready` to `STALE` without incrementing `qa_fail_count`; missing worktrees or Git errors transition to `NEEDS_YOU` and block `Ready`.
- **No silent branch renaming under `InPlaceBranchLease` (`session_manager/task_naming.go`):** Exclude `!cfg.InPlaceWorkspace` in `taskNamingApplies` and guard `isPrimaryProjectWorkspace` in `renameTaskBranch`.
- **Safe merges & real-app runs (`harness_wiring_merge.go`, `harness_wiring_realapp.go`):** Never mutate the Owner's primary repo working tree during merges (use an isolated integration worktree); serialize `realAppTestCmd` per `projectID` to prevent port/data collisions.

## 5. Trusted Evidence (`producer`/`sha256`), DAG & Escape Hatch
- **Live post-edit revision stamping & path guard (`harness_studio_evidence.go`, `harness_studio_evidence_paths.go`):** Stamp the live post-edit Git revision rather than stale `CurrentRevision` (avoiding `ANTIMOCK_EVIDENCE_HASH_MISMATCH`); reject missing files, path traversal, and read-only tokens.
- **Server-derived `producer` (`coordinator_gate_evidence.go`):** Reject spoofed `producer` fields (`403 EVIDENCE_PRODUCER_SPOOF_FORBIDDEN`); Layer 2 gates (`SubmitQA` & Phase 4) block `executor`-only evidence (`ANTIMOCK_UNTRUSTED_EVIDENCE_PRODUCER`).
- **Penalty-free escape hatch & Phase 1 DAG:** `BLOCKED_WITH_EVIDENCE` (`harness_review_blocked.go`, `coordinator_escape_hatch.go`) does not increment `lint_attempts`/`qa_fail_count`/`redteam_fail_count`; `RunPhase1IntakeDAG` (`studio_dag_orchestrator.go`) must still mark `PhaseNo == 1` nodes `DONE` when the batch is already upserted.

## 6. Frontend / UI & Pre-Existing Windows Test Caveats
- **`Full Access` persistence (`useSettings.ts`, `GeneralSettingsSection.tsx`):** Read `defaultPermissionMode` from `GET /api/v1/settings` and sync query cache immediately in `onSuccess`.
- **Inspector, HTTP errors & Web dev mode:** Move old findings to `History` after `QA_PASS`/`STALE` and maintain Light/Dark alert contrast (`HarnessGrantPanel.tsx`); unwrap `body.error.message` (`harness-http.ts`); disable mock preview data whenever `VITE_AO_API_BASE_URL` is set (`preview-mode.ts`).
- **Pre-existing Windows-only baseline test failures (outside Harness scope):** `internal/review/launcher_test.go:304` (`TestLauncherSpawnPrependsNodeRuntimeForNodeShimReviewer`), 3 path/`USERPROFILE` cases in `claudecode_test.go`, 3 symlink/`/etc/passwd` cases in `agyacp`, and `filepath.IsAbs("/tmp/ws")` in `codexappserver`.
