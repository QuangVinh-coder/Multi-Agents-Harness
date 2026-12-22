import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkspaceQuery } from "./useWorkspaceQuery";
import {
	effectiveReviewStage,
	isHarnessUnifiedRunActive,
	summarizeHardwareMutexLeases,
	useHarnessGrants,
	useHarnessProjectPolicy,
	useHarnessResourceLeases,
	useHarnessReviews,
	useHarnessRoleConfigs,
	useHarnessUnifiedRunMutations,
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
	const [hoursInput, setHoursInput] = useState("8");
	const [maxRepairInput, setMaxRepairInput] = useState("3");
	const [maxTokenBudgetInput, setMaxTokenBudgetInput] = useState("0");
	const [quarantineOnStuck, setQuarantineOnStuck] = useState(true);
	const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
	const [integrationSessionId, setIntegrationSessionId] = useState("");
	const [nowMs, setNowMs] = useState(() => Date.now());

	const packsQuery = useProjectHarnessPacks(effectiveProjectId, active);
	const runsQuery = useProjectHarnessUnifiedRuns(effectiveProjectId, active);
	const { start, continueRun, stop } = useHarnessUnifiedRunMutations(effectiveProjectId);
	const roleConfigsQuery = useHarnessRoleConfigs({ enabled: active });
	const workspaceQuery = useWorkspaceQuery({ enabled: active });
	const grantsQuery = useHarnessGrants(active);
	const leasesQuery = useHarnessResourceLeases(effectiveProjectId, active);
	const policyQuery = useHarnessProjectPolicy(effectiveProjectId, active);
	const refetchPolicy = policyQuery.refetch;
	const refetchProjectPolicy = useCallback(() => {
		void refetchPolicy();
	}, [refetchPolicy]);

	useEffect(() => {
		setSelectedSessionIds([]);
		setIntegrationSessionId("");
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

	const selectedIntegrationId = eligibleSessions.some((session) => session.id === integrationSessionId)
		? integrationSessionId
		: "";

	const effectiveSelectedSessionIds = useMemo(() => {
		const eligibleIds = new Set(eligibleSessions.map((session) => session.id));
		return selectedSessionIds.filter((id) => eligibleIds.has(id) && id !== selectedIntegrationId);
	}, [eligibleSessions, selectedSessionIds, selectedIntegrationId]);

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
				if (selectedIntegrationId) payload.integrationSessionId = selectedIntegrationId;
			} else {
				if (brief?.trim()) payload.brief = brief.trim();
				if (batchIdInput.trim()) payload.batchId = batchIdInput.trim();
				const maxP = Number(maxParallelInput);
				if (Number.isFinite(maxP) && maxP > 0) payload.maxParallel = Math.floor(maxP);
			}
			if (includeOvernightGuardrails) {
				const hrs = Number(hoursInput);
				if (Number.isFinite(hrs) && hrs > 0) payload.durationHours = hrs;
				const maxRep = Number(maxRepairInput);
				if (Number.isFinite(maxRep) && maxRep > 0) payload.maxRepairIterations = Math.floor(maxRep);
				const budget = Number(maxTokenBudgetInput);
				if (Number.isFinite(budget) && budget > 0) payload.maxTokenBudget = Math.floor(budget);
				payload.quarantineOnStuck = quarantineOnStuck;
			}
			const created = await start.mutateAsync(payload);
			setSelectedSessionIds([]);
			setIntegrationSessionId("");
			setSelectedTraceBatchId(created.batchId);
			return created;
		},
		[
			batchIdInput,
			effectiveSelectedSessionIds,
			hoursInput,
			maxParallelInput,
			maxRepairInput,
			maxTokenBudgetInput,
			packId,
			quarantineOnStuck,
			rootSessionId,
			selectedIntegrationId,
			start,
		],
	);

	return {
		projectId: effectiveProjectId,
		packsData: packsQuery.data,
		projectPolicy: policyQuery.data,
		refetchProjectPolicy,
		isPolicyFetching: policyQuery.isFetching,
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
		selectedIntegrationId,
		setIntegrationSessionId,
		heldLeases,
		roleRows,
		activePackId,
		packId,
		setPackId,
		batchIdInput,
		setBatchIdInput,
		maxParallelInput,
		setMaxParallelInput,
		hoursInput,
		setHoursInput,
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
