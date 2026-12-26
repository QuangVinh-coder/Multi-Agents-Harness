---
name: agent-orchestrate
description: Step-by-step Orchestrator playbook for V2 Unified DAG, Domain Packs, worker spawning, Replay recovery, and G1-G10 handoff on Multi-Agents-Harness.
---

# Agent Orchestrate — Step-by-Step Playbook

- **Authoritative rules (MUST read `L1..EOF` first):** [harness-company-workflow.md](../../rules/harness-company-workflow.md), [harness-review-scorecard.md](../../rules/harness-review-scorecard.md).
- **Cooperating skills:** [agent-plan-executor](../agent-plan-executor/SKILL.md), [agent-qa-tester](../agent-qa-tester/SKILL.md), [agent-review-scorecard](../agent-review-scorecard/SKILL.md).

## Execution Checklist

1. **Preflight (Read-Only Coordination):**
   - Read `AGENTS.md`, `todo.md`, `findings.md`, `progress.md`, and the two rule files above (`L1..EOF`).
   - Run `git status --short --branch` to verify branch `!= main` and `!= master`.
   - Keep `HARNESS_ENABLE_AGY_ACCOUNTS=0` (`POL-02`). Never edit application source code in an Orchestrator session.
2. **Phase 1 — Build Topological DAG (`INTAKE_DAG`):**
   - Inspect active Pack & guilds via `harness_guilds_list` (loading `backend/internal/packs/` + `.agents/packs/*.yaml`).
   - Upsert disjoint thin vertical slices via `harness_dag_upsert` with explicit `allowedFilesScope` (never `scope = "."`), `dependsOnNodeIds`, and `requiredMutexKeys` (`gpu:host`, `blender:host`, `unity:<root>`, `workspace:<root>`).
3. **Phase 2 — Lock Contract (`QUALITY_CONTRACT`):**
   - For `standard`/`full-studio`, launch a fresh read-only `SPEC_QA` session (`agent-qa-tester`) to lock `AC-1..N`, `Rubric`, `antiMockRule`, `requiredEvidenceKind`, and `impactAudit` via `contract-submit` before any specialist writes.
   - Enforce 4-pole separation across `(Executor, QAVerifier, BlackBoxHacker, CTO)`.
4. **Phase 3 — Dispatch Specialists & Thick Gates:**
   - Spawn workers via `ao spawn` / `session_spawn` with explicit `guildId` and `scope` (and `readOnly` for `SPEC_QA`/`QA_VERIFIER`/`RED_TEAM`/`CTO`/Audit); omit `--agent`/`--model` by default so Role Routing + `fallbacks[]` apply.
   - Immediately `kill` each worker after `[done]` is verified on disk/board; always `add` a fresh subagent for each new task or audit pass.
   - Run verification via `harness_review_run` and track `harness_batch_traces`; recover failed nodes using **Replay** from the exact failing node/phase.
5. **Phases 4–6 — Integration Tree, Visual UAT, Red-Team & Handoff:**
   - All completed Phase 3 changes lie together in the project folder, because every task works there one after another (no copies, no merge, no commit; daemon alignment at `2A.4`). Test that same folder in Phase 4 `INTEGRATED_UAT` (mandatory Gate G10 on the exact required runtime surface) and Phase 5 `BLACKBOX_REDTEAM` (isolated `SurfaceManifest.json`-only temp dir; route only reproducible PoCs to the owning `guild_id`).
   - Phase 6 preserves the verified integrated build for Owner preview/approval and distills defects into `ExperienceMemory`.
   - Visually inspect every Verifier screenshot (`read_file`) and live log before accepting `PASS` (existence/`sha256` alone = `BLOCKED`), ensure BOTH GREEN valid flows and RED Negative Proofs were captured, and deliver an Owner visual report embedding screenshots, scenario table, and live HTTP/log excerpts.
   - Run [agent-review-scorecard](../agent-review-scorecard/SKILL.md) (`G1–G10`), update `progress.md`, terminate **only run-owned child processes** (matching PID + start time, leaving Owner-opened apps untouched), never apply artificial mid-turn token/% cutoffs to a progressing green node, and stop before `git commit`/`git push` awaiting Owner approval (zero AI `git commit`/`git push`/global `git reset`).
