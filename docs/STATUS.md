# Project Status

> Live state only, 60 lines at most. Plan: `todo.md`. History: `progress.md`. Known gaps: `findings.md`. Link to them, never copy them.
> Replace old lines, do not append. Update this file first and the handoff file last.

- Updated: 2026-12-29 by AGY
- Branch: `Vinh_dev`; the last package is S1.4 (built on `82ddfd3`, verified, pending Owner commit)

## In Progress

| AI | Task | State | Handoff |
| --- | --- | --- | --- |

> One row per open chat session: `Claude`, `Codex`, or `AGY` first, then the task, then `IN_PROGRESS` or `PAUSED`, then a link to its file in `docs/handoff/`, for example `claude-s1-4.md`.
> Remove your row when the task ends. **An empty table means the folder is free: start a Harness run only then.**

## Next

1. S1.5 (criteria reach the people who need them, `[G2]`) in `todo.md`, starting with its contract

## Waiting for the Owner

- Pending commit on `Vinh_dev`: S1.4 (a real run that reaches the end, `[G1]`, `2A.2b`)
- Left for later (Owner, 2026-12-27): `flake.nix` has no Python; CI does not run `scripts/guarded_run_test.py` (needs Windows)

## Last accepted

- 2026-12-29: S1.4 (a real run that reaches the end, `[G1]`, `2A.2b`), Verifier `PASS` in round 2 after 1 repair turn (pending Owner commit)
- 2026-12-28: Hardening Pack 1, Commit 2 (the folder is read less often, and freed only after its worker has stopped), Verifier `PASS` in round 2, no repair
- 2026-12-27: Hardening Pack 1, Commit 1 (guarded test runs, and no test program starts itself), Verifier `PASS` in round 1, commit `afea5e0`
- 2026-12-26: S1.3 (one folder, and every role knows it), Verifier `PASS` in round 3, commit `1916ead`
- 2026-12-24: S1.2 part 2 (undo and Restore on the orchestrator's screen), commit `a2fc6e2`

## Traps

- Keep `## In Progress` empty before launching a Harness run; otherwise `agent_context.py` injects handoff text into Harness Claude sessions and may block final QA verdict output.
