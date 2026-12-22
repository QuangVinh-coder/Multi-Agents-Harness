# CLAUDE.md

Read and follow [`AGENTS.md`](AGENTS.md) for repository layout, commands, coding conventions, 2-layer verification, and hard rules.

## Mandatory 2-layer verification

Match `AGENTS.md`: every UI/UX, Orchestrator/DAG, Board/Inspector/Settings, Daemon, Packs/AccessGate, or CLI/IPC change requires **both** Layer 1 (build + unit/integration + Anti-Mock `total > 0`, `0` skip/only) **and** Layer 2 (`REAL_RUNTIME` UAT E2E on real `ao-spike.exe` + real Electron desktop app for Electron/preload/IPC/UI changes, or live `ao-spike.exe` for pure daemon/HTTP/CLI changes, with isolated `AO_DATA_DIR`, `POL-02`, no F5). Both Verifier and Coordinator MUST visually inspect every captured screenshot (`read_file`) and live daemon/SSE log (existence/`sha256` alone = `BLOCKED`), capture BOTH GREEN valid flows and RED Negative Proof rejections, and deliver an Owner visual report embedding screenshots, scenario table, and live HTTP/log excerpts. Missing Layer 2 = **`BLOCKED`** (never `PASS`); guards need both Negative Proof and Positive Regression Proof, and `0 files / 0 tests = FAIL`.

## App state lives under `~/.ao` only

All app state, the daemon's data dir, `running.json`, worktrees, and the Electron
supervisor's `userData` (Chromium cache, cookies, local/session storage, crash
dumps), must resolve under `~/.ao` (overridable via `AO_DATA_DIR`/`AO_RUN_FILE`).
Never write AO state to `~/Library/Application Support` or any other OS-default
app-data location. The read exceptions are an explicit user-initiated import
from a validated Chrome, Firefox, or Safari profile: read known source files
without modifying them and keep snapshots and results under `~/.ao`; and chat
import reading Conductor's `com.conductor.app/conductor.db` with SQLite
`mode=ro`, never writing or checkpointing it. One
write exception is Chrome mode's native-messaging host manifest, which Chrome
only reads from its own `NativeMessagingHosts` directory: written only by an
explicit `ao browser chrome setup`, removed by `remove`, pointing at a wrapper
under `~/.ao` and holding no AO state. Likewise `ao service install` writes
one launchd/systemd user service file (removed by `ao service uninstall`)
holding only the `ao serve --foreground` command line and environment. The CLI installer
(`scripts/install.sh`) writes one `~/.local/bin/ao` launcher (or
`$AO_INSTALL_BIN_DIR/ao`) that runs `~/.ao/host/current/resources/daemon/ao`
and holds no AO state.
`frontend/src/main.ts` pins Electron's `userData` to
`~/.ao/electron`; do not remove that override. See the hard rule in `AGENTS.md`.

## Design system

Always read [`DESIGN.md`](DESIGN.md) before making any visual or UI decision.
`DESIGN.md` is the current design standard and review guide. Use the approved,
repo-local reference files listed in its "Reference implementation map". Do not
infer a visual rule from another screen just because that screen exists today.
When current code conflicts with the guide, preserve functional behavior and
move the surface toward the guide in the smallest safe change. Build new UI
from shadcn primitives (`components/ui/*`) where a component fits, and log a
targeted migration when an existing mismatch needs broader work.

When showing or demoing frontend changes, `ao preview [url]` renders in the desktop browser panel (the inspector rail's Browser tab) for quick in-session demos only — it **never** replaces Gate G10 `REAL_RUNTIME` verification on real `ao-spike.exe` + real Electron desktop app (`AO_DATA_DIR` isolated). A new `ao preview` target, `ao browser open`, or `ao browser tab new` reveals Browser for the session being viewed without changing the routed session, project, or OS window focus. Passive browser activity (`snapshot`, `click`, `fill`, `errors`, etc.) only badges a hidden Browser tab as unseen; mention "check the Browser tab" when passive activity is the only update.
