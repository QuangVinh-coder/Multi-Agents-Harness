# Handoff: S1.2 part 2 (Claude, Orchestrator)

- **State (2026-12-24 23:55): DONE, waits for the Owner's commit.** Base `6e18328`. First verdict `FAIL` (two points), one repair, re-check `PASS`. Code and documents in the tree, uncommitted. Next: S1.3. To delete after the Owner agrees: `D:\ao-lat4-old`, `D:\ao-lat4-w-*`, `D:\ao-lat4-v-*`.
- **Contract, prompts, own check, coordinator state:** `C:\Users\Vinh\AppData\Local\Temp\lat4-coord\` (`CONTRACT.md`, `worker-prompt.md`, `verifier-prompt.md`, `check4.py`, `STATE.md`).
- **Owner's rule:** the Owner works only on the orchestrator's screen (chat, status strip, Trace sheet), never on the Board or in a worker's inspector. Card, Restore, and "Làm lại"/"Kiểm lại" live there.
- **Decided:** only the Owner presses Restore; the journal copy goes, with the named test lines; one added line in `i18n/renderer-coverage.test.ts`.

## Facts found, not to be searched again
- A review start calls the worker only if `RequireInitialExec` is set; three starts lack it: `harness_review.go:307`, `daemon.go:1401` (after a Grant approval), and through the first one the orchestrator's `harness_review_run`.
- `initial_exec_done = 0` also holds for sessions that were never undone, so "undone" must come from the task record (`harness-task-snapshots`), not from that column.
- `Quick` empties `StudioInjectedPrompt` (`studio_dag_specialist_gates.go:62`); the notice to the worker needs its own field in `InitialExecRequest`.
- `beginNodeTask` writes a new record, so after a restart the latest record is no longer the undone one; the notice must look further back.
- Continue, Stop, and Replay are Owner only (`requireOwnerLoopbackOnly`); the orchestrator's MCP tools read neither the trace nor an undo.
- On Windows the dev app prefers the daemon named in `frontend/daemon/dev-daemon.json` over `AO_DEV_DAEMON_BINARY` (`main.ts`, `daemonLaunchEnv`); prove by the process path and SHA-256 which daemon ran.

## Next steps
1. The Owner reviews and commits (code, tests, documents together).
2. Then S1.3, starting with its contract.
