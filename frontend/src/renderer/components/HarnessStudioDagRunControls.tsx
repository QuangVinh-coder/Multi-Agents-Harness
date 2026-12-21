import { useEffect, useMemo, useState } from "react";
import {
	ArrowRight,
	Check,
	CircleDashed,
	Cpu,
	GitBranch,
	Lock,
	Play,
	ShieldAlert,
	TriangleAlert,
} from "@/components/app-icons";
import { useWorkspaceQuery } from "../hooks/useWorkspaceQuery";
import {
	computeDagWaitingBySession,
	studioGuildInfo,
	summarizeHardwareMutexLeases,
	summarizeStudioDagPhases,
	useHarnessFullAuto,
	useHarnessProjectPolicy,
	useHarnessResourceLeases,
	useHarnessReviews,
	useHarnessStudioDagSnapshot,
	useRunHarnessStudioDag,
	type HardwareMutexPillSummary,
	type HarnessFullAutoRun,
	type HarnessResourceLease,
	type StudioDagPhaseState,
	type StudioDagPhaseSummary,
	type StudioDagQueueEntry,
} from "../lib/harness-grant-api";
import { isOrchestratorSession, sessionIsActive } from "../types/workspace";
import { Button } from "./ui/button";

const MAX_LEASE_TIMEOUT_MS = 2_147_483_000;

export function useLeaseExpiryNow(leases: ReadonlyArray<HarnessResourceLease>): number {
	const [nowMs, setNowMs] = useState(() => Date.now());

	const nextExpiryMs = useMemo(() => {
		let earliest = Number.POSITIVE_INFINITY;
		for (const lease of leases) {
			if (!lease.holderSessionId?.trim() || !lease.expiresAt) continue;
			const exp = Date.parse(lease.expiresAt);
			if (!Number.isNaN(exp) && exp > nowMs && exp < earliest) {
				earliest = exp;
			}
		}
		return Number.isFinite(earliest) ? earliest : null;
	}, [leases, nowMs]);

	useEffect(() => {
		if (nextExpiryMs === null) return;
		const delay = nextExpiryMs - Date.now();
		if (delay <= 0) {
			setNowMs(Date.now());
			return;
		}
		if (delay > MAX_LEASE_TIMEOUT_MS) return;
		const timer = setTimeout(() => {
			setNowMs(Date.now());
		}, delay + 50);
		return () => clearTimeout(timer);
	}, [nextExpiryMs]);

	return nowMs;
}

function isBatchActive(run?: HarnessFullAutoRun | null): run is HarnessFullAutoRun {
	return Boolean(run && (run.status === "RUNNING" || run.status === "STOPPING"));
}

export const QUARANTINED_BADGE_CLASSES =
	"border-rose-600/50 bg-amber-500/15 text-rose-950 dark:border-amber-400/55 dark:bg-rose-500/20 dark:text-amber-100";

export function StudioQuarantinedBadge({
	count,
	reason,
	testId,
	title,
}: {
	count?: number;
	reason?: string;
	testId?: string;
	title?: string;
}) {
	return (
		<span
			className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none ${QUARANTINED_BADGE_CLASSES}`}
			data-testid={testId}
			data-node-status="QUARANTINED"
			title={title ?? reason}
		>
			<ShieldAlert className="size-2.5 shrink-0" aria-hidden="true" />
			<span>{typeof count === "number" ? `QUARANTINED · ${count}` : "QUARANTINED"}</span>
		</span>
	);
}

export function dagPhasePillClass(state: StudioDagPhaseState): string {
	switch (state) {
		case "DONE":
			return "border-emerald-600/40 bg-emerald-500/15 text-emerald-950 dark:border-emerald-400/40 dark:text-emerald-200";
		case "RUNNING":
			return "border-sky-600/45 bg-sky-500/15 text-sky-950 dark:border-sky-400/45 dark:text-sky-200";
		case "QUARANTINED":
			return QUARANTINED_BADGE_CLASSES;
		case "BLOCKED":
			return "border-rose-600/45 bg-rose-500/15 text-rose-950 dark:border-rose-400/45 dark:text-rose-200";
		case "PENDING":
			return "border-amber-600/40 bg-amber-500/10 text-amber-950 dark:border-amber-400/40 dark:text-amber-200";
		case "IDLE":
			return "border-border bg-background/70 text-muted-foreground";
	}
}

function dagPhaseIcon(state: StudioDagPhaseState) {
	switch (state) {
		case "DONE":
			return <Check className="size-3 shrink-0" aria-hidden="true" />;
		case "RUNNING":
			return (
				<span
					className="size-2 shrink-0 rounded-full bg-sky-600 dark:bg-sky-400"
					aria-hidden="true"
				/>
			);
		case "QUARANTINED":
			return <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />;
		case "BLOCKED":
			return <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />;
		default:
			return <CircleDashed className="size-3 shrink-0 opacity-70" aria-hidden="true" />;
	}
}

export function HardwareLeasePill({ pill }: { pill: HardwareMutexPillSummary }) {
	const isBranch = pill.slotId === "branch";
	return (
		<span
			className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none ${
				pill.held
					? "border-amber-500/45 bg-amber-500/15 text-amber-900 dark:text-amber-200"
					: "border-border bg-background/70 text-muted-foreground"
			}`}
			data-testid={`studio-lease-pill-${pill.slotId}`}
			data-lease-held={pill.held ? "true" : "false"}
			title={
				pill.held
					? `${pill.label} đang khóa bởi ${pill.detail || pill.lease?.holderSessionId || "session"}`
					: `${pill.label}: sẵn sàng`
			}
		>
			{pill.held ? (
				<Lock className="size-2.5 shrink-0" aria-hidden="true" />
			) : isBranch ? (
				<GitBranch className="size-2.5 shrink-0 opacity-70" aria-hidden="true" />
			) : (
				<Cpu className="size-2.5 shrink-0 opacity-70" aria-hidden="true" />
			)}
			<span>{pill.label}</span>
			{pill.held && pill.detail ? (
				<span className="max-w-20 truncate opacity-85">· {pill.detail}</span>
			) : null}
		</span>
	);
}

export function StudioDagPhaseChip({ phase }: { phase: StudioDagPhaseSummary }) {
	return (
		<span
			className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none ${dagPhasePillClass(phase.state)}`}
			data-testid={`studio-dag-phase-${phase.phaseNo}`}
			data-phase-state={phase.state}
		>
			{dagPhaseIcon(phase.state)}
			<span>{phase.label}</span>
			{phase.totalCount > 0 ? (
				<span className="font-mono text-[10px] tabular-nums opacity-85">
					{phase.doneCount}/{phase.totalCount}
					{phase.quarantinedCount > 0 ? ` · ${phase.quarantinedCount}Q` : ""}
				</span>
			) : null}
		</span>
	);
}

export function HarnessStudioDagToolbar({ projectId }: { projectId: string }) {
	const dagSnapshotQuery = useHarnessStudioDagSnapshot(projectId, Boolean(projectId));
	const leasesQuery = useHarnessResourceLeases(projectId, Boolean(projectId));
	const policyQuery = useHarnessProjectPolicy(projectId, Boolean(projectId));
	const fullAutoQuery = useHarnessFullAuto(projectId, Boolean(projectId));
	const workspaceQuery = useWorkspaceQuery({ enabled: Boolean(projectId) });
	const runDag = useRunHarnessStudioDag(projectId);

	const projectSessions = useMemo(() => {
		const project = (workspaceQuery.data ?? []).find((ws) => ws.id === projectId);
		return project?.sessions ?? [];
	}, [projectId, workspaceQuery.data]);

	const activeWorkerIds = useMemo(
		() =>
			projectSessions
				.filter((s) => !isOrchestratorSession(s) && sessionIsActive(s))
				.map((s) => s.id),
		[projectSessions],
	);
	const harnessReviews = useHarnessReviews(
		activeWorkerIds,
		Boolean(projectId) && activeWorkerIds.length > 0,
	);

	const highestActiveReviewPhase = useMemo(() => {
		let maxPhase = dagSnapshotQuery.data?.currentPhase ?? 0;
		for (const snap of harnessReviews.values()) {
			const cp = snap?.state?.currentPhase ?? 0;
			if (cp > maxPhase) maxPhase = cp;
		}
		return maxPhase || undefined;
	}, [dagSnapshotQuery.data?.currentPhase, harnessReviews]);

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
	const dagRunError =
		(runDag.error instanceof Error ? runDag.error.message : null) ??
		(batchRun?.error?.trim() || null);
	const quarantinedNodes = useMemo(
		() => dagNodes.filter((node) => node.status === "QUARANTINED"),
		[dagNodes],
	);
	const phases = useMemo(
		() => summarizeStudioDagPhases(dagNodes, highestActiveReviewPhase),
		[dagNodes, highestActiveReviewPhase],
	);
	const leasePills = useMemo(
		() => summarizeHardwareMutexLeases(leases, leaseNowMs),
		[leases, leaseNowMs],
	);
	const waitingMap = useMemo(
		() => computeDagWaitingBySession(dagNodes, leases, projectSessions),
		[dagNodes, leases, projectSessions],
	);

	const hasStudioActivity =
		dagNodes.length > 0 ||
		leasePills.some((pill) => pill.held) ||
		isBatchActive(fullAutoQuery.data?.run) ||
		batchRunStatus === "RUNNING" ||
		batchRunStatus === "FAILED" ||
		Boolean(dagRunError) ||
		policyQuery.data?.autonomyMode === "ZERO_TOUCH_DEV_LEASE" ||
		policyQuery.data?.verificationProfile === "unity-3d-studio";

	if (!hasStudioActivity) {
		return null;
	}

	return (
		<div
			className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs"
			data-testid="harness-studio-dag-bar"
		>
			<div className="flex flex-wrap items-center gap-1" data-testid="studio-dag-phases-strip">
				{phases.map((phase, idx) => (
					<div key={phase.phaseNo} className="inline-flex items-center gap-1">
						<StudioDagPhaseChip phase={phase} />
						{idx < phases.length - 1 ? (
							<ArrowRight
								className="size-3 shrink-0 text-muted-foreground/60"
								aria-hidden="true"
							/>
						) : null}
					</div>
				))}
				{quarantinedNodes.length > 0 ? (
					<StudioQuarantinedBadge
						count={quarantinedNodes.length}
						testId="studio-dag-quarantined-count"
						title={quarantinedNodes
							.map((n) => `${n.title}: ${n.blockReason || "Đã cách ly sau CTO recovery"}`)
							.join("\n")}
					/>
				) : null}
				{waitingMap.size > 0 ? (
					<span
						className="ml-1 inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums"
						data-testid="studio-dag-waiting-count"
						title={Array.from(waitingMap.entries())
							.map(([sid, dep]) => `${sid}: Chờ ${dep}`)
							.join("\n")}
					>
						{waitingMap.size} chờ phụ thuộc
					</span>
				) : null}
			</div>

			<div
				className="flex flex-wrap items-center gap-1.5"
				data-testid="studio-hardware-leases-strip"
			>
				{leasePills.map((pill) => (
					<HardwareLeasePill key={pill.slotId} pill={pill} />
				))}
				{dagNodes.length > 0 ? (
					<Button
						type="button"
						size="xs"
						variant="secondary"
						data-testid="toolbar-run-studio-dag-btn"
						disabled={runDag.isPending || hasRunningDagNode}
						onClick={() =>
							runDag.mutate({
								projectId,
								batchId: resolvedBatchId,
							})
						}
					>
						<Play className="size-3" aria-hidden="true" />
						<span>{runDag.isPending || hasRunningDagNode ? "Đang chạy DAG…" : "Run Studio DAG"}</span>
					</Button>
				) : null}
			</div>
			{dagRunError ? (
				<p
					role="alert"
					className="w-full text-[11px] text-destructive"
					data-testid="toolbar-studio-dag-error"
				>
					{dagRunError}
				</p>
			) : null}
		</div>
	);
}

export function HarnessStudioToolbarBadges({
	activeDagPhase,
	quarantinedNodes,
	heldLeases,
}: {
	activeDagPhase?: StudioDagPhaseSummary;
	quarantinedNodes: ReadonlyArray<{ title: string; blockReason?: string }>;
	heldLeases: ReadonlyArray<HardwareMutexPillSummary>;
}) {
	return (
		<>
			{activeDagPhase ? (
				<span
					className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none ${dagPhasePillClass(activeDagPhase.state)}`}
					data-testid="harness-toolbar-dag-phase"
				>
					{activeDagPhase.label}
				</span>
			) : null}
			{quarantinedNodes.length > 0 ? (
				<StudioQuarantinedBadge
					count={quarantinedNodes.length}
					testId="harness-toolbar-quarantined"
					title={quarantinedNodes
						.map((n) => `${n.title}: ${n.blockReason || "Đã cách ly"}`)
						.join("\n")}
				/>
			) : null}
			{heldLeases.length > 0 ? (
				<span
					className="inline-flex items-center gap-1 rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-amber-900 dark:text-amber-200"
					data-testid="harness-toolbar-active-leases"
					title={heldLeases.map((l) => `${l.label}: ${l.detail ?? "locked"}`).join(", ")}
				>
					<Lock className="size-2.5 shrink-0" aria-hidden="true" />
					<span>
						{heldLeases.length === 1 ? heldLeases[0]!.label : `${heldLeases.length} locks`}
					</span>
				</span>
			) : null}
		</>
	);
}

export function HarnessStudioDagPopoverSection({
	hasRunningDagNode,
	dagPhases,
	hardwareLeases,
	dagQueue,
	runDagPending,
	dagRunError,
	onRunDag,
}: {
	hasRunningDagNode: boolean;
	dagPhases: StudioDagPhaseSummary[];
	hardwareLeases: HardwareMutexPillSummary[];
	dagQueue: StudioDagQueueEntry[];
	runDagPending: boolean;
	dagRunError: string | null;
	onRunDag: () => void;
}) {
	return (
		<div
			className="space-y-1.5 rounded-(--radius-control) border border-border bg-surface/60 p-2"
			data-testid="harness-popover-studio-dag"
		>
			<div className="flex items-center justify-between gap-2">
				<div className="text-[11px] font-medium text-muted-foreground">
					Tiến trình 6-Phase Studio DAG
				</div>
				<Button
					type="button"
					size="xs"
					variant="secondary"
					data-testid="harness-run-studio-dag-btn"
					disabled={runDagPending || hasRunningDagNode}
					onClick={onRunDag}
				>
					<Play className="size-3" aria-hidden="true" />
					<span>{runDagPending || hasRunningDagNode ? "Đang chạy DAG…" : "Run Studio DAG"}</span>
				</Button>
			</div>
			<div className="flex flex-wrap gap-1">
				{dagPhases.map((phase) => (
					<StudioDagPhaseChip key={phase.phaseNo} phase={phase} />
				))}
			</div>
			<div
				className="flex flex-wrap items-center gap-1 pt-1"
				data-testid="harness-popover-hardware-leases"
			>
				{hardwareLeases.map((pill) => (
					<HardwareLeasePill key={pill.slotId} pill={pill} />
				))}
			</div>
			{dagQueue.length > 0 ? (
				<div
					className="space-y-1 border-t border-border pt-1.5"
					data-testid="harness-popover-dag-queue"
				>
					<div className="flex items-center justify-between gap-2 text-[10px] font-medium text-muted-foreground">
						<span>Hàng đợi DAG &amp; Node cách ly</span>
						<span className="font-mono tabular-nums">{dagQueue.length}</span>
					</div>
					<ul className="max-h-32 space-y-1 overflow-y-auto">
						{dagQueue.map((entry) => {
							const guild = studioGuildInfo(entry.guildId);
							return (
								<li
									key={entry.nodeId}
									className="space-y-0.5 rounded border border-border bg-background/70 px-2 py-1 text-[11px]"
									data-testid={`studio-dag-queue-item-${entry.nodeId}`}
								>
									<div className="flex items-center justify-between gap-1.5">
										<span className="min-w-0 flex-1 truncate font-medium text-foreground">
											{guild ? (
												<span className="mr-1 font-mono text-[10px] text-muted-foreground">
													[{guild.code}]
												</span>
											) : null}
											{entry.title}
										</span>
										{entry.status === "QUARANTINED" ? (
											<StudioQuarantinedBadge
												testId={`studio-dag-node-quarantined-${entry.nodeId}`}
												title={entry.blockReason}
											/>
										) : entry.status === "BLOCKED" || entry.status === "FAILED" ? (
											<span className="rounded border border-rose-600/45 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-950 dark:border-rose-400/45 dark:text-rose-200">
												{entry.status}
											</span>
										) : entry.status === "RUNNING" ? (
											<span className="rounded border border-sky-600/45 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-950 dark:border-sky-400/45 dark:text-sky-200">
												RUNNING
											</span>
										) : (
											<span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
												{entry.status}
											</span>
										)}
									</div>
									{entry.blockReason ? (
										<p className="break-words text-[10px] text-rose-950 dark:text-amber-200">
											{entry.blockReason}
										</p>
									) : entry.waitingReason ? (
										<p className="truncate font-mono text-[10px] text-muted-foreground">
											{entry.waitingReason}
										</p>
									) : null}
								</li>
							);
						})}
					</ul>
				</div>
			) : null}
			{dagRunError ? (
				<p
					role="alert"
					className="text-[11px] text-destructive"
					data-testid="harness-studio-dag-error"
				>
					{dagRunError}
				</p>
			) : null}
		</div>
	);
}
