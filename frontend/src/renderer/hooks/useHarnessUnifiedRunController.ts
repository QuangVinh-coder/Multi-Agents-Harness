import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkspaceQuery } from "./useWorkspaceQuery";
import {
	effectiveReviewStage,
	isHarnessUnifiedRunActive,
	placeOfPolicy,
	summarizeHardwareMutexLeases,
	useHarnessGrants,
	useHarnessProjectPolicy,
	useHarnessResourceLeases,
	useHarnessReviews,
	useHarnessRoleConfigs,
	useHarnessUnifiedRunMutations,
	useHarnessStudioDag,
	useHarnessWorkplace,
	useProjectHarnessPacks,
	useProjectHarnessUnifiedRuns,
	type HarnessUnifiedRun,
	type HarnessUnifiedRunMode,
	type HarnessUnifiedRunPreset,
	type StartHarnessUnifiedRunPayload,
} from "../lib/harness-grant-api";
import {
	formatRemainingCountdown,
	resolveUnifiedRoleSummary,
	useLeaseExpiryNow,
} from "../lib/harness-trace-format";
import { isOrchestratorSession, sessionIsActive } from "../types/workspace";

export interface StartUnifiedRunRequestOptions {
	preset: HarnessUnifiedRunPreset;
	runMode: HarnessUnifiedRunMode;
	brief?: string;
	includeOvernightGuardrails?: boolean;
}

/** A description cannot create specialist tasks until one-message planning is available. */
const TASKS_REQUIRED_NOTICE =
	"Chưa có task nào để chạy. Hãy nhắn với Orchestrator ở chế độ Chat để tạo task trước. Tính năng tự tách task từ một tin nhắn sẽ có ở 3A.1.";

/** Both launch surfaces check the selected batch, or the latest plan when the field is blank.
 * WARNING: Loading and failed reads are unknown, not proof of an empty plan. The daemon
 * checks the current plan again before it saves a run.
 */
export function useSpecialistTaskNotice(projectId: string, batchId: string, enabled: boolean) {
	const plan = useHarnessStudioDag(projectId, enabled, batchId.trim() || undefined);
	if (!enabled || !plan.isSuccess) return null;
	const specialistPhase = 3;
	if (plan.data.some((node) => node.phaseNo === specialistPhase)) return null;
	return TASKS_REQUIRED_NOTICE;
}

/** Keeps task availability in sync with the selected project and batch in the composer. */
export function useHarnessUnifiedRunController({
	projectId,
	enabled = true,
	rootSessionId,
}: {
	projectId?: string;
	enabled?: boolean;
	rootSessionId?: string;
}) {
	const active = Boolean(enabled && projectId);
	const effectiveProjectId = projectId ?? "";

	const [selectedTraceBatchId, setSelectedTraceBatchId] = useState("");
	const [packId, setPackId] = useState("");
	const [batchIdInput, setBatchIdInput] = useState("");
	const [maxParallelInput, setMaxParallelInput] = useState("2");
	const [maxRepairInput, setMaxRepairInput] = useState("3");
	const [maxTokenBudgetInput, setMaxTokenBudgetInput] = useState("0");
	const [quarantineOnStuck, setQuarantineOnStuck] = useState(true);
	const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
	const [nowMs, setNowMs] = useState(() => Date.now());

	const taskNotice = useSpecialistTaskNotice(effectiveProjectId, batchIdInput, active);
	const packsQuery = useProjectHarnessPacks(effectiveProjectId, active);
	const runsQuery = useProjectHarnessUnifiedRuns(effectiveProjectId, active);
	const { start, continueRun, stop } = useHarnessUnifiedRunMutations(effectiveProjectId);
	const roleConfigsQuery = useHarnessRoleConfigs({ enabled: active });
	const workspaceQuery = useWorkspaceQuery({ enabled: active });
	const grantsQuery = useHarnessGrants(active);
	const leasesQuery = useHarnessResourceLeases(effectiveProjectId, active);
	const policyQuery = useHarnessProjectPolicy(effectiveProjectId, active);
	const workplaceQuery = useHarnessWorkplace(effectiveProjectId, active);
	const refetchPolicy = policyQuery.refetch;
	const refetchWorkplace = workplaceQuery.refetch;
	const refetchProjectPolicy = useCallback(() => {
		void refetchPolicy();
		void refetchWorkplace();
	}, [refetchPolicy, refetchWorkplace]);
	// While the first answer is on its way nothing is shown, so that the screen never names a wrong folder or branch.
	const place =
		workplaceQuery.data ??
		(policyQuery.data && !workplaceQuery.isPending ? placeOfPolicy(policyQuery.data) : undefined);

	useEffect(() => {
		setSelectedSessionIds([]);
		setSelectedTraceBatchId("");
		setPackId("");
		setBatchIdInput("");
	}, [effectiveProjectId]);

	const runs = runsQuery.data ?? [];
	const activeRun = useMemo(() => runs.find((run) => isHarnessUnifiedRunActive(run)) ?? null, [runs]);
	const latestRun = activeRun ?? runs[0] ?? null;
	const isActive = isHarnessUnifiedRunActive(latestRun);
	const isPausedStep = latestRun?.status === "AWAITING_STEP_APPROVAL";
	const isStopping = latestRun?.status === "STOPPING" || stop.isPending;

	const hasDeadline = Boolean(isActive && latestRun?.deadlineAt);
	useEffect(() => {
		if (!hasDeadline) return;
		setNowMs(Date.now());
		const timer = setInterval(() => setNowMs(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [hasDeadline, latestRun?.deadlineAt]);

	const remainingText = useMemo(
		() => (hasDeadline && latestRun?.deadlineAt ? formatRemainingCountdown(latestRun.deadlineAt, nowMs) : null),
		[hasDeadline, latestRun?.deadlineAt, nowMs],
	);

	const projectSessions = useMemo(
		() => (workspaceQuery.data ?? []).find((ws) => ws.id === effectiveProjectId)?.sessions ?? [],
		[workspaceQuery.data, effectiveProjectId],
	);

	const grantApprovedWorkers = useMemo(() => {
		const grants = grantsQuery.data;
		if (!grants) return [];
		return projectSessions.filter((session) => {
			if (isOrchestratorSession(session) || !sessionIsActive(session) || session.kanbanColumn === "archive") {
				return false;
			}
			const grant = grants.get(session.id);
			return Boolean(
				grant && (grant.approvalStatus === "APPROVED_WAITING_RUN" || grant.approvalStatus === "RUNNING"),
			);
		});
	}, [projectSessions, grantsQuery.data]);

	const workerIds = useMemo(() => grantApprovedWorkers.map((session) => session.id), [grantApprovedWorkers]);
	const harnessReviews = useHarnessReviews(workerIds, active && workerIds.length > 0);

	const eligibleSessions = useMemo(
		() =>
			grantApprovedWorkers.filter((session) => {
				const review = harnessReviews.get(session.id);
				const stage = effectiveReviewStage(review?.state);
				return stage !== "QA_PASS" && review?.state?.reviewStatus !== "QA_PASS" && !review?.state?.escalationLocked;
			}),
		[grantApprovedWorkers, harnessReviews],
	);

	const effectiveSelectedSessionIds = useMemo(() => {
		const eligibleIds = new Set(eligibleSessions.map((session) => session.id));
		return selectedSessionIds.filter((sessionId) => eligibleIds.has(sessionId));
	}, [eligibleSessions, selectedSessionIds]);

	const toggleSession = useCallback((sessionId: string, checked: boolean) => {
		setSelectedSessionIds((prev) =>
			checked ? [...prev.filter((id) => id !== sessionId), sessionId] : prev.filter((id) => id !== sessionId),
		);
	}, []);

	const clearSelectedSessions = useCallback(() => {
		setSelectedSessionIds([]);
	}, []);

	const leases = leasesQuery.data ?? [];
	const leaseNowMs = useLeaseExpiryNow(leases);
	const heldLeases = useMemo(
		() => summarizeHardwareMutexLeases(leases, Math.max(nowMs, leaseNowMs)).filter((lease) => lease.held),
		[leases, leaseNowMs, nowMs],
	);

	const roleRows = useMemo(
		() => resolveUnifiedRoleSummary(effectiveProjectId, roleConfigsQuery.data ?? []),
		[effectiveProjectId, roleConfigsQuery.data],
	);

	const activePackId =
		latestRun?.packId || packsQuery.data?.activePackId || packsQuery.data?.detectedPackId || "";
	const effectiveTraceBatchId = selectedTraceBatchId || latestRun?.batchId || "";
	const selectedTraceRun = runs.find((run) => run.batchId === effectiveTraceBatchId) ?? latestRun;

	const startError = start.error instanceof Error ? start.error.message : null;
	const actionError =
		(continueRun.error instanceof Error ? continueRun.error.message : null) ??
		(stop.error instanceof Error ? stop.error.message : null) ??
		(latestRun?.status === "FAILED" ? (latestRun.errorMessage ?? null) : null);

	const startRun = useCallback(
		async ({
			preset,
			runMode,
			brief,
			includeOvernightGuardrails = false,
		}: StartUnifiedRunRequestOptions): Promise<HarnessUnifiedRun> => {
			const payload: StartHarnessUnifiedRunPayload = {
				preset,
				runMode,
				...(packId.trim() ? { packId: packId.trim() } : {}),
				...(rootSessionId ? { rootSessionId } : {}),
			};
			if (preset === "quick") {
				if (effectiveSelectedSessionIds.length > 0) payload.sessionIds = effectiveSelectedSessionIds;
			} else {
				if (brief?.trim()) payload.brief = brief.trim();
				if (batchIdInput.trim()) payload.batchId = batchIdInput.trim();
				const maxP = Number(maxParallelInput);
				if (Number.isFinite(maxP) && maxP > 0) payload.maxParallel = Math.floor(maxP);
			}
			if (includeOvernightGuardrails) {
				const maxRep = Number(maxRepairInput);
				if (Number.isFinite(maxRep) && maxRep > 0) payload.maxRepairIterations = Math.floor(maxRep);
				const budget = Number(maxTokenBudgetInput);
				if (Number.isFinite(budget) && budget > 0) payload.maxTokenBudget = Math.floor(budget);
				payload.quarantineOnStuck = quarantineOnStuck;
			}
			const created = await start.mutateAsync(payload);
			setSelectedSessionIds([]);
			setSelectedTraceBatchId(created.batchId);
			return created;
		},
		[
			batchIdInput,
			effectiveSelectedSessionIds,
			maxParallelInput,
			maxRepairInput,
			maxTokenBudgetInput,
			packId,
			quarantineOnStuck,
			rootSessionId,
			start,
		],
	);

	return {
		taskNotice,
		projectId: effectiveProjectId,
		packsData: packsQuery.data,
		projectPolicy: policyQuery.data,
		refetchProjectPolicy,
		isPolicyFetching: policyQuery.isFetching,
		workplace: workplaceQuery.data,
		place,
		runs,
		activeRun,
		latestRun,
		isActive,
		isPausedStep,
		isStopping,
		remainingText,
		eligibleSessions,
		selectedSessionIds: effectiveSelectedSessionIds,
		toggleSession,
		clearSelectedSessions,
		heldLeases,
		roleRows,
		activePackId,
		packId,
		setPackId,
		batchIdInput,
		setBatchIdInput,
		maxParallelInput,
		setMaxParallelInput,
		maxRepairInput,
		setMaxRepairInput,
		maxTokenBudgetInput,
		setMaxTokenBudgetInput,
		quarantineOnStuck,
		setQuarantineOnStuck,
		effectiveTraceBatchId,
		selectedTraceRun,
		setSelectedTraceBatchId,
		start,
		continueRun,
		stop,
		startRun,
		startError,
		actionError,
		resetStartError: start.reset,
	};
}

export type HarnessUnifiedRunController = ReturnType<typeof useHarnessUnifiedRunController>;
