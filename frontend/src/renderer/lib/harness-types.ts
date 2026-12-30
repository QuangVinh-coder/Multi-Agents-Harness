import type { HarnessEvidenceArtifact } from "./harness-studio-types";

export type HarnessApprovalStatus =
	| "PENDING_APPROVAL"
	| "APPROVED_WAITING_RUN"
	| "RUNNING"
	| "REJECTED";

export interface HarnessGrant {
	sessionId: string;
	scope: string;
	role: string;
	model: string;
	ownerOlId: string;
	phase: string;
	approvalStatus: HarnessApprovalStatus;
	decisionNote: string;
	guildId?: string;
	dagNodeId?: string;
	qualityContractId?: string;
	workspaceMode?: string;
	autonomyLeaseId?: string;
	allowProtectedVerificationWrite?: boolean;
	decidedAt?: string;
	updatedAt: string;
}

export interface UpsertHarnessGrantPayload {
	scope: string;
	role: string;
	model: string;
	ownerOlId: string;
	phase: string;
	guildId?: string;
	clearGuildId?: boolean;
	dagNodeId?: string;
	qualityContractId?: string;
	workspaceMode?: string;
	autonomyLeaseId?: string;
	allowProtectedVerificationWrite?: boolean;
}

export type HarnessReviewStage =
	| "IDLE"
	| "SPEC_QA"
	| "LINT_TEST"
	| "ANTIMOCK"
	| "QA_REVIEW"
	| "INTEGRATED_UAT"
	| "BLACKBOX_REDTEAM"
	| "RED_TEAM"
	| "REDTEAM_FAIL"
	| "RELEASE_DISTILL"
	| "EXECUTOR_FIX"
	| "QA_PASS"
	| "QA_FAIL"
	| "CTO_RUNNING"
	| "CTO_ARBITRATION"
	| "STALE"
	| "NEEDS_YOU"
	| "BLOCKED_WITH_EVIDENCE"
	| "QUARANTINED"
	| "INTERRUPTED"
	| (string & {});

export type HarnessRoleScopeType = "APP" | "PROJECT" | "SESSION" | (string & {});
export type HarnessRoleName =
	| "ORCHESTRATOR"
	| "RESEARCHER"
	| "PLANNER"
	| "EXECUTOR"
	| "TESTER"
	| "QA_VERIFIER"
	| "RED_TEAM"
	| "BLACKBOX_HACKER"
	| "CTO"
	| "MAINTAINER"
	| (string & {});

export function normalizeHarnessRoleName(role?: string): string {
	const upper = (role ?? "").trim().toUpperCase();
	switch (upper) {
		case "QA":
		case "QA_VERIFIER":
		case "REVIEWER":
			return "TESTER";
		case "BLACKBOX_HACKER":
		case "BLACKBOX_REDTEAM":
		case "REDTEAM":
			return "RED_TEAM";
		default:
			return upper;
	}
}

const KNOWN_HARNESS_PROVIDERS = new Set(["agy", "codex", "claude-code", "claude", "openai", "anthropic", "gemini"]);
const KNOWN_HARNESS_EFFORTS = new Set(["low", "medium", "high", "max", "xhigh", "minimal", "none"]);

export interface HarnessRoleFallback {
	provider: string;
	model: string;
	effort?: string;
}

export function normalizeHarnessRoleFallback(raw: HarnessRoleFallback | string): HarnessRoleFallback {
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		if (!trimmed) return { provider: "", model: "" };
		if (trimmed.includes("/")) {
			const [head = "", effort = ""] = trimmed.split(":", 2);
			const [provider = "", model = ""] = head.split("/", 2);
			return {
				provider: provider.trim(),
				model: model.trim(),
				...(effort.trim() ? { effort: effort.trim() } : {}),
			};
		}
		if (trimmed.includes(":")) {
			const [left = "", right = ""] = trimmed.split(":", 2);
			const l = left.trim();
			const r = right.trim();
			if (KNOWN_HARNESS_PROVIDERS.has(l.toLowerCase())) {
				if (!r || KNOWN_HARNESS_EFFORTS.has(r.toLowerCase())) {
					return { provider: l, model: "", ...(r ? { effort: r } : {}) };
				}
				return { provider: l, model: r };
			}
			return { provider: "", model: l, ...(r ? { effort: r } : {}) };
		}
		if (KNOWN_HARNESS_PROVIDERS.has(trimmed.toLowerCase())) {
			return { provider: trimmed, model: "" };
		}
		return { provider: "", model: trimmed };
	}
	const provider = (raw.provider ?? "").trim();
	const model = (raw.model ?? "").trim();
	const effort = (raw.effort ?? "").trim();
	if (!provider && model && KNOWN_HARNESS_PROVIDERS.has(model.toLowerCase())) {
		return {
			provider: model,
			model: "",
			...(effort ? { effort } : {}),
		};
	}
	return {
		provider,
		model,
		...(effort ? { effort } : {}),
	};
}

export interface HarnessRoleConfig {
	scopeType: HarnessRoleScopeType;
	scopeId: string;
	role: HarnessRoleName;
	provider: string;
	model: string;
	effort: string;
	fallbacks?: HarnessRoleFallback[];
	updatedAt?: string;
}

export interface UpsertHarnessRoleConfigPayload {
	scopeType: HarnessRoleScopeType;
	scopeId: string;
	role: HarnessRoleName;
	provider: string;
	model: string;
	effort?: string;
	fallbacks?: HarnessRoleFallback[];
}

export interface ProjectHarnessCommandsAutoFilled {
	lintCmd: boolean;
	testCmd: boolean;
	realAppTestCmd: boolean;
}

/** Project checks include the read-only interpreter selected by the active pack. */
export interface ProjectHarnessCommands {
	shell?: string;
	lintCmd: string;
	testCmd: string;
	realAppTestCmd: string;
	savedLintCmd?: string;
	savedTestCmd?: string;
	savedRealAppTestCmd?: string;
	suggestedLintCmd?: string;
	suggestedTestCmd?: string;
	suggestedRealAppTestCmd?: string;
	detectedProfile?: string;
	detectedSource?: string;
	autoFilled?: ProjectHarnessCommandsAutoFilled;
}

export interface UpdateProjectHarnessCommandsPayload {
	lintCmd: string;
	testCmd: string;
	realAppTestCmd?: string;
}

export interface HarnessReviewFinding {
	id?: string;
	acId: string;
	title?: string;
	description?: string;
	evidence: string;
	file?: string;
	scope: string;
	line?: number;
	suggestion?: string;
	severity?: string;
	tier?: string;
	guildId?: string;
	message?: string;
	status?: string;
	attackVector?: string;
	pocSteps?: string[] | string;
	evidenceArtifacts?: string[];
	reviewerRole?: string;
}

export interface HarnessReviewState {
	sessionId: string;
	activeRunId: string;
	activePid: number;
	activePidStartedAt?: string;
	activeStage: HarnessReviewStage;
	reviewStatus?: HarnessReviewStage;
	lintAttempts: number;
	qaFailCount: number;
	redteamFailCount?: number;
	currentPhase?: number;
	activeMutexKey?: string;
	qualityContractId?: string;
	currentRevision: string;
	realAppVerifiedRevision?: string;
	lastLintDigest: string;
	lintCmd: string;
	testCmd: string;
	escalationLocked: boolean;
	staleReason?: string;
	staleAt?: string;
	needsYouReason?: string;
	violatingFiles?: string[];
	evidenceArtifacts?: HarnessEvidenceArtifact[];
	updatedAt: string;
	executorProvider?: string;
	executorModel?: string;
	reviewerProvider?: string;
	reviewerModel?: string;
}

export function effectiveReviewStage(state?: Pick<HarnessReviewState, "activeStage" | "reviewStatus">): HarnessReviewStage {
	if (!state) return "IDLE";
	const status = (state.reviewStatus ?? "").trim();
	const stage = (state.activeStage ?? "").trim();
	if (status === "QUARANTINED" || stage === "QUARANTINED") return "QUARANTINED";
	if (status === "BLOCKED_WITH_EVIDENCE" || stage === "BLOCKED_WITH_EVIDENCE") return "BLOCKED_WITH_EVIDENCE";
	if (status === "STALE" || stage === "STALE") return "STALE";
	if (status === "NEEDS_YOU" || stage === "NEEDS_YOU" || status === "LINT_FAIL" || stage === "LINT_FAIL") return "NEEDS_YOU";
	// CDC publishes SQLite stages, while the review GET returns display stages.
	switch (stage) {
		case "LINT":
			return "LINT_TEST";
		case "QA":
		case "REVIEW":
			return "QA_REVIEW";
		case "REDTEAM":
			return "BLACKBOX_REDTEAM";
		case "FIX":
			return "EXECUTOR_FIX";
		case "CTO":
			return "CTO_RUNNING";
		case "IDLE":
			return status || "IDLE";
	}
	return stage || status || "IDLE";
}

export function isHarnessReviewLoopActive(state?: HarnessReviewState): boolean {
	if (!state) return false;
	if (Boolean(state.activeRunId?.trim())) return true;
	const stage = effectiveReviewStage(state);
	return (
		stage === "SPEC_QA" ||
		stage === "LINT_TEST" ||
		stage === "ANTIMOCK" ||
		stage === "QA_REVIEW" ||
		stage === "INTEGRATED_UAT" ||
		stage === "BLACKBOX_REDTEAM" ||
		stage === "RED_TEAM" ||
		stage === "EXECUTOR_FIX" ||
		stage === "CTO_RUNNING"
	);
}

export interface HarnessReviewRound {
	id: string;
	sessionId: string;
	runId: string;
	stage: HarnessReviewStage;
	roundNo: number;
	revision: string;
	realAppVerifiedRevision?: string;
	status: string;
	guildId?: string;
	reviewerRole?: string;
	antiMockPassed?: boolean;
	attackSurfaceJson?: string;
	executorProvider: string;
	executorModel: string;
	reviewerProvider: string;
	reviewerModel: string;
	summary: string;
	findings: HarnessReviewFinding[];
	evidenceArtifacts?: HarnessEvidenceArtifact[];
	lintOutput?: string;
	startedAt: string;
	finishedAt?: string;
}

export interface HarnessReviewSnapshot {
	state: HarnessReviewState;
	rounds: HarnessReviewRound[];
}

export function isHarnessQABlocked(review?: HarnessReviewSnapshot | null): boolean {
	const latest = review?.rounds?.at(-1);
	return review?.state?.reviewStatus === "NEEDS_YOU" && latest?.status === "QA_BLOCKED" &&
		latest.summary === review?.state?.needsYouReason?.trim();
}

export interface RunHarnessReviewPayload {
	lintCmd?: string;
	testCmd?: string;
	executorProvider?: string;
	executorModel?: string;
	reviewerProvider?: string;
	reviewerModel?: string;
	guildId?: string;
	dagNodeId?: string;
	qualityContractId?: string;
	workspaceMode?: string;
	autonomyLeaseId?: string;
}

export interface SubmitHarnessQaPayload {
	runId?: string;
	expectedRevision?: string;
	status: "QA_PASS" | "QA_FAIL" | "CTO_ARBITRATION" | (string & {});
	summary: string;
	findings: HarnessReviewFinding[];
	reviewerProvider?: string;
	reviewerModel?: string;
}

export type HarnessFullAutoMode = "until_done" | "timed" | (string & {});

export type HarnessFullAutoStatus =
	| "RUNNING"
	| "STOPPING"
	| "COMPLETED"
	| "STOPPED"
	| "TIMED_OUT"
	| (string & {});

export type HarnessFullAutoItemStatus =
	| "PENDING"
	| "RUNNING"
	| "DONE"
	| "BLOCKED"
	| "QUARANTINED"
	| (string & {});

export interface HarnessFullAutoRun {
	id: string;
	projectId: string;
	mode: HarnessFullAutoMode;
	durationHours: number;
	status: HarnessFullAutoStatus;
	startedAt: string;
	deadlineAt?: string;
	stoppedAt?: string;
	totalCount: number;
	doneCount: number;
	blockedCount: number;
	integrationSessionId?: string;
	roleSummary?: Record<string, HarnessRoleConfig>;
	updatedAt: string;
}

export interface HarnessFullAutoItem {
	batchId: string;
	sessionId: string;
	worktreePath: string;
	seqOrder: number;
	isIntegration: boolean;
	status: HarnessFullAutoItemStatus;
	blockReason?: string;
	updatedAt: string;
}

export interface HarnessFullAutoSnapshot {
	run: HarnessFullAutoRun | null;
	items: HarnessFullAutoItem[];
}

export interface StartHarnessFullAutoPayload {
	mode: "until_done" | "timed";
	durationHours?: number;
	sessionIds?: string[];
	integrationSessionId?: string;
}

// V2-prep types for Unified DAG Runs, Append-Only Batch Traces, Evidence Producer & Escape Hatch.
export type HarnessUnifiedRunPreset = "quick" | "standard" | "full-studio" | (string & {});
export type HarnessUnifiedRunMode = "step" | "unattended" | (string & {});
export type HarnessUnifiedRunStatus =
	| "PENDING" | "RUNNING" | "AWAITING_STEP_APPROVAL" | "STOPPING" | "STOPPED"
	| "COMPLETED" | "COMPLETED_WITH_QUARANTINE" | "TIMED_OUT" | "BUDGET_EXCEEDED" | "FAILED"
	| (string & {});
export type HarnessEvidenceProducer = "executor" | "harness_runner" | "independent_qa" | (string & {});
export type HarnessBlockedCode = "ENV_BLOCKED" | "SPEC_AMBIGUOUS" | "NEEDS_CLARIFICATION" | (string & {});

export const HARNESS_GRANTS_QUERY_KEY = ["harness", "grants"] as const;
export const harnessGrantQueryKey = (sessionId: string) => ["harness", "grant", sessionId] as const;
export const HARNESS_ROLE_CONFIGS_QUERY_KEY = ["harness", "role-configs"] as const;
export const harnessRoleConfigsQueryKey = (scopeType?: string, scopeId?: string) =>
	["harness", "role-configs", scopeType ?? "all", scopeId ?? "all"] as const;
export const HARNESS_REVIEW_QUERY_ROOT = ["harness", "review"] as const;
export const HARNESS_REVIEWS_QUERY_KEY = ["harness", "reviews"] as const;
export const harnessReviewQueryKey = (sessionId: string) => ["harness", "review", sessionId] as const;
export const HARNESS_FULL_AUTO_QUERY_ROOT = ["harness", "full-auto"] as const;
export const harnessFullAutoQueryKey = (projectId: string) => ["harness", "full-auto", projectId] as const;
export const PROJECT_HARNESS_COMMANDS_QUERY_ROOT = ["harness", "project-commands"] as const;
export const projectHarnessCommandsQueryKey = (projectId: string) => ["harness", "project-commands", projectId] as const;
export const HARNESS_UNIFIED_RUNS_QUERY_ROOT = ["harness", "unified-runs"] as const;
export const harnessUnifiedRunsQueryKey = (projectId: string) => ["harness", "unified-runs", projectId] as const;
export const harnessUnifiedRunQueryKey = (projectId: string, batchId: string) =>
	["harness", "unified-runs", projectId, batchId] as const;
export const HARNESS_BATCH_TRACE_QUERY_ROOT = ["harness", "batch-trace"] as const;
export const harnessBatchTraceQueryKey = (projectId: string, batchId: string) =>
	["harness", "batch-trace", projectId, batchId] as const;

const OL_ID_PATTERN = /^OL-[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function missingPhase2Fields(grant: {
	scope?: string;
	role?: string;
	model?: string;
	ownerOlId?: string;
	phase?: string;
}): string[] {
	const phase = (grant.phase ?? "PHASE_2").trim().toUpperCase();
	if (phase && phase !== "PHASE_2") {
		return [];
	}
	const missing: string[] = [];
	if (!grant.scope?.trim()) missing.push("Phạm vi (scope)");
	if (!grant.role?.trim()) missing.push("Vai (role)");
	if (!grant.model?.trim()) missing.push("Model");
	const ol = grant.ownerOlId?.trim() ?? "";
	if (!ol || !OL_ID_PATTERN.test(ol)) missing.push("Mã OL (OL-...)");
	return missing;
}

export function isReadOnlyAuditScope(scope?: string | null): boolean {
	const normalized = (scope ?? "").trim().toUpperCase();
	return (
		normalized === "READ_ONLY" ||
		normalized === "READ-ONLY" ||
		normalized === "AUDIT_ONLY" ||
		normalized === "AUDIT-ONLY"
	);
}
