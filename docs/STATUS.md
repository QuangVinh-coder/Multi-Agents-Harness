# Project Status

> Live state only, 60 lines at most. Plan: `todo.md`. History: `progress.md`. Known gaps: `findings.md`. Link to them, never copy them.
> Replace old lines, do not append. Update this file first and the handoff file last.

- Updated: 2026-12-24 12:35 by Claude
- Branch and last commit: `Vinh_dev` at `b4e4e0e`

## In Progress

| AI | Task | State | Handoff |
| --- | --- | --- | --- |
| Claude | S1.2 part 2, Orchestrator: contract draft 2 waits for the Owner's approval | PAUSED | [s1-2-part2](handoff/claude-s1-2-part2.md) |

> One row per open chat session: `Claude`, `Codex`, or `AGY` first, then the task, then `IN_PROGRESS` or `PAUSED`, then a link such as [s1-2-part2](handoff/claude-s1-2-part2.md).
> Remove your row when the task ends. **An empty table means the folder is free: start a Harness run only then.**

## Next

1. S1.2 part 2 (board Restore button, undone files list, and two part-1 advisories) in `todo.md`

## Waiting for the Owner

- S1.2 part 2: approve the contract draft and answer its two open questions (Restore only by the Owner's click; remove the journal copy)
- Review and commit the Harness docs/AGENTS update (`AGENTS.md`, `docs/coding-examples.md`, `docs/STATUS.md`, and the comment standard in `.agents/rules/harness-{company-workflow,execution-contract,review-scorecard}.md` and `.agents/skills/agent-qa-tester/SKILL.md`)

## Last accepted

- 2026-12-24: S1.2 part 1 (one engine, one byte-exact undo with restore, no auto commit), commit `b4e4e0e`

## Traps

- Keep `## In Progress` empty before launching a Harness run; otherwise `agent_context.py` injects handoff text into Harness Claude sessions and may block final QA verdict output.
