# Project Status

> Live state only, 60 lines at most. Plan: `todo.md`. History: `progress.md`. Known gaps: `findings.md`. Link to them, never copy them.
> Replace old lines, do not append. Update this file first and the handoff file last.

- Updated: 2026-12-27 by Claude
- Branch: `Vinh_dev`; Hardening Pack 1, Commit 1 was built on `1916ead`

## In Progress

| AI | Task | State | Handoff |
| --- | --- | --- | --- |

> One row per open chat session: `Claude`, `Codex`, or `AGY` first, then the task, then `IN_PROGRESS` or `PAUSED`, then a link to its file in `docs/handoff/`, for example `claude-s1-4.md`.
> Remove your row when the task ends. **An empty table means the folder is free: start a Harness run only then.**

## Next

1. Hardening Pack 1, Commit 2: the app reads the shared folder less often, and frees it only after a worker has really stopped; starts with its contract
2. S1.4 (a real run that reaches the end) in `todo.md`, starting with its contract

## Waiting for the Owner

- The commit of Hardening Pack 1, Commit 1
- Small places outside that contract, not changed: `README.md` shows bare `go test` commands; `flake.nix` has no Python; CI does not run `scripts/guarded_run_test.py` (needs Windows); the `tmux` tests write into the real `~/.ao`; an outdated comment in `chatdriver/registry/launch_check_test.go`

## Last accepted

- 2026-12-27: Hardening Pack 1, Commit 1 (guarded test runs, and no test program starts itself), Verifier `PASS` in round 1, in the commit after `1916ead`
- 2026-12-26: S1.3 (one folder, and every role knows it), Verifier `PASS` in round 3, commit `1916ead`
- 2026-12-24: S1.2 part 2 (undo and Restore on the orchestrator's screen), commit `a2fc6e2`

## Traps

- Keep `## In Progress` empty before launching a Harness run; otherwise `agent_context.py` injects handoff text into Harness Claude sessions and may block final QA verdict output.
