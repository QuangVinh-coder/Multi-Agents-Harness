# Studio 12-Guild & 6-Phase Production DAG (`Thin Rules, Thick Verifiers`)

Manage and execute the **12-Guild Studio + 6-Phase Production DAG** workflow over Multi-Agents-Harness MCP tools, `ao harness-studio` (run `ao harness-studio --help` for live subcommands/flags), and `ao call`.

The studio architecture enforces **Thin Rules, Thick Verifiers**: specialist agents keep creative problem-solving freedom on implementation details while machine and multimodal gates lock write scopes, hardware mutexes, anti-mock invariants, `sha256`-fenced evidence, integrated UAT, and black-box red-teaming.

## 1. The 12 Studio Guilds (`01..12`)

| Dept | `guildId` | Core Focus & Typical Evidence |
|---|---|---|
| `01` | `guild.design_economy` | Game/system design, economy balancing, normalized design briefs |
| `02` | `guild.concept_art` | Visual direction, silhouettes, color/value sheets, zero-IP-imitation references |
| `03` | `guild.3d_techart` | 3D modeling, retopo, UVs, Custom Split Normals, single root `LODGroup`, `contact_sheet_6view`, `wireframe`, `uv_checker`, `blender_viewport_8view` |
| `04` | `guild.rig_anim` | Armatures, `0°` rest-pose finger grip bones, Shape Keys/BlendShapes, `combatWindows` (`Anticipation`, `ActiveOrImpact`, `Recovery`), `blender_viewport_8view` |
| `05` | `guild.vfx_rendering` | URP shaders (`unity_compile_shader` offscreen `Camera.Render()`, `SRP Batcher == 0`), VFX, `urp_filmstrip_8frame` |
| `06` | `guild.audio` | SFX/music synthesis & mixing, millisecond combat-impact sync (`audio_sync_report`) |
| `07` | `guild.gameplay_ui` | Gameplay systems, InputSystem, HUD/UI, `playmode_screenshot` |
| `08` | `guild.netcode_backend` | Authoritative netcode, PostgreSQL/Docker persistence, Python `uv` 16-thread `SERIALIZABLE` race verification (`acid_race_report`) |
| `09` | `guild.pipeline_tooling` | Build/CI, MCP bridges, Git governance hooks, promoted automated defect gates (`PROMOTED`) |
| `10` | `guild.qa_perf_redteam` | `SPEC_QA`, proactive multimodal `QA_VERIFIER`, `1920x1080` FPS/VRAM telemetry (`vram_fps_profile`), isolated `BLACKBOX_REDTEAM` (`redteam_poc`) |
| `11` | `guild.l10n_liveops` | Localization tables, telemetry schemas, live-ops configs |
| `12` | `guild.harness_meta` | Harness orchestration policies, role routing, experience curation |

## 2. The 6-Phase Production DAG

1. **Phase 1 — `INTAKE_DAG`:** Decompose user goals into topological DAG nodes (`harness_dag_upsert` / `harness_dag_get`) bound to `guildId`, explicit disjoint `allowedFilesScope` (never `"."` or `"**"` even under `Full Auto` or `ZERO_TOUCH_DEV_LEASE`), and `requiredMutexKeys`.
2. **Phase 2 — `QUALITY_CONTRACT` (Shift-Left):** `SPEC_QA` authors and locks the `QualityContract` (`AC-1..N`, `Rubric`, `antiMockRule`, `requiredEvidenceKind`, `interfaceContracts`) via `contract-submit` **before** any specialist writes files.
3. **Phase 3 — `SPECIALIST_EXEC`:** Topological specialist execution with top-K guild `ExperienceMemory` injection and guild MCP filtering, followed automatically by `AllowedFiles` check (auto-pairing `.meta` sidecars & honoring `ignore_globs`) → `AntimockGate` → `LINT_TEST` → multimodal `QA_VERIFIER` (`qa-submit`) → auto-fix / 4-polar independent `CTO` arbitration.
4. **Phase 4 — `INTEGRATED_UAT`:** Profile-driven real-engine verification (`verification_profile`: `generic`, `web`, `go-daemon`, `unity-3d-studio`), driving `1920x1080` PlayMode/Standalone flows (`PlaytestAutomationAgent` on `127.0.0.1` + `Cua`) with foreground window focus and `< 3.5 GiB` Dedicated VRAM / FPS telemetry.
5. **Phase 5 — `BLACKBOX_REDTEAM`:** Code-isolated Black-Box Hacker runs in a temporary directory containing **only `SurfaceManifest.json`** (zero access to `docs/**`, `Contracts/**`, `.agents/**`, `QualityContract`, or Executor/QA chat). Submits via `redteam-submit`; only reproducible PoCs (`attackVector` + `pocSteps`) route back to the owning `guildId` for 3-layer repair.
6. **Phase 6 — `RELEASE_DISTILL`:** Defect-to-Experience distillation into `harness_experience_memories` + `.harness/experience/<guild_id>.md` across guilds `01..12` (auto-enqueuing a `09` `guild.pipeline_tooling` gate-promotion task when `hitCount >= 2`).

## 3. One Project Folder, Hardware Mutex & Multimodal Evidence

- **One folder, one writer:** Every task of every run (`Quick`, `Standard`, `Full Studio`) works in the project folder, on the branch that is checked out there, one after another. Phases 2 to 6 read, test, and repair that same folder. While somebody else writes there, a run or a task waits and starts by itself. No phase commits, merges, creates a branch, or changes the staging area: the work stays as uncommitted files for the Owner.
- **Refusals before anything starts:** A run is refused on `main`, `master`, a branch in `protected_branches`, a detached `HEAD`, or a branch that cannot be read; the answer names the branch, and the Owner has to check out a work branch. A run is also refused when one of its tasks lives in a copy of the project (the answer names the task) or when the request names an `integrationSessionId`, which is not used any more.
- **Hardware Mutexes:** Required mutexes (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`) are acquired sequentially in deterministic order, minting a signed `<workspaceRoot>/Library/AntigravityBridgeV2/harness_lease.json` (`HARNESS_LEASE_TOKEN` / `HARNESS_LEASE_FILE`) for zero-popup bridge execution and revoking it immediately when the turn ends.
- **Required `sha256`-Fenced Evidence Kinds (`harness_evidence_register`):**
  - `contact_sheet_6view`, `wireframe`, `uv_checker` (3D geometry/UV/material proof)
  - `blender_viewport_8view` (live Blender 5.2.6 LTS 8-angle viewport Vision loop)
  - `urp_filmstrip_8frame` (Unity URP 8-frame lifecycle filmstrip)
  - `audio_sync_report` (millisecond delta between audio peak and `ActiveOrImpact` window)
  - `playmode_screenshot`, `vram_fps_profile` (`1920x1080` PlayMode/Standalone UI & FPS/VRAM telemetry)
  - `acid_race_report` (`SERIALIZABLE` 16-thread concurrency race test via Python `uv`)
  - `redteam_poc` (reproducible black-box exploit PoC)

## 4. Studio MCP Tools & CLI Discovery

Prefer typed MCP tools in Developer Mode Chat sessions:
- `harness_guilds_list` — list the 12 Studio Guild configurations, allowed globs, MCP allowlists, mutexes, and model routing (`fallbacks[]`).
- `harness_dag_upsert` / `harness_dag_get` — create, update, or inspect 6-Phase Production DAG nodes for a project/batch.
- `harness_contract_get` — inspect the locked Phase 2 `QualityContract` (`AC-1..N` & `Rubric`).
- `harness_evidence_register` — register a `sha256`-fenced multimodal evidence artifact and metrics JSON at the current revision.
- `harness_experience_list` — query distilled `ExperienceMemory` lessons by project and `guildId` (`01..12`; canonical host bootstrap seed lives at `.harness/seed/operational_pitfalls_9.json`).
- `harness_undo_list` — list the tasks whose files the Harness took back, brought back, or could not finish, with names of files only. You cannot restore a task: tell the Owner to press "Khôi phục" beside the task's title, right above the message box of the orchestrator's chat (for a task of an older run: in the Trace sheet there, with that run chosen; not on the Board). Do not rebuild the files yourself instead.
- `harness_review_run` — trigger the Thick Verifier loop on a worker session (CLI equivalent: `ao harness-review run <sessionId>`).

From the shell, run `ao harness-studio --help`, `ao harness-review --help`, or `ao actions ls` / `ao call <action>` to inspect or invoke Studio endpoints over loopback HTTP. Note that changing `autonomy_mode` is strictly **Owner-only**, role-bound review tokens are locked to their single submit endpoint (`contract-submit`, `qa-submit`, `redteam-submit`), and all Studio control routes are blocked on the opt-in LAN listener.
