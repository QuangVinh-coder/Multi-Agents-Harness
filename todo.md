# Multi-Agents-Harness — Master Roadmap & Checklist (`todo.md` — v3 Locked)

> **Goal:** Build **Multi-Agents-Harness** into an overnight multi-agent orchestration framework that is **safe, truth-measured, non-self-throttling, and recoverable** for both **Web/Backend (real DB + 3rd-party APIs)** and **3D Games (`GameProject3D`: Unity 6 + Blender 5.2.6 + .NET Persistence/Gateway)**.
>
> **Active branches:** `Vinh_dev` (`Multi-Agents-Harness`) · `dev-studio-goblin-e2e` (`GameProject3D`)

---

## 4 Core Pillars (Locked After 2 Audit Rounds)

1. **Truth by Physics, NOT by Prose:** AI self-praise and self-grading carry weight `0`. Every final `PASS` status must attach server-collected evidence produced directly against the **exact final integrated build** (compilation, real DB, real network, 3D math, real screenshots).
2. **Capability Isolation Over Verbal Bans:** Lock permissions and hide tools at the Go daemon layer (`access_gate.go` + `ao-mcp` proxy); **never store `.env` files containing real keys inside the project directory, never inherit host environment variables or copy `.dev.vars`, and never print raw tokens into AI prompts or logs**; inject only least-privilege **Sandbox** credentials into approved processes; use positive directives in prompts to avoid the "Pink Elephant" effect.
3. **Closed Contract Court + 5 Global Invariants (`#G1..#G5`) + Verified Escape Hatch:**
   - Every node automatically carries **5 Global Invariants**: `#G1` Security/Authorization, `#G2` Data Integrity / No loss of existing data, `#G3` No crash / resource leaks, `#G4` No regressions in locked features, `#G5` No secret exposure.
   - Reviewers/QA block with `FAIL` (or `HOLD` for independent verification) whenever a **reproducible breaking PoC** violates `#R<x>` or `#G1..#G5`. Only subjective/aesthetic suggestions outside `#R` and `#G` are downgraded to `ADVISORY` (`0` blocking power).
   - An Executor reporting `BLOCKED_WITH_EVIDENCE` **is never auto-passed** — it must prove the root blocker and go through 1 short independent verify/unblock attempt (`<= 10` minutes) before entering `Quarantine`.
4. **Stateless Thin Vertical Slices & Scoped Rollback:**
   - Prefer **Thin Vertical Slices** (delivering one small end-to-end user action that can be tested for real immediately) over 4 disconnected horizontal layers (`DB -> Service -> API -> UI`).
   - Strictly separate 4 technical states (`NODE_VERIFIED` [Layer 1] -> `INTEGRATION_PENDING` -> **`PASS`** [integrated build passes BOTH Layer 1 + Layer 2 E2E] -> `BLOCKED_WITH_EVIDENCE`) and keep **Owner Decisions** separate (`Keep` / `Request Fix` / `Reject`).
   - Never pass half-finished broken code mid-flight, and **never enforce a hard token cap that pressures AI into cutting corners or aborts a green run about to finish**: revert only the node's own changes back to its pre-write snapshot (FORBID global `git reset` / fallback to `HEAD`, NEVER auto `git commit`) and mark `NODE_TOO_LARGE` for splitting only when a node is **still failing/unfinished** AND approaches/hits platform `auto-compact`, or repeats the same error `>= 2` consecutive turns (`Fresh-Context Pivot`). Optional Owner-configured overnight budgets are accumulated and atomically pre-reserved per root task.

## Non-Negotiable Rules & Host Hardware
- **Security:** `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), never read `.env`, **zero AI agents may run `git commit`/`git push`** (including worktree workers in `harness_studio_commands.go`; only the Go daemon may create 1 clean commit when the Owner explicitly clicks the morning approval button, and never auto `git push`), never mutate `main`/`master`.
- **Host Hardware (Windows + RTX 3050, 4 GB VRAM, ~37.5 GiB Commit):** Unity 6 projects **run strictly single-threaded via `IN_PLACE_BRANCH_LEASE`** (forbid parallel Unity worktrees). Acquire the **host-wide GPU Mutex** (`gpu:host` via existing `Hardware Mutex Resource Leases`) for every Blender step, Unity PlayMode run, Phase 4 UAT, and Launch Preview; **ONLY terminate processes spawned by the current run** (matching PID + creation timestamp) — never close unsaved apps opened by the Owner.

---

## Milestone 1 — 4-Mode UI, Worktree/In-Place, Impact Audit & Anti-Bypass Rules `[UAT COMPLETE]`

- [x] **1.1** 4-mode Orchestrator chat (`Chat` / `Quick` / `Standard` / `Full Studio`) + Board sync (ONLY `Full Studio` exposes `Step / Overnight`).
- [x] **1.2** Live Git branch indicator, branch mismatch warning + 1-click `defaultBranch` switcher, quick `Worktree <-> In-Place` toggle, protected-branch warning & `HTTP 409` block, and 7 In-Place lifecycle fixes.
- [x] **1.3** Phase 2 `SPEC_QA` Pre-Execution Impact Audit (persisted contract, injected into Executor/QA prompts, displayed in Inspector).
- [x] **1.4** Hardened Harness V2 & `GameProject3D` rules (`verify-staged-commit.mjs`, `.agents/packs/gameproject3d-unity.yaml` granting `Contracts/Economy/**` to Guild 01, separated Poles 3/4, clarified read-only sandboxes).
- [x] **1.5** Passed full 2-layer verification (`vitest 21/21`, `tsgo`, `go test`, `REAL_RUNTIME` Playwright 5/5 cases, 8 real screenshots, HTTP `409` Negative Proof) + packaged Electron Desktop App.
- [x] **1.6a** Owner committed Milestone 1 on `Vinh_dev` (`Multi-Agents-Harness`).
- [ ] **1.6b** Owner commits 5 rule/pack files on `dev-studio-goblin-e2e` (`GameProject3D`) + `todo.md` in Harness when ready.
- [ ] **1.6c** *(Optional minor UX)* Hide the green `Restart Orchestrator` banner when a project has never opened an Orchestrator session.

---

## Milestone 2 — Safety, Recovery, Trusted Evidence & Real Web/Game Runs

> **Reuse Existing Infrastructure (No Duplication):** Wire `2A`–`2D` directly into `access_gate.go`, `ao-mcp`, `Hardware Mutex Resource Leases`, `Cua` MCP, `harness_batch_traces`, `watchdog`, and `RollbackScopedNodeChanges` — do not invent parallel lock or logging subsystems.

### Package 2A — System Safety, Resource Protection, Recovery & Overnight Circuit Breakers *(Do First — Hard Blocker Before Enabling Overnight)*
- [ ] **2A.1 Fix Live App Bugs, MCP Trust Lock, Pack Conflicts & Write Scope (`RCE` & Scope Guard):**
  - [ ] **Fix live bugs captured on the app:** `phase 2 SPEC_QA failed: ACP MCP server "unity-antigravity-v2" requires a command` (`acp/session_setup.go:L101` + `connectors_wiring.go`) and `batch run not found`.
  - [ ] Auto-load `<project>/.agents/mcp_config.json` but **ONLY spawn MCP servers whose executable path/source is in an Owner-approved allowlist** (new/modified configs require approval; forbid executing untrusted binaries during probe); detect `allowedWriteGlobs` vs `protectedVerificationGlobs` conflicts at pack load time (enforce `DENY > ALLOW`, clean up existing conflicts in `packs/builtin/unity-3d-studio.yaml` for `Contracts/Economy/**` & `Tools/Verification/audio_*`).
  - [ ] Separate **Hard Blocks** (outside `allowedWriteGlobs`, touching `ProtectedVerificationGlobs`, editing/deleting pre-existing baseline tests, `DROP TABLE`/editing merged migrations, Pack-scoped `Anti-Prior Linters` such as `Assets/Scripts/Netcode/` in the Unity pack and `&&` specifically for PowerShell 5.1) vs **Permitted edits to brand-new tests authored inside the current node**.
- [ ] **2A.2 Project Secret Vault (Sandbox Only), Leak Closure & Lease Token Proxy:**
  - [ ] **Close 3 verified codebase leaks:** (1) Remove blanket `os.Environ()` inheritance in `runner.go:L226` (pass minimal allowlisted env + approved Sandbox Vault entries only); (2) Remove `.dev.vars` copying in `harness_wiring_realapp.go:L214`; (3) **Stop injecting raw `HARNESS_LEASE_TOKEN` into Executor prompts** (`command_resolver.go:L601`, `studio_dag_specialist.go:L110`) and route token forwarding exclusively through `access_gate.go` + `ao-mcp` proxy (including `Cua`, logging calls to `harness_batch_traces`).
  - [ ] **Fix manual-approval override bug (`workspace_lease_lifecycle.go:L240-243`):** Preserve `MANUAL_GRANTS` when the Owner selects manual approval (never silently coerce to `ZERO_TOUCH_DEV_LEASE`); attach a **monotonic epoch (`leaseEpoch` + `projectId` + `nodeId`)** to proxied `HARNESS_LEASE_TOKEN` values so stale Unity/Blender commands from prior runs are rejected after daemon restarts.
  - [ ] Overnight vault **accepts least-privilege Sandbox credentials only** (FORBID real Production keys) + target domain allowlist + isolation of project code from secret files and Harness control ports; `Output Redactor` masks raw values, **Base64, URL-encoded forms**, `Bearer `/`Authorization`/`Password=` across stdout/stderr/traces/logs.
- [ ] **2A.3 Resource Circuit Breakers, 15s Pre-Flight, Atomic Budget & "3 Windows Killers":**
  - [ ] **15-Second Pre-Flight Readiness Gate:** Before entering `Overnight`, verify required background services (DB/Docker/Unity per Pack), green MCP health via existing Connectors, valid Git branch, and `>= 5 GB` free disk space; show clear actionable instructions and **block overnight start** if any prerequisite fails.
  - [ ] **Wire & Fix Host GPU Mutex (`Hardware Mutex Resource Leases`):** Bind `gpu:host` to Phase 4 UAT (`studio_dag_gates.go:L54`) and Launch Preview; **fix `workspace_lease_lifecycle.go:L306`** (losing any required lease on renewal -> abort immediately instead of silently continuing); **ONLY kill processes started by the current run** (matching PID + start time — if an Owner-opened Blender/Unity instance is active, wait with timeout and report busy; never kill unsaved work).
  - [ ] **Accurate Context Meter, Atomic Overnight Budget & Auto-Hibernate:** Fix context denominator display to each adapter's real configurable window (e.g., `Codex 258K`, `AGY 512K`, dropping fake `1M`); **do not apply hard mid-turn token cutoffs while a node is progressing cleanly**, split (`NODE_TOO_LARGE`) only if still failing near/at `auto-compact`. Wire `TokenUsageFn` into `buildUnifiedRunRequest` (`harness_studio_unified_bridge.go:L369`) with atomic SQLite pre-reservation for the **optional Owner-set overnight cap** (preventing 2 parallel workers from overshooting; missing telemetry -> stop issuing new turns). On `429`/budget exhaustion -> save clean checkpoint and close run-owned child processes to free RAM/VRAM.
  - [ ] **Counter the 3 Windows Killers & 3 AM Adapter Hangs:** Sleep-prevention flag (`SetThreadExecutionState`); short `2–5s` retry on Windows Defender locks on freshly built `.exe` binaries; use existing **`Cua` MCP** to handle blocking Unity modals (`Safe Mode`/`API Update`); add **Adapter I/O Heartbeat Timeout** to `watchdog` to cut and recover silently hung `agy`/`codex`/`ao-mcp` processes.
- [ ] **2A.4 Safe Snapshots (Code + DB), Stop vs Power-Loss Separation & Offline Crash Diagnostics:**
  - [ ] **Replace `git reset` / fallback to `HEAD` (`cto_recovery.go:L290`) with Hidden Git Checkpoints (`Option A`) & DAG-Aware Rollback Core:** Before first write and after each `PASS` node, the Go daemon captures a **hidden Git tree snapshot** (`git write-tree` via temp index + pin `refs/harness/checkpoints/<batch>/<node>`, never touching `HEAD`/`.git/index` and **NEVER auto `git commit`**; includes Owner's uncommitted edits, untracked files, `.meta` sidecars + Sandbox DB snapshot for DB-writing nodes). The rollback core checks DAG dependencies (e.g., B depends on A -> dry-run on copy, offer "Revert A only" vs "Revert A+B", block on interleaved manual edits, new data loss, or irreversible external transactions); **missing checkpoint or post-node edits -> fail safe**, never fall back to `HEAD`. Remove auto `git commit` from worktree workers (`harness_studio_commands.go:L319`).
  - [ ] **Pre-Delivery Isolated Integration Build (`unified_runner_phases.go:L190` vs `studio_dag_gates.go:L344`):** Merge changes into an isolated integration tree **BEFORE** Phase 4 Integrated UAT & Phase 5 Red-Team, preserving the exact green build for Owner preview (committing only upon Owner approval).
  - [ ] **Separate User Stop vs Power Loss (`harness_studio_full_auto_bridge.go:L45`):** Persist `USER_STOPPED` before responding to the UI (distinct from `INTERRUPTED_RECOVERABLE`); persist durable `Idempotency Key` and reconcile actual target state before retry (guarding against dropped final lines in `batch_trace.go:L55`).
  - [ ] Separate **Evidence storage (NEVER auto-deleted)** from **Temporary scratch**; maintain an **offline last-status checkpoint file** (batch/node/attempt/timestamp/latest error outside SQLite, scrubbed through `2A.2`) with end-to-end request IDs so failures remain diagnosable even if the daemon crashes.
- [ ] **2A.5 Automated 3-Color Package Gate (Anti-`Slopsquatting` & Malware Without Pushing Guesswork to Owner):**
  - [ ] Before any package install (`npm`/`dotnet`/`pip`/`Packages/manifest.json`), the Go daemon queries official registries (`npm`/`PyPI`/`NuGet`/`Unity UPM`) + `OSV.dev`: **Red** (malware/critical CVE/typosquat/non-existent -> hard block); **Green** (first-party or established + high popularity, clean on `OSV.dev`, commercially safe license `MIT`/`Apache`/`BSD`, pinned version & `--ignore-scripts` -> auto-install overnight with `License Provenance` log); **Yellow** (new/low-download package or sensitive license like `GPL` -> pause only that node with a clear review ticket while other nodes continue).

### Package 2B — Trusted Evidence, Evidence Court & Contract Versioning
- [ ] **2B.1 Evidence Boundary & Structured Anti-`0 test = PASS`:**
  - [ ] Go daemon collects physical evidence directly into `AO_HARNESS_EVIDENCE_DIR` (stamped with build hash + `X-Harness-Run-ID`, validating magic bytes/real resolution — unwritable by Executors); fail closed when Phase 4/5 hooks (`IntegratedUATFn`/`RunRedTeamHackerFn` in `studio_dag_gates.go:L30,L203`) are nil or Phase 2 `impactAudit` is empty in `standard`/`full-studio` (never silently mark `DONE`), and enforce Electron desktop verification for Electron/preload/IPC/UI changes (never downgrade to `-Web`/browser).
  - [ ] Count test results **per required test suite** (**Go, Vitest, .NET**; parsing structured JSON/JUnit to avoid false failures on auxiliary `[no test files]` packages).
  - [ ] Run a **lightweight AST scan (`< 50 ms`)** rejecting empty test functions or constant assertions (`expect(true).toBe(true)`), plus require bug-repro tests to fail RED before the fix and pass GREEN after.
- [ ] **2B.2 Evidence Court + 5 Global Invariants `#G1..#G5` + Commitment Breaker:**
  - [ ] `#R<x>` violation with PoC -> `FAIL`; `#G1..#G5` violation with PoC -> `HOLD/FAIL`; commentary outside `#R`/`#G` -> `ADVISORY` (`0` blocking power); enforce Layer 2 `verifySubmitQALayer2Evidence` on `CTO_APPROVE` (`coordinator_cto.go:L178-L227`) so CTO can never bypass missing/untrusted evidence.
  - [ ] `BLOCKED_WITH_EVIDENCE` requires at least 1 verifiable on-disk evidence file (reject empty `evidencePaths` in `coordinator_escape_hatch.go:L322`) and runs 1 short independent verify/unblock attempt (`<= 10` min) before entering `Quarantine`.
  - [ ] `Fresh-Context Pivot`: fix round 2 opens a clean fresh session (retaining cumulative budget), passing only real failure output + previously failed hypotheses.
  - [ ] Every verification gate requires **2-way proof**: **Negative Proof** (injected cheat -> RED) **AND Positive Regression Proof** (valid baseline -> GREEN).
- [ ] **2B.3 Contract Versioning & Cache Invalidation:**
  - [ ] Stamp `contractVersion`, `baseCommit`, and `inputHash` on all verification results; when a contract changes (backward-compatible additions only via `CONTRACT_AMENDMENT_REQUEST`), automatically invalidate and re-run affected nodes against the integrated build.

### Package 2C — Real End-to-End Web/Backend Vertical Slice (+ Recovery)
- [ ] **2C.1 Dynamic Verification Matrix by Feature Tags (`[DB_WRITE]`, `[NETWORK]`, `[TIME_SENSITIVE]`, `[UI_INPUT]`):**
  - [ ] **Real Wiring & Orphan Scan (at Integration Milestone):** UI triggers real requests + real DB writes; declare API consumer type (`UI`, `EXTERNAL_WEBHOOK`, `INTERNAL`) so 3rd-party webhooks are not falsely flagged as orphans.
  - [ ] **Pull-the-Plug + Fault Injection (`[NETWORK]`/`[UI_INPUT]`):** Stop backend or inject `500`/malformed inputs -> UI surfaces real errors cleanly.
  - [ ] **Server Restart + Concurrent Double-Submit (`[DB_WRITE]`):** Restart preserves persisted data; 2–5 simultaneous duplicate requests execute exactly `1` time.
  - [ ] **UTF-8 Fuzzing + `23:59 -> 00:01` Midnight Rollover (`[TIME_SENSITIVE]`):** Use UAT clock env/headers (never mutate Windows system time).
  - [ ] **Migration Upgrade Test on Legacy Data:** Back up DB before migration; prove migrations pass green on a clone containing prior-version data.
  - [ ] **Live `2A.4` Drill (Rollback & Stop):** Test reverting Node A when Node B depends on it (preserving Owner's manual edits, newer data & Git history); test mid-write interruption and Owner Stop.
  - [ ] **True Progress Meter & Sterile Operating Room:** Track target failure count over a fixed test suite; dynamic ports + `X-Harness-Run-ID` + full child-process tree cleanup.

### Package 2D — Real 3D Game Vertical Slice & Targeted Adversarial Audit
- [ ] **2D.1 Guild MCP Pre-Flight & Unity v2 Bridge Hardening:**
  - [ ] MCP Pre-Flight verifies server name, Guild tool allowlist, version, and permissions (blocking legacy `unity-antigravity-mcp_unity` v1) through the `access_gate.go` + `ao-mcp` proxy built in `2A.2`; fail fast and suggest switching adapters if `agy` Terminal cannot pass required MCP parameters.
  - [ ] Harden `unity-antigravity-mcp-v2` and `LiveBridgeCommands.cs` to validate `HARNESS_LEASE_TOKEN` + `leaseEpoch` + matching project/node/autonomy mode immediately before every Tier 2 command (proving stale post-restart commands and `MANUAL_GRANTS` commands are rejected while valid commands succeed).
- [ ] **2D.2 Greybox-First 3D Game Vertical Slice Verification:**
  - [ ] Prove end-to-end gameplay/collision/network API for 1 feature (e.g., Goblin) passes green on Unity 6 + .NET Backend using greybox meshes within the RTX 3050 4 GB VRAM budget before unlocking high-detail art production.
- [ ] **2D.3 One Focused Independent Red-Team Audit on High-Risk Boundaries (`2A–2D`):**
  - [ ] Deep review of secrets/security, data integrity, MCP/lease enforcement, and host resources; every patch requires both **Negative Proof** and **Positive Regression Proof**. *(Unlock real `Overnight` mode ONLY after all of `2A–2D` pass green!)*

---

## Milestone 3 — 1-Prompt Overnight Factory & Non-Technical Owner Experience

- [ ] **3A.1 Wire `IntakePlannerFn` & Day-0 Brownfield Onboarding:**
  - [ ] When opening a new/legacy project lacking `.agents/packs/*.yaml`, using nested monorepo paths (e.g., `apps/api/`), having `0` tests, or missing `.env.example`: scan source/manifests **(never reading `.env`)** to generate a **draft Pack** (directories, write scopes, run/test commands, required Sandbox Vault variable names) for 30-second Owner confirmation; record baseline errors before editing; if `0 tests`, run a **supervised Step 0** to install a test runner and author *Characterization Tests* for the target slice (still forbidding `PASS` without required tests).
  - [ ] Split planning into **Tier 1 (Versioned Core Data Contracts + `#R1..#R15` + `#G1..#G5`)** -> **Tier 2 (Independent Thin Vertical Slices sized cleanly for 1 fresh session — without artificial hard token caps forcing shortcuts)**; validate any Owner-set budget cap upfront and accumulate costs per root task.
- [ ] **3A.2 "2-Minute Conflict Check & Draft Approval" Gate + Default Autonomy Rules:**
  - [ ] Surface conflicting requirements + flag any Yellow-light packages (from `2A.5`) + **pre-lock what runs autonomously vs what must pause** before bedtime.
- [ ] **3B.1 Versioned Shared Artifact Registry (SQLite CDC) & Night 1 -> Night N Continuity:**
  - [ ] Baton handoff cards `<= 2 KB` stored in SQLite metadata (streamed live via SSE `/api/v1/events`), extracted by the Go daemon from real signatures (`contractVersion`, `baseCommit`, `inputHash`, evidence, `License Provenance`).
  - [ ] **Clearly separate `Resume Run` vs `New Task` (`harness_studio_unified_bridge.go:L233,L292`):** Maintain a **per-project/branch progress ledger** (kept work, rejected work, pending work). Subsequent nights reconcile `inputHash` against real disk code/docs (including Owner's uncommitted edits) + DB + contracts — never re-doing independent kept work, never resurrecting rejected work, and only proposing doc updates at end of run for Owner approval.
- [ ] **3B.2 "Morning Coffee" Digest, `1-Click Launch Preview`, `Safe Rollback` & `Offline Diagnostics Export`:**
  - [ ] Top-of-page summary showing: (1) `PASS` items with real screenshots; (2) Machine measurements + 3rd-party verification badges (*Local* / *Sandbox* / *Unverified on Prod*); (3) `BLOCKED_WITH_EVIDENCE` decision queue; (4) Mandatory **"Blind Spots / Unverified Risks"** section.
  - [ ] **`Launch Preview` button:** Launches the exact verified build (matching build hash) with isolated test data + Sandbox secrets injected from the Vault into RAM only; auto-selects free ports; reports missing environment prerequisites with action buttons (**Start Docker** / **Open Unity** / **Switch Port** -> **Re-check**); **`Stop Preview`** closes only the preview processes it spawned.
  - [ ] **`Keep / Request Fix / Reject` & `1-Click Accept & Create 1 Clean Commit`:** Wire UI to the DAG-aware rollback core verified in `2A.4`/`2C.1` (clearly showing **Revert A** vs **Revert A + B** and blocking on data/interleaved-edit risks); after Owner approval, **1 click on "Create 1 Clean Commit"** makes the Go daemon (never AI) create exactly 1 clean commit after passing verification hooks (never auto `git push`).
  - [ ] **`Export Overnight Diagnostics` button (wiring `ReportProblemContent.tsx` + `ao triage --offline`):** Reads the `2A.4` offline checkpoint + `2A.2`-redacted daemon/DAG/MCP/adapter logs (no GitHub lookup, no SQLite open, no AI calls, excludes source code and screenshots by default, shows full preview before saving/sharing).
- [ ] **3C.1 Production 3D Verification Gate (Hard 3D Math + S0 4-View VLM):**
  - [ ] **Hard 3D Math (auto-blocking):** LOD0/LOD1 triangle budgets, foot ground contact (`<= 2 cm`), `0` inverted normals, zero UV overlap on Lightmap UV2 / unique bake regions *(mirrored symmetrical UVs permitted)*, `0` hero/character materials breaking SRP Batcher *(VFX/UI exempt)*, valid `Socket` anchors, baseline + delta VRAM (`< 3.5 GiB` on RTX 3050), audio sync tolerance (`<= 25 ms`).
  - [ ] **History-Blind 4-View VLM (S0 Structural Defects Only):** Checks 3 axes (silhouette/proportions, no missing pink/black shaders, no clipping/floating) — **explicitly allowed to return `0` defects**. High-level aesthetics go to the Owner review screen.
- [ ] **3C.2 End-to-End Night 1 -> Night 2 Continuity Acceptance:** Prove the full cycle: Night 1 runs green -> morning Owner previews the exact build, rejects 1 feature & manually edits docs -> Night 2 continues without redoing kept work or resurrecting rejected work; verify offline redacted diagnostics export still succeeds with the daemon stopped.

---

## Milestone 4 — Advanced Optimization (After At Least 1–2 Smooth Real Overnight Runs)

- [ ] **4.1** Advanced 3D aesthetic grading (`Concept 6-View`, `8-frame filmstrip`, camera/lighting-locked `Gold Standard Anchor` + `Anti-Generic Style Card`) & cross-guild Q&A (`maxHops=1`, `maxTurns=2`).
- [ ] **4.2** Golden Visual & Replay Snapshot Suite + 90-second VRAM stress test measuring memory leaks & `1% low FPS` on RTX 3050.
- [ ] **4.3** Automated build-breakage culprit detection (`Auto-Bisect`) over hidden checkpoints from `2A.4`.
- [ ] **4.4** Tiered smart model routing ("Big Brain – Small Brain") by guild difficulty.
- [ ] **4.5** In-place GC/TTL directly on the existing per-guild `Experience Memory` table once lessons are enforced in code; Reviewer calibration using both **Gold** baselines and **seeded-bug** fixtures.
