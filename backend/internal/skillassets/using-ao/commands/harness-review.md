# ao harness-review

Run or inspect structured local Harness QA reviews for a worker session.

Use `ao harness-review` for local Harness verification (worktree scope check, project `lint/test`, independent read-only QA, auto-fix loop, and automatic CTO arbitration) instead of treating `ao report --done` alone as final completion or spawning a separate `[QA]` worker session.

## Syntax

```
ao harness-review <subcommand> <sessionId> [flags]
```

## Subcommands

---

### ao harness-review run

Trigger the Harness verification loop (`AllowedFiles` diff check → `lint/test` → independent read-only QA → auto-fix / CTO arbitration) on a worker session's worktree and current revision.

**Syntax:**
```
ao harness-review run <sessionId> [flags]
```

**Flags:**

| Flag | Meaning | Default / Required |
|---|---|---|
| `--scope string` | Explicit `AllowedFiles` scope (comma-separated paths/globs, or `READ_ONLY` for read-only audits; never pass `**`) | Existing Grant scope |
| `--read-only` | Mark task as a `READ_ONLY` audit (no workspace edits allowed) | `false` |
| `--owner-ol string` | Optional Owner OL ID (for example `OL-2026-12-10-01`) | - |
| `--json` | Output the Harness review snapshot as JSON | `false` |

**Behavior & boundaries:**
- If the worker session's Harness Grant is still `PENDING_APPROVAL` (or incomplete for `PHASE_2`), ask the user to approve the Grant in the Board/Inspector (`ao://sessions/{project-id}/{worker-session-id}`) and re-run `ao harness-review run <sessionId>` once approved.
- Only one Harness run may be active per worker session at a time; a duplicate trigger returns `409 HARNESS_RUN_BUSY`.
- Independent QA runs in a clean read-only session and cannot modify files; if the worktree changes during QA or after `QA_PASS`, the session transitions to `STALE` (`Cần kiểm lại`).

**Examples:**

```bash
# Trigger Harness review with an explicit file scope
ao harness-review run repo-2 --scope "backend/internal/daemon/daemon.go,backend/internal/harnessloop/*"

# Trigger Harness review for a read-only audit worker
ao harness-review run repo-3 --read-only --scope READ_ONLY

# Trigger and return machine-readable JSON snapshot
ao harness-review run repo-2 --json
```

---

### ao harness-review status

Read the current Harness review state and round history for a worker session. When MCP tools are available in a Chat session, prefer the read-only MCP tools `harness_review_get`, `harness_grant_get`, and `harness_role_configs_list`; use `ao harness-review status` as the CLI fallback.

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
