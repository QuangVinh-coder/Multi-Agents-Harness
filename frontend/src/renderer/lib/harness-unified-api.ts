import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { harnessFetch } from "./harness-http";
import { useHarnessEventsSubscription } from "./harness-sse-sync";
import { withWorkplaceRefusal } from "./harness-workplace";
import { harnessFetchOptional, parseJsonRecord } from "./harness-studio-api";
import { HARNESS_DAG_QUERY_ROOT, HARNESS_LEASES_QUERY_ROOT } from "./harness-studio-types";
import {
	HARNESS_BATCH_TRACE_QUERY_ROOT,
	HARNESS_FULL_AUTO_QUERY_ROOT,
	HARNESS_GRANTS_QUERY_KEY,
	HARNESS_REVIEWS_QUERY_KEY,
	HARNESS_UNIFIED_RUNS_QUERY_ROOT,
	harnessReviewQueryKey,
	harnessUnifiedRunQueryKey,
	harnessUnifiedRunsQueryKey,
	type HarnessReviewSnapshot,
} from "./harness-types";
import {
	HARNESS_TASK_UNDOS_QUERY_ROOT,
	HARNESS_WORKPLACE_QUERY_ROOT,
	HARNESS_V2_ROUTES,
	harnessBatchTraceFilteredQueryKey,
	harnessBuiltinPacksQueryKey,
	harnessProjectPacksQueryKey,
	type HarnessBatchTrace,
	type HarnessBatchTraceFilter,
	type HarnessPackSummary,
	type HarnessUnifiedRun,
	type ListHarnessBatchTraceResponse,
	type ListHarnessPacksResponse,
	type ListHarnessUnifiedRunsResponse,
	type ProjectHarnessPacksResponse,
	type ReplayHarnessUnifiedRunPayload,
	type ReportHarnessBlockedPayload,
	type StartHarnessUnifiedRunPayload,
} from "./harness-unified-types";

function asStringArray(raw: unknown): string[] {
	return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
}

function normalizeUnifiedRun(raw: Record<string, unknown>): HarnessUnifiedRun {
	return {
		batchId: typeof raw.batchId === "string" ? raw.batchId : "",
		projectId: typeof raw.projectId === "string" ? raw.projectId : "",
		packId: typeof raw.packId === "string" ? raw.packId : "",
		preset: typeof raw.preset === "string" && raw.preset ? raw.preset : "full-studio",
		runMode: typeof raw.runMode === "string" && raw.runMode ? raw.runMode : "step",
		status: typeof raw.status === "string" && raw.status ? raw.status : "RUNNING",
		currentPhase: typeof raw.currentPhase === "number" ? raw.currentPhase : 1,
		completedPhase: typeof raw.completedPhase === "number" ? raw.completedPhase : 0,
		...(typeof raw.pausedAtPhase === "number" && raw.pausedAtPhase > 0
			? { pausedAtPhase: raw.pausedAtPhase }
			: {}),
		...(Array.isArray(raw.selectedSessionIds)
			? { selectedSessionIds: asStringArray(raw.selectedSessionIds) }
			: {}),
		...(typeof raw.integrationSessionId === "string" && raw.integrationSessionId
			? { integrationSessionId: raw.integrationSessionId }
			: {}),
		...(typeof raw.deadlineAt === "string" && raw.deadlineAt ? { deadlineAt: raw.deadlineAt } : {}),
		maxRepairIterations: typeof raw.maxRepairIterations === "number" ? raw.maxRepairIterations : 3,
		...(typeof raw.maxTokenBudget === "number" ? { maxTokenBudget: raw.maxTokenBudget } : {}),
		...(typeof raw.tokensUsed === "number" ? { tokensUsed: raw.tokensUsed } : {}),
		...(typeof raw.quarantineOnStuck === "boolean"
			? { quarantineOnStuck: raw.quarantineOnStuck }
			: {}),
		...(typeof raw.finalRevision === "string" && raw.finalRevision
			? { finalRevision: raw.finalRevision }
			: {}),
		...(typeof raw.errorMessage === "string" && raw.errorMessage
			? { errorMessage: raw.errorMessage }
			: {}),
		totalNodes: typeof raw.totalNodes === "number" ? raw.totalNodes : 0,
		doneNodes: asStringArray(raw.doneNodes),
		quarantinedNodes: asStringArray(raw.quarantinedNodes),
		blockedNodes: asStringArray(raw.blockedNodes),
		...(Array.isArray(raw.runningNodes) ? { runningNodes: asStringArray(raw.runningNodes) } : {}),
		...(Array.isArray(raw.pendingNodes) ? { pendingNodes: asStringArray(raw.pendingNodes) } : {}),
		...(typeof raw.waitingFor === "string" && raw.waitingFor ? { waitingFor: raw.waitingFor } : {}),
		startedAt: typeof raw.startedAt === "string" ? raw.startedAt : "",
		...(typeof raw.stoppedAt === "string" && raw.stoppedAt ? { stoppedAt: raw.stoppedAt } : {}),
		...(typeof raw.finishedAt === "string" && raw.finishedAt ? { finishedAt: raw.finishedAt } : {}),
		updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
	};
}

function normalizeBatchTrace(raw: Record<string, unknown>): HarnessBatchTrace {
	const payloadObj = parseJsonRecord(raw.payload ?? raw.payloadJson);
	return {
		seq: typeof raw.seq === "number" ? raw.seq : 0,
		id: typeof raw.id === "string" ? raw.id : "",
		projectId: typeof raw.projectId === "string" ? raw.projectId : "",
		batchId: typeof raw.batchId === "string" ? raw.batchId : "",
		...(typeof raw.nodeId === "string" && raw.nodeId ? { nodeId: raw.nodeId } : {}),
		...(typeof raw.sessionId === "string" && raw.sessionId ? { sessionId: raw.sessionId } : {}),
		...(typeof raw.runId === "string" && raw.runId ? { runId: raw.runId } : {}),
		...(typeof raw.roundId === "string" && raw.roundId ? { roundId: raw.roundId } : {}),
		phaseNo: typeof raw.phaseNo === "number" ? raw.phaseNo : 0,
		stepKind: typeof raw.stepKind === "string" ? raw.stepKind : "",
		status: typeof raw.status === "string" ? raw.status : "",
		...(typeof raw.actorRole === "string" && raw.actorRole ? { actorRole: raw.actorRole } : {}),
		...(typeof raw.provider === "string" && raw.provider ? { provider: raw.provider } : {}),
		...(typeof raw.model === "string" && raw.model ? { model: raw.model } : {}),
		...(typeof raw.revision === "string" && raw.revision ? { revision: raw.revision } : {}),
		durationMs: typeof raw.durationMs === "number" ? raw.durationMs : 0,
		...(Object.keys(payloadObj).length > 0 ? { payload: payloadObj } : {}),
		...(typeof raw.payloadJson === "string" && raw.payloadJson
			? { payloadJson: raw.payloadJson }
			: {}),
		createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
	};
}

export async function fetchHarnessBuiltinPacks(): Promise<HarnessPackSummary[]> {
	const data = await harnessFetchOptional<ListHarnessPacksResponse>(HARNESS_V2_ROUTES.builtinPacks);
	return Array.isArray(data?.packs) ? data.packs : [];
}

export function useHarnessBuiltinPacks(enabled = true) {
	useHarnessEventsSubscription(enabled);
	return useQuery({
		queryKey: harnessBuiltinPacksQueryKey(),
		queryFn: fetchHarnessBuiltinPacks,
		enabled,
	});
}

export async function fetchProjectHarnessPacks(
	projectId: string,
): Promise<ProjectHarnessPacksResponse> {
	const data = await harnessFetchOptional<ProjectHarnessPacksResponse>(
		HARNESS_V2_ROUTES.projectPacks(projectId),
	);
	if (!data) {
		return {
			projectId,
			activePackId: "generic",
			detectedPackId: "generic",
			packs: [],
			resolvedCommands: { lintCmd: "", testCmd: "", realAppTestCmd: "" },
		};
	}
	return {
		projectId: data.projectId || projectId,
		activePackId: data.activePackId || data.detectedPackId || "generic",
		detectedPackId: data.detectedPackId || "generic",
		packs: Array.isArray(data.packs) ? data.packs : [],
		resolvedCommands: data.resolvedCommands ?? { lintCmd: "", testCmd: "", realAppTestCmd: "" },
	};
}

export function useProjectHarnessPacks(projectId?: string, enabled = true) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: projectId
			? harnessProjectPacksQueryKey(projectId)
			: ["harness", "packs", "project", "none"],
		queryFn: () =>
			projectId
				? fetchProjectHarnessPacks(projectId)
				: Promise.resolve({
						projectId: "",
						activePackId: "generic",
						detectedPackId: "generic",
						packs: [],
						resolvedCommands: { lintCmd: "", testCmd: "", realAppTestCmd: "" },
					}),
		enabled: active,
	});
}

export async function fetchProjectHarnessUnifiedRuns(
	projectId: string,
	limit?: number,
): Promise<HarnessUnifiedRun[]> {
	const data = await harnessFetchOptional<ListHarnessUnifiedRunsResponse>(
		HARNESS_V2_ROUTES.projectRuns(projectId, limit),
	);
	if (!data || !Array.isArray(data.runs)) return [];
	return data.runs
		.filter((r): r is HarnessUnifiedRun => Boolean(r && typeof r === "object"))
		.map((r) => normalizeUnifiedRun(r as unknown as Record<string, unknown>));
}

export function useProjectHarnessUnifiedRuns(
	projectId?: string,
	enabled = true,
	limit?: number,
) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: projectId ? harnessUnifiedRunsQueryKey(projectId) : ["harness", "unified-runs", "none"],
		queryFn: () =>
			projectId ? fetchProjectHarnessUnifiedRuns(projectId, limit) : Promise.resolve([]),
		enabled: active,
	});
}

export async function fetchHarnessUnifiedRun(
	projectId: string,
	batchId: string,
): Promise<HarnessUnifiedRun | null> {
	const raw = await harnessFetchOptional<Record<string, unknown>>(
		HARNESS_V2_ROUTES.projectRun(projectId, batchId),
	);
	return raw ? normalizeUnifiedRun(raw) : null;
}

export function useHarnessUnifiedRun(projectId?: string, batchId?: string, enabled = true) {
	const active = enabled && Boolean(projectId && batchId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey:
			projectId && batchId
				? harnessUnifiedRunQueryKey(projectId, batchId)
				: ["harness", "unified-runs", "none", "none"],
		queryFn: () =>
			projectId && batchId ? fetchHarnessUnifiedRun(projectId, batchId) : Promise.resolve(null),
		enabled: active,
	});
}

export async function startHarnessUnifiedRun(
	projectId: string,
	payload: StartHarnessUnifiedRunPayload,
): Promise<HarnessUnifiedRun> {
	const raw = await withWorkplaceRefusal(
		harnessFetch<Record<string, unknown>>(HARNESS_V2_ROUTES.projectRuns(projectId), {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	);
	return normalizeUnifiedRun(raw);
}

export async function continueHarnessUnifiedRun(
	projectId: string,
	batchId: string,
): Promise<HarnessUnifiedRun> {
	const raw = await withWorkplaceRefusal(
		harnessFetch<Record<string, unknown>>(HARNESS_V2_ROUTES.continueRun(projectId, batchId), { method: "POST" }),
	);
	return normalizeUnifiedRun(raw);
}

export async function stopHarnessUnifiedRun(
	projectId: string,
	batchId: string,
): Promise<HarnessUnifiedRun> {
	const raw = await harnessFetch<Record<string, unknown>>(
		HARNESS_V2_ROUTES.stopRun(projectId, batchId),
		{ method: "POST" },
	);
	return normalizeUnifiedRun(raw);
}

export async function replayHarnessUnifiedRun(
	projectId: string,
	batchId: string,
	payload: ReplayHarnessUnifiedRunPayload,
): Promise<HarnessUnifiedRun> {
	const raw = await withWorkplaceRefusal(
		harnessFetch<Record<string, unknown>>(HARNESS_V2_ROUTES.replayRun(projectId, batchId), {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	);
	return normalizeUnifiedRun(raw);
}

/**
 * What the Owner's buttons do with a run: start it, continue it after a pause, stop it, or replay it from a chosen task or phase.
 * When the daemon has agreed, the run's new state is shown at once, and everything else that a run changes is read again,
 * also the card of undone tasks.
 */
export function useHarnessUnifiedRunMutations(projectId: string) {
	const queryClient = useQueryClient();

	const syncRun = async (run?: HarnessUnifiedRun) => {
		if (run && projectId) {
			queryClient.setQueryData(harnessUnifiedRunQueryKey(projectId, run.batchId), run);
			queryClient.setQueryData<HarnessUnifiedRun[]>(harnessUnifiedRunsQueryKey(projectId), (prev) => {
				if (!prev) return [run];
				const idx = prev.findIndex((item) => item.batchId === run.batchId);
				if (idx === -1) return [run, ...prev];
				const next = prev.slice();
				next[idx] = run;
				return next;
			});
		}
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: HARNESS_UNIFIED_RUNS_QUERY_ROOT }),
			queryClient.invalidateQueries({ queryKey: HARNESS_BATCH_TRACE_QUERY_ROOT }),
			queryClient.invalidateQueries({ queryKey: HARNESS_TASK_UNDOS_QUERY_ROOT }),
			queryClient.invalidateQueries({ queryKey: HARNESS_WORKPLACE_QUERY_ROOT }),
			queryClient.invalidateQueries({ queryKey: HARNESS_DAG_QUERY_ROOT }),
			queryClient.invalidateQueries({ queryKey: HARNESS_LEASES_QUERY_ROOT }),
			queryClient.invalidateQueries({ queryKey: HARNESS_FULL_AUTO_QUERY_ROOT }),
			queryClient.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY }),
			queryClient.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY }),
		]);
	};

	const start = useMutation({
		mutationFn: (payload: StartHarnessUnifiedRunPayload) =>
			startHarnessUnifiedRun(projectId, payload),
		onSuccess: (run) => syncRun(run),
	});

	const continueRun = useMutation({
		mutationFn: (batchId: string) => continueHarnessUnifiedRun(projectId, batchId),
		onSuccess: (run) => syncRun(run),
	});

	const stop = useMutation({
		mutationFn: (batchId: string) => stopHarnessUnifiedRun(projectId, batchId),
		onSuccess: (run) => syncRun(run),
	});

	const replay = useMutation({
		mutationFn: ({ batchId, payload }: { batchId: string; payload: ReplayHarnessUnifiedRunPayload }) =>
			replayHarnessUnifiedRun(projectId, batchId, payload),
		onSuccess: (run) => syncRun(run),
	});

	return { start, continueRun, stop, replay };
}

export async function fetchHarnessBatchTrace(
	projectId: string,
	batchId: string,
	filter?: HarnessBatchTraceFilter,
): Promise<HarnessBatchTrace[]> {
	const data = await harnessFetchOptional<ListHarnessBatchTraceResponse>(
		HARNESS_V2_ROUTES.batchTrace(projectId, batchId, filter),
	);
	if (!data || !Array.isArray(data.traces)) return [];
	return data.traces
		.filter((item): item is HarnessBatchTrace => Boolean(item && typeof item === "object"))
		.map((item) => normalizeBatchTrace(item as unknown as Record<string, unknown>));
}

export function useHarnessBatchTrace(
	projectId?: string,
	batchId?: string,
	filter?: HarnessBatchTraceFilter,
	enabled = true,
) {
	const active = enabled && Boolean(projectId && batchId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey:
			projectId && batchId
				? harnessBatchTraceFilteredQueryKey(projectId, batchId, filter)
				: ["harness", "batch-trace", "none", "none"],
		queryFn: () =>
			projectId && batchId
				? fetchHarnessBatchTrace(projectId, batchId, filter)
				: Promise.resolve([]),
		enabled: active,
	});
}

export async function reportHarnessBlocked(
	sessionId: string,
	payload: ReportHarnessBlockedPayload,
): Promise<HarnessReviewSnapshot> {
	return harnessFetch<HarnessReviewSnapshot>(HARNESS_V2_ROUTES.reportBlocked(sessionId), {
		method: "POST",
		body: JSON.stringify(payload),
	});
}

export function useReportHarnessBlocked(sessionId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (payload: ReportHarnessBlockedPayload) => reportHarnessBlocked(sessionId, payload),
		onSuccess: async (snapshot) => {
			queryClient.setQueryData(harnessReviewQueryKey(sessionId), snapshot);
			queryClient.setQueryData<Map<string, HarnessReviewSnapshot>>(
				HARNESS_REVIEWS_QUERY_KEY,
				(prev) => {
					if (!prev) return prev;
					const next = new Map(prev);
					next.set(sessionId, snapshot);
					return next;
				},
			);
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: harnessReviewQueryKey(sessionId) }),
				queryClient.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY }),
				queryClient.invalidateQueries({ queryKey: HARNESS_UNIFIED_RUNS_QUERY_ROOT }),
				queryClient.invalidateQueries({ queryKey: HARNESS_BATCH_TRACE_QUERY_ROOT }),
				queryClient.invalidateQueries({ queryKey: HARNESS_DAG_QUERY_ROOT }),
			]);
		},
	});
}
