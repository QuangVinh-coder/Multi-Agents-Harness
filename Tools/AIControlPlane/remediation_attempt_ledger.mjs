/** Tái xuất Lõi 1 chống vòng lặp và sổ nhật ký 5 phương pháp khắc phục từ lõi AgentHarness để Hệ thống A và B dùng một nguồn duy nhất. */
export {
  MAXIMUM_DIAGNOSTIC_ATTEMPTS_PER_FINDING,
  MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES,
  MAXIMUM_HANDOFF_HOPS_WITHOUT_PROGRESS,
  MAXIMUM_IDENTICAL_CANDIDATE_RERUNS,
  MAXIMUM_RESEARCH_PLAN_DEBATE_ROUNDS,
  MAXIMUM_TRANSIENT_RETRIES_PER_TASK,
  MAXIMUM_WORKER_RESTARTS_PER_TASK,
  ROOT_CAUSE_ANALYSIS_CONSECUTIVE_FAIL_THRESHOLD,
  computeFindingCanonicalFingerprint,
  computeRemediationStrategySignature,
  createRemediationAttemptLedger,
  detectWaitForGraphCycle,
  executeCrossStoreLedgerSync,
  reconcileCrossStoreLedger,
} from '../AgentHarness/src/core/remediation_attempt_ledger.mjs';
