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
	activeStage: HarnessReviewStage;
	lintAttempts: number;
	qaFailCount: number;
	currentRevision: string;
	lastLintDigest: string;
	lintCmd: string;
	testCmd: string;
	escalationLocked: boolean;
	updatedAt: string;
	executorProvider?: string;
	executorModel?: string;
	reviewerProvider?: string;
	reviewerModel?: string;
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
let harnessSseHasOpened = false;
let harnessSseSawDisconnect = false;
let harnessSseInvalidateTimer: ReturnType<typeof setTimeout> | undefined;
let harnessSseUnsubscribeBaseUrl: (() => void) | undefined;
let harnessSseQueryClient: QueryClient | undefined;
const harnessSsePendingSessions = new Set<string>();
let harnessSseInvalidateAllReviews = false;
let harnessSseInvalidateRoleConfigs = false;

function flushHarnessSseInvalidations() {
	harnessSseInvalidateTimer = undefined;
	const qc = harnessSseQueryClient;
	if (!qc) {
		harnessSsePendingSessions.clear();
		harnessSseInvalidateAllReviews = false;
		harnessSseInvalidateRoleConfigs = false;
		return;
	}
	const sessions = Array.from(harnessSsePendingSessions);
	const allReviews = harnessSseInvalidateAllReviews;
	const roleConfigs = harnessSseInvalidateRoleConfigs;
	harnessSsePendingSessions.clear();
	harnessSseInvalidateAllReviews = false;
	harnessSseInvalidateRoleConfigs = false;

	void qc.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY });
	if (allReviews) {
		void qc.invalidateQueries({ queryKey: HARNESS_REVIEW_QUERY_ROOT });
	} else {
		for (const sessionId of sessions) {
			void qc.invalidateQueries({ queryKey: harnessGrantQueryKey(sessionId) });
			void qc.invalidateQueries({ queryKey: harnessReviewQueryKey(sessionId) });
		}
	}
	if (roleConfigs) {
		void qc.invalidateQueries({ queryKey: HARNESS_ROLE_CONFIGS_QUERY_KEY });
	}
}

function scheduleHarnessSseInvalidation(opts: {
	sessionId?: string;
	allReviews?: boolean;
	roleConfigs?: boolean;
}) {
	if (opts.sessionId) harnessSsePendingSessions.add(opts.sessionId);
	if (opts.allReviews) harnessSseInvalidateAllReviews = true;
	if (opts.roleConfigs) harnessSseInvalidateRoleConfigs = true;
	if (harnessSseInvalidateTimer !== undefined) return;
	harnessSseInvalidateTimer = setTimeout(flushHarnessSseInvalidations, HARNESS_SSE_INVALIDATE_DEBOUNCE_MS);
}

function parseHarnessEventPayload(event: Event): { type?: string; sessionId?: string } | null {
	if (!("data" in event)) return null;
	try {
		const raw = String((event as MessageEvent).data ?? "");
		if (!raw) return null;
		const parsed = JSON.parse(raw) as {
			type?: unknown;
			sessionId?: unknown;
			payload?: { sessionId?: unknown };
		};
		const type = typeof parsed.type === "string" ? parsed.type : undefined;
		const sessionId =
			typeof parsed.sessionId === "string" && parsed.sessionId
				? parsed.sessionId
				: typeof parsed.payload?.sessionId === "string" && parsed.payload.sessionId
					? parsed.payload.sessionId
					: undefined;
		return { type, sessionId };
	} catch {
		return null;
	}
}

function ensureHarnessEventSource() {
	if (harnessSseRefCount <= 0 || typeof EventSource === "undefined") return;
	const streamUrl = `${eventStreamBaseUrl(resolveApiBaseUrl())}/api/v1/events?after=latest`;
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
				scheduleHarnessSseInvalidation({ allReviews: true, roleConfigs: true });
			}
		};

		source.onerror = () => {
			if (harnessSseSource !== source) return;
			harnessSseSawDisconnect = true;
		};

		const handleNamedHarnessEvent = (event: Event) => {
			if (harnessSseSource !== source) return;
			const info = parseHarnessEventPayload(event);
			scheduleHarnessSseInvalidation({
				sessionId: info?.sessionId,
				allReviews: !info?.sessionId,
				roleConfigs: event.type.includes("role") || Boolean(info?.type?.includes("role")),
			});
		};

		source.onmessage = (event) => {
			if (harnessSseSource !== source) return;
			const info = parseHarnessEventPayload(event);
			if (!info?.type?.startsWith("harness.")) return;
			scheduleHarnessSseInvalidation({
				sessionId: info.sessionId,
				allReviews: !info.sessionId,
				roleConfigs: info.type.includes("role"),
			});
		};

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
	harnessSsePendingSessions.clear();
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
		case "APPROVED_WAITING_RUN":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "idle",
				displayStatus: "Đã duyệt · Chờ chạy",
			};
		case "REJECTED":
			return {
				...session,
				kanbanColumn: "needs_review",
				status: "exited",
				displayStatus: "Từ chối Grant",
			};
		case "RUNNING": {
			const stage = review?.state.activeStage;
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
						displayStatus: "QA_PASS",
					};
				default:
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
