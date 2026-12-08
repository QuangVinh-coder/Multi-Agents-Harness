import { useEffect } from "react";
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { eventStreamBaseUrl, getApiBaseUrl, subscribeApiBaseUrl } from "./api-client";
import type { WorkspaceSession } from "../types/workspace";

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
	decidedAt?: string;
	updatedAt: string;
}

export interface UpsertHarnessGrantPayload {
	scope: string;
	role: string;
	model: string;
	ownerOlId: string;
	phase: string;
}

export type HarnessReviewStage =
	| "IDLE"
	| "LINT_TEST"
	| "QA_REVIEW"
	| "EXECUTOR_FIX"
	| "QA_PASS"
	| "QA_FAIL"
	| "CTO_ARBITRATION"
	| "STALE"
	| "NEEDS_YOU"
	| "INTERRUPTED"
	| (string & {});

export type HarnessRoleScopeType = "APP" | "PROJECT" | "SESSION" | (string & {});
export type HarnessRoleName =
	| "ORCHESTRATOR"
	| "RESEARCHER"
	| "PLANNER"
	| "EXECUTOR"
	| "TESTER"
	| "CTO"
	| "MAINTAINER"
	| (string & {});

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

export interface HarnessReviewFinding {
	acId: string;
	evidence: string;
	scope: string;
	severity?: string;
	message?: string;
	status?: string;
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
	currentRevision: string;
	lastLintDigest: string;
	lintCmd: string;
	testCmd: string;
	escalationLocked: boolean;
	staleReason?: string;
	staleAt?: string;
	needsYouReason?: string;
	violatingFiles?: string[];
	updatedAt: string;
	executorProvider?: string;
	executorModel?: string;
	reviewerProvider?: string;
	reviewerModel?: string;
}

export function effectiveReviewStage(state?: HarnessReviewState): HarnessReviewStage {
	if (!state) return "IDLE";
	const status = (state.reviewStatus ?? "").trim();
	const stage = (state.activeStage ?? "").trim();
	if (status === "STALE" || stage === "STALE") return "STALE";
	if (status === "NEEDS_YOU" || stage === "NEEDS_YOU") return "NEEDS_YOU";
	return (stage || status || "IDLE") as HarnessReviewStage;
}

export function isHarnessReviewLoopActive(state?: HarnessReviewState): boolean {
	if (!state) return false;
	if (Boolean(state.activeRunId?.trim())) return true;
	const stage = effectiveReviewStage(state);
	return stage === "LINT_TEST" || stage === "QA_REVIEW" || stage === "EXECUTOR_FIX";
}

export interface HarnessReviewRound {
	id: string;
	sessionId: string;
	runId: string;
	stage: HarnessReviewStage;
	roundNo: number;
	revision: string;
	status: string;
	executorProvider: string;
	executorModel: string;
	reviewerProvider: string;
	reviewerModel: string;
	summary: string;
	findings: HarnessReviewFinding[];
	lintOutput?: string;
	startedAt: string;
	finishedAt?: string;
}

export interface HarnessReviewSnapshot {
	state: HarnessReviewState;
	rounds: HarnessReviewRound[];
}

export interface RunHarnessReviewPayload {
	lintCmd?: string;
	testCmd?: string;
	executorProvider?: string;
	executorModel?: string;
	reviewerProvider?: string;
	reviewerModel?: string;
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

export const HARNESS_GRANTS_QUERY_KEY = ["harness", "grants"] as const;
export const harnessGrantQueryKey = (sessionId: string) => ["harness", "grant", sessionId] as const;
export const HARNESS_ROLE_CONFIGS_QUERY_KEY = ["harness", "role-configs"] as const;
export const harnessRoleConfigsQueryKey = (scopeType?: string, scopeId?: string) =>
	["harness", "role-configs", scopeType ?? "all", scopeId ?? "all"] as const;
export const HARNESS_REVIEW_QUERY_ROOT = ["harness", "review"] as const;
export const harnessReviewQueryKey = (sessionId: string) => ["harness", "review", sessionId] as const;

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

function resolveApiBaseUrl(): string {
	const base = getApiBaseUrl().trim();
	if (base) return base.replace(/\/+$/, "");
	if (typeof window !== "undefined") return window.location.origin;
	return "http://127.0.0.1:3001";
}

async function parseErrorMessage(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as { message?: unknown; error?: unknown };
		if (typeof body.message === "string" && body.message) return body.message;
		if (typeof body.error === "string" && body.error) return body.error;
	} catch {
		// Fall through to status text.
	}
	return `HTTP ${response.status} ${response.statusText}`.trim();
}

async function harnessFetch<T>(path: string, init?: RequestInit): Promise<T> {
	const url = `${resolveApiBaseUrl()}${path}`;
	const response = await fetch(url, {
		...init,
		headers: {
			"Content-Type": "application/json",
			...(init?.headers ?? {}),
		},
	});
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	return (await response.json()) as T;
}

const EVENTSOURCE_CLOSED = 2;
const HARNESS_SSE_INVALIDATE_DEBOUNCE_MS = 150;
const HARNESS_SSE_EVENT_TYPES = [
	"harness_grant_updated",
	"harness_review_updated",
	"harness.grant_updated",
	"harness.grant_approved",
	"harness.grant_rejected",
	"harness.review_updated",
	"harness.review_started",
	"harness.review_completed",
	"harness.review_stage_changed",
	"harness.qa_submitted",
	"harness.role_config_updated",
	"harness.run_started",
	"harness.run_completed",
	"harness.lint_completed",
	"harness.cto_arbitration",
] as const;

let harnessSseRefCount = 0;
let harnessSseSource: EventSource | undefined;
let harnessSseStreamUrl = "";
let harnessSseLastEventBaseUrl = "";
let harnessSseLastEventId = "";
let harnessSseHasOpened = false;
let harnessSseSawDisconnect = false;
let harnessSseInvalidateTimer: ReturnType<typeof setTimeout> | undefined;
let harnessSseUnsubscribeBaseUrl: (() => void) | undefined;
let harnessSseQueryClient: QueryClient | undefined;
const harnessSsePendingGrantSessions = new Set<string>();
const harnessSsePendingReviewSessions = new Set<string>();
let harnessSseInvalidateAllGrants = false;
let harnessSseInvalidateAllReviews = false;
let harnessSseInvalidateRoleConfigs = false;

function flushHarnessSseInvalidations() {
	harnessSseInvalidateTimer = undefined;
	const qc = harnessSseQueryClient;
	if (!qc) {
		harnessSsePendingGrantSessions.clear();
		harnessSsePendingReviewSessions.clear();
		harnessSseInvalidateAllGrants = false;
		harnessSseInvalidateAllReviews = false;
		harnessSseInvalidateRoleConfigs = false;
		return;
	}
	const grantSessions = Array.from(harnessSsePendingGrantSessions);
	const reviewSessions = Array.from(harnessSsePendingReviewSessions);
	const allGrants = harnessSseInvalidateAllGrants;
	const allReviews = harnessSseInvalidateAllReviews;
	const roleConfigs = harnessSseInvalidateRoleConfigs;
	harnessSsePendingGrantSessions.clear();
	harnessSsePendingReviewSessions.clear();
	harnessSseInvalidateAllGrants = false;
	harnessSseInvalidateAllReviews = false;
	harnessSseInvalidateRoleConfigs = false;

	if (allGrants || grantSessions.length > 0) {
		void qc.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY });
		for (const sessionId of grantSessions) {
			void qc.invalidateQueries({ queryKey: harnessGrantQueryKey(sessionId) });
		}
	}
	if (allReviews) {
		void qc.invalidateQueries({ queryKey: HARNESS_REVIEW_QUERY_ROOT });
	} else {
		for (const sessionId of reviewSessions) {
			void qc.invalidateQueries({ queryKey: harnessReviewQueryKey(sessionId) });
		}
	}
	if (roleConfigs) {
		void qc.invalidateQueries({ queryKey: HARNESS_ROLE_CONFIGS_QUERY_KEY });
	}
}

function scheduleHarnessSseInvalidation(opts: {
	sessionId?: string;
	grant?: boolean;
	review?: boolean;
	allGrants?: boolean;
	allReviews?: boolean;
	roleConfigs?: boolean;
}) {
	if (opts.sessionId) {
		if (opts.grant) harnessSsePendingGrantSessions.add(opts.sessionId);
		if (opts.review || !opts.grant) harnessSsePendingReviewSessions.add(opts.sessionId);
	}
	if (opts.allGrants) harnessSseInvalidateAllGrants = true;
	if (opts.allReviews) harnessSseInvalidateAllReviews = true;
	if (opts.roleConfigs) harnessSseInvalidateRoleConfigs = true;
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
	sessionId?: string;
	grantPayload?: Partial<HarnessGrant>;
	reviewPayload?: Partial<HarnessReviewState>;
}

function parseHarnessEventPayload(event: Event): HarnessEventInfo | null {
	if (!("data" in event)) return null;
	try {
		const raw = String((event as MessageEvent).data ?? "");
		if (!raw) return null;
		const parsed = JSON.parse(raw) as {
			type?: unknown;
			sessionId?: unknown;
			payload?: {
				sessionId?: unknown;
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
			};
		};
		const type = typeof parsed.type === "string" ? parsed.type : undefined;
		const sessionId =
			typeof parsed.sessionId === "string" && parsed.sessionId
				? parsed.sessionId
				: typeof parsed.payload?.sessionId === "string" && parsed.payload.sessionId
					? parsed.payload.sessionId
					: typeof parsed.payload?.state?.sessionId === "string" && parsed.payload.state.sessionId
						? parsed.payload.state.sessionId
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
		return { type, sessionId, grantPayload, reviewPayload };
	} catch {
		return null;
	}
}

function applyOptimisticHarnessSseUpdate(info: HarnessEventInfo | null) {
	if (!info?.sessionId || !harnessSseQueryClient) return;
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
	}
}

function isHarnessCdcEventType(type?: string): boolean {
	if (!type) return false;
	return (
		type === "harness_grant_updated" ||
		type === "harness_review_updated" ||
		type.startsWith("harness.")
	);
}

function ensureHarnessEventSource() {
	if (harnessSseRefCount <= 0 || typeof EventSource === "undefined") return;
	const apiBase = resolveApiBaseUrl();
	if (harnessSseLastEventBaseUrl !== apiBase) {
		harnessSseLastEventBaseUrl = apiBase;
		harnessSseLastEventId = "";
	}
	const afterParam = harnessSseLastEventId ? encodeURIComponent(harnessSseLastEventId) : "latest";
	const streamUrl = `${eventStreamBaseUrl(apiBase)}/api/v1/events?after=${afterParam}`;
	if (
		harnessSseSource &&
		harnessSseStreamUrl === streamUrl &&
		harnessSseSource.readyState !== EVENTSOURCE_CLOSED
	) {
		return;
	}
	harnessSseSource?.close();
	harnessSseSource = undefined;
	harnessSseStreamUrl = streamUrl;
	harnessSseHasOpened = false;
	harnessSseSawDisconnect = false;

	try {
		const source = new EventSource(streamUrl);
		harnessSseSource = source;

		source.onopen = () => {
			if (harnessSseSource !== source) return;
			const isReconnect = harnessSseHasOpened || harnessSseSawDisconnect;
			harnessSseHasOpened = true;
			harnessSseSawDisconnect = false;
			if (isReconnect) {
				scheduleHarnessSseInvalidation({ allGrants: true, allReviews: true, roleConfigs: true });
			}
		};

		source.onerror = () => {
			if (harnessSseSource !== source) return;
			harnessSseSawDisconnect = true;
			if (source.readyState === EVENTSOURCE_CLOSED) {
				ensureHarnessEventSource();
			}
		};

		const handleCursorEvent = (event: Event) => {
			if (harnessSseSource !== source) return;
			recordHarnessLastEventId(event);
		};

		const handleNamedHarnessEvent = (event: Event) => {
			if (harnessSseSource !== source) return;
			recordHarnessLastEventId(event);
			const info = parseHarnessEventPayload(event);
			const effectiveType = info?.type ?? event.type;
			const isGrant = effectiveType.includes("grant");
			const isReview = effectiveType.includes("review") || effectiveType.includes("qa") || effectiveType.includes("lint") || effectiveType.includes("run") || effectiveType.includes("cto");
			applyOptimisticHarnessSseUpdate(info);
			scheduleHarnessSseInvalidation({
				sessionId: info?.sessionId,
				grant: isGrant,
				review: isReview,
				allGrants: !info?.sessionId && isGrant,
				allReviews: !info?.sessionId && isReview,
				roleConfigs: effectiveType.includes("role"),
			});
		};

		source.onmessage = (event) => {
			if (harnessSseSource !== source) return;
			recordHarnessLastEventId(event);
			const info = parseHarnessEventPayload(event);
			if (!isHarnessCdcEventType(info?.type)) return;
			const effectiveType = info?.type ?? "";
			const isGrant = effectiveType.includes("grant");
			const isReview = effectiveType.includes("review") || effectiveType.includes("qa") || effectiveType.includes("lint") || effectiveType.includes("run") || effectiveType.includes("cto");
			applyOptimisticHarnessSseUpdate(info);
			scheduleHarnessSseInvalidation({
				sessionId: info?.sessionId,
				grant: isGrant,
				review: isReview,
				allGrants: !info?.sessionId && isGrant,
				allReviews: !info?.sessionId && isReview,
				roleConfigs: effectiveType.includes("role"),
			});
		};

		source.addEventListener("cursor", handleCursorEvent);
		for (const eventType of HARNESS_SSE_EVENT_TYPES) {
			source.addEventListener(eventType, handleNamedHarnessEvent);
		}
	} catch {
		harnessSseSource = undefined;
	}
}

function releaseHarnessEventSource() {
	if (harnessSseRefCount > 0) return;
	if (harnessSseInvalidateTimer !== undefined) {
		clearTimeout(harnessSseInvalidateTimer);
		harnessSseInvalidateTimer = undefined;
	}
	harnessSsePendingGrantSessions.clear();
	harnessSsePendingReviewSessions.clear();
	harnessSseInvalidateAllGrants = false;
	harnessSseInvalidateAllReviews = false;
	harnessSseInvalidateRoleConfigs = false;
	harnessSseUnsubscribeBaseUrl?.();
	harnessSseUnsubscribeBaseUrl = undefined;
	harnessSseSource?.close();
	harnessSseSource = undefined;
	harnessSseStreamUrl = "";
}

export function useHarnessEventsSubscription(enabled = true) {
	const queryClient = useQueryClient();

	useEffect(() => {
		if (!enabled) return;
		harnessSseQueryClient = queryClient;
		harnessSseRefCount += 1;
		if (!harnessSseUnsubscribeBaseUrl) {
			harnessSseUnsubscribeBaseUrl = subscribeApiBaseUrl(() => {
				ensureHarnessEventSource();
			});
		}
		ensureHarnessEventSource();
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
	return (await response.json()) as HarnessGrant;
}

export function useHarnessGrants(enabled = true) {
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: HARNESS_GRANTS_QUERY_KEY,
		queryFn: fetchHarnessGrants,
		enabled,
	});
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
	if (Array.isArray(data)) return data;
	return data.configs ?? data.roleConfigs ?? [];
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

export async function fetchHarnessReview(sessionId: string): Promise<HarnessReviewSnapshot | null> {
	const url = `${resolveApiBaseUrl()}/api/v1/sessions/${encodeURIComponent(sessionId)}/harness-review`;
	const response = await fetch(url);
	if (response.status === 404) return null;
	if (!response.ok) {
		throw new Error(await parseErrorMessage(response));
	}
	return (await response.json()) as HarnessReviewSnapshot;
}

export function useHarnessReview(sessionId?: string) {
	useHarnessEventsSubscription(Boolean(sessionId));
	return useQuery({
		queryKey: sessionId ? harnessReviewQueryKey(sessionId) : ["harness", "review", "none"],
		queryFn: () => (sessionId ? fetchHarnessReview(sessionId) : Promise.resolve(null)),
		enabled: Boolean(sessionId),
	});
}

export function useHarnessReviews(sessionIds: string[], enabled = true): Map<string, HarnessReviewSnapshot> {
	useHarnessEventsSubscription(enabled && sessionIds.length > 0);
	const queries = useQueries({
		queries: sessionIds.map((sessionId) => ({
			queryKey: harnessReviewQueryKey(sessionId),
			queryFn: () => fetchHarnessReview(sessionId),
			enabled,
			staleTime: 0,
			refetchOnMount: "always" as const,
		})),
	});
	const map = new Map<string, HarnessReviewSnapshot>();
	sessionIds.forEach((sessionId, index) => {
		const data = queries[index]?.data;
		if (data) map.set(sessionId, data);
	});
	return map;
}

export function useHarnessReviewMutations(sessionId: string) {
	const queryClient = useQueryClient();

	const invalidate = async (snapshot?: HarnessReviewSnapshot) => {
		if (snapshot) {
			queryClient.setQueryData(harnessReviewQueryKey(sessionId), snapshot);
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: harnessReviewQueryKey(sessionId) }),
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

export function harnessStatusLabel(status: HarnessApprovalStatus): string {
	switch (status) {
		case "PENDING_APPROVAL":
			return "Chờ duyệt Harness";
		case "APPROVED_WAITING_RUN":
			return "Đã duyệt · Chờ chạy";
		case "RUNNING":
			return "Working";
		case "REJECTED":
			return "Từ chối Grant";
	}
}

export function applyHarnessGrantToSession(
	session: WorkspaceSession,
	grant?: HarnessGrant,
	review?: HarnessReviewSnapshot,
): WorkspaceSession {
	if (!grant || session.isTerminated) {
		return session;
	}
	switch (grant.approvalStatus) {
		case "PENDING_APPROVAL":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "needs_input",
				displayStatus: "Chờ duyệt Harness",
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
			const stage = effectiveReviewStage(review?.state);
			switch (stage) {
				case "LINT_TEST":
				case "QA_REVIEW":
					return {
						...session,
						kanbanColumn: "validating",
						status: "working",
						displayStatus: stage,
					};
				case "EXECUTOR_FIX":
					return {
						...session,
						kanbanColumn: "building",
						status: "working",
						displayStatus: "EXECUTOR_FIX",
					};
				case "NEEDS_YOU":
					return {
						...session,
						kanbanColumn: "needs_review",
						status: "needs_input",
						displayStatus: "Needs you",
					};
				case "STALE":
					return {
						...session,
						kanbanColumn: "needs_review",
						status: "needs_input",
						displayStatus: "Cần kiểm lại",
					};
				case "CTO_ARBITRATION":
				case "QA_FAIL":
					return {
						...session,
						kanbanColumn: "needs_review",
						status: "needs_input",
						displayStatus: stage,
					};
				case "QA_PASS":
					return {
						...session,
						kanbanColumn: "ready",
						status: "idle",
						displayStatus: "Ready",
					};
				default:
					if (grant.approvalStatus === "APPROVED_WAITING_RUN") {
						return {
							...session,
							kanbanColumn: "needs_review",
							status: "idle",
							displayStatus: "Đã duyệt · Chờ chạy",
						};
					}
					return {
						...session,
						kanbanColumn: "building",
						status: "working",
						displayStatus: "Working",
					};
			}
		}
	}
}
