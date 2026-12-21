import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { eventStreamBaseUrl, getApiBaseUrl, subscribeApiBaseUrl } from "./api-client";
import {
	HARNESS_CDC_EVENT_TYPES,
	isSharedEventTransportActive,
	subscribeSharedEventTransportState,
	subscribeSharedHarnessEvents,
} from "./event-transport";
import { computeSseRetryDelayMs } from "./sse-backoff";
import type { WorkspaceSession } from "../types/workspace";
import {
	HARNESS_CONTRACTS_QUERY_ROOT,
	HARNESS_DAG_QUERY_ROOT,
	HARNESS_EVIDENCE_QUERY_ROOT,
	HARNESS_LEASES_QUERY_ROOT,
	HARNESS_MEMORIES_QUERY_ROOT,
	HARNESS_STUDIO_GUILDS_QUERY_ROOT,
	HARNESS_STUDIO_POLICY_QUERY_ROOT,
	type HarnessDagNode,
	type HarnessEvidenceArtifact,
} from "./harness-studio-types";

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

const KNOWN_HARNESS_PROVIDERS = new Set([
	"agy",
	"codex",
	"claude-code",
	"claude",
	"openai",
	"anthropic",
	"gemini",
]);
const KNOWN_HARNESS_EFFORTS = new Set(["low", "medium", "high", "max", "xhigh", "minimal", "none"]);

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

export interface HarnessRoleFallback {
	provider: string;
	model: string;
	effort?: string;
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

export interface ProjectHarnessCommands {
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
export const projectHarnessCommandsQueryKey = (projectId: string) =>
	["harness", "project-commands", projectId] as const;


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

export function resolveApiBaseUrl(): string {
	const base = getApiBaseUrl().trim();
	if (base) return base.replace(/\/+$/, "");
	if (typeof window !== "undefined") return window.location.origin;
	return "http://127.0.0.1:3001";
}

export async function parseErrorMessage(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as {
			message?: unknown;
			error?: unknown;
		};
		if (typeof body.message === "string" && body.message) return body.message;
		if (typeof body.error === "string" && body.error) return body.error;
		if (body.error && typeof body.error === "object" && "message" in body.error) {
			const nested = (body.error as { message?: unknown }).message;
			if (typeof nested === "string" && nested) return nested;
		}
	} catch {
		// Fall through to status text.
	}
	return `HTTP ${response.status} ${response.statusText}`.trim();
}

export class HarnessHttpError extends Error {
	readonly status: number;

	constructor(message: string, status: number) {
		super(message);
		this.name = "HarnessHttpError";
		this.status = status;
	}
}

export async function harnessFetch<T>(path: string, init?: RequestInit): Promise<T> {
	const url = `${resolveApiBaseUrl()}${path}`;
	const response = await fetch(url, {
		...init,
		headers: {
			"Content-Type": "application/json",
			...(init?.headers ?? {}),
		},
	});
	if (!response.ok) {
		throw new HarnessHttpError(await parseErrorMessage(response), response.status);
	}
	return (await response.json()) as T;
}

const EVENTSOURCE_CLOSED = 2;
const HARNESS_SSE_INVALIDATE_DEBOUNCE_MS = 150;
const HARNESS_SSE_EVENT_TYPES = HARNESS_CDC_EVENT_TYPES;

let harnessSseRefCount = 0;
let harnessSseSource: EventSource | undefined;
let harnessSseStreamBaseUrl = "";
let harnessSseLastEventBaseUrl = "";
let harnessSseLastEventId = "";
let harnessSseHasOpened = false;
let harnessSseSawDisconnect = false;
let harnessSseRetryTimer: ReturnType<typeof setTimeout> | undefined;
let harnessSseFailures = 0;
let harnessSseInvalidateTimer: ReturnType<typeof setTimeout> | undefined;
let harnessSseUnsubscribeBaseUrl: (() => void) | undefined;
let harnessSharedEventsUnsubscribe: (() => void) | undefined;
let harnessSharedTransportStateUnsubscribe: (() => void) | undefined;
let harnessSseQueryClient: QueryClient | undefined;
const harnessSsePendingGrantSessions = new Set<string>();
const harnessSsePendingReviewSessions = new Set<string>();
const harnessSsePendingFullAutoProjects = new Set<string>();
let harnessSseInvalidateAllGrants = false;
let harnessSseInvalidateAllReviews = false;
let harnessSseInvalidateAllFullAuto = false;
let harnessSseInvalidateRoleConfigs = false;
let harnessSseInvalidateStudioGuilds = false;
let harnessSseInvalidateStudioPolicy = false;
let harnessSseInvalidateProjectCommands = false;
let harnessSseInvalidateDag = false;
let harnessSseInvalidateContracts = false;
let harnessSseInvalidateEvidence = false;
let harnessSseInvalidateLeases = false;
let harnessSseInvalidateMemories = false;

function clearHarnessSsePendingFlags() {
	harnessSsePendingGrantSessions.clear();
	harnessSsePendingReviewSessions.clear();
	harnessSsePendingFullAutoProjects.clear();
	harnessSseInvalidateAllGrants = false;
	harnessSseInvalidateAllReviews = false;
	harnessSseInvalidateAllFullAuto = false;
	harnessSseInvalidateRoleConfigs = false;
	harnessSseInvalidateStudioGuilds = false;
	harnessSseInvalidateStudioPolicy = false;
	harnessSseInvalidateProjectCommands = false;
	harnessSseInvalidateDag = false;
	harnessSseInvalidateContracts = false;
	harnessSseInvalidateEvidence = false;
	harnessSseInvalidateLeases = false;
	harnessSseInvalidateMemories = false;
}

function flushHarnessSseInvalidations() {
	harnessSseInvalidateTimer = undefined;
	const qc = harnessSseQueryClient;
	if (!qc) {
		clearHarnessSsePendingFlags();
		return;
	}
	const grantSessions = Array.from(harnessSsePendingGrantSessions);
	const reviewSessions = Array.from(harnessSsePendingReviewSessions);
	const fullAutoProjects = Array.from(harnessSsePendingFullAutoProjects);
	const allGrants = harnessSseInvalidateAllGrants;
	const allReviews = harnessSseInvalidateAllReviews;
	const allFullAuto = harnessSseInvalidateAllFullAuto;
	const roleConfigs = harnessSseInvalidateRoleConfigs;
	const studioGuilds = harnessSseInvalidateStudioGuilds;
	const studioPolicy = harnessSseInvalidateStudioPolicy;
	const projectCommands = harnessSseInvalidateProjectCommands;
	const dag = harnessSseInvalidateDag;
	const contracts = harnessSseInvalidateContracts;
	const evidence = harnessSseInvalidateEvidence;
	const leases = harnessSseInvalidateLeases;
	const memories = harnessSseInvalidateMemories;
	clearHarnessSsePendingFlags();

	if (allGrants || grantSessions.length > 0) {
		void qc.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY });
		for (const sessionId of grantSessions) {
			void qc.invalidateQueries({ queryKey: harnessGrantQueryKey(sessionId) });
		}
	}
	if (allReviews) {
		void qc.invalidateQueries({ queryKey: HARNESS_REVIEW_QUERY_ROOT });
		void qc.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY });
	} else if (reviewSessions.length > 0) {
		void qc.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY });
		for (const sessionId of reviewSessions) {
			void qc.invalidateQueries({ queryKey: harnessReviewQueryKey(sessionId) });
		}
	}
	if (allFullAuto) {
		void qc.invalidateQueries({ queryKey: HARNESS_FULL_AUTO_QUERY_ROOT });
	} else {
		for (const projectId of fullAutoProjects) {
			void qc.invalidateQueries({ queryKey: harnessFullAutoQueryKey(projectId) });
		}
	}
	if (roleConfigs) {
		void qc.invalidateQueries({ queryKey: HARNESS_ROLE_CONFIGS_QUERY_KEY });
	}
	if (studioGuilds) {
		void qc.invalidateQueries({ queryKey: HARNESS_STUDIO_GUILDS_QUERY_ROOT });
	}
	if (studioPolicy) {
		void qc.invalidateQueries({ queryKey: HARNESS_STUDIO_POLICY_QUERY_ROOT });
	}
	if (projectCommands) {
		void qc.invalidateQueries({ queryKey: PROJECT_HARNESS_COMMANDS_QUERY_ROOT });
	}
	if (dag) {
		void qc.invalidateQueries({ queryKey: HARNESS_DAG_QUERY_ROOT });
	}
	if (contracts) {
		void qc.invalidateQueries({ queryKey: HARNESS_CONTRACTS_QUERY_ROOT });
	}
	if (evidence) {
		void qc.invalidateQueries({ queryKey: HARNESS_EVIDENCE_QUERY_ROOT });
	}
	if (leases) {
		void qc.invalidateQueries({ queryKey: HARNESS_LEASES_QUERY_ROOT });
	}
	if (memories) {
		void qc.invalidateQueries({ queryKey: HARNESS_MEMORIES_QUERY_ROOT });
	}
}

function scheduleHarnessSseInvalidation(opts: {
	sessionId?: string;
	projectId?: string;
	grant?: boolean;
	review?: boolean;
	fullAuto?: boolean;
	allGrants?: boolean;
	allReviews?: boolean;
	allFullAuto?: boolean;
	roleConfigs?: boolean;
	studioGuilds?: boolean;
	studioPolicy?: boolean;
	projectCommands?: boolean;
	dag?: boolean;
	contracts?: boolean;
	evidence?: boolean;
	leases?: boolean;
	memories?: boolean;
}) {
	const hasStudioSpecific =
		Boolean(opts.dag) ||
		Boolean(opts.contracts) ||
		Boolean(opts.evidence) ||
		Boolean(opts.leases) ||
		Boolean(opts.memories) ||
		Boolean(opts.roleConfigs) ||
		Boolean(opts.studioGuilds) ||
		Boolean(opts.studioPolicy) ||
		Boolean(opts.projectCommands);
	if (opts.sessionId) {
		if (opts.grant) harnessSsePendingGrantSessions.add(opts.sessionId);
		if (opts.review || (!opts.grant && !opts.fullAuto && !hasStudioSpecific)) {
			harnessSsePendingReviewSessions.add(opts.sessionId);
		}
	}
	if (opts.projectId && opts.fullAuto) {
		harnessSsePendingFullAutoProjects.add(opts.projectId);
	}
	if (opts.allGrants) harnessSseInvalidateAllGrants = true;
	if (opts.allReviews) harnessSseInvalidateAllReviews = true;
	if (opts.allFullAuto) harnessSseInvalidateAllFullAuto = true;
	if (opts.roleConfigs) harnessSseInvalidateRoleConfigs = true;
	if (opts.studioGuilds) harnessSseInvalidateStudioGuilds = true;
	if (opts.studioPolicy) harnessSseInvalidateStudioPolicy = true;
	if (opts.projectCommands) harnessSseInvalidateProjectCommands = true;
	if (opts.dag) harnessSseInvalidateDag = true;
	if (opts.contracts) harnessSseInvalidateContracts = true;
	if (opts.evidence) harnessSseInvalidateEvidence = true;
	if (opts.leases) harnessSseInvalidateLeases = true;
	if (opts.memories) harnessSseInvalidateMemories = true;
	if (harnessSseInvalidateTimer !== undefined) return;
	harnessSseInvalidateTimer = setTimeout(flushHarnessSseInvalidations, HARNESS_SSE_INVALIDATE_DEBOUNCE_MS);
}

function recordHarnessLastEventId(event: Event) {
	if (!("lastEventId" in event)) return;
	const id = String((event as MessageEvent).lastEventId ?? "").trim();
	if (id) {
		harnessSseLastEventId = id;
	}
}

interface HarnessEventInfo {
	type?: string;
	payloadKind?: string;
	sessionId?: string;
	projectId?: string;
	grantPayload?: Partial<HarnessGrant>;
	reviewPayload?: Partial<HarnessReviewState>;
	fullAutoPayload?: HarnessFullAutoSnapshot;
}

function parseHarnessEventPayload(event: Event): HarnessEventInfo | null {
	if (!("data" in event)) return null;
	try {
		const raw = String((event as MessageEvent).data ?? "");
		if (!raw) return null;
		const parsed = JSON.parse(raw) as {
			type?: unknown;
			sessionId?: unknown;
			projectId?: unknown;
			payload?: {
				kind?: unknown;
				sessionId?: unknown;
				projectId?: unknown;
				approvalStatus?: unknown;
				phase?: unknown;
				runId?: unknown;
				activeStage?: unknown;
				reviewStatus?: unknown;
				currentRevision?: unknown;
				lintAttempts?: unknown;
				qaFailCount?: unknown;
				escalationLocked?: unknown;
				staleReason?: unknown;
				needsYouReason?: unknown;
				violatingFiles?: unknown;
				updatedAt?: unknown;
				state?: { sessionId?: unknown };
				run?: { projectId?: unknown } | null;
				items?: unknown;
			};
		};
		const type = typeof parsed.type === "string" ? parsed.type : undefined;
		const payloadKind = typeof parsed.payload?.kind === "string" ? parsed.payload.kind : undefined;
		const sessionId =
			typeof parsed.sessionId === "string" && parsed.sessionId
				? parsed.sessionId
				: typeof parsed.payload?.sessionId === "string" && parsed.payload.sessionId
					? parsed.payload.sessionId
					: typeof parsed.payload?.state?.sessionId === "string" && parsed.payload.state.sessionId
						? parsed.payload.state.sessionId
						: undefined;
		const projectId =
			typeof parsed.projectId === "string" && parsed.projectId
				? parsed.projectId
				: typeof parsed.payload?.projectId === "string" && parsed.payload.projectId
					? parsed.payload.projectId
					: typeof parsed.payload?.run?.projectId === "string" && parsed.payload.run.projectId
						? parsed.payload.run.projectId
						: undefined;
		const p = parsed.payload;
		const grantPayload =
			p && typeof p.approvalStatus === "string"
				? {
						approvalStatus: p.approvalStatus as HarnessApprovalStatus,
						...(typeof p.phase === "string" ? { phase: p.phase } : {}),
						...(typeof p.updatedAt === "string" ? { updatedAt: p.updatedAt } : {}),
					}
				: undefined;
		const reviewPayload =
			p && (typeof p.reviewStatus === "string" || typeof p.activeStage === "string")
				? {
						...(typeof p.runId === "string" ? { activeRunId: p.runId } : {}),
						...(typeof p.activeStage === "string" ? { activeStage: p.activeStage } : {}),
						...(typeof p.reviewStatus === "string" ? { reviewStatus: p.reviewStatus } : {}),
						...(typeof p.currentRevision === "string" ? { currentRevision: p.currentRevision } : {}),
						...(typeof p.lintAttempts === "number" ? { lintAttempts: p.lintAttempts } : {}),
						...(typeof p.qaFailCount === "number" ? { qaFailCount: p.qaFailCount } : {}),
						...(typeof p.escalationLocked === "boolean" ? { escalationLocked: p.escalationLocked } : {}),
						...(typeof p.staleReason === "string" ? { staleReason: p.staleReason } : {}),
						...(typeof p.needsYouReason === "string" ? { needsYouReason: p.needsYouReason } : {}),
						...(Array.isArray(p.violatingFiles)
							? { violatingFiles: p.violatingFiles.filter((f): f is string => typeof f === "string") }
							: p.violatingFiles === null
								? { violatingFiles: [] }
								: {}),
						...(typeof p.updatedAt === "string" ? { updatedAt: p.updatedAt } : {}),
					}
				: undefined;
		const fullAutoPayload =
			p && (p.run !== undefined || Array.isArray(p.items))
				? {
						run: (p.run ?? null) as HarnessFullAutoRun | null,
						items: Array.isArray(p.items) ? (p.items as HarnessFullAutoItem[]) : [],
					}
				: undefined;
		return { type, payloadKind, sessionId, projectId, grantPayload, reviewPayload, fullAutoPayload };
	} catch {
		return null;
	}
}

function applyOptimisticHarnessSseUpdate(info: HarnessEventInfo | null) {
	if (!info || !harnessSseQueryClient) return;
	if (info.projectId && info.fullAutoPayload) {
		harnessSseQueryClient.setQueryData<HarnessFullAutoSnapshot>(
			harnessFullAutoQueryKey(info.projectId),
			info.fullAutoPayload,
		);
	}
	if (!info.sessionId) return;
	const sid = info.sessionId;
	if (info.grantPayload) {
		const grantPatch = info.grantPayload;
		harnessSseQueryClient.setQueryData<HarnessGrant | null>(harnessGrantQueryKey(sid), (prev) =>
			prev ? { ...prev, ...grantPatch } : prev,
		);
		harnessSseQueryClient.setQueryData<Map<string, HarnessGrant>>(HARNESS_GRANTS_QUERY_KEY, (prev) => {
			if (!prev) return prev;
			const existing = prev.get(sid);
			if (!existing) return prev;
			const next = new Map(prev);
			next.set(sid, { ...existing, ...grantPatch });
			return next;
		});
	}
	if (info.reviewPayload) {
		const patch = info.reviewPayload;
		harnessSseQueryClient.setQueryData<HarnessReviewSnapshot | null>(
			harnessReviewQueryKey(sid),
			(prev) => {
				if (!prev) return prev;
				return {
					...prev,
					state: {
						...prev.state,
						...patch,
					},
				};
			},
		);
		harnessSseQueryClient.setQueryData<Map<string, HarnessReviewSnapshot>>(HARNESS_REVIEWS_QUERY_KEY, (prev) => {
			if (!prev) return prev;
			const existing = prev.get(sid);
			if (!existing) return prev;
			const next = new Map(prev);
			next.set(sid, {
				...existing,
				state: {
					...existing.state,
					...patch,
				},
			});
			return next;
		});
	}
}

function isHarnessCdcEventType(type?: string): boolean {
	if (!type) return false;
	return (
		type === "harness_grant_updated" ||
		type === "harness_review_updated" ||
		type === "harness_full_auto_updated" ||
		type === "harness_dag_updated" ||
		type === "harness_contract_updated" ||
		type === "harness_evidence_updated" ||
		type === "harness_lease_updated" ||
		type === "harness_memory_updated" ||
		type.startsWith("harness_") ||
		type.startsWith("harness.")
	);
}

function resetHarnessSseRetry() {
	clearTimeout(harnessSseRetryTimer);
	harnessSseRetryTimer = undefined;
	harnessSseFailures = 0;
}

function retryHarnessEventSource() {
	if (harnessSseRetryTimer !== undefined) return;
	harnessSseRetryTimer = setTimeout(() => {
		harnessSseRetryTimer = undefined;
		ensureHarnessEventSource();
	}, computeSseRetryDelayMs(++harnessSseFailures));
}

function handleHarnessEvent(event: Event, isNamedEvent: boolean) {
	recordHarnessLastEventId(event);
	const info = parseHarnessEventPayload(event);
	if (!isNamedEvent && !isHarnessCdcEventType(info?.type)) return;
	const effectiveType = isNamedEvent ? (info?.type ?? event.type) : (info?.type ?? "");
	const payloadKind = (info?.payloadKind ?? "").toLowerCase();
	if (payloadKind.includes("studio_guild")) {
		scheduleHarnessSseInvalidation({ studioGuilds: true });
		return;
	}
	if (payloadKind.includes("studio_policy")) {
		scheduleHarnessSseInvalidation({ studioPolicy: true, projectCommands: true });
		return;
	}
	if (payloadKind.includes("role_config")) {
		scheduleHarnessSseInvalidation({ roleConfigs: true });
		return;
	}
	const isGrant = effectiveType.includes("grant");
	const isFullAuto = effectiveType.includes("full_auto");
	const isDag = effectiveType.includes("dag");
	const isContract = effectiveType.includes("contract");
	const isEvidence = effectiveType.includes("evidence");
	const isLease = effectiveType.includes("lease");
	const isMemory = effectiveType.includes("memory");
	const isGuild = effectiveType.includes("guild");
	const isPolicy = effectiveType.includes("policy");
	const isReview =
		!isFullAuto &&
		(effectiveType.includes("review") ||
			effectiveType.includes("qa") ||
			effectiveType.includes("redteam") ||
			effectiveType.includes("lint") ||
			effectiveType.includes("run") ||
			effectiveType.includes("cto"));
	applyOptimisticHarnessSseUpdate(info);
	scheduleHarnessSseInvalidation({
		sessionId: info?.sessionId,
		projectId: info?.projectId,
		grant: isGrant,
		review: isReview || isEvidence,
		fullAuto: isFullAuto || isDag,
		allGrants: !info?.sessionId && isGrant,
		allReviews: !info?.sessionId && (isReview || isEvidence),
		allFullAuto: !info?.projectId && (isFullAuto || isDag),
		roleConfigs: effectiveType.includes("role"),
		studioGuilds: isGuild || effectiveType.includes("role"),
		studioPolicy: isPolicy,
		projectCommands: isPolicy,
		dag: isDag || isLease,
		contracts: isContract,
		evidence: isEvidence,
		leases: isLease || isDag,
		memories: isMemory,
	});
}

function handleHarnessReconnect() {
	scheduleHarnessSseInvalidation({
		allGrants: true,
		allReviews: true,
		allFullAuto: true,
		roleConfigs: true,
		studioGuilds: true,
		studioPolicy: true,
		projectCommands: true,
		dag: true,
		contracts: true,
		evidence: true,
		leases: true,
		memories: true,
	});
}

function ensureHarnessEventSource() {
	if (harnessSseRefCount <= 0 || typeof EventSource === "undefined" || isSharedEventTransportActive()) return;
	const apiBase = resolveApiBaseUrl();
	if (harnessSseLastEventBaseUrl !== apiBase) {
		harnessSseLastEventBaseUrl = apiBase;
		harnessSseLastEventId = "";
	}
	const streamBase = eventStreamBaseUrl(apiBase);
	if (harnessSseStreamBaseUrl !== streamBase) {
		harnessSseSource?.close();
		harnessSseSource = undefined;
		harnessSseStreamBaseUrl = streamBase;
		harnessSseHasOpened = false;
		harnessSseSawDisconnect = false;
		resetHarnessSseRetry();
	}
	if (
		harnessSseRetryTimer !== undefined ||
		(harnessSseSource && harnessSseSource.readyState !== EVENTSOURCE_CLOSED)
	) {
		return;
	}
	const afterParam = harnessSseLastEventId ? encodeURIComponent(harnessSseLastEventId) : "latest";
	const streamUrl = `${streamBase}/api/v1/events?after=${afterParam}`;
	harnessSseSource?.close();
	harnessSseSource = undefined;

	try {
		const source = new EventSource(streamUrl);
		harnessSseSource = source;

		source.onopen = () => {
			if (harnessSseSource !== source) return;
			const isReconnect = harnessSseHasOpened || harnessSseSawDisconnect;
			harnessSseHasOpened = true;
			harnessSseSawDisconnect = false;
			resetHarnessSseRetry();
			if (isReconnect) {
				handleHarnessReconnect();
			}
		};

		source.onerror = () => {
			if (harnessSseSource !== source) return;
			harnessSseSawDisconnect = true;
			if (source.readyState === EVENTSOURCE_CLOSED) {
				retryHarnessEventSource();
			}
		};

		const handleCursorEvent = (event: Event) => {
			if (harnessSseSource !== source) return;
			recordHarnessLastEventId(event);
		};

		const handleNamedHarnessEvent = (event: Event) => {
			if (harnessSseSource !== source) return;
			handleHarnessEvent(event, true);
		};

		source.onmessage = (event) => {
			if (harnessSseSource !== source) return;
			handleHarnessEvent(event, false);
		};

		source.addEventListener("cursor", handleCursorEvent);
		for (const eventType of HARNESS_SSE_EVENT_TYPES) {
			source.addEventListener(eventType, handleNamedHarnessEvent);
		}
	} catch {
		harnessSseSource = undefined;
		harnessSseSawDisconnect = true;
		retryHarnessEventSource();
	}
}

function releaseHarnessEventSource() {
	if (harnessSseRefCount > 0) return;
	resetHarnessSseRetry();
	if (harnessSseInvalidateTimer !== undefined) {
		clearTimeout(harnessSseInvalidateTimer);
		harnessSseInvalidateTimer = undefined;
	}
	clearHarnessSsePendingFlags();
	harnessSseUnsubscribeBaseUrl?.();
	harnessSseUnsubscribeBaseUrl = undefined;
	harnessSharedEventsUnsubscribe?.();
	harnessSharedEventsUnsubscribe = undefined;
	harnessSharedTransportStateUnsubscribe?.();
	harnessSharedTransportStateUnsubscribe = undefined;
	harnessSseSource?.close();
	harnessSseSource = undefined;
	harnessSseHasOpened = false;
	harnessSseSawDisconnect = false;
}

export function useHarnessEventsSubscription(enabled = true) {
	const queryClient = useQueryClient();

	useEffect(() => {
		if (!enabled) return;
		harnessSseQueryClient = queryClient;
		harnessSseRefCount += 1;

		const syncSubscriptionMode = () => {
			if (isSharedEventTransportActive()) {
				resetHarnessSseRetry();
				harnessSseUnsubscribeBaseUrl?.();
				harnessSseUnsubscribeBaseUrl = undefined;
				harnessSseSource?.close();
				harnessSseSource = undefined;
				harnessSseHasOpened = false;
				harnessSseSawDisconnect = false;
				if (!harnessSharedEventsUnsubscribe) {
					harnessSharedEventsUnsubscribe = subscribeSharedHarnessEvents({
						onEvent: (event) => {
							const isNamed = Boolean(event.type && event.type !== "message");
							handleHarnessEvent(event, isNamed);
						},
						onReconnect: handleHarnessReconnect,
					});
				}
				return;
			}
			harnessSharedEventsUnsubscribe?.();
			harnessSharedEventsUnsubscribe = undefined;
			if (!harnessSseUnsubscribeBaseUrl) {
				harnessSseUnsubscribeBaseUrl = subscribeApiBaseUrl(() => {
					ensureHarnessEventSource();
				});
			}
			ensureHarnessEventSource();
		};

		if (!harnessSharedTransportStateUnsubscribe) {
			harnessSharedTransportStateUnsubscribe = subscribeSharedEventTransportState(syncSubscriptionMode);
		}
		syncSubscriptionMode();

		return () => {
			harnessSseRefCount = Math.max(0, harnessSseRefCount - 1);
			releaseHarnessEventSource();
		};
	}, [enabled, queryClient]);
}

export async function fetchHarnessGrants(): Promise<Map<string, HarnessGrant>> {
	const data = await harnessFetch<{ grants?: HarnessGrant[] }>("/api/v1/harness/grants");
	const map = new Map<string, HarnessGrant>();
	for (const grant of data.grants ?? []) {
		map.set(grant.sessionId, grant);
	}
	return map;
}

export async function fetchHarnessGrant(sessionId: string): Promise<HarnessGrant | null> {
	const url = `${resolveApiBaseUrl()}/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant`;
	const response = await fetch(url);
	if (response.status === 404) return null;
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	const body = (await response.json()) as Partial<HarnessGrant> | null;
	if (!body || typeof body.sessionId !== "string" || !body.sessionId) return null;
	return body as HarnessGrant;
}

export function useHarnessGrants(enabled = true) {
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: HARNESS_GRANTS_QUERY_KEY,
		queryFn: fetchHarnessGrants,
		enabled,
	});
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

export function useHarnessGrant(sessionId?: string) {
	useHarnessEventsSubscription(Boolean(sessionId));
	return useQuery({
		queryKey: sessionId ? harnessGrantQueryKey(sessionId) : ["harness", "grant", "none"],
		queryFn: () => (sessionId ? fetchHarnessGrant(sessionId) : Promise.resolve(null)),
		enabled: Boolean(sessionId),
	});
}

export async function fetchHarnessRoleConfigs(params?: {
	scopeType?: string;
	scopeId?: string;
}): Promise<HarnessRoleConfig[]> {
	const search = new URLSearchParams();
	if (params?.scopeType) search.set("scopeType", params.scopeType);
	if (params?.scopeId) search.set("scopeId", params.scopeId);
	const qs = search.toString();
	const path = qs ? `/api/v1/harness/role-configs?${qs}` : "/api/v1/harness/role-configs";
	const data = await harnessFetch<
		HarnessRoleConfig[] | { configs?: HarnessRoleConfig[]; roleConfigs?: HarnessRoleConfig[] }
	>(path);
	if (Array.isArray(data)) {
		return data.map((cfg) => ({
			...cfg,
			...(cfg.fallbacks ? { fallbacks: cfg.fallbacks.map(normalizeHarnessRoleFallback) } : {}),
		}));
	}
	const list = data.configs ?? data.roleConfigs ?? [];
	return list.map((cfg) => ({
		...cfg,
		...(cfg.fallbacks ? { fallbacks: cfg.fallbacks.map(normalizeHarnessRoleFallback) } : {}),
	}));
}

export function useHarnessRoleConfigs(params?: {
	scopeType?: string;
	scopeId?: string;
	enabled?: boolean;
}) {
	const enabled = params?.enabled ?? true;
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: harnessRoleConfigsQueryKey(params?.scopeType, params?.scopeId),
		queryFn: () => fetchHarnessRoleConfigs({ scopeType: params?.scopeType, scopeId: params?.scopeId }),
		enabled,
	});
}

export function useUpsertHarnessRoleConfig() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (payload: UpsertHarnessRoleConfigPayload) =>
			harnessFetch<HarnessRoleConfig>("/api/v1/harness/role-configs", {
				method: "PUT",
				body: JSON.stringify(payload),
			}),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: HARNESS_ROLE_CONFIGS_QUERY_KEY }),
	});
}

type RawProjectHarnessCommandsResponse = {
	lintCmd?: string;
	testCmd?: string;
	realAppTestCmd?: string;
	savedLintCmd?: string;
	savedTestCmd?: string;
	savedRealAppTestCmd?: string;
	suggestedLintCmd?: string;
	suggestedTestCmd?: string;
	suggestedRealAppTestCmd?: string;
	detectedProfile?: string;
	detectedSource?: string;
	autoFilled?: Partial<ProjectHarnessCommandsAutoFilled>;
};

function normalizeProjectHarnessCommands(
	data: RawProjectHarnessCommandsResponse,
): ProjectHarnessCommands {
	const result: ProjectHarnessCommands = {
		lintCmd: data.lintCmd ?? "",
		testCmd: data.testCmd ?? "",
		realAppTestCmd: data.realAppTestCmd ?? "",
	};
	if (typeof data.savedLintCmd === "string") result.savedLintCmd = data.savedLintCmd;
	if (typeof data.savedTestCmd === "string") result.savedTestCmd = data.savedTestCmd;
	if (typeof data.savedRealAppTestCmd === "string") {
		result.savedRealAppTestCmd = data.savedRealAppTestCmd;
	}
	if (typeof data.suggestedLintCmd === "string") result.suggestedLintCmd = data.suggestedLintCmd;
	if (typeof data.suggestedTestCmd === "string") result.suggestedTestCmd = data.suggestedTestCmd;
	if (typeof data.suggestedRealAppTestCmd === "string") {
		result.suggestedRealAppTestCmd = data.suggestedRealAppTestCmd;
	}
	if (typeof data.detectedProfile === "string") result.detectedProfile = data.detectedProfile;
	if (typeof data.detectedSource === "string") result.detectedSource = data.detectedSource;
	if (data.autoFilled && typeof data.autoFilled === "object") {
		result.autoFilled = {
			lintCmd: Boolean(data.autoFilled.lintCmd),
			testCmd: Boolean(data.autoFilled.testCmd),
			realAppTestCmd: Boolean(data.autoFilled.realAppTestCmd),
		};
	}
	return result;
}

export async function fetchProjectHarnessCommands(projectId: string): Promise<ProjectHarnessCommands> {
	const data = await harnessFetch<RawProjectHarnessCommandsResponse>(
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-commands`,
	);
	return normalizeProjectHarnessCommands(data);
}

export async function updateProjectHarnessCommands(
	projectId: string,
	payload: UpdateProjectHarnessCommandsPayload,
): Promise<ProjectHarnessCommands> {
	const body: { lintCmd: string; testCmd: string; realAppTestCmd?: string } = {
		lintCmd: payload.lintCmd,
		testCmd: payload.testCmd,
		...(payload.realAppTestCmd !== undefined ? { realAppTestCmd: payload.realAppTestCmd } : {}),
	};
	const data = await harnessFetch<RawProjectHarnessCommandsResponse>(
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-commands`,
		{
			method: "PUT",
			body: JSON.stringify(body),
		},
	);
	return normalizeProjectHarnessCommands(data);
}

export function useProjectHarnessCommands(projectId?: string, enabled = true) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery<ProjectHarnessCommands>({
		queryKey: projectId ? projectHarnessCommandsQueryKey(projectId) : ["harness", "project-commands", "none"],
		queryFn: (): Promise<ProjectHarnessCommands> =>
			projectId
				? fetchProjectHarnessCommands(projectId)
				: Promise.resolve({ lintCmd: "", testCmd: "", realAppTestCmd: "" }),
		enabled: active,
	});
}

export function useUpdateProjectHarnessCommands(projectId?: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (payload: UpdateProjectHarnessCommandsPayload & { projectId?: string }) => {
			const targetProjectId = payload.projectId ?? projectId ?? "";
			if (!targetProjectId) {
				return Promise.reject(new Error("projectId is required"));
			}
			const { projectId: _ignored, ...body } = payload;
			return updateProjectHarnessCommands(targetProjectId, body);
		},
		onSuccess: (updated, variables) => {
			const targetProjectId = variables.projectId ?? projectId ?? "";
			if (!targetProjectId) return;
			queryClient.setQueryData(projectHarnessCommandsQueryKey(targetProjectId), updated);
			return queryClient.invalidateQueries({ queryKey: projectHarnessCommandsQueryKey(targetProjectId) });
		},
	});
}

export async function fetchHarnessReview(sessionId: string): Promise<HarnessReviewSnapshot | null> {
	const url = `${resolveApiBaseUrl()}/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-review`;
	const response = await fetch(url);
	if (response.status === 404) return null;
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	const body = (await response.json()) as Partial<HarnessReviewSnapshot> | null;
	if (!body || !body.state || typeof body.state !== "object") return null;
	return {
		state: body.state,
		rounds: Array.isArray(body.rounds) ? body.rounds : [],
	};
}

export function useHarnessReview(sessionId?: string) {
	useHarnessEventsSubscription(Boolean(sessionId));
	return useQuery({
		queryKey: sessionId ? harnessReviewQueryKey(sessionId) : ["harness", "review", "none"],
		queryFn: () => (sessionId ? fetchHarnessReview(sessionId) : Promise.resolve(null)),
		enabled: Boolean(sessionId),
	});
}

const EMPTY_HARNESS_REVIEWS_MAP = new Map<string, HarnessReviewSnapshot>();

export async function fetchHarnessReviews(): Promise<Map<string, HarnessReviewSnapshot>> {
	const data = await harnessFetch<{ reviews?: HarnessReviewSnapshot[] }>("/api/v1/harness/reviews");
	const map = new Map<string, HarnessReviewSnapshot>();
	for (const review of data.reviews ?? []) {
		const sid = review?.state?.sessionId;
		if (sid) map.set(sid, review);
	}
	return map;
}

export function useHarnessReviews(sessionIds: string[], enabled = true): Map<string, HarnessReviewSnapshot> {
	const queryEnabled = enabled && sessionIds.length > 0;
	useHarnessEventsSubscription(queryEnabled);
	const query = useQuery({
		queryKey: HARNESS_REVIEWS_QUERY_KEY,
		queryFn: fetchHarnessReviews,
		enabled: queryEnabled,
		staleTime: 15_000,
	});
	return query.data ?? EMPTY_HARNESS_REVIEWS_MAP;
}

export function useHarnessReviewMutations(sessionId: string) {
	const queryClient = useQueryClient();

	const invalidate = async (snapshot?: HarnessReviewSnapshot) => {
		if (snapshot) {
			queryClient.setQueryData(harnessReviewQueryKey(sessionId), snapshot);
			queryClient.setQueryData<Map<string, HarnessReviewSnapshot>>(HARNESS_REVIEWS_QUERY_KEY, (prev) => {
				if (!prev) return prev;
				const next = new Map(prev);
				next.set(sessionId, snapshot);
				return next;
			});
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: harnessReviewQueryKey(sessionId) }),
			queryClient.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY }),
			queryClient.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY }),
		]);
	};

	const runReview = useMutation({
		mutationFn: (payload?: RunHarnessReviewPayload) =>
			harnessFetch<HarnessReviewSnapshot>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-review/run`, {
				method: "POST",
				body: JSON.stringify(payload ?? {}),
			}),
		onSuccess: (snapshot) => invalidate(snapshot),
	});

	const submitQa = useMutation({
		mutationFn: (payload: SubmitHarnessQaPayload) =>
			harnessFetch<HarnessReviewSnapshot>(
				`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-review/qa-submit`,
				{
					method: "POST",
					body: JSON.stringify(payload),
				},
			),
		onSuccess: (snapshot) => invalidate(snapshot),
	});

	return { runReview, submitQa };
}

export function useHarnessGrantMutations(sessionId: string) {
	const queryClient = useQueryClient();

	const invalidate = async (updatedGrant?: HarnessGrant) => {
		if (updatedGrant) {
			queryClient.setQueryData(harnessGrantQueryKey(sessionId), updatedGrant);
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY }),
			queryClient.invalidateQueries({ queryKey: harnessGrantQueryKey(sessionId) }),
		]);
	};

	const upsert = useMutation({
		mutationFn: (payload: UpsertHarnessGrantPayload) =>
			harnessFetch<HarnessGrant>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant`, {
				method: "PUT",
				body: JSON.stringify(payload),
			}),
		onSuccess: (grant) => invalidate(grant),
	});

	const approve = useMutation({
		mutationFn: (note?: string) =>
			harnessFetch<HarnessGrant>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant/approve`, {
				method: "POST",
				body: JSON.stringify({ note: note ?? "" }),
			}),
		onSuccess: (grant) => invalidate(grant),
	});

	const reject = useMutation({
		mutationFn: (note?: string) =>
			harnessFetch<HarnessGrant>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant/reject`, {
				method: "POST",
				body: JSON.stringify({ note: note ?? "" }),
			}),
		onSuccess: (grant) => invalidate(grant),
	});

	const markRunning = useMutation({
		mutationFn: () =>
			harnessFetch<HarnessGrant>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-grant/mark-running`, {
				method: "POST",
			}),
		onSuccess: (grant) => invalidate(grant),
	});

	const sendRunPrompt = useMutation({
		mutationFn: (message: string) =>
			harnessFetch<{ ok: boolean }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/send`, {
				method: "POST",
				body: JSON.stringify({ message, userAuthored: true }),
			}),
		onSuccess: () => invalidate(),
	});

	return { upsert, approve, reject, markRunning, sendRunPrompt };
}

export async function fetchHarnessFullAuto(projectId: string): Promise<HarnessFullAutoSnapshot> {
	const url = `${resolveApiBaseUrl()}/api/v1/projects/${encodeURIComponent(projectId)}/harness-full-auto`;
	const response = await fetch(url);
	if (response.status === 404) {
		return { run: null, items: [] };
	}
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	const body = (await response.json()) as Partial<HarnessFullAutoSnapshot> | null;
	return {
		run: body?.run ?? null,
		items: Array.isArray(body?.items) ? body.items : [],
	};
}

export async function startHarnessFullAuto(
	projectId: string,
	payload: StartHarnessFullAutoPayload,
): Promise<HarnessFullAutoSnapshot> {
	// A daemon from before task selection must fail rather than start the entire project.
	const endpoint = payload.sessionIds === undefined ? "start" : "start-selected";
	return harnessFetch<HarnessFullAutoSnapshot>(
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-full-auto/${endpoint}`,
		{
			method: "POST",
			body: JSON.stringify(payload),
		},
	);
}

export async function stopHarnessFullAuto(projectId: string): Promise<HarnessFullAutoSnapshot> {
	return harnessFetch<HarnessFullAutoSnapshot>(
		`/api/v1/projects/${encodeURIComponent(projectId)}/harness-full-auto/stop`,
		{
			method: "POST",
		},
	);
}

export function useHarnessFullAuto(projectId?: string, enabled = true) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: projectId ? harnessFullAutoQueryKey(projectId) : ["harness", "full-auto", "none"],
		queryFn: () =>
			projectId ? fetchHarnessFullAuto(projectId) : Promise.resolve({ run: null, items: [] }),
		enabled: active,
	});
}

export function useHarnessFullAutoMutations(projectId: string) {
	const queryClient = useQueryClient();

	const invalidate = async (snapshot?: HarnessFullAutoSnapshot) => {
		if (snapshot) {
			queryClient.setQueryData(harnessFullAutoQueryKey(projectId), snapshot);
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: harnessFullAutoQueryKey(projectId) }),
			queryClient.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY }),
		]);
	};

	const start = useMutation({
		mutationFn: (payload: StartHarnessFullAutoPayload) => startHarnessFullAuto(projectId, payload),
		onSuccess: (snapshot) => invalidate(snapshot),
	});

	const stop = useMutation({
		mutationFn: () => stopHarnessFullAuto(projectId),
		onSuccess: (snapshot) => invalidate(snapshot),
	});

	return { start, stop };
}

export function harnessStatusLabel(status: HarnessApprovalStatus): string {
	switch (status) {
		case "PENDING_APPROVAL":
			return "Chờ duyệt Harness · Owner";
		case "APPROVED_WAITING_RUN":
			return "Đã duyệt · Chờ chạy";
		case "RUNNING":
			return "Working";
		case "REJECTED":
			return "Từ chối Grant";
	}
}

export function isStructuredBlockerReason(reason?: string): boolean {
	const trimmed = reason?.trim() ?? "";
	if (!trimmed) return false;
	return /^\[[^\]]+\]/.test(trimmed) || trimmed.includes("Xử lý:");
}

export function isMissingConfigOrPermissionReason(reason?: string): boolean {
	const trimmed = reason?.trim().toLowerCase() ?? "";
	if (!trimmed) return false;
	return (
		trimmed.includes("thiếu cấu hình") ||
		trimmed.includes("thiếu quyền") ||
		trimmed.includes("missing connector") ||
		trimmed.includes("missing config") ||
		trimmed.includes("missing credential") ||
		trimmed.includes("missing permission") ||
		trimmed.includes("missing token") ||
		trimmed.includes("missing key") ||
		trimmed.includes("missing api") ||
		trimmed.includes("permission denied") ||
		trimmed.includes("unauthorized") ||
		trimmed.includes("forbidden") ||
		trimmed.includes("not configured") ||
		trimmed.includes("role config")
	);
}

export function isHarnessBlockerDisplayStatus(displayStatus?: string): boolean {
	const trimmed = displayStatus?.trim() ?? "";
	if (!trimmed) return false;
	return (
		trimmed.startsWith("QUARANTINED") ||
		trimmed.startsWith("Needs you") ||
		trimmed.startsWith("Thiếu cấu hình/quyền") ||
		trimmed.startsWith("QA lỗi") ||
		trimmed.startsWith("Cần kiểm lại") ||
		isStructuredBlockerReason(trimmed)
	);
}

export function formatQuarantinedDisplayStatus(reason?: string): string {
	const trimmed = reason?.trim().replace(/\s+/g, " ") ?? "";
	if (!trimmed) return "QUARANTINED";
	return trimmed.startsWith("QUARANTINED") ? trimmed : `QUARANTINED · ${trimmed}`;
}

export function formatNeedsYouDisplayStatus(reason?: string): string {
	const trimmed = reason?.trim().replace(/\s+/g, " ") ?? "";
	if (!trimmed) {
		return "Needs you";
	}
	if (isStructuredBlockerReason(trimmed)) {
		return trimmed;
	}
	if (isMissingConfigOrPermissionReason(trimmed)) {
		return trimmed.startsWith("Thiếu cấu hình/quyền")
			? trimmed
			: `Thiếu cấu hình/quyền · Owner · ${trimmed}`;
	}
	return `Needs you · ${trimmed}`;
}

export function formatHarnessQaFailStatus(summary?: string): string {
	const trimmed = summary?.trim().replace(/\s+/g, " ") ?? "";
	if (!trimmed) {
		return "QA lỗi";
	}
	if (isStructuredBlockerReason(trimmed)) {
		return trimmed;
	}
	return trimmed.startsWith("QA lỗi") ? trimmed : `QA lỗi · ${trimmed}`;
}

export function formatHarnessReviewBlocker(review?: HarnessReviewSnapshot): string {
	const reason = review?.state?.needsYouReason?.trim() ?? "";
	if (isStructuredBlockerReason(reason)) {
		return formatNeedsYouDisplayStatus(reason);
	}
	if (isMissingConfigOrPermissionReason(reason)) {
		return formatNeedsYouDisplayStatus(reason);
	}
	return formatNeedsYouDisplayStatus(isHarnessQABlocked(review) ? `QA chưa kiểm xong · ${reason}` : reason);
}

function hasPendingAccept(session: WorkspaceSession): boolean {
	return session.activity?.state === "waiting_input" || session.activity?.state === "blocked";
}

export function qaFailReason(review: HarnessReviewSnapshot | undefined, stage: string): string {
	const explicit = review?.state?.needsYouReason?.trim();
	if (explicit) return explicit;
	const rounds = review?.rounds ?? [];
	for (let i = rounds.length - 1; i >= 0; i -= 1) {
		const round = rounds[i];
		if (
			round &&
			(round.status === "QA_FAIL" || round.status === "REDTEAM_FAIL" || round.status === "FAIL")
		) {
			if (round.summary?.trim()) return round.summary.trim();
			const firstFinding = round.findings?.[0];
			const findingText =
				firstFinding?.attackVector?.trim() ||
				firstFinding?.message?.trim() ||
				firstFinding?.evidence?.trim() ||
				firstFinding?.acId?.trim();
			if (findingText) return findingText;
		}
	}
	return stage === "QA_FAIL" || stage === "REDTEAM_FAIL" || stage === "CTO_ARBITRATION" ? "" : stage;
}

function applyReviewStageToSession(
	session: WorkspaceSession,
	stage: string,
	review?: HarnessReviewSnapshot,
	waitingOn?: string,
	approvalStatus?: HarnessApprovalStatus,
): WorkspaceSession | undefined {
	switch (stage) {
		case "SPEC_QA":
		case "LINT_TEST":
		case "ANTIMOCK":
		case "QA_REVIEW":
		case "INTEGRATED_UAT":
		case "BLACKBOX_REDTEAM":
		case "RED_TEAM":
		case "CTO_RUNNING":
			return {
				...session,
				kanbanColumn: "validating",
				status: "working",
				displayStatus: "Verifying",
			};
		case "EXECUTOR_FIX":
			return {
				...session,
				kanbanColumn: "building",
				status: "working",
				displayStatus: "Working",
			};
		case "NEEDS_YOU":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatHarnessReviewBlocker(review),
			};
		case "QUARANTINED": {
			const qReason =
				review?.state?.needsYouReason?.trim() ||
				review?.rounds?.at(-1)?.summary?.trim() ||
				"";
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatQuarantinedDisplayStatus(qReason),
			};
		}
		case "STALE":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: "Cần kiểm lại · mã thay đổi",
			};
		case "CTO_ARBITRATION":
		case "REDTEAM_FAIL":
		case "QA_FAIL":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatHarnessQaFailStatus(qaFailReason(review, stage)),
			};
		case "QA_PASS":
			return {
				...session,
				kanbanColumn: "ready",
				status: "idle",
				displayStatus: "Ready",
			};
		default:
			if (waitingOn?.trim()) {
				return {
					...session,
					kanbanColumn: "building",
					status: "idle",
					displayStatus: `Chờ ${waitingOn.trim()}`,
				};
			}
			if (approvalStatus === "APPROVED_WAITING_RUN") {
				return {
					...session,
					kanbanColumn: "building",
					status: "idle",
					displayStatus: "Đã duyệt · Chờ chạy",
				};
			}
			return undefined;
	}
}

export function applyHarnessGrantToSession(
	session: WorkspaceSession,
	grant?: HarnessGrant,
	review?: HarnessReviewSnapshot,
	waitingOn?: string,
	batchItem?: HarnessFullAutoItem,
	dagNode?: Pick<HarnessDagNode, "id" | "status" | "blockReason" | "updatedAt">,
): WorkspaceSession {
	if (session.isTerminated) {
		return session;
	}
	const stage = effectiveReviewStage(review?.state);
	if (hasPendingAccept(session)) {
		return {
			...session,
			kanbanColumn: "needs_review",
			status: "needs_input",
			displayStatus: "Chờ thao tác trong chat",
		};
	}
	const hasActiveReviewRun = Boolean(review?.state?.activeRunId?.trim()) || isHarnessReviewLoopActive(review?.state);
	const isReviewPassed = stage === "QA_PASS" || review?.state?.reviewStatus === "QA_PASS";
	if (dagNode?.status === "QUARANTINED" && !hasActiveReviewRun && !isReviewPassed) {
		return {
			...session,
			kanbanColumn: "needs_review",
			status: "needs_input",
			displayStatus: formatQuarantinedDisplayStatus(dagNode.blockReason),
		};
	}
	if (
		dagNode?.status === "BLOCKED" &&
		dagNode.blockReason?.trim() &&
		!hasActiveReviewRun &&
		!isReviewPassed &&
		grant?.approvalStatus !== "PENDING_APPROVAL" &&
		grant?.approvalStatus !== "REJECTED"
	) {
		return {
			...session,
			kanbanColumn: "needs_review",
			status: "needs_input",
			displayStatus: isHarnessQABlocked(review)
				? formatHarnessReviewBlocker(review)
				: formatNeedsYouDisplayStatus(dagNode.blockReason),
		};
	}
	if (
		(batchItem?.status === "QUARANTINED" ||
			(batchItem?.status === "BLOCKED" && batchItem.blockReason?.trim())) &&
		!hasActiveReviewRun &&
		!isReviewPassed &&
		grant?.approvalStatus !== "PENDING_APPROVAL" &&
		grant?.approvalStatus !== "REJECTED" &&
		(!review?.state?.updatedAt || Date.parse(batchItem.updatedAt) >= Date.parse(review.state.updatedAt))
	) {
		const rawBlockReason = batchItem.blockReason?.trim() ?? "";
		const isBatchQuarantined =
			batchItem.status === "QUARANTINED" || /^\[QUARANTINED\]/i.test(rawBlockReason);
		if (isBatchQuarantined) {
			const cleaned = rawBlockReason.replace(/^\[QUARANTINED\]\s*/i, "");
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: formatQuarantinedDisplayStatus(cleaned),
			};
		}
		return {
			...session,
			kanbanColumn: "needs_review",
			status: "needs_input",
			displayStatus: isHarnessQABlocked(review)
				? formatHarnessReviewBlocker(review)
				: formatNeedsYouDisplayStatus(rawBlockReason),
		};
	}
	if (!grant) {
		const mapped = applyReviewStageToSession(session, stage, review, waitingOn);
		return mapped ?? session;
	}
	switch (grant.approvalStatus) {
		case "PENDING_APPROVAL":
			if (stage === "NEEDS_YOU") {
				return {
					...session,
					kanbanColumn: "needs_review",
					status: "needs_input",
					displayStatus: formatHarnessReviewBlocker(review),
				};
			}
			if (session.activity?.state === "active" || session.status === "working") {
				return {
					...session,
					kanbanColumn: "building",
					status: "working",
					displayStatus: "Working",
				};
			}
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: "Chờ duyệt Harness · Owner",
			};
		case "REJECTED":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "exited",
				displayStatus: "Từ chối Grant",
			};
		case "APPROVED_WAITING_RUN":
		case "RUNNING": {
			const mapped = applyReviewStageToSession(session, stage, review, waitingOn, grant.approvalStatus);
			if (mapped) return mapped;
			return {
				...session,
				kanbanColumn: "building",
				status: "working",
				displayStatus: "Working",
			};
		}
	}
}

export * from "./harness-studio-types";
export * from "./harness-studio-api";
export * from "./harness-studio-evidence-api";
export * from "./harness-studio-dag-api";
