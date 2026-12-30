# Multi-Agents-Harness — Master Roadmap & Checklist (`todo.md` — v4)

> **Goal:** Build **Multi-Agents-Harness** into an overnight multi-agent orchestration framework that is **safe, truth-measured, non-self-throttling, and recoverable** for both **Web/Backend (real DB + 3rd-party APIs)** and **3D Games (`GameProject3D`: Unity 6 + Blender 5.2.6 + .NET Persistence/Gateway)**.
>
> **Active branches:** `Vinh_dev` (`Multi-Agents-Harness`) · `dev-studio-goblin-e2e` (`GameProject3D`)
>
> **Two contexts, never mixed:** (1) building the Harness (an IDE on this repository, following its `AGENTS.md` and `.agents/**`); (2) using the Harness app on any project. The items below are app features for context 2. Every fix belongs in the generic core or the Pack schema, never hard-coded to one project.
>
> **Owner-approved amendment 11 (2026-12-23):** v4 replaces v3 after a full review of all its open items. Where v3 guarded a cause with several locks, v4 removes the cause. v3 wanted 82 of its items before the first night; v4 needs **40 for the first code/server night and 6 more for the first 3D night**. The unchanged v3 text with amendments 1–10, live evidence, and code references is in [docs/archive/todo-v3-2026-12-23.md](docs/archive/todo-v3-2026-12-23.md); look an item up there by its tag, for example `[H1]`. Four trials on copies settled the points that were still open; their results are at the end of this file.

## What Changed in Direction

| v3 | v4 |
| --- | --- |
| A separate copy of the project for every task | One shared folder per run: tasks follow one another and are checked where the work is |
| `Quick` has its own engine | One engine and one undo for every preset |
| Numbered leases, a second call log, changes inside Unity and Blender | The daemon adds the token itself and refuses a turn whose work is over |
| Phase 5: an AI attacks the app | Phase 5: the machine runs the project's fixed break tests |
| Unity and Blender are driven live at night | Both run in the background on files |
| A private project copy per reviewer, then a search for proof that it looked | The reviewer stands outside the project; pictures and logs arrive in its message |
| An identity card for every AI | The verdict door takes only the Harness's own code; settings are locked during a run |
| A growing list of forbidden test words | Real test counts: fewer or skipped tests are RED |
| One unlock for `Overnight` after all of `2A–2D` | Two unlocks: code/server nights first, 3D nights later |

---

## How Each Package Is Built (Owner rules since 2026-12-23)

1. **Contract first.** Before any code, one page `CONTRACT.md` lists what must be true and the known limits. The Worker builds against it, the Verifier judges against it, and nothing outside it can fail the package.
2. **One Worker, then one independent Verifier**, both with a fresh context. Always Opus 5.6 at effort `high`; `xhigh` only for the security core or where data can be lost; `max` only after asking the Owner. Never Sonnet or Haiku.
3. **The Verifier is limited by scope, never by the clock** (Owner, 2026-12-24): it reads whole files and carries out every check listed in its prompt, the real run (Layer 2) included. Forbidden are only mass fuzzing, mass mutation, and a search for edge cases outside the contract. Edge cases outside the core and best-effort parts are `ADVISORY`, never `FAIL`.
4. **At most one repair turn and one re-check.** If it still fails, stop and report; a second design needs the Owner. This is the Orchestrator's own fuse: it is never mentioned to a Verifier. A design problem is reported openly; loosening a test to get green is forbidden.
5. **Both proofs, always:** the injected violation turns RED and the valid baseline stays GREEN. Worker and Verifier both operate the real thing; a report without evidence of a real run counts as not done.
6. **Stop and report** on anything unexpected. Ask before every commit and before touching the real `GameProject3D`. No new audits: from now on, real use decides which defects matter.

---

## 4 Core Pillars (Locked)

1. **Truth by Physics, NOT by Prose:** AI self-praise and self-grading carry weight `0`. Every final `PASS` status must attach server-collected evidence produced directly against the **exact final integrated build** (compilation, real DB, real network, 3D math, real screenshots).
2. **Capability Isolation Over Verbal Bans:** Lock permissions and hide tools at the Go daemon layer (`access_gate.go` + `ao-mcp` proxy); **never store `.env` files containing real keys inside the project directory, never inherit host environment variables or copy `.dev.vars`, and never print raw tokens into AI prompts or logs**; inject only least-privilege **Sandbox** credentials into approved processes; use positive directives in prompts to avoid the "Pink Elephant" effect.
3. **Closed Contract Court + 5 Global Invariants (`#G1..#G5`) + Verified Escape Hatch:**
   - Every node automatically carries **5 Global Invariants**: `#G1` Security/Authorization, `#G2` Data Integrity / No loss of existing data, `#G3` No crash / resource leaks, `#G4` No regressions in locked features, `#G5` No secret exposure.
   - Reviewers/QA block with `FAIL` (or `HOLD` for independent verification) whenever a **reproducible breaking PoC** violates `#R<x>` or `#G1..#G5`. Only subjective/aesthetic suggestions outside `#R` and `#G` are downgraded to `ADVISORY` (`0` blocking power).
   - An Executor reporting `BLOCKED_WITH_EVIDENCE` **is never auto-passed** — it must prove the root blocker and go through 1 short independent verify/unblock attempt (`<= 10` minutes) before entering `Quarantine`.
4. **Stateless Thin Vertical Slices & Scoped Rollback:**
   - Prefer **Thin Vertical Slices** (delivering one small end-to-end user action that can be tested for real immediately) over 4 disconnected horizontal layers (`DB -> Service -> API -> UI`).
   - Strictly separate 4 technical states (`NODE_VERIFIED` [Layer 1] -> `INTEGRATION_PENDING` -> **`PASS`** [integrated build passes BOTH Layer 1 + Layer 2 E2E] -> `BLOCKED_WITH_EVIDENCE`) and keep **Owner Decisions** separate (`Keep` / `Request Fix` / `Reject`).
   - Never pass half-finished broken code mid-flight, and **never enforce a hard token cap that pressures AI into cutting corners or aborts a green run about to finish**: revert only the node's own changes back to its pre-write snapshot (FORBID global `git reset` / fallback to `HEAD`, NEVER auto `git commit`) and mark `NODE_TOO_LARGE` for splitting only when a node is **still failing/unfinished** AND approaches/hits platform `auto-compact`, or repeats the same error `>= 2` consecutive turns (`Fresh-Context Pivot`).

## Non-Negotiable Rules & Host Hardware
- **Security:** `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`), never read `.env`, **zero AI agents may run `git commit`/`git push`** (only the Go daemon may create 1 clean commit when the Owner explicitly clicks the morning approval button, and never auto `git push`), never mutate `main`/`master`.
- **Host Hardware (Windows + RTX 3050, 4 GB VRAM, ~37 GiB Commit):** Unity 6 projects **run strictly single-threaded via `IN_PLACE_BRANCH_LEASE`** (forbid parallel Unity worktrees). Hold the **host-wide GPU lock** (`gpu:host`) for every Blender step, Unity PlayMode run, Phase 4 UAT, and Launch Preview; **ONLY terminate processes spawned by the current run** (matching PID + creation timestamp) — never close apps opened by the Owner.
- **Division of work:** what can be counted -> the daemon; what needs judgement -> an AI; taste and game rules -> the Owner.

---

## Done
- [x] **Milestone 1** (`1.1`–`1.6b`, 2026-12-22): 4-mode chat and board, Worktree/In-Place, impact audit, rules and pack hardening; committed (`ddb1177`, game `990fa2c`).
- [x] **`2A.1`** (2026-12-22): live app bugs, MCP trust lock, pack conflicts, write guard; committed.
- [x] **`2A.2` slice 1** (2026-12-23, committed `53b2e0b`): verification commands get an allowlisted environment, `.dev.vars` is no longer copied, secrets are masked in output, traces, logs, and evidence, and a manual approval stays manual. **Frozen**; promises and accepted limits are in [findings.md](findings.md) section 7.

---

## Stage 1 — First Supervised Job *(the earliest useful milestone)*

> **Result for the Owner:** one small code or server job in `GameProject3D` is built, really run, and proven while the Owner watches. Work the items from top to bottom.

- [x] **S1.1 The lease token never reaches an AI** (`2A.2` slice 2; verified 2026-12-24, committed `2acc784`; promises and limits in [findings.md](findings.md) section 8):
  - **Now:** the raw `HARNESS_LEASE_TOKEN` stands in worker prompts (`command_resolver.go:L598`) and is handed to check commands; MCP servers inherit nearly the whole environment of the computer.
  - **Do:** the `ao-mcp` proxy adds the token to Unity/Blender calls itself; it refuses a call from a turn whose lease has ended or that began before the daemon restarted; MCP servers start with a clean environment; servers that need no token notice nothing. No lease numbers and no second call log: every lease already has a fresh random token, and the app already stores each tool call.
  - **Proof:** the token appears nowhere in a worker's prompt, history, or environment while its Unity call succeeds; a call after the lease ended or after a restart is refused.
- [x] **S1.2 One way to run tasks, one way to undo them** (`[H1]`, `[A2]`, core of `2A.4`):
  - [x] **Part 1, engine, undo, and restore through the API** (verified 2026-12-24, committed `b4e4e0e`; promises and limits in [findings.md](findings.md) section 9).
  - [x] **Part 2, on the orchestrator's screen** (verified 2026-12-24, committed `a2fc6e2`; [findings.md](findings.md) section 9): a card with the files an undo removed, put back, or could not put back, and the buttons "Khôi phục", "Làm lại", and "Kiểm lại". A review started after an undo calls the worker first, and that worker is told which files were taken back.
  - **Now:** `Quick` has its own engine that deletes older uncommitted files, commits by itself, and reuses an old failure. The `Standard` undo keeps older work in ordinary cases, but when a task edits or deletes `.gitignore` it deletes files that Git used to ignore, for example a `.blend` source (trial 1: 5 of 11 cases).
  - **Do:** `Quick` becomes the `Standard` engine with fewer phases, and its own path is removed. Before each task the daemon lists the **names** of all files, ignored ones included (except the build folders the Pack names, such as `Library`, where no task may write), and stores the raw bytes of everything the task may write (with a size limit, never secret files). Undo runs from the newest task to the oldest, deletes only what that list proves was absent before, keeps the rejected version for one-click restore, and lists every removed file. It never commits and never moves `HEAD`. A file known only by name (`.env`, a database) is reported when it changed, not copied. A corrected check command always leads to a new check.
  - **Proof:** the 16 ways to break it from trial 1, with and without line-ending conversion: `0` older files lost or changed, the task's own changes are gone and can be restored.
- [x] **S1.3 One folder, and every role knows it** (`[H5]`), settled by trial 1 (verified 2026-12-26; promises and limits in [findings.md](findings.md) section 10):
  - **Now:** the board says In-Place, yet some tasks run in a copy without the uncommitted files; one contract writer, not told the mode, forbade the assigned folder; on the default branch a standing rule makes the agent refuse.
  - **Seen live (real Codex and Claude, two chained web tasks):** in one folder task B imported the uncommitted code of task A, both passed, and Phase 4 called the real server on the joined code. With a copy per task, B did not find A's file and stopped, and Phase 4 tested the old code and ended with "revision drifted".
  - **Do:** all tasks of a run work one after another in the project folder on the Owner's work branch. Every prompt and card carries the same sentence from the daemon: folder, branch, and that older uncommitted work is visible.
  - **Proof:** a second task uses the first one's uncommitted code; a write outside the stated folder is refused.
- [x] **S1.4 A real run that reaches the end** (`[G1]`, `2A.2b`; verified 2026-12-29, committed `4be6880`; promises and limits in [findings.md](findings.md) section 12):
  - **Now:** no real run has passed Phase 4 yet. Causes: Antigravity's request for a project tool is taken for a shell command (`agyacp/driver.go:L275`); a helper agent's turn is taken for the main one (`LatestConversationTurn`); one empty answer ends Phase 2; a run without tasks reports Phases 1 and 3 as done; evidence saved under `QA_Artifacts/**` counts as a code change.
  - **Do:** fix these five. Then keep one tiny job on a small sample project, at low effort, that goes through all phases, one undo, and one Stop. It must pass before any package that touches the pipeline is closed. Rotate the vendors until each has served in every role, and keep their real requests as test samples.
  - **Proof:** without any one of the fixes the job ends RED; with all of them it ends GREEN.
- [x] **S1.5 Criteria reach the people who need them** (`[G2]`; verified 2026-12-30, committed `18c9d5f`; promises and limits in [findings.md](findings.md) section 13):
  - **Now:** the contract writer is told a guild name that the game pack does not have, workers see only the title of a criterion, and the gate skips criteria without an owner; an excellent 9-point contract reached `0` of `12` guilds.
  - **Do:** give the writer the pack's real guilds and the planned tasks; refuse a contract that names an unknown guild or leaves a mandatory criterion without a task; worker and reviewer read the same full text.
  - **Proof:** an unknown guild is refused; both sides receive exactly their criteria, word for word.
- [x] **S1.6 Commands run in the shell they were written for** (`[A1]`; verified 2026-12-30, committed `3097d80`; promises and limits in [findings.md](findings.md) section 14):
  - **Now:** compound PowerShell commands go to `cmd /C` (`runner.go`), so everything after `; if ($LASTEXITCODE ...)` never runs.
  - **Do:** the Pack names the shell; every step runs, and the first failing exit code counts.
  - **Proof:** step 2 failing is RED; all steps valid is GREEN with each step seen in the log.
- [x] **S1.7 Evidence made by commands counts** (`[G5]` part 1; verified 2026-12-30, pending Owner commit; promises and limits in [findings.md](findings.md) section 15):
  - **Now:** a guild that must deliver evidence is asked to register it itself and is then refused. Seen live in trial 1 on a plain web project: the worker's code, its tests, and the real server were all right, the app refused its `test_report`, and the finished files were deleted. With that demand switched off, the checker refused the same correct work because no result of a real run existed: the daemon runs the real-app command only **after** a passing verdict (`SubmitQA`). Phase 4 then failed a correct, really running result because the built-in `generic` pack wants a `redteam_poc`, which only Phase 5 could make. In the game only the guild without required evidence can pass.
  - **Do:** the Pack names the command that makes each kind of evidence; the daemon runs it **before** the review, collects the file that this run wrote, stamps revision, run, and criterion, and hands the result to the checker. Workers are told that they do not register anything. A checker who answers "evidence missing, no change needed" sends the task back to the daemon, not to deletion.
  - **Proof:** correct code and server work passes; an older file or one written by the worker is refused.
- [ ] **S1.8 Acceptance of Stage 1:** the same small job first in a copy of `GameProject3D`, then in the project itself, with the Owner's separate approval and the Owner watching. Suggested job: one of the two open server defects of `[A9]`.

---

## Stage 2 — First Code/Server Night

> **Result for the Owner:** a list of small code or server jobs runs unattended overnight; in the morning each one is proven, or set aside with its reason, and nothing older is lost. The order inside this stage may follow what Stage 1 shows; a change of order needs the Owner's approval.

### Before bedtime
- [ ] **One readiness page** (`2A.3`, `[A5]`, MCP check of `2D.1`): services of the Pack, MCP health, branch, `>= 5 GB` disk, free commit and graphics memory against the Pack's needs, and the last smoke run of each vendor. A missing point blocks the start with one clear instruction.
- [ ] `[F2]` **The model that really answered:** record it with every verdict, reject a verdict from a wrong or unknown model, and compare worker and checker by the underlying model, whatever its label or vendor. Only "worker is not checker" stays mandatory; today the app also refuses a run whose QA and CTO share a model. The entry exam of a vendor is the smoke run of S1.4.
- [ ] **One seal at the start of the run** (`[C1]`, `[D5]`, `[E4]`, `[E6]`): fingerprints of rules, skills, core design documents, project instructions, check commands with the scripts they call, test settings, and the locked criteria. A sealed criterion cannot be overwritten, emptied, or weakened; `DONE` comes only from the gates. An AI may only propose a change (old text, new text, reason) for the morning. Prove 2-way: a direct edit of a sealed file is found and restored, even when Git ignores it; a proposal is kept.
- [ ] **New packages are approved before bedtime** (`2A.5`): a package that is not on the approved list stops only that task. `[A3]` Package lists and tracked project files always reach the checks, whatever `ignoreGlobs` says; a package from a Git address needs a fixed tag.
- [ ] `[B5]` **Each role gets its own rules:** the Pack maps role or guild to exact rule and skill files, `AGENTS.md` included. Today every custom rule file goes to every role. Ignored rule files are readable too; a missing file blocks the start.
- [ ] **A new request opens a new run** (`3B.1`): never reopen an old batch. Finished work is not redone and rejected work does not come back.
- [ ] `[D2]` **A stable app for real projects:** one script backs up the data, switches to a verified build, and can go back. Development builds never touch that data.
- [ ] `[C11]` **Backup of files Git does not hold:** after each accepted run, a dated copy of ignored documents, rules, and 3D sources goes to a folder the Owner chooses, never secret files. Prove one restore.

### During the night
- [ ] `[H2]` **A vendor failure is not a verdict:** when quota runs out or a vendor is silent, keep the files, stop giving tasks to that account, use another vendor that passed the smoke run, or wait until the stored reset time and go on alone. Prove 2-way: `429` for worker and checker loses no file and no task; a real rejection is still undone.
- [ ] `[H4]` **A closed app or a crash is an interruption** (with `USER_STOPPED` of `2A.4`): keep files and snapshot, free the dead agent's lock, and continue the same task, alone at night or by a visible button. A task that waits for the Owner does not block the folder. Prove 2-way: kill and close in the middle of writing, and the same task finishes; a rejected task stays rejected.
- [ ] `[H3]` **Stop means stop:** no file changes after the board says stopped; then show what is finished and what is half-done, and offer keep or undo.
- [ ] `[F4]` **Stopped for being stuck, not for being thorough:** cut a role when nothing moves (no output, tool call, or evidence), not after a fixed 6 to 12 minutes; a cut turn counts as "not reviewed". Closing the app or losing the daemon ends every process the run started and nothing else.
- [ ] `[F5]` **Grade the right build, once** (with the merge item of `2A.4`): Phase 4 tests the folder in which the work was done; one shared function computes the revision with one ignore list; an unchanged revision is never graded twice. The matching sentence in `harness-company-workflow.md` (Phase 4) changes with it, after the Owner's approval.
- [ ] `[A8]` **Both ends of a long log:** keep head and tail with a mark for the omitted part, and mask before cutting.
- [ ] **GPU lock** (`2A.3`): also for Phase 4 and Launch Preview; losing the lock on renewal aborts at once (`workspace_lease_lifecycle.go`). If the Owner's Blender or Unity is open, wait, then report busy.
- [ ] **Awake all night** (`2A.3`): the computer does not sleep during a run; retry for 2–5 s when Defender holds a fresh `.exe`.

### Checking the work
- [ ] **The machine makes the evidence** (`[A4]`, `[E1]`, `2B.1`, `2B.3`): the Pack lists each test suite, its report format, and its evidence folders. The daemon runs the commands, collects only files of this run, checks that a picture is a picture, and stamps revision, contract version, and the criterion each file proves. A user-visible feature needs a recorded real operation. Long steps get limits from the Pack instead of 20 minutes for everything. Prove 2-way: a text file named `.png`, an old picture, and one picture for unrelated criteria are refused; real ones pass.
- [ ] **Count the tests that really ran** (`2B.1`, `[E6]`): per suite (Go, Vitest, .NET, Unity, pytest) from its report. Fewer tests than before, a skipped test, or `0` tests is RED. This replaces the list of forbidden words, which missed 16 of 20 ways to skip.
- [ ] `[F1]` `[E5]` **The reviewer's room** (settled by trial 4): the reviewer stands in an empty Harness folder and gets the project **only as a path, never as an extra workspace folder**; the Harness puts pictures and logs into its message. Standing in the project, Claude and Antigravity both ran the hooks and MCP servers planted there, and Antigravity did so even from outside when the project was given as an extra folder. Without evidence in its message a checker searched the Harness's own data folder, so that folder is closed to every role. Fix the Codex driver, which drops pictures without a word (`codexappserver/conversation.go:L522`). A verdict answers every criterion. Prove 2-way: planted hooks and servers never run for any vendor; each vendor names the number shown only in the picture.
- [ ] `[E2]` **Two closed doors:** a verdict is accepted only with the code the Harness gave to that reviewer, and grants, commands, roles, and policy cannot change while a run is active. Outside a run the loopback rule of `AGENTS.md` stays as it is. Show the Owner the exact rule text first.
- [ ] `[B1]` `[G4]` **One repair loop** (with the escape hatch and `Fresh-Context Pivot` of `2B.2`): build and tests are green before any AI review; the first review names all defects at once; later rounds look only at those and at the changed code. Two rounds without progress lead to one fresh worker with the list of failed ideas, then stop. Keep the best version, not the last. Going back and forth between two defects is no progress. `BLOCKED_WITH_EVIDENCE` needs a real file. If a worker turn triggers `thread.compacted` and still fails a gate, switch straight to that fresh worker instead of repairing inside the compacted session (a passing compacted turn is kept); if the fresh worker also compacts and fails, undo and mark `NODE_TOO_LARGE` for splitting. Every repair prompt resends the full failing contract criteria and current changed files so the worker never relies on memory from earlier turns.
- [ ] `[G3]` **Is it the worker's fault?** When a check fails, run it once on the untouched base. If the base fails too, the surroundings are the problem (Docker, quota, the command itself): no worker is called and that task waits. A failing Phase 4 goes back to the responsible task within the same limits.
- [ ] `[B2]` **Effort by risk:** small low-risk tasks get the machine gate only, each finished feature one independent review, and money, data, security, and login the full chain. The level comes from the contract and the touched paths. Look, feel, and intent (`[B12]`) are criteria from the start, not a later surprise.
- [ ] **The CTO advises, the checker decides** (`2B.2`): `CTO_APPROVE` cannot replace a missing verdict or missing evidence.
- [ ] `[F3]` **No AI attacker, and an honest way out:** Phase 5 runs the Pack's fixed break tests as a command (the game has them: the race suite with 19 simulated players, green on 2026-12-18; web projects use the list under "When Needed"). Every role may answer "could not do this", which counts as "not tested", never as a pass; today `REDTEAM_FAIL` without steps becomes `REDTEAM_PASS` (`redteam.go:L628`).
- [ ] `[E3]` **Honest final status:** `COMPLETED` only when every required task is verified; otherwise name what is blocked, set aside, or untested. Empty or contradictory verdicts are void and repeated once; a gate that hits an error fails closed.
- [ ] `[E7]` **"Done" comes from the machine:** completion messages carry the daemon's status; ungated work shows "Chưa kiểm" (Unverified) in board and chat.
- [ ] **One independent review before the unlock** (`2D.3`): secrets, data loss, leases, and computer resources, on the finished Stage 1 and 2, with a reviewer from another vendor. Its findings follow the package rules above.

**Unlock for code/server nights:** every item of Stages 1 and 2 is green.

---

## Stage 3 — First 3D Night

> **Result for the Owner:** one new game object with a model, the game code around it, and server support, built and checked overnight with real pictures.

- [ ] `[G5]` part 2 **Evidence for 3D and Unity work**, settled by trial 2: the Pack names the background command that makes each kind of picture and report. For the game these are its own checks (`run_unity_checks.py EditMode PlayMode`). Pictures of the running game come from the **built client in a window, taken by Windows itself**: a background picture shows user interface built with Canvas, but never the online world's panels, which `ResidentView.OnGUI` draws. A kind without a producer is an error when the Pack loads; today 11 of 12 guilds of the game cannot pass even with correct work.
- [ ] `[G6]` **Measuring tools that tell the truth** (with the hard limits of `3C.1`): Unity results come from a background run that compiles from scratch, never from the open editor, which reported 82/82 on old code; in trial 2 the background run turned RED for one failing test (82 of 83) and for a syntax error (no report at all). The Blender check judges each LOD against its own limit, plus size, loose parts, unapplied modifiers, UV overlap, and true colours. Prove 2-way: the six broken models of audit 3 are refused; the game's real ones pass. The 3D tool suite lives outside this repository: changes need their own approval. The rule lines that send Unity tests to the open editor (`harness-execution-contract.md`, `agent-plan-executor/SKILL.md`) change with it.
- [ ] `[G7]` **Building in Blender by file**, settled by trial 3: the AI writes a script, the Harness runs a background Blender on a copy, a second Blender measures the result and takes the pictures, and only then the files go into the project. The numbers and pictures go back to the AI when something must be repaired. The free live channel stays closed at night. A wooden crate worked at the first try; still to prove: one character change and one Unity prefab.
- [ ] `[G8]` **Respect a project's tool settings:** `disabled`, time limits, and allowed guilds in `mcp_config.json` count. Long jobs are run by the daemon, so no vendor's 180 s limit cuts them.
- [ ] **Greybox Goblin** (`2D.2`): one feature from model to server on Unity 6 and .NET within 4 GB of graphics memory, before detailed art.
- [ ] `[A6]` **Multiplayer proof**: the game's simulated players plus **one** real client through Gateway to PostgreSQL in Docker: double login, lost connection, saving during a fight; then look at the database. The client needs about 1.1 GB of graphics memory, so two of them plus Unity do not fit safely.

**Unlock for 3D nights:** Stage 2 plus these six items are green.

---

## When Needed (No Night Waits for These)

- [ ] **Secret vault** (`2A.2` slice 3) — before the first web project with a real outside service: Sandbox keys only, outside the project folder, given only to approved commands, masked everywhere. Until then no project with real keys runs in the Harness.
- [ ] **Break tests for web projects** (`2C.1`) — with the first web project: real clicks lead to real requests and real rows; server stopped or answering `500` shows a clear message; restart keeps the data; a double click acts once; a data upgrade is tried on a copy with old data.
- [ ] `[C6]` **Web pack** — with the first web project: one guild builds a whole feature from screen to database, with separate read-only checkers. Not split by layer.
- [ ] `[C3]` **Replace outdated tests with the Owner's approval** — when a locked game rule changes (for example Goblin HP `100` -> `120`): the approval page names the exact tests, only those unlock, and the new test must assert the new rule.
- [ ] `[C4]` **Who keeps which document** — core design: the AI proposes, the Owner approves (already sealed); technical contracts change in the same task as the code; project status comes from the daemon.
- [ ] `[A9]` **Two open server defects of the game** — a second login throws both players out and loses unsaved progress (`DEFECT-P4-02-001`); a periodic save racing with damage restores old health (`DEFECT-P4-02-002`). Good first real jobs (S1.8); needed before `[A6]`.
- [ ] `[C8]` **World and story duty in the game pack**, and fewer repeated rules in the game's 12 rule files. Each change needs the Owner's approval.
- [ ] **Evidence is never deleted automatically** (`2A.4`); only scratch folders are.

---

## Stage 4 — Milestone 3: One Prompt, Results in the Morning

- [ ] **`3A.1` Plan from one prompt:** wire `IntakePlannerFn`; for a new or old project, draft a Pack for a 30-second confirmation (never reading `.env`), note existing errors first, and with `0` tests start with a supervised test setup. Split the work into shared contracts first, then thin features that each fit one fresh session.
- [ ] `[D1]` **General role practices inside the app:** about one page per role, neutral to the project; the project's own rules win on its subject but never loosen a safety lock.
- [ ] `[B6]` **One shared brief per feature:** role in the product, look, character, motion, sound, play, and architecture; every statement cites its source or is marked `ASSUMPTION`.
- [ ] `[B8]` **Shared architecture spine:** study documents and code first, then lock shared systems and the table of variants. The proof with a second variant (an archer after a goblin) comes when that variant is really built.
- [ ] `[B9]` **Only 3 moments for the Owner** (with `3A.2`): one-time setup; one short approval page per run (assumptions, contradictions, new packages, rule or scope decisions); acceptance. Anything unexpected pauses only its own task and waits for the morning.
- [ ] **`3B.2` Morning page:** finished work with real pictures, what was measured and where (*Local* / *Sandbox* / *Unverified on Prod*), decisions waiting for the Owner, and a "not checked" section.
- [ ] **Launch Preview:** one button runs the Pack's preview command on the exact checked build with test data; Stop closes only what it started.
- [ ] **Keep / Request Fix / Reject:** reject from the newest to the oldest with the undo of S1.2. After approval, one click makes the daemon create exactly one clean commit, never a push.
- [ ] `[D4]` **A desktop notice** when a run ends, stops early, or waits for the Owner.
- [ ] `[B11]` **Looks compared with an approved reference** (with the 4-view check of `3C.1`): same camera and light in the real game, judged by an independent reviewer who does not know the history; the maker repairs until it passes. The result is an estimate of taste, never a proof of beauty.
- [ ] **`3C.2` Night 1 -> Night 2:** the Owner previews, rejects one feature, and changes a document; night 2 goes on without redoing kept work or reviving rejected work.

---

## Milestone 4 — After One or Two Smooth Nights

- [ ] **Speed:** `[B3]` parallel lanes, `[B4]` old against new pipeline, `[C5]` a fixed exam for rule and model changes, `4.4` model choice by difficulty, `[D3]` one GPU lock across all Harness apps.
- [ ] **Learning:** `[C2]` lessons turned into real checks (until then lessons are only recorded and shown), `[C9]` lessons from the Owner's decisions, `4.5` cleaning up old lessons.
- [ ] **Planning:** `[B7]` coverage of design decisions, `[C7]` splitting a task during a run, `[C10]` inbox for follow-ups, `[B10]` questions between guilds, `3B.1` hand-off cards.
- [ ] **Safety extras:** undo by dependency (keep B, drop A), database snapshots, allowed internet addresses for tasks, package lookup in three colours, optional spending limit with reservation, status file outside the database, `3B.2` diagnostics export, strange characters and midnight tests, scan for unused API routes.
- [ ] **3D extras:** `4.1` finer visual scoring, `4.2` golden pictures and a 90-second memory test, foot contact and sound timing (`3C.1`).
- [ ] **Small:** `1.6c` hide the green `Restart Orchestrator` banner in a project that never had one.

## Dropped (Do Not Propose Again)
- **AI attacker in Phase 5:** none of three vendors could do it; fixed break tests by the machine do.
- **Lease numbers (`leaseEpoch`) and changes inside Unity/Blender for them** (`2D.1`, `[A7]`): each lease already has a fresh random token, and both sides refuse an old one.
- **Text or AST scan for empty tests** (`2B.1`): replaced by real test counts and the reviewer.
- **Automatic search for the breaking change** (`4.3`): never needed so far.

---

## Trials of 2026-12-23 (copies only, never the real game)

| Trial | Question | Result |
| --- | --- | --- |
| 1 | Two chained web tasks in one folder; does the undo ever delete older files? | Undo: **yes today**, when a task touches `.gitignore` (5 of 11 cases; without a snapshot, as in `Quick`, 11 of 11); the new method lost `0` files in 32 cases. In the live app a rejected task's files were removed and an older uncommitted file got its text back, but with other line endings. Chained tasks: **work in one folder, fail with a copy per task** (see S1.3). The snapshot costs 9 s the first time and about 1 s afterwards on the game (957 files, 85 MB; build folders such as `Library` are left out) |
| 2 | Unity in the background: memory use, and is the user interface in the pictures? | **Works:** 82/82 and 5/5 on a full recompile, about 20 s and 35 s once compiled; a failing test and a syntax error both turn it RED. Unity takes 2 to 3 GB RAM; graphics memory +249 MiB for the checks and +1.1 GB for the built client, of 4 GB. Pictures: Canvas interface **yes**, the online world's panels (`OnGUI`) **no**, the window of the built client **yes**. With another game open the committed memory reached 33.7 of 37 GB, so the readiness page must check it |
| 3 | Blender in the background builds a wooden crate | **Yes.** Codex wrote the script at the first try; 10 s, 243 MB RAM, no noticeable graphics memory; 1,760 and 300 triangles (limits 1,800 and 300), no overlapping UV, exact size; it looks like a crate from all sides. The measuring step refused seven deliberately broken copies |
| 4 | Can each vendor review from outside, see a picture, and avoid planted programs? | **Yes for all three when only the path is given.** The app's Codex driver drops pictures; a direct call shows that Codex can see them |
