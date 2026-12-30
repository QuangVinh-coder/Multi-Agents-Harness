# ao harness-review

Run or inspect structured local Harness verification for a worker session under the **12-Guild Studio & 6-Phase DAG (*Thin Rules, Thick Verifiers*)** workflow (see [commands/harness-studio.md](harness-studio.md) for full Studio DAG, `QualityContract`, Hardware Mutex, and Experience Memory details).

Use `ao harness-review` (or MCP `harness_review_run`) for local Harness verification instead of treating `ao report --done` alone as final completion or spawning separate `[QA]`, `[RedTeam]`, or `[CTO]` worker sessions.

## Syntax

```
ao harness-review <subcommand> <sessionId> [flags]
```

## Subcommands

---

### ao harness-review run

Trigger the Thick Verifier pipeline on a worker session's workspace and current revision:
1. **Scope, `.meta` Sidecar & Lease Gate:** Verifies changes stay strictly inside `AllowedFiles` (never `"."` or `"**"`; honors project `ignore_globs` such as `Library/**`, `Temp/**`, `*.csproj`, `*.sln`, `QA_Artifacts/**` and auto-pairs `.meta` sidecars) and enforces `InPlaceBranchLease` (`!= main/master`) + sequential Hardware Mutexes (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`).
2. **`AntimockGate` (`antimock.go`):** Rejects added skip/focus flags (`[Ignore]`, `t.Skip`, `.skip`, `.only`), deleted out-of-scope tests, mock/fake/stub patterns inside `PlayMode`/`Live`/`UAT` paths, `total == 0` test reports, or missing/mismatched `sha256` mandatory `requiredEvidenceKind` artifacts from the Phase 2 `QualityContract`.
3. **`LINT_TEST` & Proactive Multimodal `QA_VERIFIER`:** Runs project `lint/test`, then launches an adapter-enforced read-only `QA_VERIFIER` with role-allowlisted verification MCP tools (`3d-qa-inspector`, `unity_capture_playmode`, `unity_get_console_logs_live`, `Cua`) to visually inspect multimodal evidence (6-view contact sheet, 8-view Blender viewport, URP 8-frame filmstrip, audio sync ms report, `1920x1080` PlayMode/Standalone telemetry, `SERIALIZABLE` 16-thread race report) and grade every locked `AC-1..N`.
4. **Profile-Aware Engine UAT, Auto-Fix & 4-Polar CTO Arbitration:** Runs profile-driven real-app/engine verification (`verification_profile`: `generic`, `web`, `go-daemon`, `unity-3d-studio`), auto-fixes `QA_FAIL` findings on the same `active_run_id`, and triggers 4-polar independent read-only `CTO` arbitration (`(Executor, QAVerifier, BlackBoxHacker, CTO)`, never falling back to a failing `ReviewerModel`) after 2 consecutive QA failures.

**Syntax:**
```
ao harness-review run <sessionId> [flags]
```

**Flags:**

| Flag | Meaning | Default / Required |
|---|---|---|
| `--scope string` | Explicit `AllowedFiles` scope (comma-separated paths/globs, or `READ_ONLY` for read-only audits; never pass `.` or `**`) | Linked DAG node / Guild / Grant scope |
| `--read-only` | Mark task as a `READ_ONLY` audit (clamps permissions to `default`, no workspace edits allowed) | `false` |
| `--owner-ol string` | Optional Owner OL ID (for example `OL-2026-12-10-01`) | - |
| `--json` | Output the Harness review snapshot as JSON | `false` |

**Behavior & boundaries:**
- Under `MANUAL_GRANTS`, if the worker session's Harness Grant is `PENDING_APPROVAL` (or incomplete for `PHASE_2`), ask the user to approve the Grant in the Board/Inspector (`ao://sessions/{project-id}/{worker-session-id}`) and re-run once approved. Under Owner-enabled `ZERO_TOUCH_DEV_LEASE`, valid project Orchestrator sessions on loopback can trigger DAG/Contract/review steps automatically within explicit guild scopes (modifying `autonomy_mode` itself remains strictly Owner-only).
- If the Harness undid the session's task, the worker gets the task again first; nothing is checked before that turn has ended. A worker that asks for this itself is answered with `409 HARNESS_WORKER_TURN_FIRST` and only has to end its turn. After the Owner restored the task, the review goes straight to the checks. While a locked file keeps an undo or a Restore unfinished, the answer is `409 HARNESS_TASK_FILES_LOCKED` with the names. `harness_undo_list` shows such tasks.
- Only one Harness run may be active per worker session at a time; duplicate triggers return `409 HARNESS_RUN_BUSY`.
- Reviewers (`SPEC_QA`, `QA_VERIFIER`, `RED_TEAM`, `CTO`) run read-only with role-locked tokens (`contract-submit`, `qa-submit`, `redteam-submit`); if tracked files outside `ignore_globs` change during QA or after `QA_PASS`, the session transitions to `STALE` (`Cần kiểm lại`).

**Examples:**

```bash
# Trigger Harness review with an explicit file scope (.meta sidecars auto-pair)
ao harness-review run repo-2 --scope "Assets/Shaders/ToonLit.shader,Assets/Materials/ToonLit.mat"

# Trigger Harness review for a read-only audit worker
ao harness-review run repo-3 --read-only --scope READ_ONLY

# Trigger and return machine-readable JSON snapshot
ao harness-review run repo-2 --json
```

---

### ao harness-review status

Read the current Harness review state, phase (`1..6`), active mutex key, `QualityContract` reference, evidence artifacts, and QA / Red-Team / CTO round history for a worker session. When MCP tools are available in a Chat session, prefer `harness_review_get`, `harness_grant_get`, `harness_contract_get`, `harness_dag_get`, `harness_experience_list`, and `harness_role_configs_list`; use `ao harness-review status` as the CLI fallback.

**Syntax:**
```
ao harness-review status <sessionId> [flags]
```

**Flags:**

| Flag | Meaning | Default / Required |
|---|---|---|
| `--json` | Output the full state and rounds snapshot as JSON | `false` |

**Examples:**

```bash
ao harness-review status repo-2
ao harness-review status repo-2 --json
```
