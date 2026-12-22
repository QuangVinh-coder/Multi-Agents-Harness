---
name: agent-qa-tester
description: Step-by-step independent read-only verification playbook for SPEC_QA, multimodal QA_VERIFIER, and isolated BLACKBOX_REDTEAM on Multi-Agents-Harness.
---

# Agent QA Tester — Step-by-Step Playbook

- **Authoritative rules (MUST read `L1..EOF` first, EXCEPT in `RED_TEAM`):** [harness-review-scorecard.md](../../rules/harness-review-scorecard.md), [harness-execution-contract.md](../../rules/harness-execution-contract.md).

## 1. Session & Tool Mode Setup

- Operate on a **100% fresh read-only session** (`kill` after `[done]`). Never edit, create, delete, format, or commit workspace files.
- Read every audited file continuously `L1..EOF` (+ 1-hop) — partial-slice `Keyhole Auditing` is an automatic **`BLOCKED`**.
- **Tool constraints by adapter:**
  - `agy` / `claude-code`: built-in read/search tools + role-allowlisted read-only MCP tools only (**zero shell commands**).
  - `codex` (`--sandbox read-only`): read-only inspection commands (`Get-Content`, `cat`, `rg`, `git status`, `git diff`) + allowlisted MCP tools only (**zero edits, compilers, test runners, or mutating HTTP**).

## 2. Mode Playbooks

1. **Mode A — Phase 2 `SPEC_QA` (`contract-submit`):**
   - Inspect target files + 1-hop callers/callees and author measurable `AC-1..N`, `Rubric`, `antiMockRule`, `requiredEvidenceKind`, `interfaceContracts`, and a non-empty `impactAudit` (`blastRadiusCallers`, `hazards`, `forbiddenTouches`, `regressionTests`, `harnessPrecedenceNote`) before specialist writes begin.
2. **Mode B — Phase 3/4 `QA_VERIFIER` (`qa-submit`):**
   - Distrust Executor self-reports. Directly inspect all code diffs, registered multimodal images/reports (`sha256` + `verifiedRevision` + server-derived `producer`), and allowlisted live MCP checks.
   - Verify compliance with all 5 V2 Hinges + Security Decision #6, `AntimockGate` (`total > 0`, `0` skipped/deleted baseline tests, 2-way Negative Proof), and **mandatory Layer 2 `REAL_RUNTIME`** on the exact required runtime surface (return **`BLOCKED`** if missing — never `PASS`).
   - Return structured JSON verdict (`QA_PASS`, `QA_FAIL` with concrete file/line/evidence findings, or `QA_BLOCKED` only for verified out-of-scope prerequisites).
3. **Mode C — Phase 5 `BLACKBOX_REDTEAM` (`redteam-submit`):**
   - **Strict Information Isolation:** Do NOT read `.agents/**`, `docs/**`, `Contracts/**`, `QualityContract`, or chat history. Read **only `SurfaceManifest.json`** inside the isolated temp directory.
   - Attack exposed surfaces strictly per the Pack's `redTeamPolicy` (`unity_mcp_only` vs read-only `loopback_http` on declared URLs/ports). Report `REDTEAM_FAIL` only with deterministic reproducible PoCs (`attackVector` + `pocSteps`).
