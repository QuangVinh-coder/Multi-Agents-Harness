import { Activity, AlertTriangle, CircleStop, Clock, Lock, Package, Play } from "@/components/app-icons";
import type { HarnessUnifiedRunController } from "../../hooks/useHarnessUnifiedRunController";
import { folderQueueText, folderWaitText, noWorkBranchText } from "../../lib/harness-workplace";
import { HarnessBatchTracePanel } from "../HarnessBatchTracePanel";
import {
	StudioQuarantinedBadge,
	UnifiedPresetBadge,
	UnifiedRunModeBadge,
	UnifiedRunStatusBadge,
} from "../HarnessStudioSharedBadges";
import { HarnessTaskUndoCard } from "../HarnessTaskUndoCard";
import { HarnessPlaceLabel } from "../HarnessPlaceLabel";
import { isWritingRefused } from "../HarnessWorkspaceContextBadge";
import type { OrchestratorComposerMode } from "./OrchestratorUnifiedRunBar";
import { Button } from "../ui/button";
import { CloseButton } from "../ui/close-button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";

export interface OrchestratorUnifiedRunStatusStripProps {
	mode?: OrchestratorComposerMode;
	controller: HarnessUnifiedRunController;
	onOpenTrace: () => void;
}

/**
 * Live Unified Run status strip placed in ChatComposer's `composerNotice` slot.
 * Intentionally omits `data-composer-notice` so styles.css does not style it as a destructive error box.
 */
export function OrchestratorUnifiedRunStatusStrip({
	mode = "chat",
	controller,
	onOpenTrace,
}: OrchestratorUnifiedRunStatusStripProps) {
	const {
		projectPolicy,
		workplace,
		place,
		latestRun,
		isActive,
		isPausedStep,
		isStopping,
		remainingText,
		heldLeases,
		activePackId,
		continueRun,
		stop,
		actionError,
	} = controller;

	const refusedPlace = mode !== "chat" && isWritingRefused(projectPolicy, workplace) ? place : undefined;
	const hasRunSummary = Boolean(latestRun || heldLeases.length > 0);
	const waitingText = folderQueueText(workplace) || (latestRun?.waitingFor ? folderWaitText(latestRun.waitingFor) : "");
	if (!hasRunSummary && !refusedPlace && !waitingText) return null;

	const doneNodes = Array.isArray(latestRun?.doneNodes) ? latestRun.doneNodes : [];
	const quarantinedNodes = Array.isArray(latestRun?.quarantinedNodes) ? latestRun.quarantinedNodes : [];
	const progressText = latestRun
		? latestRun.totalNodes > 0
			? `${doneNodes.length}/${latestRun.totalNodes}`
			: `Pha ${latestRun.currentPhase}`
		: null;
	const showModeBadge = latestRun?.preset.trim().toLowerCase() === "full-studio";

	return (
		<div className="mx-auto mb-2 flex w-[calc(100%-2rem)] flex-col gap-1.5">
			{refusedPlace ? (
				<div
					role="alert"
					data-testid="orchestrator-in-place-branch-warning"
					className="flex items-start gap-2 rounded-(--radius-control) border border-amber-600/50 bg-amber-500/15 px-2.5 py-1.5 text-[11px] leading-snug text-amber-950 shadow-xs dark:border-amber-400/50 dark:bg-amber-500/20 dark:text-amber-100"
				>
					<AlertTriangle
						className="mt-0.5 size-3.5 shrink-0 text-amber-700 dark:text-amber-300"
						aria-hidden="true"
					/>
					<p className="min-w-0 break-words">{noWorkBranchText(refusedPlace)}</p>
				</div>
			) : null}

			{waitingText ? (
				<div
					role="status"
					data-testid="orchestrator-folder-queue"
					className="flex items-start gap-2 rounded-(--radius-control) border border-border bg-surface/95 px-2.5 py-1.5 text-[11px] leading-snug text-foreground"
				>
					<Clock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
					<p className="min-w-0 break-words">{waitingText}</p>
				</div>
			) : null}

			{hasRunSummary ? (
				<div
					className="flex flex-col gap-1 rounded-(--radius-control) border border-border bg-surface/95 px-2.5 py-1.5 text-xs text-foreground shadow-xs"
					data-testid={isActive ? "orchestrator-unified-run-active" : "orchestrator-unified-status-strip"}
				>
			<div className="flex flex-wrap items-center justify-between gap-1.5">
				<div className="flex min-w-0 flex-wrap items-center gap-1.5">
					{activePackId ? (
						<span
							className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground"
							data-testid="orchestrator-unified-pack-badge"
							title={`Domain Pack hiệu lực: ${activePackId}`}
						>
							<Package className="size-3 shrink-0" aria-hidden="true" />
							<span>{activePackId}</span>
						</span>
					) : null}

					{latestRun ? (
						<>
							<UnifiedPresetBadge preset={latestRun.preset} testId="orchestrator-unified-preset-badge" />
							{showModeBadge ? (
								<UnifiedRunModeBadge runMode={latestRun.runMode} testId="orchestrator-unified-mode-badge" />
							) : null}
							<UnifiedRunStatusBadge
								status={latestRun.status}
								pausedAtPhase={latestRun.pausedAtPhase}
								testId="orchestrator-unified-status-badge"
							/>
							{progressText ? (
								<span
									className="font-mono text-[11px] font-medium tabular-nums text-foreground"
									data-testid="orchestrator-unified-progress"
								>
									{progressText}
								</span>
							) : null}
							{quarantinedNodes.length > 0 ? (
								<StudioQuarantinedBadge
									count={quarantinedNodes.length}
									testId="orchestrator-unified-quarantined-badge"
								/>
							) : null}
							{remainingText ? (
								<span
									className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground tabular-nums"
									data-testid="orchestrator-unified-remaining"
								>
									<Clock className="size-3 shrink-0" aria-hidden="true" />
									{remainingText}
								</span>
							) : null}
						</>
					) : null}

					{heldLeases.length > 0 ? (
						<span
							className="inline-flex items-center gap-1 rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-900 dark:text-amber-200"
							data-testid="orchestrator-unified-active-leases"
							title={heldLeases.map((lease) => `${lease.label}: ${lease.detail ?? "locked"}`).join(", ")}
						>
							<Lock className="size-2.5 shrink-0" aria-hidden="true" />
							<span>{heldLeases.length === 1 ? heldLeases[0]!.label : `${heldLeases.length} locks`}</span>
						</span>
					) : null}
				</div>

				<div className="flex shrink-0 items-center gap-1">
					{isPausedStep && latestRun ? (
						<Button
							type="button"
							size="xs"
							variant="accent"
							data-testid="orchestrator-unified-continue-btn"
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
							data-testid="orchestrator-unified-stop-btn"
							disabled={isStopping}
							onClick={() => stop.mutate(latestRun.batchId)}
						>
							<CircleStop className="size-3" aria-hidden="true" />
							<span>{isStopping ? "Đang dừng" : "Dừng"}</span>
						</Button>
					) : null}

					{latestRun ? (
						<Button
							type="button"
							size="xs"
							variant="quiet"
							data-testid="orchestrator-unified-trace-btn"
							aria-label="Mở Batch Trace"
							onClick={onOpenTrace}
						>
							<Activity className="size-3" aria-hidden="true" />
							<span>Trace</span>
						</Button>
					) : null}
				</div>
			</div>

			{place ? <HarnessPlaceLabel place={place} testId="orchestrator-unified-place" /> : null}

			{actionError ? (
				<p
					role="alert"
					data-testid="orchestrator-unified-status-error"
					className="text-[11px] leading-snug text-rose-800 dark:text-rose-200"
				>
					{actionError}
				</p>
			) : null}

			{latestRun ? (
				<HarnessTaskUndoCard projectId={controller.projectId} batchId={latestRun.batchId} run={latestRun} />
			) : null}
				</div>
			) : null}
		</div>
	);
}

/**
 * The Trace sheet of the orchestrator's screen: the timeline of the chosen run and above it the tasks this run undid, with
 * the Owner's buttons to restore them, do them again, or have them checked.
 */
export function OrchestratorUnifiedRunTraceSheet({
	open,
	onOpenChange,
	controller,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	controller: HarnessUnifiedRunController;
}) {
	if (!controller.projectId) return null;
	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent
				side="right"
				showCloseButton={false}
				className="w-full max-w-2xl gap-0 p-0 sm:max-w-2xl"
				data-testid="orchestrator-unified-trace-drawer"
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
						projectId={controller.projectId}
						batchId={controller.effectiveTraceBatchId}
						run={controller.selectedTraceRun}
						runs={controller.runs}
						onSelectBatchId={controller.setSelectedTraceBatchId}
						showTaskUndos
					/>
				</div>
			</SheetContent>
		</Sheet>
	);
}
