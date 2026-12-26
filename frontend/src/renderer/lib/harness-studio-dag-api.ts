import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	HARNESS_FULL_AUTO_QUERY_ROOT,
	HARNESS_GRANTS_QUERY_KEY,
	HARNESS_REVIEWS_QUERY_KEY,
	harnessFetch,
	useHarnessEventsSubscription,
} from "./harness-grant-api";
import { harnessFetchOptional, parseJsonArray } from "./harness-studio-api";
import {
	HARNESS_DAG_QUERY_ROOT,
	HARNESS_LEASES_QUERY_ROOT,
	HARNESS_STUDIO_ROUTES,
	STUDIO_DAG_PHASES,
	harnessResourceLeasesQueryKey,
	harnessStudioDagQueryKey,
	harnessStudioDagSnapshotQueryKey,
	type HardwareMutexPillSummary,
	type HarnessDagNode,
	type HarnessDagNodeStatus,
	type HarnessResourceLease,
	type HarnessStudioDagBatchRunState,
	type HarnessStudioDagBatchRunStatus,
	type HarnessStudioDagSnapshot,
	type RunHarnessStudioDagPayload,
	type StudioDagPhaseKind,
	type StudioDagPhaseState,
	type StudioDagPhaseSummary,
	type StudioDagQueueEntry,
} from "./harness-studio-types";

function normalizeDagNode(raw: Record<string, unknown>): HarnessDagNode | null {
	const id = typeof raw.id === "string" ? raw.id : "";
	if (!id) return null;
	return {
		id,
		batchId: typeof raw.batchId === "string" ? raw.batchId : "",
		projectId: typeof raw.projectId === "string" ? raw.projectId : "",
		sessionId: typeof raw.sessionId === "string" ? raw.sessionId : "",
		phaseNo: typeof raw.phaseNo === "number" ? raw.phaseNo : 3,
		phaseKind: (typeof raw.phaseKind === "string"
			? raw.phaseKind
			: "SPECIALIST_EXEC") as StudioDagPhaseKind,
		guildId: typeof raw.guildId === "string" ? raw.guildId : "",
		title: typeof raw.title === "string" ? raw.title : id,
		...(typeof raw.taskPrompt === "string" ? { taskPrompt: raw.taskPrompt } : {}),
		dependsOnNodeIds: parseJsonArray<string>(raw.dependsOnNodeIds ?? raw.dependsOnNodeIdsJson),
		allowedFilesScope: typeof raw.allowedFilesScope === "string" ? raw.allowedFilesScope : "",
		requiredMutexKeys: parseJsonArray<string>(raw.requiredMutexKeys ?? raw.requiredMutexKeysJson),
		status: (typeof raw.status === "string" ? raw.status : "PENDING") as HarnessDagNodeStatus,
		...(typeof raw.checkpointRevision === "string"
			? { checkpointRevision: raw.checkpointRevision }
			: {}),
		...(typeof raw.handoffRevision === "string" ? { handoffRevision: raw.handoffRevision } : {}),
		...(typeof raw.blockReason === "string" ? { blockReason: raw.blockReason } : {}),
		seqOrder: typeof raw.seqOrder === "number" ? raw.seqOrder : 0,
		...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
	};
}

function normalizeResourceLease(raw: Record<string, unknown>): HarnessResourceLease | null {
	const resourceKey = typeof raw.resourceKey === "string" ? raw.resourceKey : "";
	if (!resourceKey) return null;
	return {
		resourceKey,
		projectId: typeof raw.projectId === "string" ? raw.projectId : "",
		holderSessionId: typeof raw.holderSessionId === "string" ? raw.holderSessionId : "",
		holderRunId: typeof raw.holderRunId === "string" ? raw.holderRunId : "",
		...(typeof raw.holderPid === "number" ? { holderPid: raw.holderPid } : {}),
		...(typeof raw.branchName === "string" ? { branchName: raw.branchName } : {}),
		...(typeof raw.preLeaseHeadSha === "string" ? { preLeaseHeadSha: raw.preLeaseHeadSha } : {}),
		...(typeof raw.preLeaseTreeSha === "string" ? { preLeaseTreeSha: raw.preLeaseTreeSha } : {}),
		acquiredAt: typeof raw.acquiredAt === "string" ? raw.acquiredAt : "",
		expiresAt: typeof raw.expiresAt === "string" ? raw.expiresAt : "",
		...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
	};
}

export async function fetchHarnessStudioDagSnapshot(
	projectId: string,
	batchId?: string,
): Promise<HarnessStudioDagSnapshot> {
	let raw = await harnessFetchOptional<
		| unknown[]
		| {
				nodes?: unknown[];
				dagNodes?: unknown[];
				items?: unknown[];
				leases?: unknown[];
				currentPhase?: unknown;
				batchId?: unknown;
				batchRunStatus?: unknown;
				quarantinedNodes?: unknown;
				blockedNodes?: unknown;
				batchRun?: unknown;
		  }
	>(HARNESS_STUDIO_ROUTES.projectDag(projectId, batchId));
	if (!raw) {
		raw = await harnessFetchOptional(
			HARNESS_STUDIO_ROUTES.projectDagQueryFallback(projectId, batchId),
		);
	}
	if (!raw) return { nodes: [], leases: [] };
	const rawNodes = Array.isArray(raw) ? raw : (raw.nodes ?? raw.dagNodes ?? raw.items ?? []);
	const rawLeases = !Array.isArray(raw) && Array.isArray(raw.leases) ? raw.leases : [];
	const nodes = rawNodes
		.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
		.map(normalizeDagNode)
		.filter((item): item is HarnessDagNode => item !== null);
	const leases = rawLeases
		.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
		.map(normalizeResourceLease)
		.filter((item): item is HarnessResourceLease => item !== null);
	const resolvedBatchId =
		!Array.isArray(raw) && typeof raw.batchId === "string" ? raw.batchId : undefined;
	const batchRun =
		!Array.isArray(raw) &&
		raw.batchRun &&
		typeof raw.batchRun === "object" &&
		!Array.isArray(raw.batchRun)
			? normalizeStudioDagBatchRunState(
					projectId,
					resolvedBatchId || batchId || "latest",
					raw.batchRun,
					"IDLE",
				)
			: undefined;
	const rawBatchRunStatus =
		!Array.isArray(raw) && typeof raw.batchRunStatus === "string" && raw.batchRunStatus.trim()
			? (raw.batchRunStatus.trim() as HarnessStudioDagBatchRunStatus)
			: batchRun?.status;
	const quarantinedNodes = !Array.isArray(raw)
		? parseJsonArray<string>(raw.quarantinedNodes).filter(
				(id): id is string => typeof id === "string" && Boolean(id.trim()),
			)
		: [];
	const blockedNodes = !Array.isArray(raw)
		? parseJsonArray<string>(raw.blockedNodes).filter(
				(id): id is string => typeof id === "string" && Boolean(id.trim()),
			)
		: [];
	return {
		nodes,
		leases,
		...(!Array.isArray(raw) && typeof raw.currentPhase === "number"
			? { currentPhase: raw.currentPhase }
			: {}),
		...(resolvedBatchId !== undefined ? { batchId: resolvedBatchId } : {}),
		...(rawBatchRunStatus ? { batchRunStatus: rawBatchRunStatus } : {}),
		...(quarantinedNodes.length > 0 ? { quarantinedNodes } : {}),
		...(blockedNodes.length > 0 ? { blockedNodes } : {}),
		...(batchRun ? { batchRun } : {}),
	};
}

export async function fetchHarnessStudioDag(
	projectId: string,
	batchId?: string,
): Promise<HarnessDagNode[]> {
	const snap = await fetchHarnessStudioDagSnapshot(projectId, batchId);
	return snap.nodes;
}

export function useHarnessStudioDag(projectId?: string, enabled = true, batchId?: string) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: projectId ? harnessStudioDagQueryKey(projectId, batchId) : ["harness", "dag", "none"],
		queryFn: () => (projectId ? fetchHarnessStudioDag(projectId, batchId) : Promise.resolve([])),
		enabled: active,
	});
}

export function useHarnessStudioDagSnapshot(projectId?: string, enabled = true, batchId?: string) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: projectId
			? harnessStudioDagSnapshotQueryKey(projectId, batchId)
			: ["harness", "dag", "snapshot", "none"],
		queryFn: () =>
			projectId
				? fetchHarnessStudioDagSnapshot(projectId, batchId)
				: Promise.resolve({ nodes: [], leases: [] }),
		enabled: active,
	});
}

function normalizeStudioDagBatchRunState(
	projectId: string,
	batchId: string,
	raw: unknown,
	defaultStatus: HarnessStudioDagBatchRunStatus = "RUNNING",
): HarnessStudioDagBatchRunState {
	const obj =
		raw && typeof raw === "object" && !Array.isArray(raw)
			? (("run" in raw &&
				typeof (raw as { run?: unknown }).run === "object" &&
				(raw as { run?: unknown }).run !== null
					? (raw as { run: Record<string, unknown> }).run
					: raw) as Record<string, unknown>)
			: {};
	return {
		batchId: typeof obj.batchId === "string" && obj.batchId ? obj.batchId : batchId,
		projectId: typeof obj.projectId === "string" && obj.projectId ? obj.projectId : projectId,
		status: (typeof obj.status === "string" && obj.status
			? obj.status
			: defaultStatus) as HarnessStudioDagBatchRunStatus,
		...(typeof obj.currentPhase === "number" ? { currentPhase: obj.currentPhase } : {}),
		...(typeof obj.completedPhase === "number" ? { completedPhase: obj.completedPhase } : {}),
		...(typeof obj.doneNodes === "number" ? { doneNodes: obj.doneNodes } : {}),
		...(typeof obj.quarantinedNodes === "number"
			? { quarantinedNodes: obj.quarantinedNodes }
			: {}),
		...(typeof obj.blockedNodes === "number" ? { blockedNodes: obj.blockedNodes } : {}),
		...(typeof obj.totalNodes === "number" ? { totalNodes: obj.totalNodes } : {}),
		...(typeof obj.finalRevision === "string" && obj.finalRevision.trim()
			? { finalRevision: obj.finalRevision.trim() }
			: {}),
		...(typeof obj.error === "string" && obj.error.trim() ? { error: obj.error.trim() } : {}),
		...(typeof obj.startedAt === "string" ? { startedAt: obj.startedAt } : {}),
		...(typeof obj.finishedAt === "string" ? { finishedAt: obj.finishedAt } : {}),
		...(typeof obj.updatedAt === "string" ? { updatedAt: obj.updatedAt } : {}),
	};
}

export async function runHarnessStudioDag(
	projectId: string,
	batchId?: string,
	payload?: RunHarnessStudioDagPayload,
): Promise<HarnessStudioDagBatchRunState> {
	const targetBatch = batchId?.trim() || "latest";
	const raw = await harnessFetch<unknown>(
		HARNESS_STUDIO_ROUTES.runProjectDag(projectId, targetBatch),
		{
			method: "POST",
			body: JSON.stringify(payload ?? {}),
		},
	);
	return normalizeStudioDagBatchRunState(projectId, targetBatch, raw);
}

export function useRunHarnessStudioDag(projectId?: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (params?: {
			projectId?: string;
			batchId?: string;
			payload?: RunHarnessStudioDagPayload;
		}) => {
			const targetProjectId = params?.projectId ?? projectId ?? "";
			if (!targetProjectId) throw new Error("projectId is required");
			return runHarnessStudioDag(targetProjectId, params?.batchId, params?.payload);
		},
		onSuccess: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: HARNESS_DAG_QUERY_ROOT }),
				queryClient.invalidateQueries({ queryKey: HARNESS_LEASES_QUERY_ROOT }),
				queryClient.invalidateQueries({ queryKey: HARNESS_FULL_AUTO_QUERY_ROOT }),
				queryClient.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY }),
				queryClient.invalidateQueries({ queryKey: HARNESS_GRANTS_QUERY_KEY }),
			]),
	});
}

export async function fetchHarnessResourceLeases(
	projectId: string,
): Promise<HarnessResourceLease[]> {
	const raw = await harnessFetchOptional<unknown[] | { leases?: unknown[]; items?: unknown[] }>(
		HARNESS_STUDIO_ROUTES.projectLeases(projectId),
	);
	if (!raw) {
		const dagSnap = await fetchHarnessStudioDagSnapshot(projectId);
		return dagSnap.leases;
	}
	const items = Array.isArray(raw) ? raw : (raw.leases ?? raw.items ?? []);
	return items
		.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
		.map(normalizeResourceLease)
		.filter((item): item is HarnessResourceLease => item !== null);
}

export function useHarnessResourceLeases(projectId?: string, enabled = true) {
	const active = enabled && Boolean(projectId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: projectId ? harnessResourceLeasesQueryKey(projectId) : ["harness", "leases", "none"],
		queryFn: () => (projectId ? fetchHarnessResourceLeases(projectId) : Promise.resolve([])),
		enabled: active,
	});
}

export function summarizeStudioDagPhases(
	nodes: HarnessDagNode[],
	activeReviewPhase?: number,
): StudioDagPhaseSummary[] {
	return STUDIO_DAG_PHASES.map((phase) => {
		const matching = nodes.filter(
			(node) => node.phaseNo === phase.phaseNo || node.phaseKind === phase.kind,
		);
		if (matching.length === 0) {
			let fallbackState: StudioDagPhaseState = "IDLE";
			if (activeReviewPhase && activeReviewPhase > 0) {
				if (phase.phaseNo < activeReviewPhase) fallbackState = "DONE";
				else if (phase.phaseNo === activeReviewPhase) fallbackState = "RUNNING";
				else fallbackState = "PENDING";
			}
			return {
				phaseNo: phase.phaseNo,
				kind: phase.kind,
				label: phase.label,
				state: fallbackState,
				doneCount: fallbackState === "DONE" ? 1 : 0,
				quarantinedCount: 0,
				totalCount: 0,
			};
		}
		const doneCount = matching.filter(
			(node) => node.status === "DONE" || node.status === "COMPLETED" || node.status === "SKIPPED",
		).length;
		const quarantinedCount = matching.filter((node) => node.status === "QUARANTINED").length;
		const hasBlocked = matching.some(
			(node) => node.status === "BLOCKED" || node.status === "FAILED",
		);
		const hasRunning = matching.some((node) => node.status === "RUNNING");
		let state: StudioDagPhaseState = "PENDING";
		if (hasBlocked) state = "BLOCKED";
		else if (hasRunning) state = "RUNNING";
		else if (quarantinedCount > 0) state = "QUARANTINED";
		else if (doneCount === matching.length) state = "DONE";
		return {
			phaseNo: phase.phaseNo,
			kind: phase.kind,
			label: phase.label,
			state,
			doneCount,
			quarantinedCount,
			totalCount: matching.length,
		};
	});
}

export function matchMutexSlotLabel(resourceKey: string): string {
	const lower = resourceKey.trim().toLowerCase();
	if (lower.startsWith("gpu")) return "GPU";
	if (lower.startsWith("blender")) return "Blender 5.2";
	if (lower.startsWith("unity")) return "Unity 6";
	if (lower.startsWith("workspace") || lower.startsWith("branch")) return "Branch Lease";
	return resourceKey;
}

export function summarizeHardwareMutexLeases(
	leases: HarnessResourceLease[],
	nowMs = Date.now(),
): HardwareMutexPillSummary[] {
	const activeLeases = leases.filter((lease) => {
		if (!lease.holderSessionId?.trim()) return false;
		if (!lease.expiresAt) return true;
		const exp = Date.parse(lease.expiresAt);
		return Number.isNaN(exp) || exp > nowMs;
	});
	const findLease = (matcher: (lease: HarnessResourceLease) => boolean) => activeLeases.find(matcher);

	const gpuLease = findLease((l) => l.resourceKey.toLowerCase().startsWith("gpu"));
	const blenderLease = findLease((l) => l.resourceKey.toLowerCase().startsWith("blender"));
	const unityLease = findLease((l) => l.resourceKey.toLowerCase().startsWith("unity"));
	const branchLease = findLease(
		(l) =>
			l.resourceKey.toLowerCase().startsWith("workspace") ||
			l.resourceKey.toLowerCase().startsWith("branch") ||
			Boolean(l.branchName?.trim()),
	);

	return [
		{
			slotId: "gpu",
			label: "GPU",
			held: Boolean(gpuLease),
			lease: gpuLease,
			detail: gpuLease?.holderSessionId,
		},
		{
			slotId: "blender",
			label: "Blender 5.2",
			held: Boolean(blenderLease),
			lease: blenderLease,
			detail: blenderLease?.holderSessionId,
		},
		{
			slotId: "unity",
			label: "Unity 6",
			held: Boolean(unityLease),
			lease: unityLease,
			detail: unityLease?.holderSessionId,
		},
		{
			slotId: "branch",
			label: "Branch Lease",
			held: Boolean(branchLease),
			lease: branchLease,
			detail: branchLease?.branchName?.trim() || branchLease?.holderSessionId,
		},
	];
}

export function computeDagWaitingBySession(
	nodes: HarnessDagNode[],
	leases: HarnessResourceLease[],
	sessions: ReadonlyArray<{ id: string; title?: string }>,
): Map<string, string> {
	const waiting = new Map<string, string>();
	if (nodes.length === 0) return waiting;
	const nodeById = new Map(nodes.map((node) => [node.id, node]));
	const sessionTitle = (sid: string) => sessions.find((s) => s.id === sid)?.title?.trim() || sid;
	const isNodeFinished = (node?: HarnessDagNode) =>
		Boolean(
			node && (node.status === "DONE" || node.status === "COMPLETED" || node.status === "SKIPPED"),
		);

	for (const node of nodes) {
		if (!node.sessionId) continue;
		if (
			node.status === "DONE" ||
			node.status === "COMPLETED" ||
			node.status === "SKIPPED" ||
			node.status === "RUNNING" ||
			node.status === "QUARANTINED" ||
			node.status === "BLOCKED" ||
			node.status === "FAILED"
		) {
			continue;
		}
		const unfinishedDeps = node.dependsOnNodeIds
			.map((depId) => nodeById.get(depId))
			.filter((dep): dep is HarnessDagNode => Boolean(dep && !isNodeFinished(dep)));
		if (unfinishedDeps.length > 0) {
			const quarantinedDep = unfinishedDeps.find((dep) => dep.status === "QUARANTINED");
			const labels = unfinishedDeps.slice(0, 2).map((dep) => {
				if (dep.title?.trim()) return dep.title.trim();
				if (dep.sessionId) return sessionTitle(dep.sessionId);
				return dep.id;
			});
			waiting.set(
				node.sessionId,
				quarantinedDep ? `Quarantined · ${labels.join(", ")}` : `DAG · ${labels.join(", ")}`,
			);
			continue;
		}
		if (node.requiredMutexKeys.length > 0 && leases.length > 0) {
			const blockingLease = leases.find(
				(lease) =>
					lease.holderSessionId &&
					lease.holderSessionId !== node.sessionId &&
					node.requiredMutexKeys.some(
						(reqKey) =>
							lease.resourceKey === reqKey ||
							lease.resourceKey.toLowerCase().startsWith(reqKey.toLowerCase()),
					),
			);
			if (blockingLease) {
				waiting.set(node.sessionId, `Mutex · ${matchMutexSlotLabel(blockingLease.resourceKey)}`);
			}
		}
	}
	return waiting;
}

export function summarizeDagDependencyQueue(
	nodes: HarnessDagNode[],
	leases: HarnessResourceLease[],
	sessions: ReadonlyArray<{ id: string; title?: string }>,
): StudioDagQueueEntry[] {
	if (nodes.length === 0) return [];
	const nodeById = new Map(nodes.map((node) => [node.id, node]));
	const sessionTitle = (sid: string) => sessions.find((s) => s.id === sid)?.title?.trim() || sid;
	const isNodeFinished = (node?: HarnessDagNode) =>
		Boolean(
			node && (node.status === "DONE" || node.status === "COMPLETED" || node.status === "SKIPPED"),
		);

	const entries: StudioDagQueueEntry[] = [];
	for (const node of nodes) {
		if (node.status === "DONE" || node.status === "COMPLETED" || node.status === "SKIPPED") {
			continue;
		}
		let waitingReason: string | undefined;
		if (
			node.status !== "RUNNING" &&
			node.status !== "QUARANTINED" &&
			node.status !== "BLOCKED" &&
			node.status !== "FAILED"
		) {
			const unfinishedDeps = node.dependsOnNodeIds
				.map((depId) => nodeById.get(depId))
				.filter((dep): dep is HarnessDagNode => Boolean(dep && !isNodeFinished(dep)));
			if (unfinishedDeps.length > 0) {
				const labels = unfinishedDeps.slice(0, 2).map((dep) => {
					if (dep.title?.trim()) return dep.title.trim();
					if (dep.sessionId) return sessionTitle(dep.sessionId);
					return dep.id;
				});
				const hasQuarantined = unfinishedDeps.some((dep) => dep.status === "QUARANTINED");
				waitingReason = hasQuarantined
					? `Phụ thuộc bị cách ly: ${labels.join(", ")}`
					: `Chờ DAG: ${labels.join(", ")}`;
			} else if (node.requiredMutexKeys.length > 0 && leases.length > 0) {
				const blockingLease = leases.find(
					(lease) =>
						lease.holderSessionId &&
						lease.holderSessionId !== node.sessionId &&
						node.requiredMutexKeys.some(
							(reqKey) =>
								lease.resourceKey === reqKey ||
								lease.resourceKey.toLowerCase().startsWith(reqKey.toLowerCase()),
						),
				);
				if (blockingLease) {
					waitingReason = `Chờ Mutex: ${matchMutexSlotLabel(blockingLease.resourceKey)}`;
				}
			}
		}

		entries.push({
			nodeId: node.id,
			...(node.sessionId ? { sessionId: node.sessionId } : {}),
			title: node.title?.trim() || (node.sessionId ? sessionTitle(node.sessionId) : node.id),
			guildId: node.guildId,
			phaseNo: node.phaseNo,
			status: node.status,
			...(waitingReason ? { waitingReason } : {}),
			...(node.blockReason?.trim() ? { blockReason: node.blockReason.trim() } : {}),
		});
	}
	return entries;
}
