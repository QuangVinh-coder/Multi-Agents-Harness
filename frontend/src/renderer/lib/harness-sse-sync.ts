import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { eventStreamBaseUrl, subscribeApiBaseUrl } from "./api-client";
import {
	HARNESS_CDC_EVENT_TYPES, isSharedEventTransportActive,
	subscribeSharedEventTransportState, subscribeSharedHarnessEvents,
} from "./event-transport";
import { computeSseRetryDelayMs } from "./sse-backoff";
import { resolveApiBaseUrl } from "./harness-http";
import {
	HARNESS_BATCH_TRACE_QUERY_ROOT, HARNESS_FULL_AUTO_QUERY_ROOT, HARNESS_GRANTS_QUERY_KEY,
	HARNESS_REVIEW_QUERY_ROOT, HARNESS_REVIEWS_QUERY_KEY, HARNESS_ROLE_CONFIGS_QUERY_KEY,
	HARNESS_UNIFIED_RUNS_QUERY_ROOT, PROJECT_HARNESS_COMMANDS_QUERY_ROOT,
	harnessFullAutoQueryKey, harnessGrantQueryKey, harnessReviewQueryKey,
	harnessUnifiedRunQueryKey, harnessUnifiedRunsQueryKey,
	type HarnessApprovalStatus, type HarnessFullAutoItem, type HarnessFullAutoRun,
	type HarnessFullAutoSnapshot, type HarnessGrant, type HarnessReviewSnapshot, type HarnessReviewState,
} from "./harness-types";
import {
	HARNESS_PACKS_QUERY_ROOT, HARNESS_TASK_UNDOS_QUERY_ROOT, HARNESS_WORKPLACE_QUERY_ROOT,
	type HarnessBatchTrace, type HarnessUnifiedRun,
} from "./harness-unified-types";
import {
	HARNESS_CONTRACTS_QUERY_ROOT, HARNESS_DAG_QUERY_ROOT, HARNESS_EVIDENCE_QUERY_ROOT,
	HARNESS_LEASES_QUERY_ROOT, HARNESS_MEMORIES_QUERY_ROOT,
	HARNESS_STUDIO_GUILDS_QUERY_ROOT, HARNESS_STUDIO_POLICY_QUERY_ROOT,
} from "./harness-studio-types";

const EVENTSOURCE_CLOSED = 2;
const HARNESS_SSE_INVALIDATE_DEBOUNCE_MS = 150;
const HARNESS_SSE_EVENT_TYPES = HARNESS_CDC_EVENT_TYPES;

/** The stored lists that an event of the daemon can make out of date. Each is read again as a whole. */
const SIMPLE_INVALIDATION_QUERY_KEYS = {
	roleConfigs: HARNESS_ROLE_CONFIGS_QUERY_KEY,
	studioGuilds: HARNESS_STUDIO_GUILDS_QUERY_ROOT,
	studioPolicy: HARNESS_STUDIO_POLICY_QUERY_ROOT,
	projectCommands: PROJECT_HARNESS_COMMANDS_QUERY_ROOT,
	dag: HARNESS_DAG_QUERY_ROOT,
	contracts: HARNESS_CONTRACTS_QUERY_ROOT,
	evidence: HARNESS_EVIDENCE_QUERY_ROOT,
	leases: HARNESS_LEASES_QUERY_ROOT,
	memories: HARNESS_MEMORIES_QUERY_ROOT,
	unifiedRuns: HARNESS_UNIFIED_RUNS_QUERY_ROOT,
	batchTrace: HARNESS_BATCH_TRACE_QUERY_ROOT,
	taskUndos: HARNESS_TASK_UNDOS_QUERY_ROOT,
	packs: HARNESS_PACKS_QUERY_ROOT,
	workplace: HARNESS_WORKPLACE_QUERY_ROOT,
} as const;

type SimpleInvalidationKey = keyof typeof SIMPLE_INVALIDATION_QUERY_KEYS;
const ALL_SIMPLE_INVALIDATION_KEYS = Object.keys(SIMPLE_INVALIDATION_QUERY_KEYS) as SimpleInvalidationKey[];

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

const ssePending = {
	grantSessions: new Set<string>(),
	reviewSessions: new Set<string>(),
	fullAutoProjects: new Set<string>(),
	roots: new Set<SimpleInvalidationKey>(),
	allGrants: false,
	allReviews: false,
	allFullAuto: false,
};

function clearHarnessSsePendingFlags() {
	ssePending.grantSessions.clear();
	ssePending.reviewSessions.clear();
	ssePending.fullAutoProjects.clear();
	ssePending.roots.clear();
	ssePending.allGrants = false;
	ssePending.allReviews = false;
	ssePending.allFullAuto = false;
}

function flushHarnessSseInvalidations() {
	harnessSseInvalidateTimer = undefined;
	const qc = harnessSseQueryClient;
	if (!qc) {
		clearHarnessSsePendingFlags();
		return;
	}
	const grantSessions = Array.from(ssePending.grantSessions);
	const reviewSessions = Array.from(ssePending.reviewSessions);
	const fullAutoProjects = Array.from(ssePending.fullAutoProjects);
	const pendingRoots = Array.from(ssePending.roots);
	const { allGrants, allReviews, allFullAuto } = ssePending;
	clearHarnessSsePendingFlags();

	if (allGrants || grantSessions.length > 0) {
		void qc.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY });
		for (const sessionId of grantSessions) void qc.invalidateQueries({ queryKey: harnessGrantQueryKey(sessionId) });
	}
	if (allReviews) {
		void qc.invalidateQueries({ queryKey: HARNESS_REVIEW_QUERY_ROOT });
		void qc.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY });
	} else if (reviewSessions.length > 0) {
		void qc.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY });
		for (const sessionId of reviewSessions) void qc.invalidateQueries({ queryKey: harnessReviewQueryKey(sessionId) });
	}
	if (allFullAuto) {
		void qc.invalidateQueries({ queryKey: HARNESS_FULL_AUTO_QUERY_ROOT });
	} else {
		for (const projectId of fullAutoProjects) void qc.invalidateQueries({ queryKey: harnessFullAutoQueryKey(projectId) });
	}
	for (const rootKey of pendingRoots) {
		void qc.invalidateQueries({ queryKey: SIMPLE_INVALIDATION_QUERY_KEYS[rootKey] });
	}
}

type ScheduleInvalidationOpts = {
	sessionId?: string;
	projectId?: string;
	grant?: boolean;
	review?: boolean;
	fullAuto?: boolean;
	allGrants?: boolean;
	allReviews?: boolean;
	allFullAuto?: boolean;
} & Partial<Record<SimpleInvalidationKey, boolean>>;

function scheduleHarnessSseInvalidation(opts: ScheduleInvalidationOpts) {
	let hasSpecificRoot = false;
	for (const key of ALL_SIMPLE_INVALIDATION_KEYS) {
		if (opts[key]) {
			ssePending.roots.add(key);
			hasSpecificRoot = true;
		}
	}
	if (opts.sessionId) {
		if (opts.grant) ssePending.grantSessions.add(opts.sessionId);
		if (opts.review || (!opts.grant && !opts.fullAuto && !hasSpecificRoot)) {
			ssePending.reviewSessions.add(opts.sessionId);
		}
	}
	if (opts.projectId && opts.fullAuto) ssePending.fullAutoProjects.add(opts.projectId);
	if (opts.allGrants) ssePending.allGrants = true;
	if (opts.allReviews) ssePending.allReviews = true;
	if (opts.allFullAuto) ssePending.allFullAuto = true;
	if (harnessSseInvalidateTimer !== undefined) return;
	harnessSseInvalidateTimer = setTimeout(flushHarnessSseInvalidations, HARNESS_SSE_INVALIDATE_DEBOUNCE_MS);
}

function recordHarnessLastEventId(event: Event) {
	if (!("lastEventId" in event)) return;
	const id = String((event as MessageEvent).lastEventId ?? "").trim();
	if (id) harnessSseLastEventId = id;
}

interface HarnessEventInfo {
	type?: string;
	payloadKind?: string;
	sessionId?: string;
	projectId?: string;
	grantPayload?: Partial<HarnessGrant>;
	reviewPayload?: Partial<HarnessReviewState>;
	fullAutoPayload?: HarnessFullAutoSnapshot;
	unifiedRunPayload?: Partial<HarnessUnifiedRun> & { batchId: string; projectId?: string };
	tracePayload?: HarnessBatchTrace;
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
	return val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : undefined;
}

function firstNonEmptyStr(...vals: unknown[]): string | undefined {
	for (const val of vals) {
		if (typeof val === "string" && val) return val;
	}
	return undefined;
}

function parseHarnessEventPayload(event: Event): HarnessEventInfo | null {
	if (!("data" in event)) return null;
	try {
		const raw = String((event as MessageEvent).data ?? "");
		if (!raw) return null;
		const parsed = asRecord(JSON.parse(raw));
		if (!parsed) return null;
		const p = asRecord(parsed.payload);
		const pState = asRecord(p?.state);
		const pRun = asRecord(p?.run);
		const type = typeof parsed.type === "string" ? parsed.type : undefined;
		const payloadKind = typeof p?.kind === "string" ? p.kind : undefined;
		const sessionId = firstNonEmptyStr(parsed.sessionId, p?.sessionId, pState?.sessionId);
		const projectId = firstNonEmptyStr(parsed.projectId, p?.projectId, pRun?.projectId);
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
		const unifiedRunPayload =
			p && typeof p.batchId === "string" && typeof p.preset === "string" && typeof p.status === "string"
				? (p as unknown as Partial<HarnessUnifiedRun> & { batchId: string; projectId?: string })
				: undefined;
		const tracePayload =
			p && typeof p.seq === "number" && typeof p.batchId === "string" && typeof p.stepKind === "string"
				? (p as unknown as HarnessBatchTrace)
				: undefined;
		return {
			type, payloadKind, sessionId, projectId,
			grantPayload, reviewPayload, fullAutoPayload, unifiedRunPayload, tracePayload,
		};
	} catch {
		return null;
	}
}

function patchMapEntry<T>(qc: QueryClient, key: readonly unknown[], sid: string, update: (existing: T) => T) {
	qc.setQueryData<Map<string, T>>(key, (prev) => {
		const existing = prev?.get(sid);
		if (!prev || !existing) return prev;
		const next = new Map(prev);
		next.set(sid, update(existing));
		return next;
	});
}

function mergeUnifiedRunPatch(
	prev: HarnessUnifiedRun | null | undefined,
	patch: Partial<HarnessUnifiedRun> & { batchId: string; projectId?: string },
): HarnessUnifiedRun {
	const merged = prev ? { ...prev, ...patch } : (patch as HarnessUnifiedRun);
	return {
		...merged,
		doneNodes: Array.isArray(patch.doneNodes) ? patch.doneNodes : (prev?.doneNodes ?? []),
		quarantinedNodes: Array.isArray(patch.quarantinedNodes)
			? patch.quarantinedNodes
			: (prev?.quarantinedNodes ?? []),
		blockedNodes: Array.isArray(patch.blockedNodes)
			? patch.blockedNodes
			: (prev?.blockedNodes ?? []),
		totalNodes: typeof patch.totalNodes === "number" ? patch.totalNodes : (prev?.totalNodes ?? 0),
	};
}

function applyUnifiedRunAndTracePatch(qc: QueryClient, info: HarnessEventInfo) {
	if (info.unifiedRunPayload) {
		const patch = info.unifiedRunPayload;
		const runPid = patch.projectId || info.projectId;
		if (runPid) {
			qc.setQueryData<HarnessUnifiedRun | null>(harnessUnifiedRunQueryKey(runPid, patch.batchId), (prev) =>
				mergeUnifiedRunPatch(prev, patch),
			);
			qc.setQueryData<HarnessUnifiedRun[]>(harnessUnifiedRunsQueryKey(runPid), (prev) => {
				if (!prev) return prev;
				const idx = prev.findIndex((item) => item.batchId === patch.batchId);
				if (idx === -1) return [mergeUnifiedRunPatch(null, patch), ...prev];
				const next = prev.slice();
				next[idx] = mergeUnifiedRunPatch(next[idx], patch);
				return next;
			});
		}
	}
	if (!info.tracePayload) return;
	const tr = info.tracePayload;
	const tracePid = tr.projectId || info.projectId || "";
	for (const query of qc.getQueryCache().findAll({ queryKey: HARNESS_BATCH_TRACE_QUERY_ROOT })) {
		const [, , qPid, qBatch, qNode, qPhase, qStep] = query.queryKey as [
			string, string, string?, string?, string?, number?, string?,
		];
		if ((qPid && tracePid && qPid !== tracePid) || (qBatch && qBatch !== tr.batchId)) continue;
		if (qNode && tr.nodeId !== qNode) continue;
		if (typeof qPhase === "number" && qPhase > 0 && tr.phaseNo !== qPhase) continue;
		if (qStep && tr.stepKind.toUpperCase() !== qStep) continue;
		qc.setQueryData<HarnessBatchTrace[]>(query.queryKey, (prev) =>
			!prev || prev.some((item) => item.seq === tr.seq || (item.id && item.id === tr.id))
				? prev
				: [...prev, tr].sort((a, b) => a.seq - b.seq),
		);
	}
}

function applyOptimisticHarnessSseUpdate(info: HarnessEventInfo | null) {
	const qc = harnessSseQueryClient;
	if (!info || !qc) return;
	if (info.projectId && info.fullAutoPayload) {
		qc.setQueryData<HarnessFullAutoSnapshot>(harnessFullAutoQueryKey(info.projectId), info.fullAutoPayload);
	}
	applyUnifiedRunAndTracePatch(qc, info);
	if (!info.sessionId) return;
	const sid = info.sessionId;
	if (info.grantPayload) {
		const grantPatch = info.grantPayload;
		qc.setQueryData<HarnessGrant | null>(harnessGrantQueryKey(sid), (prev) => (prev ? { ...prev, ...grantPatch } : prev));
		patchMapEntry<HarnessGrant>(qc, HARNESS_GRANTS_QUERY_KEY, sid, (prev) => ({ ...prev, ...grantPatch }));
	}
	if (info.reviewPayload) {
		const patch = info.reviewPayload;
		qc.setQueryData<HarnessReviewSnapshot | null>(harnessReviewQueryKey(sid), (prev) =>
			prev ? { ...prev, state: { ...prev.state, ...patch } } : prev,
		);
		patchMapEntry<HarnessReviewSnapshot>(qc, HARNESS_REVIEWS_QUERY_KEY, sid, (prev) => ({
			...prev,
			state: { ...prev.state, ...patch },
		}));
	}
}

function isHarnessCdcEventType(type?: string): boolean {
	return Boolean(type && (type.startsWith("harness_") || type.startsWith("harness.")));
}

function resetHarnessSseRetry() {
	clearTimeout(harnessSseRetryTimer);
	harnessSseRetryTimer = undefined;
	harnessSseFailures = 0;
}

function closeStandaloneEventSource() {
	harnessSseSource?.close();
	harnessSseSource = undefined;
	harnessSseHasOpened = false;
	harnessSseSawDisconnect = false;
}

function retryHarnessEventSource() {
	if (harnessSseRetryTimer !== undefined) return;
	harnessSseRetryTimer = setTimeout(() => {
		harnessSseRetryTimer = undefined;
		ensureHarnessEventSource();
	}, computeSseRetryDelayMs(++harnessSseFailures));
}

/**
 * Keeps the screen on the daemon's state: from the kind of an event it works out which lists are out of date and has them
 * read again. An undo, a Restore, a new start, and a review each change what the card of undone tasks says, so trace, DAG,
 * run, and review events all refresh it.
 *
 * WARNING: a list that no event refreshes keeps showing an old state. The Owner could then see "Khôi phục" for a task that is
 * restored already.
 */
function handleHarnessEvent(event: Event, isNamedEvent: boolean) {
	recordHarnessLastEventId(event);
	const info = parseHarnessEventPayload(event);
	if (!isNamedEvent && !isHarnessCdcEventType(info?.type)) return;
	const effectiveType = isNamedEvent ? (info?.type ?? event.type) : (info?.type ?? "");
	const payloadKind = (info?.payloadKind ?? "").toLowerCase();
	if (payloadKind.includes("studio_guild")) return scheduleHarnessSseInvalidation({ studioGuilds: true });
	if (payloadKind.includes("studio_policy")) {
		return scheduleHarnessSseInvalidation({ studioPolicy: true, projectCommands: true, packs: true });
	}
	if (payloadKind.includes("role_config")) return scheduleHarnessSseInvalidation({ roleConfigs: true });

	const isGrant = effectiveType.includes("grant");
	const isFullAuto = effectiveType.includes("full_auto");
	const isUnifiedRun = effectiveType.includes("unified_run") || payloadKind.includes("unified_run");
	const isTrace = effectiveType.includes("trace") || payloadKind.includes("trace");
	const isDag = effectiveType.includes("dag");
	const isEvidence = effectiveType.includes("evidence");
	const isLease = effectiveType.includes("lease");
	const isPolicy = effectiveType.includes("policy");
	const isReview = !isFullAuto && !isUnifiedRun && !isTrace &&
		["review", "qa", "redteam", "lint", "run", "cto"].some((token) => effectiveType.includes(token));
	applyOptimisticHarnessSseUpdate(info);
	scheduleHarnessSseInvalidation({
		sessionId: info?.sessionId, projectId: info?.projectId,
		grant: isGrant, review: isReview || isEvidence,
		fullAuto: isFullAuto || isDag || isUnifiedRun,
		allGrants: !info?.sessionId && isGrant,
		allReviews: !info?.sessionId && (isReview || isEvidence),
		allFullAuto: !info?.projectId && (isFullAuto || isDag || isUnifiedRun),
		roleConfigs: effectiveType.includes("role"),
		studioGuilds: effectiveType.includes("guild") || effectiveType.includes("role"),
		studioPolicy: isPolicy, projectCommands: isPolicy, packs: isPolicy,
		dag: isDag || isLease || isUnifiedRun, contracts: effectiveType.includes("contract"),
		evidence: isEvidence, leases: isLease || isDag || isUnifiedRun,
		memories: effectiveType.includes("memory"), unifiedRuns: isUnifiedRun || isDag, batchTrace: isTrace,
		taskUndos: isTrace || isDag || isUnifiedRun || isReview,
		// Not for every line of the trace: each reading makes Git look through the whole project folder.
		workplace: isUnifiedRun || isLease || isPolicy,
	});
}

function handleHarnessReconnect() {
	const opts: ScheduleInvalidationOpts = { allGrants: true, allReviews: true, allFullAuto: true };
	for (const key of ALL_SIMPLE_INVALIDATION_KEYS) opts[key] = true;
	scheduleHarnessSseInvalidation(opts);
}

function ensureHarnessEventSource() {
	if (harnessSseRefCount <= 0 || typeof EventSource === "undefined" || isSharedEventTransportActive()) return;
	const apiBase = resolveApiBaseUrl();
	if (harnessSseLastEventBaseUrl !== apiBase) {
		harnessSseLastEventBaseUrl = apiBase;
		harnessSseLastEventId = "";
	}
	const streamBase = typeof eventStreamBaseUrl === "function" ? eventStreamBaseUrl(apiBase) : apiBase;
	if (harnessSseStreamBaseUrl !== streamBase) {
		closeStandaloneEventSource();
		harnessSseStreamBaseUrl = streamBase;
		resetHarnessSseRetry();
	}
	if (harnessSseRetryTimer !== undefined || (harnessSseSource && harnessSseSource.readyState !== EVENTSOURCE_CLOSED)) {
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
			if (isReconnect) handleHarnessReconnect();
		};
		source.onerror = () => {
			if (harnessSseSource !== source) return;
			harnessSseSawDisconnect = true;
			if (source.readyState === EVENTSOURCE_CLOSED) retryHarnessEventSource();
		};
		const handleNamedHarnessEvent = (event: Event) => {
			if (harnessSseSource === source) handleHarnessEvent(event, true);
		};
		source.onmessage = (event) => {
			if (harnessSseSource === source) handleHarnessEvent(event, false);
		};
		source.addEventListener("cursor", (event) => {
			if (harnessSseSource === source) recordHarnessLastEventId(event);
		});
		for (const eventType of HARNESS_SSE_EVENT_TYPES) source.addEventListener(eventType, handleNamedHarnessEvent);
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
	closeStandaloneEventSource();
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
				closeStandaloneEventSource();
				if (!harnessSharedEventsUnsubscribe) {
					harnessSharedEventsUnsubscribe = subscribeSharedHarnessEvents({
						onEvent: (event) => handleHarnessEvent(event, Boolean(event.type && event.type !== "message")),
						onReconnect: handleHarnessReconnect,
					});
				}
				return;
			}
			harnessSharedEventsUnsubscribe?.();
			harnessSharedEventsUnsubscribe = undefined;
			if (!harnessSseUnsubscribeBaseUrl) {
				harnessSseUnsubscribeBaseUrl = subscribeApiBaseUrl(() => ensureHarnessEventSource());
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
