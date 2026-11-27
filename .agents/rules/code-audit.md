---
trigger: model_decision
description: "Quy trình review/audit code: finding contract, severity, verdict. Đọc khi task là review hoặc tìm lỗi thay vì triển khai."
---
# Code Audit Rule (adapted for this Unity/C# project)

Adapted from a general-purpose Universal Code Audit rule, unchanged in structure — its finding/verdict contract is language-agnostic. Use this whenever asked to review, audit, or find issues in code, as opposed to implementing something.

## Scope

Audit code and evidence, not the author or a style preference. Read-only by default; modify code only when explicitly asked. Use `.agents/rules/coding-convention.md` (this repo's UCC) as the baseline, and `CODEBASE_MAP.md` §8/§9 for this project's known high-risk areas and already-documented architecture issues — don't re-report a gap that document already tracks as a known, deferred issue unless the current change makes it worse.

## Audit sequence

1. Identify the task/spec, change scope, the affected public contract (methods/fields other scripts or scenes depend on), repository rules, and available evidence.
2. Apply UCC-14 (rule priority) before each finding — don't turn a low-priority style preference into an error.
3. Review by risk, in order: correctness and safety (esp. native memory/Job System lifetime, null scene/prefab refs); state ownership and data flow (esp. singleton/manager duplication, grid/inventory consistency); public contract and architecture fit; clarity/maintainability; test/manual-verification evidence.
4. Missing evidence is `Unable to verify`, never treated as proof the code is correct or incorrect.
5. Report only actionable findings with an exact file:line, or the specific component/flow when no line applies (e.g. "scene wiring, `Cần kiểm tra thêm trong Unity Editor`" per `CODEBASE_MAP.md`'s own confidence labels).
6. When a conclusion drawn from static reading (scene YAML, source code) conflicts with existing runtime evidence (Console log, described in-game behavior), do not favor the static conclusion just because it looks more plausible. Stop and ask for more specific runtime evidence (exact log text, not a paraphrase) before continuing. Static reading is strong enough to *rule out* a hypothesis when it proves something cannot happen (e.g. a function is never called anywhere) — it is not strong enough to *confirm* a hypothesis against contradicting runtime evidence.

## Severity

| Severity | Meaning | Merge/release impact |
| --- | --- | --- |
| Critical | Crash, save/progression corruption, unsafe gameplay-breaking change, or a native-memory leak that is persistent/unbounded (grows across frames/plays) or otherwise causes a crash/corruption | Block |
| Required | Violates this repo's convention/contract with material correctness or maintainability risk | Must fix or get an explicit exception |
| Advisory | Concrete improvement with a real trade-off, not a proven defect | Optional |
| Nit | Cosmetic, no real impact | Optional |

A bounded, one-off native-memory leak (e.g. a single small allocation missed on one rare exit path, with no crash/corruption and no accumulation over time) is `Required`, not `Critical` — reserve `Critical` for the persistent/unbounded or severe-consequence case above.

### Pragmatic Threat Model Gate
Classify every finding against the ticket's declared **Threat Tier** (`TIER_A`: local single-user dev tools/internal UI; `TIER_B`: Unity client/gameplay; `TIER_C`: Dedicated Server authority, Backend Auth, PayOS payment/webhook, OAuth/Secret broker):
- `Critical` / `Required` apply **only** to defects reachable within the real trust boundary and usage model of that tier (real data loss, broken AC, real security/authority breach).
- Theoretical ~0% scenarios outside the tier's threat model (e.g., on `TIER_A` local single-user dev tools: an active local adversary guessing a 128-bit UUID temp filename and matching byte prefixes within a sub-millisecond window) MUST be logged as `Advisory` (deferred backlog), **never** escalated to `Required`/`Critical` to block integration.
- When two safety properties form a physical trade-off on the target OS/filesystem (e.g., fail-closed vs auto-cleanup on partial temp files), stop and present both options to CTO/Owner instead of looping `Changes required`.

## Finding contract

Each finding MUST have exactly this structure:

```text
[Severity] Short title
Location: path:line, or component/flow if no line applies
Rule: coding-convention.md UCC-## or a higher-priority contract
Evidence: observed code/behavior, or explicitly "missing evidence"
Impact: specific failure, risk, or maintenance cost
Resolution: smallest safe change, or a justified exception
Verification: manual Play Mode step or check that would prove the fix
```

Don't include findings without evidence. Don't write vague instructions like "make it cleaner." When flagging complexity, propose one specific restructuring: separate orchestration from gameplay logic, make an ownership boundary explicit (who mutates this singleton's state), centralize a duplicated formula, reuse an existing helper, or split by responsibility.

## Verdict contract

End with exactly one verdict:

- `Conformant within audited scope` — no Critical/Required findings, and verification evidence was reviewed.
- `Changes required` — at least one Critical/Required finding.
- `Unable to determine` — scope, contract, or verification evidence insufficient for a reliable conclusion (common here, since most wiring needs the Unity Editor to confirm — say so explicitly rather than guessing).

When the audit reviews an executor's finished task (Codex or any agent holding the EXECUTOR role), the verdict is derived from the gate table G1–G10 in `review-scorecard.md` (RS-04), not from impression; the findings above still follow this file's finding contract.

State the files/flows audited, checks run or observed, and checks not run. Never report "safe" or "all tests pass" without evidence — check `CLAUDE.md` "Build, test, run" for what verification this project's tooling currently supports; when no automated check covers the change, "verification" is a stated manual Play Mode step, not an automated pass/fail.

## Coverage and false-positive control

Cover correctness, native-memory/Job lifetime, singleton/state ownership, input-blocking correctness (UI Toolkit pause state vs. uGUI skill-tree blocker, per `CODEBASE_MAP.md` §9.6), public contract, and change scope, as applicable to the diff. Do not automatically flag line count, casing, comment density, mutable state, duplication, or missing tests as errors on their own — state the specific risk and the rule it violates. Do not infer runtime behavior (e.g. "this will lag") from static reading alone without saying that's what you're doing.
