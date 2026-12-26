---
name: agent-review-scorecard
description: Step-by-step CTO arbitration and G1-G10 fail-closed sign-off playbook on Multi-Agents-Harness.
---

# Agent Review Scorecard — Step-by-Step Playbook

- **Authoritative rules (MUST read `L1..EOF` first):** [harness-review-scorecard.md](../../rules/harness-review-scorecard.md), [harness-company-workflow.md](../../rules/harness-company-workflow.md).

## Execution Checklist

1. **Fresh 4-Pole Session Setup:**
   - Run on a **100% fresh read-only session** (`kill` after `[done]`), strictly separated from `(Executor, QAVerifier, BlackBoxHacker)` — never fall back to a `ReviewerModel` that just failed.
2. **Full-Context Visual & Evidence Audit (Zero `Keyhole Auditing`):**
   - Read the complete diff, `QualityContract` (`AC-1..N` + `Rubric` + `impactAudit`), `EvidenceArtifacts` (`sha256`, `verifiedRevision`, server-derived `producer`), `harness_batch_traces`, `CTOStagnationStats`, QA/Red-Team history, and every audited file `L1..EOF`. Directly open and visually inspect every G10 screenshot (`read_file`) and live daemon/SSE log (existence/`sha256` alone = `BLOCKED`).
3. **CTO Arbitration Decision (`RETRY_FIX` / `CTO_APPROVE` / `ESCALATE_OWNER`):**
   - Choose **`RETRY_FIX`** with concrete targeted guidance when QA/Red-Team surfaced a reproducible defect violating `#R<x>` or `#G1..#G5` (Security/Auth, Data Integrity, No Crash/Leaks, No Regression, No Secret Leak) inside `Allowed Files` and stagnation cap is not exhausted.
   - Choose **`CTO_APPROVE`** **ONLY** when every mandatory AC, integrated real-app verification, and Layer 2 trusted-evidence check passes with **zero** unresolved `#R<x>` or `#G1..#G5` breaking PoCs (out-of-scope aesthetics are `ADVISORY` with `0` blocking power; `0` defects is explicitly valid when clean; `BLOCKED_WITH_EVIDENCE` requires `<= 10`-min independent unblock verification).
   - Choose **`ESCALATE_OWNER`** for genuine product tradeoffs, out-of-scope prerequisites, or repeated identical failures without progress.
4. **Fail-Closed `G1–G10` Visual Sign-Off Report:**
   - Grade every gate `G1–G10` strictly against [harness-review-scorecard.md](../../rules/harness-review-scorecard.md), explicitly recording `PASS` or `BLOCKED` per gate with the verified integrated revision, `POL-02` check, `0` unapproved `git commit`/`git push`, and an Owner visual report embedding BOTH GREEN valid flows and RED Negative Proof screenshots, scenario table, and live HTTP/log excerpts.
   - If any mandatory gate is missing (especially **G10 `REAL_RUNTIME` + visual screenshot inspection**, **G3 2-way Negative & Positive Regression Proof**, or **G1 full `L1..EOF` reads**), conclude **`BLOCKED`** — never report `PASS`.
