# Handoff: S1.2 part 2 (Claude, Orchestrator)

- **State (2026-12-24):** contract draft 2 written, **not approved**. No code changed, no Worker or Verifier started, nothing committed.
- **Contract:** `C:\Users\Vinh\AppData\Local\Temp\lat4-coord\CONTRACT.md` (only file in that folder). Process templates: `lat3-coord\` beside it (`worker-prompt.md`, `verifier-prompt.md`, `check3.py`, `STATE.md`).
- **Owner's rule that changed draft 1:** the Owner works only on the orchestrator's screen (chat, status strip, Trace sheet), never on the Board or in a worker's inspector. Card, Restore, and "Làm lại"/"Kiểm lại" therefore live there.
- **Open questions:** (1) O2: Restore only by the Owner's click (proposed) or also by the orchestrator on request; (2) D1: exception for `workspace_lease_test.go` so that the journal copy can go (proposed). Also asked: one added line in `i18n/renderer-coverage.test.ts`.

## Facts found, not to be searched again
- A review start calls the worker only if `RequireInitialExec` is set; three starts lack it: `harness_review.go:307`, `daemon.go:1401` (after a Grant approval), and through the first one the orchestrator's `harness_review_run`.
- `initial_exec_done = 0` also holds for sessions that were never undone, so "undone" must come from the task record (`harness-task-snapshots`), not from that column.
- `Quick` empties `StudioInjectedPrompt` (`studio_dag_specialist_gates.go:62`); the notice to the worker needs its own field in `InitialExecRequest`.
- `beginNodeTask` writes a new record, so after a restart the latest record is no longer the undone one; the notice must look further back.
- Continue, Stop, and Replay are Owner only (`requireOwnerLoopbackOnly`); the orchestrator's MCP tools read neither the trace nor an undo.
- Electron takes the daemon from `AO_DEV_DAEMON_BINARY` (`daemon-launch.ts`), so the real `ao-spike.exe` can run under the real app.

## Next steps
1. Owner approves; put the date and the answers into the contract, drop what was refused.
2. Build the old app and daemon from `git archive b4e4e0e` for the RED comparison; write `worker-prompt.md`, `verifier-prompt.md`, `check4.py`, `STATE.md`. The tree already holds documents that are not from this part: `AGENTS.md`, `docs/coding-examples.md`, `docs/STATUS.md`, this file.
3. One Worker (Opus 5.6), one Verifier (Opus 5.6, `high`), at most one repair turn and one re-check, then documents and report. Commit only by the Owner's word.
