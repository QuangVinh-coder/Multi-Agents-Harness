# Project Status

> Live state only, 60 lines at most. Plan: `todo.md`. History: `progress.md`. Known gaps: `findings.md`. Link to them, never copy them.
> Replace old lines, do not append. Update this file first and the handoff file last.

- Updated: 2026-12-24 23:55 by Claude
- Branch and last commit: `Vinh_dev` at `6e18328`

## In Progress

| AI | Task | State | Handoff |
| --- | --- | --- | --- |

> One row per open chat session: `Claude`, `Codex`, or `AGY` first, then the task, then `IN_PROGRESS` or `PAUSED`, then a link such as [s1-2-part2](handoff/claude-s1-2-part2.md).
> Remove your row when the task ends. **An empty table means the folder is free: start a Harness run only then.**

## Next

1. S1.3 (one folder, and every role knows it) in `todo.md`, starting with its contract

## Waiting for the Owner

- Review and commit S1.2 part 2 (verified, uncommitted), see [s1-2-part2](handoff/claude-s1-2-part2.md)

## Last accepted

- 2026-12-24: S1.2 part 2 (undo and Restore on the orchestrator's screen), Verifier `PASS`, not committed yet
- 2026-12-24: S1.2 part 1 (one engine, one byte-exact undo with restore, no auto commit), commit `b4e4e0e`

## Traps

- Keep `## In Progress` empty before launching a Harness run; otherwise `agent_context.py` injects handoff text into Harness Claude sessions and may block final QA verdict output.
