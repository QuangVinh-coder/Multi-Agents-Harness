# Project Status

> Live state only, 60 lines at most. Plan: `todo.md`. History: `progress.md`. Known gaps: `findings.md`. Link to them, never copy them.
> Replace old lines, do not append. Update this file first and the handoff file last.

- Updated: 2026-12-26 by Claude
- Branch: `Vinh_dev`; S1.3 was built on `272d426`

## In Progress

| AI | Task | State | Handoff |
| --- | --- | --- | --- |

> One row per open chat session: `Claude`, `Codex`, or `AGY` first, then the task, then `IN_PROGRESS` or `PAUSED`, then a link to its file in `docs/handoff/`, for example `claude-s1-4.md`.
> Remove your row when the task ends. **An empty table means the folder is free: start a Harness run only then.**

## Next

1. A small package: the guard against test programs that start themselves (`findings.md` section 10)
2. S1.4 (a real run that reaches the end) in `todo.md`, starting with its contract

## Waiting for the Owner

- Nothing

## Last accepted

- 2026-12-26: S1.3 (one folder, and every role knows it), Verifier `PASS` in round 3, in the commit after `272d426`
- 2026-12-24: S1.2 part 2 (undo and Restore on the orchestrator's screen), commit `a2fc6e2`
- 2026-12-24: S1.2 part 1 (one engine, one byte-exact undo with restore, no auto commit), commit `b4e4e0e`

## Traps

- Keep `## In Progress` empty before launching a Harness run; otherwise `agent_context.py` injects handoff text into Harness Claude sessions and may block final QA verdict output.
