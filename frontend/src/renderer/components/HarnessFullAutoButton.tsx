import { useEffect, useId, useMemo, useState } from "react";
import { ChevronDown, Clock, Play, Zap } from "@/components/app-icons";
import { useWorkspaceQuery } from "../hooks/useWorkspaceQuery";
import {
	effectiveReviewStage,
	normalizeHarnessRoleName,
	summarizeDagDependencyQueue,
	summarizeHardwareMutexLeases,
	summarizeStudioDagPhases,
	useHarnessFullAuto,
	useHarnessFullAutoMutations,
	useHarnessGrants,
	useHarnessResourceLeases,
	useHarnessReviews,
	useHarnessRoleConfigs,
	useHarnessStudioDagSnapshot,
	useRunHarnessStudioDag,
	type HarnessFullAutoItem,
	type HarnessFullAutoRun,
	type HarnessRoleConfig,
} from "../lib/harness-grant-api";
import { isOrchestratorSession, sessionIsActive } from "../types/workspace";
import {
	HarnessStudioDagPopoverSection,
	HarnessStudioDagToolbar,
	HarnessStudioToolbarBadges,
	QUARANTINED_BADGE_CLASSES,
	StudioQuarantinedBadge,
	useLeaseExpiryNow,
} from "./HarnessStudioDagRunControls";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Switch } from "./ui/switch";

export { HarnessStudioDagToolbar, QUARANTINED_BADGE_CLASSES, StudioQuarantinedBadge };

const DEFAULT_TIMED_HOURS = 8;

const ROLE_SLOTS = [
	{ key: "ORCHESTRATOR", label: "Orchestrator" },
	{ key: "EXECUTOR", label: "Executor" },
	{ key: "TESTER", label: "QA" },
	{ key: "RED_TEAM", label: "Red-Team" },
	{ key: "CTO", label: "CTO" },
] as const;

function isQuarantinedFullAutoItem(item: Pick<HarnessFullAutoItem, "status" | "blockReason">): boolean {
	const status = (item.status ?? "").trim().toUpperCase();
	if (status === "QUARANTINED") return true;
	return status === "BLOCKED" && /^\[QUARANTINED\]/i.test((item.blockReason ?? "").trim());
}

function formatRemainingTime(deadlineAt: string, nowMs: number): string | null {
	const deadlineMs = Date.parse(deadlineAt);
	if (Number.isNaN(deadlineMs)) return null;
	const diffSeconds = Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
	const hours = Math.floor(diffSeconds / 3600);
	const minutes = Math.floor((diffSeconds % 3600) / 60);
	const seconds = diffSeconds % 60;
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function formatRoleConfig(config?: HarnessRoleConfig): string {
	if (!config || (!config.provider && !config.model)) {
		return "Mặc định";
	}
	const base = [config.provider, config.model].filter(Boolean).join(" / ");
	return config.effort ? `${base} (${config.effort})` : base;
}

function resolveRoleSummary(
	projectId: string,
	configs: HarnessRoleConfig[],
	runSummary?: Record<string, HarnessRoleConfig>,
): Array<{ label: string; value: string }> {
	const byRole = new Map<string, HarnessRoleConfig>();
	for (const cfg of configs) {
		const roleKey = normalizeHarnessRoleName(cfg.role);
		const isProjectMatch = cfg.scopeType === "PROJECT" && cfg.scopeId === projectId;
		const isAppMatch = cfg.scopeType === "APP";
		if (isProjectMatch) {
			byRole.set(roleKey, cfg);
		} else if (isAppMatch && !byRole.has(roleKey)) {
			byRole.set(roleKey, cfg);
		} else if (!byRole.has(roleKey)) {
			byRole.set(roleKey, cfg);
		}
	}

	const runByRole = new Map<string, HarnessRoleConfig>();
	if (runSummary) {
		for (const [rawKey, cfg] of Object.entries(runSummary)) {
			const normalized = normalizeHarnessRoleName(rawKey);
			if (normalized && cfg) {
				runByRole.set(normalized, cfg);
			}
		}
	}

	return ROLE_SLOTS.filter((slot) => {
		if (slot.key !== "RED_TEAM") return true;
		return Boolean(runByRole.has("RED_TEAM") || byRole.has("RED_TEAM"));
	}).map((slot) => {
		const fromRun = runByRole.get(slot.key);
		const fromConfig = byRole.get(slot.key);
		return {
			label: slot.label,
			value: formatRoleConfig(fromRun ?? fromConfig),
		};
	});
}

function isBatchActive(run?: HarnessFullAutoRun | null): run is HarnessFullAutoRun {
	return Boolean(run && (run.status === "RUNNING" || run.status === "STOPPING"));
}

export function HarnessFullAutoButton({ projectId }: { projectId: string }) {
	const [open, setOpen] = useState(false);
	const [hoursInput, setHoursInput] = useState(String(DEFAULT_TIMED_HOURS));
	const [integrationSessionId, setIntegrationSessionId] = useState("");
	const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
	const [nowMs, setNowMs] = useState(() => Date.now());
	const integrationSelectId = useId();

	const fullAutoQuery = useHarnessFullAuto(projectId);
	const { start, stop } = useHarnessFullAutoMutations(projectId);
	const roleConfigsQuery = useHarnessRoleConfigs({ enabled: Boolean(projectId) });
	const workspaceQuery = useWorkspaceQuery({ enabled: Boolean(projectId) });
	const grantsQuery = useHarnessGrants(Boolean(projectId));
	const dagSnapshotQuery = useHarnessStudioDagSnapshot(projectId, Boolean(projectId));
	const leasesQuery = useHarnessResourceLeases(projectId, Boolean(projectId));
	const runDag = useRunHarnessStudioDag(projectId);

	const projectSessions = useMemo(() => {
		const project = (workspaceQuery.data ?? []).find((ws) => ws.id === projectId);
		return project?.sessions ?? [];
	}, [workspaceQuery.data, projectId]);

	const grantApprovedWorkers = useMemo(() => {
		const grants = grantsQuery.data;
		if (!grants) return [];
		return projectSessions.filter((session) => {
			if (
				isOrchestratorSession(session) ||
				!sessionIsActive(session) ||
				session.kanbanColumn === "archive"
			) {
				return false;
			}
			const grant = grants.get(session.id);
			if (!grant) return false;
			return (
				grant.approvalStatus === "APPROVED_WAITING_RUN" || grant.approvalStatus === "RUNNING"
			);
		});
	}, [projectSessions, grantsQuery.data]);

	const grantApprovedWorkerIds = useMemo(
		() => grantApprovedWorkers.map((session) => session.id),
		[grantApprovedWorkers],
	);
	const harnessReviews = useHarnessReviews(
		grantApprovedWorkerIds,
		Boolean(projectId) && grantApprovedWorkerIds.length > 0,
	);

	const eligibleIntegrationSessions = useMemo(
		() =>
			grantApprovedWorkers.filter((session) => {
				const review = harnessReviews.get(session.id);
				const stage = effectiveReviewStage(review?.state);
				return (
					stage !== "QA_PASS" &&
					review?.state?.reviewStatus !== "QA_PASS" &&
					!review?.state?.escalationLocked
				);
			}),
		[grantApprovedWorkers, harnessReviews],
	);

	useEffect(() => {
		setIntegrationSessionId("");
		setSelectedSessionIds([]);
	}, [projectId]);

	const selectedIntegrationId = useMemo(
		() =>
			eligibleIntegrationSessions.some((session) => session.id === integrationSessionId)
				? integrationSessionId
				: "",
		[eligibleIntegrationSessions, integrationSessionId],
	);

	const effectiveSelectedSessionIds = useMemo(() => {
		if (selectedSessionIds.length === 0) return [];
		const eligibleIds = new Set(eligibleIntegrationSessions.map((session) => session.id));
		return selectedSessionIds.filter(
			(id) => eligibleIds.has(id) && id !== selectedIntegrationId,
		);
	}, [eligibleIntegrationSessions, selectedSessionIds, selectedIntegrationId]);

	const run = fullAutoQuery.data?.run ?? null;
	const active = isBatchActive(run);
	const stopping = run?.status === "STOPPING" || stop.isPending;
	const hasDeadline = Boolean(active && run?.mode === "timed" && run?.deadlineAt);

	const dagNodes = dagSnapshotQuery.data?.nodes ?? [];
	const leases =
		leasesQuery.data !== undefined
			? leasesQuery.data
			: (dagSnapshotQuery.data?.leases ?? []);
	const leaseNowMs = useLeaseExpiryNow(leases);
	const resolvedBatchId =
		dagSnapshotQuery.data?.batchId?.trim() || dagNodes[0]?.batchId?.trim() || "latest";
	const batchRun = dagSnapshotQuery.data?.batchRun;
	const batchRunStatus = dagSnapshotQuery.data?.batchRunStatus ?? batchRun?.status;
	const hasRunningDagNode =
		batchRunStatus === "RUNNING" || dagNodes.some((node) => node.status === "RUNNING");
	const quarantinedNodes = useMemo(
		() => dagNodes.filter((node) => node.status === "QUARANTINED"),
		[dagNodes],
	);
	const fullAutoItems = fullAutoQuery.data?.items ?? [];
	const quarantinedFullAutoItems = useMemo(
		() => fullAutoItems.filter(isQuarantinedFullAutoItem),
		[fullAutoItems],
	);
	const quarantinedEntries = useMemo(() => {
		const merged: Array<{ title: string; blockReason?: string }> = quarantinedNodes.map((node) => ({
			title: node.title,
			blockReason: node.blockReason,
		}));
		const seenSessions = new Set(
			quarantinedNodes.map((node) => node.sessionId?.trim()).filter(Boolean),
		);
		for (const item of quarantinedFullAutoItems) {
			const sid = item.sessionId?.trim();
			if (sid && seenSessions.has(sid)) continue;
			if (sid) seenSessions.add(sid);
			const matched = projectSessions.find((session) => session.id === item.sessionId);
			merged.push({
				title: matched?.title?.trim() || item.sessionId,
				blockReason: item.blockReason,
			});
		}
		return merged;
	}, [projectSessions, quarantinedFullAutoItems, quarantinedNodes]);
	const nonQuarantinedBlockedCount = Math.max(
		0,
		(run?.blockedCount ?? 0) - quarantinedFullAutoItems.length,
	);
	const dagQueue = useMemo(
		() => summarizeDagDependencyQueue(dagNodes, leases, projectSessions),
		[dagNodes, leases, projectSessions],
	);
	const dagPhases = useMemo(
		() => summarizeStudioDagPhases(dagNodes, dagSnapshotQuery.data?.currentPhase),
		[dagNodes, dagSnapshotQuery.data?.currentPhase],
	);
	const effectiveLeaseNowMs = Math.max(nowMs, leaseNowMs);
	const hardwareLeases = useMemo(
		() => summarizeHardwareMutexLeases(leases, effectiveLeaseNowMs),
		[leases, effectiveLeaseNowMs],
	);
	const activeDagPhase = useMemo(
		() =>
			dagPhases.find((p) => p.state === "BLOCKED") ??
			dagPhases.find((p) => p.state === "RUNNING") ??
			dagPhases.find((p) => p.state === "QUARANTINED") ??
			(dagNodes.length > 0
				? (dagPhases.find((p) => p.state === "PENDING") ?? dagPhases.at(-1))
				: undefined),
		[dagNodes.length, dagPhases],
	);
	const heldLeases = useMemo(
		() => hardwareLeases.filter((pill) => pill.held),
		[hardwareLeases],
	);

	const runIntegrationLabel = useMemo(() => {
		const id = run?.integrationSessionId?.trim();
		if (!id) return null;
		const matched = projectSessions.find((session) => session.id === id);
		return matched?.title?.trim() || id;
	}, [run?.integrationSessionId, projectSessions]);

	useEffect(() => {
		if (!hasDeadline) return;
		setNowMs(Date.now());
		const timer = setInterval(() => {
			setNowMs(Date.now());
		}, 1000);
		return () => clearInterval(timer);
	}, [hasDeadline, run?.deadlineAt]);

	const remainingText = useMemo(() => {
		if (!hasDeadline || !run?.deadlineAt) return null;
		return formatRemainingTime(run.deadlineAt, nowMs);
	}, [hasDeadline, run?.deadlineAt, nowMs]);

	const roleRows = useMemo(
		() => resolveRoleSummary(projectId, roleConfigsQuery.data ?? [], run?.roleSummary),
		[projectId, roleConfigsQuery.data, run?.roleSummary],
	);

	const parsedHours = Number(hoursInput);
	const validHours = Number.isFinite(parsedHours) && parsedHours > 0;
	const batchScope = {
		...(effectiveSelectedSessionIds.length ? { sessionIds: effectiveSelectedSessionIds } : {}),
		...(selectedIntegrationId ? { integrationSessionId: selectedIntegrationId } : {}),
	};

	const resetSelectionAndClose = () => {
		setOpen(false);
		setSelectedSessionIds([]);
		setIntegrationSessionId("");
	};

	const handleStartUntilDone = (openOnError = false) => {
		start.mutate(
			{ mode: "until_done", ...batchScope },
			{
				onSuccess: resetSelectionAndClose,
				...(openOnError ? { onError: () => setOpen(true) } : {}),
			},
		);
	};

	const handleStartTimed = () => {
		if (!validHours) return;
		start.mutate(
			{ mode: "timed", durationHours: parsedHours, ...batchScope },
			{
				onSuccess: resetSelectionAndClose,
			},
		);
	};

	const handleToggleSwitch = (checked: boolean) => {
		if (checked) {
			handleStartUntilDone(true);
		} else {
			stop.mutate(undefined, { onError: () => setOpen(true) });
		}
	};

	const mutationError =
		start.error instanceof Error
			? start.error.message
			: stop.error instanceof Error
				? stop.error.message
				: null;
	const dagRunError =
		(runDag.error instanceof Error ? runDag.error.message : null) ??
		(batchRun?.error?.trim() || null);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<div
				className="inline-flex items-center gap-1.5 rounded-(--radius-control) border border-border bg-surface px-2 py-0.5 text-xs text-foreground"
				data-testid={active ? "harness-full-auto-running" : "harness-full-auto-control"}
				title={mutationError ?? undefined}
			>
				<Zap
					className={`size-3.5 shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`}
					aria-hidden="true"
				/>
				<span className="font-medium">Full Auto</span>
				<Switch
					aria-label="Full Auto"
					checked={active}
					data-testid="harness-full-auto-switch"
					disabled={start.isPending || stopping}
					onCheckedChange={handleToggleSwitch}
				/>
				<HarnessStudioToolbarBadges
					activeDagPhase={activeDagPhase}
					quarantinedNodes={quarantinedEntries}
					heldLeases={heldLeases}
				/>
				{active && run ? (
					<>
						<span className="font-medium tabular-nums" data-testid="harness-full-auto-progress">
							{`${run.doneCount}/${run.totalCount}`}
						</span>
						{stopping ? (
							<span className="text-muted-foreground" data-testid="harness-full-auto-stopping">
								Đang dừng
							</span>
						) : null}
						{nonQuarantinedBlockedCount > 0 ? (
							<span className="text-warning">{nonQuarantinedBlockedCount} bị chặn</span>
						) : null}
						{remainingText ? (
							<span
								className="inline-flex items-center gap-1 text-muted-foreground tabular-nums"
								data-testid="harness-full-auto-remaining"
							>
								<Clock className="size-3 shrink-0" aria-hidden="true" />
								{remainingText}
							</span>
						) : null}
						{runIntegrationLabel ? (
							<span
								className="max-w-36 truncate text-muted-foreground"
								title={`Task tích hợp cuối: ${runIntegrationLabel}`}
								data-testid="harness-full-auto-integration-summary"
							>
								· Tích hợp: {runIntegrationLabel}
							</span>
						) : null}
					</>
				) : null}
				<PopoverTrigger asChild>
					<Button
						aria-label="Tùy chọn Full Auto"
						className="h-6 w-6 px-0"
						data-testid="harness-full-auto-trigger"
						size="xs"
						type="button"
						variant="quiet"
					>
						<ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
					</Button>
				</PopoverTrigger>
			</div>
			<PopoverContent align="end" className="w-96 p-3" data-testid="harness-full-auto-popover">
				<div className="flex flex-col gap-2.5">
					<div className="text-xs font-medium text-foreground">
						Chế độ Full Auto &amp; Studio DAG
					</div>

					<HarnessStudioDagPopoverSection
						hasRunningDagNode={hasRunningDagNode}
						dagPhases={dagPhases}
						hardwareLeases={hardwareLeases}
						dagQueue={dagQueue}
						runDagPending={runDag.isPending}
						dagRunError={dagRunError}
						onRunDag={() =>
							runDag.mutate({
								projectId,
								batchId: resolvedBatchId,
							})
						}
					/>

					{eligibleIntegrationSessions.length > 0 && (
						<fieldset disabled={start.isPending} className="min-w-0 space-y-1">
							<legend className="text-xs font-medium text-muted-foreground">
								Task trong lượt này
							</legend>
							<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
								<span>
									{effectiveSelectedSessionIds.length
										? `Đã chọn ${effectiveSelectedSessionIds.length} task`
										: "Toàn bộ task đủ điều kiện"}
								</span>
								{effectiveSelectedSessionIds.length > 0 && (
									<Button
										type="button"
										variant="link"
										size="xs"
										className="h-auto px-0 text-xs"
										onClick={() => setSelectedSessionIds([])}
									>
										Bỏ chọn
									</Button>
								)}
							</div>
							<div className="max-h-28 space-y-1 overflow-y-auto">
								{eligibleIntegrationSessions
									.filter((session) => session.id !== selectedIntegrationId)
									.map((session) => (
										<label
											key={session.id}
											className="flex items-center gap-2 text-xs text-foreground"
										>
											<input
												type="checkbox"
												checked={effectiveSelectedSessionIds.includes(session.id)}
												onChange={(event) => {
													const checked = event.target.checked;
													setSelectedSessionIds((ids) =>
														checked
															? [...ids.filter((id) => id !== session.id), session.id]
															: ids.filter((id) => id !== session.id),
													);
												}}
											/>
											<span className="truncate">{session.title?.trim() || session.id}</span>
										</label>
									))}
							</div>
						</fieldset>
					)}

					<div className="flex flex-col gap-1">
						<label
							htmlFor={integrationSelectId}
							className="text-xs font-medium text-muted-foreground"
						>
							Task tích hợp cuối
						</label>
						<select
							id={integrationSelectId}
							value={selectedIntegrationId}
							onChange={(event) => setIntegrationSessionId(event.target.value)}
							disabled={start.isPending}
							data-testid="harness-full-auto-integration-select"
							className="h-7 w-full rounded-(--radius-control) border border-border bg-background px-2 text-xs text-foreground"
						>
							<option value="">Không chọn</option>
							{eligibleIntegrationSessions.map((session) => (
								<option
									key={session.id}
									value={session.id}
									disabled={effectiveSelectedSessionIds.includes(session.id)}
								>
									{session.title?.trim() || session.id}
								</option>
							))}
						</select>
					</div>

					<Button
						type="button"
						size="sm"
						variant="secondary"
						className="w-full justify-start"
						disabled={start.isPending || active}
						onClick={() => handleStartUntilDone(false)}
						data-testid="harness-full-auto-until-done"
					>
						<Play className="size-3.5" aria-hidden="true" />
						<span>Đến khi xong</span>
					</Button>

					<div className="flex items-center gap-1.5 rounded-(--radius-control) border border-border bg-surface/60 p-1.5">
						<Clock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span className="text-xs text-foreground whitespace-nowrap">Chạy trong</span>
						<Input
							type="number"
							min={0.5}
							step="any"
							value={hoursInput}
							onChange={(event) => setHoursInput(event.target.value)}
							aria-label="Số giờ chạy Full Auto"
							data-testid="harness-full-auto-hours-input"
							className="h-7 w-16 px-2 text-center text-xs tabular-nums"
						/>
						<span className="text-xs text-muted-foreground">giờ</span>
						<Button
							type="button"
							size="xs"
							variant="secondary"
							className="ml-auto"
							disabled={start.isPending || active || !validHours}
							onClick={handleStartTimed}
							data-testid="harness-full-auto-timed-start"
						>
							Bắt đầu
						</Button>
					</div>

					{mutationError ? (
						<p role="alert" className="text-xs text-destructive" data-testid="harness-full-auto-error">
							{mutationError}
						</p>
					) : null}

					<div
						className="border-t border-border pt-2 text-xs"
						data-testid="harness-full-auto-roles"
					>
						<div className="mb-1 font-medium text-muted-foreground">Phân vai đã cấu hình</div>
						<div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
							{roleRows.map((row) => (
								<div key={row.label} className="contents">
									<span className="text-muted-foreground">{row.label}:</span>
									<span className="truncate text-right text-foreground">{row.value}</span>
								</div>
							))}
						</div>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	);
}
