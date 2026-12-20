# ao spawn

Spawn a worker or orchestrator agent session in a registered project, or a standalone worker session that is not tied to a project.
Standalone sessions run in an Orchestrator-managed directory. Register a project first with `ao project add` for project-scoped sessions.

## Syntax

```
ao spawn [flags]
```

## Flags

| Flag | Meaning | Default / Required |
|---|---|---|
| `--branch string` | Branch for the session worktree | `orchestrator/<session-id>/root` |
| `--claim-pr string` | Claim an existing PR. For review-only work, add `--no-takeover --review` | - |
| `--kind string` | Session role: `worker` or `orchestrator` | `worker` |
| `--harness string` | Agent harness override (see list below); omit by default so the daemon applies Harness Role Routing (`Settings → Phân vai`) for `EXECUTOR` / `ORCHESTRATOR` | Harness Role Routing (`Grant → Task → Project → App`), fallback to project `worker.agent` |
| `--issue string` | Issue id to associate with the session | - |
| `--model string` | Agent model override for this session only; omit by default to use Role Routing | - |
| `--effort string` | Reasoning effort override for this session only (for example `low`, `medium`, `high`); overrides project/role config | - |
| `--read-only` | Enforce adapter read-only confinement and attach a `READ_ONLY` Harness Grant scope before launching a worker audit (worker only) | `false` |
| `--scope string` | Attach an explicit Harness Grant `AllowedFiles` scope on spawn (comma-separated paths/globs, or `READ_ONLY` for read-only audits; never `.` or `**`; `.meta` sidecars auto-pair; worker only) | Derived from linked Studio DAG node / Guild write globs |
| `--permission string` | Permission mode for this session only: `default`, `accept-edits`, `auto`, or `bypass-permissions`; a spawn from a session in the same project cannot exceed the project's role setting, and an orchestrator cannot exceed its own mode when the project sets none | The project's role setting; when the project sets none, a worker spawned from an orchestrator takes the orchestrator's mode |
| `--account string` | Claude Code, Codex or Antigravity (agy) account id to start on (from `ao account ls`); the account must be signed in | The agent's default account |
| `--name string` | Display name shown in the sidebar (max 100 characters) | Required |
| `--mode chat\|tui` | Initial session interface; Chat requires harness support | Daemon default, otherwise Terminal UI |
| `--output artifact` | Ask the worker for a file in its artifact directory instead of a PR | Ordinary task |
| `--review` | Claim the PR to review it, not work on it: turn off automatic CI and review-comment fixing and native auto-review before the claim. Implies `--no-takeover` | Requires `--claim-pr` |
| `--no-takeover` | Refuse if another active session owns the claimed PR (requires `--claim-pr`) | - |
| `-p, --project string` | Project id to spawn the session in | Optional when `--standalone` is used; defaults to `AO_PROJECT_ID` or the current repo's registered project |
| `--standalone` | Spawn a projectless worker session in an Orchestrator-managed directory | Disabled when `--project` is set |
| `--prompt string` | Initial prompt for the agent | - |
| `--skip-agent-check` | Skip CLI readiness warnings; the daemon still validates launch readiness | - |
| `--tracker-provider string` | Issue tracker provider: `github` | `github` |

`--agent` is an alias for `--harness`.

Available harnesses: `claude-code`, `codex`, `agy`. Check `ao agent ls --refresh` for readiness on the installed build.

For **12-Guild Studio** workflows (see [commands/harness-studio.md](harness-studio.md)), the `session_spawn` MCP tool also accepts `guildId` (`01` `guild.design_economy` .. `12` `guild.harness_meta`), `scope`, and `readOnly` so the spawned specialist inherits its guild's model routing (`fallbacks[]`), MCP server filter, top-K `ExperienceMemory` guardrails, and required `sha256` evidence contract.

## Examples

```bash
# Spawn a worker for issue 142 in the agent-orchestrator project
ao spawn --project agent-orchestrator --issue 142 --name "fix-session-leak" --prompt "Fix the session leak described in issue 142. Branch off upstream/main."
```

```bash
# Spawn a worker to continue implementation on an existing PR
ao spawn --project agent-orchestrator --name "continue-pr-88" --claim-pr 88 --prompt "Continue implementation on PR 88."
```

```bash
# Spawn a worker to review someone else's PR: it claims the PR with automatic
# fixing and native auto-review off, so it gets none of the PR's CI failures or
# review comments
ao spawn --project agent-orchestrator --name "review-pr-88" --claim-pr 88 --no-takeover --review --prompt "Review PR 88 and submit only the requested provider review. The PR is not the user's; do not change it."
```

```bash
# Spawn an orchestrator using the project's orchestrator configuration
ao spawn --project agent-orchestrator --kind orchestrator --name "coordinate-fix" \
  --prompt "Coordinate the fix and report the worker PR."
```

```bash
# Spawn a read-only audit worker (adapter-enforced read-only + READ_ONLY Grant scope)
ao spawn --project my-project --read-only --scope READ_ONLY --name "audit-auth-flow" \
  --prompt "Inspect the authentication flow in read-only mode and report findings."
```

```bash
# Spawn a standalone worker whose deliverable is an artifact file, not a PR
ao spawn --standalone --agent claude-code --output artifact --name "q3-report" \
  --prompt "Write a one-page summary of Q3 incidents."
```
