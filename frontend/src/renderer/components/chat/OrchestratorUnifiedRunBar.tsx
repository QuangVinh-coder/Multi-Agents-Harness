import {
	Clock,
	Layers,
	MessageSquare,
	Package,
	Pause,
	SlidersHorizontal,
	Workflow,
	Zap,
} from "@/components/app-icons";
import type { HarnessUnifiedRunController } from "../../hooks/useHarnessUnifiedRunController";
import type { HarnessUnifiedRunMode, HarnessUnifiedRunPreset } from "../../lib/harness-grant-api";
import { cn } from "../../lib/utils";
import { HarnessWorkspaceContextBadge } from "../HarnessWorkspaceContextBadge";
import { Popover, PopoverTrigger } from "../ui/popover";
import { OrchestratorUnifiedRunConfigPopover } from "./OrchestratorUnifiedRunConfigPopover";

export type OrchestratorComposerMode = "chat" | HarnessUnifiedRunPreset;

const MODE_OPTIONS: ReadonlyArray<{
	value: OrchestratorComposerMode;
	label: string;
	hint: string;
	Icon: typeof MessageSquare;
}> = [
	{ value: "chat", label: "Chat", hint: "Trò chuyện bình thường với Orchestrator", Icon: MessageSquare },
	{ value: "quick", label: "Quick", hint: "Chạy nhanh Pha 3 cho các task đã Grant", Icon: Zap },
	{ value: "standard", label: "Standard", hint: "Chạy liền mạch Pha 1–4 từ Brief hoặc DAG sẵn", Icon: Layers },
	{ value: "full-studio", label: "Full Studio", hint: "Chạy đủ Pha 1–6 (Step hoặc Overnight)", Icon: Workflow },
];

export interface OrchestratorUnifiedRunBarProps {
	mode: OrchestratorComposerMode;
	onModeChange: (mode: OrchestratorComposerMode) => void;
	fullStudioRunMode: HarnessUnifiedRunMode;
	onFullStudioRunModeChange: (runMode: HarnessUnifiedRunMode) => void;
	configOpen: boolean;
	onConfigOpenChange: (open: boolean) => void;
	controller: HarnessUnifiedRunController;
	onOrchestratorRestarted?: (newSessionId: string) => void;
}

export function OrchestratorUnifiedRunBar({
	mode,
	onModeChange,
	fullStudioRunMode,
	onFullStudioRunModeChange,
	configOpen,
	onConfigOpenChange,
	controller,
	onOrchestratorRestarted,
}: OrchestratorUnifiedRunBarProps) {
	const isUnifiedMode = mode !== "chat";
	const isSubmitting = controller.start.isPending;
	const handleConfigOpenChange = (open: boolean) => {
		if (open) controller.refetchProjectPolicy();
		onConfigOpenChange(open);
	};

	return (
		<div
			data-composer-chrome=""
			data-testid="orchestrator-unified-mode-bar"
			className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border/70 pb-2 text-xs"
		>
			<div
				role="radiogroup"
				aria-label="Chế độ điều phối Orchestrator"
				className="inline-flex flex-wrap items-center gap-0.5 rounded-(--radius-control) border border-border/80 bg-surface/70 p-0.5"
			>
				{MODE_OPTIONS.map(({ value, label, hint, Icon }) => {
					const active = mode === value;
					return (
						<button
							key={value}
							type="button"
							role="radio"
							aria-checked={active}
							title={hint}
							disabled={isSubmitting}
							data-testid={`orchestrator-mode-${value}`}
							data-active={active ? "true" : undefined}
							onClick={() => onModeChange(value)}
							className={cn(
								"inline-flex h-6 items-center gap-1 rounded-[calc(var(--radius-control)-2px)] px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50",
								active
									? value === "chat"
										? "bg-background text-foreground shadow-xs ring-1 ring-border"
										: "bg-sky-600/15 text-sky-950 ring-1 ring-sky-600/45 dark:bg-sky-500/20 dark:text-sky-100 dark:ring-sky-400/50"
									: "text-muted-foreground hover:bg-background/60 hover:text-foreground",
							)}
						>
							<Icon className="size-3 shrink-0" aria-hidden="true" />
							<span>{label}</span>
						</button>
					);
				})}
			</div>

			<div className="flex flex-wrap items-center gap-1.5">
				{mode === "full-studio" ? (
					<div
						role="radiogroup"
						aria-label="Nhịp vận hành Full Studio"
						data-testid="orchestrator-full-studio-run-mode"
						className="inline-flex items-center gap-0.5 rounded-(--radius-control) border border-border/80 bg-surface/70 p-0.5"
					>
						<button
							type="button"
							role="radio"
							aria-checked={fullStudioRunMode === "step"}
							disabled={isSubmitting}
							data-testid="orchestrator-run-mode-step"
							data-active={fullStudioRunMode === "step" ? "true" : undefined}
							onClick={() => onFullStudioRunModeChange("step")}
							className={cn(
								"inline-flex h-5.5 items-center gap-1 rounded-[calc(var(--radius-control)-2px)] px-2 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50",
								fullStudioRunMode === "step"
									? "bg-sky-600/15 text-sky-950 ring-1 ring-sky-600/45 dark:bg-sky-500/20 dark:text-sky-100 dark:ring-sky-400/50"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							<Pause className="size-2.5 shrink-0" aria-hidden="true" />
							<span>Step</span>
						</button>
						<button
							type="button"
							role="radio"
							aria-checked={fullStudioRunMode === "unattended"}
							disabled={isSubmitting}
							data-testid="orchestrator-run-mode-unattended"
							data-active={fullStudioRunMode === "unattended" ? "true" : undefined}
							onClick={() => onFullStudioRunModeChange("unattended")}
							className={cn(
								"inline-flex h-5.5 items-center gap-1 rounded-[calc(var(--radius-control)-2px)] px-2 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50",
								fullStudioRunMode === "unattended"
									? "bg-violet-600/15 text-violet-950 ring-1 ring-violet-600/45 dark:bg-violet-500/20 dark:text-violet-100 dark:ring-violet-400/50"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							<Clock className="size-2.5 shrink-0" aria-hidden="true" />
							<span>Overnight</span>
						</button>
					</div>
				) : null}

				{controller.projectPolicy ? (
					<HarnessWorkspaceContextBadge
						policy={controller.projectPolicy}
						projectId={controller.projectId || undefined}
						disableModeSwitch={controller.isActive}
						restartSource="restart"
						onOrchestratorRestarted={onOrchestratorRestarted}
						onRefresh={controller.refetchProjectPolicy}
						isRefreshing={controller.isPolicyFetching}
						testId="orchestrator-workspace-context-badge"
						side="top"
						align="end"
					/>
				) : null}

				{isUnifiedMode ? (
					<Popover open={configOpen} onOpenChange={handleConfigOpenChange}>
						<PopoverTrigger asChild>
							<button
								type="button"
								disabled={isSubmitting}
								aria-label="Cấu hình Unified Run"
								data-testid="orchestrator-unified-config-trigger"
								className="inline-flex h-6 items-center gap-1 rounded-(--radius-control) border border-border bg-surface/80 px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50"
							>
								<SlidersHorizontal className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
								<span>Cấu hình</span>
								{controller.activePackId ? (
									<span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-muted-foreground">
										<Package className="size-2.5 shrink-0" aria-hidden="true" />
										{controller.packId || controller.activePackId}
									</span>
								) : null}
							</button>
						</PopoverTrigger>
						<OrchestratorUnifiedRunConfigPopover
							mode={mode}
							fullStudioRunMode={fullStudioRunMode}
							packsData={controller.packsData}
							projectId={controller.projectId || undefined}
							projectPolicy={controller.projectPolicy}
							disableModeSwitch={controller.isActive}
							onOrchestratorRestarted={onOrchestratorRestarted}
							onRefreshProjectPolicy={controller.refetchProjectPolicy}
							isPolicyFetching={controller.isPolicyFetching}
							packId={controller.packId}
							onPackIdChange={controller.setPackId}
							batchIdInput={controller.batchIdInput}
							onBatchIdInputChange={controller.setBatchIdInput}
							maxParallelInput={controller.maxParallelInput}
							onMaxParallelInputChange={controller.setMaxParallelInput}
							hoursInput={controller.hoursInput}
							onHoursInputChange={controller.setHoursInput}
							maxRepairInput={controller.maxRepairInput}
							onMaxRepairInputChange={controller.setMaxRepairInput}
							maxTokenBudgetInput={controller.maxTokenBudgetInput}
							onMaxTokenBudgetInputChange={controller.setMaxTokenBudgetInput}
							quarantineOnStuck={controller.quarantineOnStuck}
							onQuarantineOnStuckChange={controller.setQuarantineOnStuck}
							eligibleSessions={controller.eligibleSessions}
							selectedSessionIds={controller.selectedSessionIds}
							onToggleSession={controller.toggleSession}
							onClearSelectedSessions={controller.clearSelectedSessions}
							selectedIntegrationId={controller.selectedIntegrationId}
							onIntegrationChange={controller.setIntegrationSessionId}
							roleRows={controller.roleRows}
							heldLeases={controller.heldLeases}
							isSubmitting={isSubmitting}
						/>
					</Popover>
				) : null}
			</div>
		</div>
	);
}
