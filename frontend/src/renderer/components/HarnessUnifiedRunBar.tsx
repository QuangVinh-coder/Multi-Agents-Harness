import { useEffect, useMemo, useState } from "react";
import { Activity, ChevronDown, CircleStop, Clock, Lock, Package, Play } from "@/components/app-icons";
import { useWorkspaceQuery } from "../hooks/useWorkspaceQuery";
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
import { HarnessBatchTracePanel } from "./HarnessBatchTracePanel";
import {
	StudioQuarantinedBadge,
	UnifiedPresetBadge,
	UnifiedRunModeBadge,
	UnifiedRunStatusBadge,
} from "./HarnessStudioSharedBadges";
import { HarnessUnifiedRunPopover } from "./HarnessUnifiedRunPopover";
import { HarnessWorkspaceContextBadge } from "./HarnessWorkspaceContextBadge";
import { Button } from "./ui/button";
import { CloseButton } from "./ui/close-button";
import { Popover, PopoverTrigger } from "./ui/popover";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./ui/sheet";

export function HarnessUnifiedRunBar({ projectId }: { projectId: string }) {
	const [popoverOpen, setPopoverOpen] = useState(false);
	const [traceOpen, setTraceOpen] = useState(false);
	const [selectedTraceBatchId, setSelectedTraceBatchId] = useState("");
	const [packId, setPackId] = useState("");
	const [preset, setPreset] = useState<HarnessUnifiedRunPreset>("quick");
	const [runMode, setRunMode] = useState<HarnessUnifiedRunMode>("step");
	const [brief, setBrief] = useState("");
	const [batchIdInput, setBatchIdInput] = useState("");
	const [maxParallelInput, setMaxParallelInput] = useState("2");
	const [hoursInput, setHoursInput] = useState("8");
	const [maxRepairInput, setMaxRepairInput] = useState("3");
	const [maxTokenBudgetInput, setMaxTokenBudgetInput] = useState("0");
	const [quarantineOnStuck, setQuarantineOnStuck] = useState(true);
	const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
	const [integrationSessionId, setIntegrationSessionId] = useState("");
	const [nowMs, setNowMs] = useState(() => Date.now());

	const packsQuery = useProjectHarnessPacks(projectId, Boolean(projectId));
	const runsQuery = useProjectHarnessUnifiedRuns(projectId, Boolean(projectId));
	const { start, continueRun, stop } = useHarnessUnifiedRunMutations(projectId);
	const roleConfigsQuery = useHarnessRoleConfigs({ enabled: Boolean(projectId) });
	const workspaceQuery = useWorkspaceQuery({ enabled: Boolean(projectId) });
	const grantsQuery = useHarnessGrants(Boolean(projectId));
	const leasesQuery = useHarnessResourceLeases(projectId, Boolean(projectId));
	const policyQuery = useHarnessProjectPolicy(projectId, Boolean(projectId));

	useEffect(() => {
		setSelectedSessionIds([]);
		setIntegrationSessionId("");
		setSelectedTraceBatchId("");
		setPackId("");
	}, [projectId]);

	const runs = runsQuery.data ?? [];
	const activeRun = useMemo(() => runs.find((r) => isHarnessUnifiedRunActive(r)) ?? null, [runs]);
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
		() => (workspaceQuery.data ?? []).find((ws) => ws.id === projectId)?.sessions ?? [],
		[workspaceQuery.data, projectId],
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

	const workerIds = useMemo(() => grantApprovedWorkers.map((s) => s.id), [grantApprovedWorkers]);
	const harnessReviews = useHarnessReviews(workerIds, Boolean(projectId) && workerIds.length > 0);

	const eligibleSessions = useMemo(
		() =>
			grantApprovedWorkers.filter((session) => {
				const review = harnessReviews.get(session.id);
				const stage = effectiveReviewStage(review?.state);
				return stage !== "QA_PASS" && review?.state?.reviewStatus !== "QA_PASS" && !review?.state?.escalationLocked;
			}),
		[grantApprovedWorkers, harnessReviews],
	);

	const selectedIntegrationId = eligibleSessions.some((s) => s.id === integrationSessionId)
		? integrationSessionId
		: "";
	const effectiveSelectedSessionIds = useMemo(() => {
		const eligibleIds = new Set(eligibleSessions.map((s) => s.id));
		return selectedSessionIds.filter((id) => eligibleIds.has(id) && id !== selectedIntegrationId);
	}, [eligibleSessions, selectedSessionIds, selectedIntegrationId]);

	const leases = leasesQuery.data ?? [];
	const leaseNowMs = useLeaseExpiryNow(leases);
	const heldLeases = useMemo(
		() => summarizeHardwareMutexLeases(leases, Math.max(nowMs, leaseNowMs)).filter((l) => l.held),
		[leases, leaseNowMs, nowMs],
	);
	const roleRows = useMemo(
		() => resolveUnifiedRoleSummary(projectId, roleConfigsQuery.data ?? []),
		[projectId, roleConfigsQuery.data],
	);

	const activePackId =
		latestRun?.packId || packsQuery.data?.activePackId || packsQuery.data?.detectedPackId || "";
	const effectiveTraceBatchId = selectedTraceBatchId || latestRun?.batchId || "";
	const selectedTraceRun = runs.find((r) => r.batchId === effectiveTraceBatchId) ?? latestRun;

	const mutationError =
		(start.error instanceof Error ? start.error.message : null) ??
		(continueRun.error instanceof Error ? continueRun.error.message : null) ??
		(stop.error instanceof Error ? stop.error.message : null) ??
		(latestRun?.status === "FAILED" ? (latestRun.errorMessage ?? null) : null);

	const handleStartRun = () => {
		const effectiveRunMode: HarnessUnifiedRunMode = preset === "full-studio" ? runMode : "step";
		const payload: StartHarnessUnifiedRunPayload = {
			preset,
			runMode: effectiveRunMode,
			...(packId.trim() ? { packId: packId.trim() } : {}),
		};
		if (preset === "quick") {
			if (effectiveSelectedSessionIds.length > 0) payload.sessionIds = effectiveSelectedSessionIds;
			if (selectedIntegrationId) payload.integrationSessionId = selectedIntegrationId;
		} else {
			if (brief.trim()) payload.brief = brief.trim();
			if (batchIdInput.trim()) payload.batchId = batchIdInput.trim();
			const maxP = Number(maxParallelInput);
			if (Number.isFinite(maxP) && maxP > 0) payload.maxParallel = Math.floor(maxP);
		}
		if (preset === "full-studio" && runMode === "unattended") {
			const hrs = Number(hoursInput);
			if (Number.isFinite(hrs) && hrs > 0) payload.durationHours = hrs;
			const maxRep = Number(maxRepairInput);
			if (Number.isFinite(maxRep) && maxRep > 0) payload.maxRepairIterations = Math.floor(maxRep);
			const budget = Number(maxTokenBudgetInput);
			if (Number.isFinite(budget) && budget > 0) payload.maxTokenBudget = Math.floor(budget);
			payload.quarantineOnStuck = quarantineOnStuck;
		}
		start.mutate(payload, {
			onSuccess: (created) => {
				setPopoverOpen(false);
				setSelectedSessionIds([]);
				setIntegrationSessionId("");
				setSelectedTraceBatchId(created.batchId);
			},
		});
	};

	const doneNodes = Array.isArray(latestRun?.doneNodes) ? latestRun.doneNodes : [];
	const quarantinedNodes = Array.isArray(latestRun?.quarantinedNodes) ? latestRun.quarantinedNodes : [];
	const progressText = latestRun
		? latestRun.totalNodes > 0
			? `${doneNodes.length}/${latestRun.totalNodes}`
			: `Pha ${latestRun.currentPhase}`
		: null;
	const showModeBadge = latestRun?.preset.trim().toLowerCase() === "full-studio";

	return (
		<>
			<Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
				<div
					className="inline-flex items-center gap-1.5 rounded-(--radius-control) border border-border bg-surface px-2 py-0.5 text-xs text-foreground"
					data-testid={isActive ? "harness-unified-run-active" : "harness-unified-run-bar"}
					title={mutationError ?? undefined}
				>
					{activePackId ? (
						<span
							className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground"
							data-testid="harness-unified-pack-badge"
							title={`Domain Pack hiệu lực: ${activePackId}`}
						>
							<Package className="size-3 shrink-0" aria-hidden="true" />
							<span>{activePackId}</span>
						</span>
					) : null}

					{policyQuery.data ? (
						<HarnessWorkspaceContextBadge
							policy={policyQuery.data}
							projectId={projectId}
							disableModeSwitch={isActive}
							restartSource="board"
							onRefresh={() => void policyQuery.refetch()}
							isRefreshing={policyQuery.isFetching}
							testId="harness-unified-workspace-context-badge"
							side="bottom"
							align="start"
							className="h-5 px-1.5 text-[10px]"
						/>
					) : null}

					{latestRun ? (
						<>
							<UnifiedPresetBadge preset={latestRun.preset} testId="harness-unified-preset-badge" />
							{showModeBadge ? (
								<UnifiedRunModeBadge runMode={latestRun.runMode} testId="harness-unified-mode-badge" />
							) : null}
							<UnifiedRunStatusBadge
								status={latestRun.status}
								pausedAtPhase={latestRun.pausedAtPhase}
								testId="harness-unified-status-badge"
							/>
							{progressText ? (
								<span className="font-mono text-[11px] font-medium tabular-nums" data-testid="harness-unified-progress">
									{progressText}
								</span>
							) : null}
							{quarantinedNodes.length > 0 ? (
								<StudioQuarantinedBadge count={quarantinedNodes.length} testId="harness-unified-quarantined-badge" />
							) : null}
							{remainingText ? (
								<span
									className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground tabular-nums"
									data-testid="harness-unified-remaining"
								>
									<Clock className="size-3 shrink-0" aria-hidden="true" />
									{remainingText}
								</span>
							) : null}
						</>
					) : (
						<span className="font-medium">Harness Run</span>
					)}

					{heldLeases.length > 0 ? (
						<span
							className="inline-flex items-center gap-1 rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-900 dark:text-amber-200"
							data-testid="harness-unified-active-leases"
							title={heldLeases.map((l) => `${l.label}: ${l.detail ?? "locked"}`).join(", ")}
						>
							<Lock className="size-2.5 shrink-0" aria-hidden="true" />
							<span>{heldLeases.length === 1 ? heldLeases[0]!.label : `${heldLeases.length} locks`}</span>
						</span>
					) : null}

					{isPausedStep && latestRun ? (
						<Button
							type="button"
							size="xs"
							variant="accent"
							data-testid="harness-unified-continue-btn"
							disabled={continueRun.isPending}
							onClick={() => continueRun.mutate(latestRun.batchId)}
						>
							<Play className="size-3" aria-hidden="true" />
							<span>{continueRun.isPending ? "Đang tiếp tục…" : "Tiếp tục"}</span>
						</Button>
					) : null}

					{isActive && latestRun ? (
						<Button
							type="button"
							size="xs"
							variant="destructive-ghost"
							data-testid="harness-unified-stop-btn"
							disabled={isStopping}
							onClick={() => stop.mutate(latestRun.batchId)}
						>
							<CircleStop className="size-3" aria-hidden="true" />
							<span>{isStopping ? "Đang dừng" : "Dừng"}</span>
						</Button>
					) : null}

					<Button
						type="button"
						size="xs"
						variant="quiet"
						data-testid="harness-unified-trace-btn"
						aria-label="Mở Batch Trace"
						onClick={() => setTraceOpen(true)}
					>
						<Activity className="size-3" aria-hidden="true" />
						<span>Trace</span>
					</Button>

					<PopoverTrigger asChild>
						<Button
							type="button"
							size="xs"
							variant="quiet"
							className="h-6 w-6 px-0"
							aria-label="Cấu hình và khởi chạy Unified Run"
							data-testid="harness-unified-trigger"
						>
							<ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
						</Button>
					</PopoverTrigger>
				</div>

				<HarnessUnifiedRunPopover
					packsData={packsQuery.data}
					packId={packId}
					onPackIdChange={setPackId}
					preset={preset}
					onPresetChange={setPreset}
					runMode={runMode}
					onRunModeChange={setRunMode}
					brief={brief}
					onBriefChange={setBrief}
					batchIdInput={batchIdInput}
					onBatchIdInputChange={setBatchIdInput}
					maxParallelInput={maxParallelInput}
					onMaxParallelInputChange={setMaxParallelInput}
					hoursInput={hoursInput}
					onHoursInputChange={setHoursInput}
					maxRepairInput={maxRepairInput}
					onMaxRepairInputChange={setMaxRepairInput}
					maxTokenBudgetInput={maxTokenBudgetInput}
					onMaxTokenBudgetInputChange={setMaxTokenBudgetInput}
					quarantineOnStuck={quarantineOnStuck}
					onQuarantineOnStuckChange={setQuarantineOnStuck}
					eligibleSessions={eligibleSessions}
					selectedSessionIds={effectiveSelectedSessionIds}
					onToggleSession={(sid, checked) =>
						setSelectedSessionIds((prev) =>
							checked ? [...prev.filter((id) => id !== sid), sid] : prev.filter((id) => id !== sid),
						)
					}
					onClearSelectedSessions={() => setSelectedSessionIds([])}
					selectedIntegrationId={selectedIntegrationId}
					onIntegrationChange={setIntegrationSessionId}
					roleRows={roleRows}
					heldLeases={heldLeases}
					isActive={isActive}
					isSubmitting={start.isPending}
					errorMessage={mutationError}
					onStart={handleStartRun}
				/>
			</Popover>

			<Sheet open={traceOpen} onOpenChange={setTraceOpen}>
				<SheetContent
					side="right"
					showCloseButton={false}
					className="w-full max-w-2xl gap-0 p-0 sm:max-w-2xl"
					data-testid="harness-unified-trace-drawer"
				>
					<SheetHeader className="flex flex-row items-start justify-between gap-3 border-b border-border px-4 py-3">
						<div className="min-w-0 flex-1">
							<SheetTitle className="text-sm font-semibold text-foreground">Batch Trace &amp; Replay</SheetTitle>
							<SheetDescription className="text-xs text-muted-foreground">
								Nhật ký bất biến các cổng kiểm định và thao tác chạy lại đúng nút/pha bị dừng.
							</SheetDescription>
						</div>
						<SheetClose asChild>
							<CloseButton aria-label="Đóng Batch Trace" size="icon-sm" />
						</SheetClose>
					</SheetHeader>
					<div className="min-h-0 flex-1 overflow-hidden p-4">
						<HarnessBatchTracePanel
							projectId={projectId}
							batchId={effectiveTraceBatchId}
							run={selectedTraceRun}
							runs={runs}
							onSelectBatchId={setSelectedTraceBatchId}
						/>
					</div>
				</SheetContent>
			</Sheet>
		</>
	);
}
