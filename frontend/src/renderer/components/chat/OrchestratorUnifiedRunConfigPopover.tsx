import { useId } from "react";
import { Clock, Lock, Package } from "@/components/app-icons";
import type {
	HardwareMutexPillSummary,
	HarnessProjectPolicy,
	HarnessUnifiedRunMode,
	HarnessUnifiedRunPreset,
	ProjectHarnessPacksResponse,
} from "../../lib/harness-grant-api";
import type { WorkspaceSession } from "../../types/workspace";
import { HarnessWorkspaceDetailsBlock } from "../HarnessWorkspaceContextBadge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { PopoverContent } from "../ui/popover";

export interface OrchestratorUnifiedRunConfigPopoverProps {
	mode: HarnessUnifiedRunPreset;
	fullStudioRunMode: HarnessUnifiedRunMode;
	packsData?: ProjectHarnessPacksResponse;
	projectId?: string;
	projectPolicy?: HarnessProjectPolicy;
	disableModeSwitch?: boolean;
	onOrchestratorRestarted?: (newSessionId: string) => void;
	onRefreshProjectPolicy?: () => void;
	isPolicyFetching?: boolean;
	packId: string;
	onPackIdChange: (packId: string) => void;
	batchIdInput: string;
	onBatchIdInputChange: (value: string) => void;
	maxParallelInput: string;
	onMaxParallelInputChange: (value: string) => void;
	hoursInput: string;
	onHoursInputChange: (value: string) => void;
	maxRepairInput: string;
	onMaxRepairInputChange: (value: string) => void;
	maxTokenBudgetInput: string;
	onMaxTokenBudgetInputChange: (value: string) => void;
	quarantineOnStuck: boolean;
	onQuarantineOnStuckChange: (checked: boolean) => void;
	eligibleSessions: WorkspaceSession[];
	selectedSessionIds: string[];
	onToggleSession: (sessionId: string, checked: boolean) => void;
	onClearSelectedSessions: () => void;
	selectedIntegrationId: string;
	onIntegrationChange: (sessionId: string) => void;
	roleRows: Array<{ label: string; value: string }>;
	heldLeases: HardwareMutexPillSummary[];
	isSubmitting: boolean;
}

const MODE_TITLES: Record<HarnessUnifiedRunPreset, string> = {
	quick: "Cấu hình Quick (Pha 3)",
	standard: "Cấu hình Standard (Pha 1–4)",
	"full-studio": "Cấu hình Full Studio (Pha 1–6)",
};

export function OrchestratorUnifiedRunConfigPopover({
	mode,
	fullStudioRunMode,
	packsData,
	projectId,
	projectPolicy,
	disableModeSwitch = false,
	onOrchestratorRestarted,
	onRefreshProjectPolicy,
	isPolicyFetching = false,
	packId,
	onPackIdChange,
	batchIdInput,
	onBatchIdInputChange,
	maxParallelInput,
	onMaxParallelInputChange,
	hoursInput,
	onHoursInputChange,
	maxRepairInput,
	onMaxRepairInputChange,
	maxTokenBudgetInput,
	onMaxTokenBudgetInputChange,
	quarantineOnStuck,
	onQuarantineOnStuckChange,
	eligibleSessions,
	selectedSessionIds,
	onToggleSession,
	onClearSelectedSessions,
	selectedIntegrationId,
	onIntegrationChange,
	roleRows,
	heldLeases,
	isSubmitting,
}: OrchestratorUnifiedRunConfigPopoverProps) {
	const packSelectId = useId();
	const integrationSelectId = useId();
	const batchInputId = useId();
	const maxParallelId = useId();

	const packs = packsData?.packs ?? [];
	const detectedPackId = packsData?.detectedPackId ?? "";
	const resolvedCmds = packsData?.resolvedCommands;
	const showOvernightGuardrails = mode === "full-studio" && fullStudioRunMode === "unattended";

	return (
		<PopoverContent
			align="end"
			side="top"
			className="w-96 p-3"
			data-testid="orchestrator-unified-config-popover"
		>
			<div className="flex flex-col gap-2.5 text-xs">
				<div className="flex items-center justify-between gap-2">
					<span className="font-semibold text-foreground">{MODE_TITLES[mode] ?? "Cấu hình Unified Run"}</span>
					{detectedPackId ? (
						<span className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground">
							<Package className="size-3 shrink-0" aria-hidden="true" />
							Phát hiện: {detectedPackId}
						</span>
					) : null}
				</div>

				{projectPolicy ? (
					<div
						className="space-y-1.5 rounded-(--radius-control) border border-border/80 bg-surface/60 p-2"
						data-testid="orchestrator-unified-workspace-section"
					>
						<div className="text-[11px] font-medium text-foreground">Không gian làm việc</div>
						<HarnessWorkspaceDetailsBlock
							policy={projectPolicy}
							projectId={projectId}
							disableModeSwitch={disableModeSwitch}
							restartSource="restart"
							onOrchestratorRestarted={onOrchestratorRestarted}
							onRefresh={onRefreshProjectPolicy}
							isRefreshing={isPolicyFetching}
							refreshTestId="orchestrator-config-workspace-refresh-btn"
						/>
					</div>
				) : null}

				<div className="space-y-1">
					<label htmlFor={packSelectId} className="block text-[11px] font-medium text-muted-foreground">
						Domain Pack
					</label>
					<select
						id={packSelectId}
						data-testid="orchestrator-unified-pack-select"
						value={packId}
						disabled={isSubmitting}
						onChange={(event) => onPackIdChange(event.target.value)}
						className="h-7 w-full rounded-(--radius-control) border border-border bg-background px-2 text-xs text-foreground"
					>
						<option value="">
							{detectedPackId ? `Mặc định theo dự án (${detectedPackId})` : "Tự động phát hiện"}
						</option>
						{packs.map((pack) => (
							<option key={pack.id} value={pack.id}>
								{pack.displayName} ({pack.id})
								{pack.id === detectedPackId ? " · Phát hiện" : ""}
							</option>
						))}
					</select>
					{resolvedCmds && (resolvedCmds.lintCmd || resolvedCmds.testCmd || resolvedCmds.realAppTestCmd) ? (
						<div
							className="space-y-0.5 rounded bg-surface/80 px-2 py-1 font-mono text-[10px] text-muted-foreground"
							data-testid="orchestrator-unified-resolved-commands"
						>
							{resolvedCmds.lintCmd ? <div className="truncate">lint: {resolvedCmds.lintCmd}</div> : null}
							{resolvedCmds.testCmd ? <div className="truncate">test: {resolvedCmds.testCmd}</div> : null}
							{resolvedCmds.realAppTestCmd ? (
								<div className="truncate">uat: {resolvedCmds.realAppTestCmd}</div>
							) : null}
						</div>
					) : null}
				</div>

				{mode === "quick" ? (
					<div className="space-y-2 border-t border-border pt-2">
						{eligibleSessions.length > 0 ? (
							<fieldset disabled={isSubmitting} className="min-w-0 space-y-1">
								<legend className="text-[11px] font-medium text-muted-foreground">
									Task trong lượt Quick
								</legend>
								<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
									<span>
										{selectedSessionIds.length > 0
											? `Đã chọn ${selectedSessionIds.length} task`
											: "Toàn bộ task đủ điều kiện"}
									</span>
									{selectedSessionIds.length > 0 ? (
										<Button
											type="button"
											variant="link"
											size="xs"
											className="h-auto px-0 text-[11px]"
											onClick={onClearSelectedSessions}
										>
											Bỏ chọn
										</Button>
									) : null}
								</div>
								<div className="max-h-24 space-y-1 overflow-y-auto">
									{eligibleSessions
										.filter((session) => session.id !== selectedIntegrationId)
										.map((session) => (
											<label
												key={session.id}
												className="flex items-center gap-2 text-xs text-foreground"
											>
												<input
													type="checkbox"
													checked={selectedSessionIds.includes(session.id)}
													onChange={(event) => onToggleSession(session.id, event.target.checked)}
												/>
												<span className="truncate">{session.title?.trim() || session.id}</span>
											</label>
										))}
								</div>
							</fieldset>
						) : (
							<p className="rounded border border-border bg-surface/60 px-2 py-1.5 text-[11px] text-muted-foreground">
								Chưa có task worker nào đã duyệt Grant đủ điều kiện.
							</p>
						)}

						<div className="space-y-1">
							<label
								htmlFor={integrationSelectId}
								className="block text-[11px] font-medium text-muted-foreground"
							>
								Task tích hợp cuối
							</label>
							<select
								id={integrationSelectId}
								data-testid="orchestrator-unified-integration-select"
								value={selectedIntegrationId}
								disabled={isSubmitting}
								onChange={(event) => onIntegrationChange(event.target.value)}
								className="h-7 w-full rounded-(--radius-control) border border-border bg-background px-2 text-xs text-foreground"
							>
								<option value="">Không chọn</option>
								{eligibleSessions.map((session) => (
									<option
										key={session.id}
										value={session.id}
										disabled={selectedSessionIds.includes(session.id)}
									>
										{session.title?.trim() || session.id}
									</option>
								))}
							</select>
						</div>
					</div>
				) : (
					<div className="space-y-2 border-t border-border pt-2">
						<p className="text-[11px] text-muted-foreground">
							Nội dung gõ trong khung nhập bên dưới được gửi trực tiếp làm Brief khởi chạy.
						</p>
						<div className="grid grid-cols-2 gap-2">
							<div className="space-y-1">
								<label htmlFor={batchInputId} className="block text-[11px] text-muted-foreground">
									Batch ID (tùy chọn)
								</label>
								<Input
									id={batchInputId}
									data-testid="orchestrator-unified-batch-input"
									className="h-7 font-mono text-xs"
									placeholder="Để trống tự sinh"
									disabled={isSubmitting}
									value={batchIdInput}
									onChange={(event) => onBatchIdInputChange(event.target.value)}
								/>
							</div>
							<div className="space-y-1">
								<label htmlFor={maxParallelId} className="block text-[11px] text-muted-foreground">
									Song song tối đa
								</label>
								<Input
									id={maxParallelId}
									data-testid="orchestrator-unified-max-parallel-input"
									type="number"
									min={1}
									className="h-7 text-xs tabular-nums"
									disabled={isSubmitting}
									value={maxParallelInput}
									onChange={(event) => onMaxParallelInputChange(event.target.value)}
								/>
							</div>
						</div>
					</div>
				)}

				{showOvernightGuardrails ? (
					<div
						className="space-y-2 rounded-(--radius-control) border border-violet-500/35 bg-violet-500/8 p-2 dark:border-violet-400/35 dark:bg-violet-500/12"
						data-testid="orchestrator-unified-overnight-options"
					>
						<div className="flex items-center gap-1 text-[11px] font-medium text-violet-950 dark:text-violet-200">
							<Clock className="size-3 shrink-0" aria-hidden="true" />
							<span>Trần an toàn Overnight</span>
						</div>
						<div className="grid grid-cols-3 gap-1.5">
							<label className="space-y-0.5 text-[10px] text-muted-foreground">
								<span>Giờ (0 = hết)</span>
								<Input
									type="number"
									min={0}
									step="any"
									data-testid="orchestrator-unified-hours-input"
									className="h-7 px-1.5 text-xs tabular-nums"
									disabled={isSubmitting}
									value={hoursInput}
									onChange={(event) => onHoursInputChange(event.target.value)}
								/>
							</label>
							<label className="space-y-0.5 text-[10px] text-muted-foreground">
								<span>Max repair</span>
								<Input
									type="number"
									min={1}
									data-testid="orchestrator-unified-repair-input"
									className="h-7 px-1.5 text-xs tabular-nums"
									disabled={isSubmitting}
									value={maxRepairInput}
									onChange={(event) => onMaxRepairInputChange(event.target.value)}
								/>
							</label>
							<label className="space-y-0.5 text-[10px] text-muted-foreground">
								<span>Token budget</span>
								<Input
									type="number"
									min={0}
									data-testid="orchestrator-unified-budget-input"
									className="h-7 px-1.5 text-xs tabular-nums"
									disabled={isSubmitting}
									value={maxTokenBudgetInput}
									onChange={(event) => onMaxTokenBudgetInputChange(event.target.value)}
								/>
							</label>
						</div>
						<label className="inline-flex items-center gap-1.5 text-[11px] text-foreground">
							<Checkbox
								checked={quarantineOnStuck}
								onCheckedChange={(checked) => onQuarantineOnStuckChange(checked === true)}
								disabled={isSubmitting}
								data-testid="orchestrator-unified-quarantine-checkbox"
							/>
							<span>Cách ly node kẹt để các node độc lập chạy tiếp</span>
						</label>
					</div>
				) : null}

				{heldLeases.length > 0 ? (
					<div className="flex flex-wrap items-center gap-1 border-t border-border pt-2">
						{heldLeases.map((lease) => (
							<span
								key={lease.slotId}
								className="inline-flex items-center gap-1 rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-900 dark:text-amber-200"
							>
								<Lock className="size-2.5 shrink-0" aria-hidden="true" />
								<span>{lease.label}</span>
							</span>
						))}
					</div>
				) : null}

				<div className="border-t border-border pt-2 text-[11px]" data-testid="orchestrator-unified-roles">
					<div className="mb-1 font-medium text-muted-foreground">Phân vai đã cấu hình</div>
					<div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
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
	);
}
