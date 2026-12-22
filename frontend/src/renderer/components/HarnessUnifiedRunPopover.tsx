import { useId } from "react";
import { Clock, Lock, Package, Play } from "@/components/app-icons";
import type {
	HardwareMutexPillSummary,
	HarnessUnifiedRunMode,
	HarnessUnifiedRunPreset,
	ProjectHarnessPacksResponse,
} from "../lib/harness-grant-api";
import type { WorkspaceSession } from "../types/workspace";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { PopoverContent } from "./ui/popover";

export interface HarnessUnifiedRunPopoverProps {
	packsData?: ProjectHarnessPacksResponse;
	packId: string;
	onPackIdChange: (packId: string) => void;
	preset: HarnessUnifiedRunPreset;
	onPresetChange: (preset: HarnessUnifiedRunPreset) => void;
	runMode: HarnessUnifiedRunMode;
	onRunModeChange: (mode: HarnessUnifiedRunMode) => void;
	brief: string;
	onBriefChange: (value: string) => void;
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
	isActive: boolean;
	isSubmitting: boolean;
	errorMessage: string | null;
	onStart: () => void;
}

const PRESETS: ReadonlyArray<{ value: HarnessUnifiedRunPreset; label: string; hint: string }> = [
	{ value: "quick", label: "Quick", hint: "Pha 3 task" },
	{ value: "standard", label: "Standard", hint: "Pha 1–4" },
	{ value: "full-studio", label: "Full Studio", hint: "Pha 1–6" },
];

export function HarnessUnifiedRunPopover(props: HarnessUnifiedRunPopoverProps) {
	const { packsData, packId, onPackIdChange, preset, onPresetChange, runMode, onRunModeChange,
		brief, onBriefChange, batchIdInput, onBatchIdInputChange, maxParallelInput, onMaxParallelInputChange,
		hoursInput, onHoursInputChange, maxRepairInput, onMaxRepairInputChange, maxTokenBudgetInput,
		onMaxTokenBudgetInputChange, quarantineOnStuck, onQuarantineOnStuckChange, eligibleSessions,
		selectedSessionIds, onToggleSession, onClearSelectedSessions, selectedIntegrationId,
		onIntegrationChange, roleRows, heldLeases, isActive, isSubmitting, errorMessage, onStart } = props;
	const packSelectId = useId();
	const integrationSelectId = useId();
	const briefInputId = useId();
	const batchInputId = useId();

	const packs = packsData?.packs ?? [];
	const detectedPackId = packsData?.detectedPackId ?? "";
	const resolvedCmds = packsData?.resolvedCommands;

	return (
		<PopoverContent align="end" className="w-96 p-3" data-testid="harness-unified-popover">
			<div className="flex flex-col gap-2.5 text-xs">
				<div className="flex items-center justify-between gap-2">
					<span className="font-semibold text-foreground">Điều khiển Unified Run</span>
					{detectedPackId ? (
						<span className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground">
							<Package className="size-3 shrink-0" aria-hidden="true" />
							Phát hiện: {detectedPackId}
						</span>
					) : null}
				</div>

				<div className="space-y-1">
					<label htmlFor={packSelectId} className="block text-[11px] font-medium text-muted-foreground">
						Domain Pack
					</label>
					<select
						id={packSelectId}
						data-testid="harness-unified-pack-select"
						value={packId}
						disabled={isSubmitting}
						onChange={(e) => onPackIdChange(e.target.value)}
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
							className="space-y-0.5 rounded bg-surface/70 px-2 py-1 font-mono text-[10px] text-muted-foreground"
							data-testid="harness-unified-resolved-commands"
						>
							{resolvedCmds.lintCmd ? <div className="truncate">lint: {resolvedCmds.lintCmd}</div> : null}
							{resolvedCmds.testCmd ? <div className="truncate">test: {resolvedCmds.testCmd}</div> : null}
							{resolvedCmds.realAppTestCmd ? (
								<div className="truncate">uat: {resolvedCmds.realAppTestCmd}</div>
							) : null}
						</div>
					) : null}
				</div>

				<div className="space-y-1">
					<span className="block text-[11px] font-medium text-muted-foreground">
						Preset thực thi
					</span>
					<div className="grid grid-cols-3 gap-1">
						{PRESETS.map((item) => {
							const active = preset === item.value;
							return (
								<Button
									key={item.value}
									type="button"
									size="xs"
									variant={active ? "secondary" : "ghost"}
									aria-pressed={active}
									data-active={active ? "true" : undefined}
									data-testid={`harness-unified-preset-${item.value}`}
									disabled={isSubmitting}
									className="h-auto flex-col gap-0 py-1 text-[11px]"
									onClick={() => onPresetChange(item.value)}
								>
									<span className="font-medium">{item.label}</span>
									<span className="text-[10px] text-muted-foreground">{item.hint}</span>
								</Button>
							);
						})}
					</div>
				</div>

				{preset === "full-studio" ? (
					<div className="space-y-1">
						<span className="block text-[11px] font-medium text-muted-foreground">
							Nhịp vận hành (Run Mode)
						</span>
						<div className="grid grid-cols-2 gap-1">
							<Button
								type="button"
								size="xs"
								variant={runMode === "step" ? "secondary" : "ghost"}
								aria-pressed={runMode === "step"}
								data-active={runMode === "step" ? "true" : undefined}
								data-testid="harness-unified-mode-step"
								disabled={isSubmitting}
								onClick={() => onRunModeChange("step")}
							>
								Step (Dừng duyệt pha)
							</Button>
							<Button
								type="button"
								size="xs"
								variant={runMode === "unattended" ? "secondary" : "ghost"}
								aria-pressed={runMode === "unattended"}
								data-active={runMode === "unattended" ? "true" : undefined}
								data-testid="harness-unified-mode-unattended"
								disabled={isSubmitting}
								onClick={() => onRunModeChange("unattended")}
							>
								Overnight (Tự chạy)
							</Button>
						</div>
					</div>
				) : null}

				{preset === "quick" ? (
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
										.filter((s) => s.id !== selectedIntegrationId)
										.map((session) => (
											<label
												key={session.id}
												className="flex items-center gap-2 text-xs text-foreground"
											>
												<input
													type="checkbox"
													checked={selectedSessionIds.includes(session.id)}
													onChange={(e) => onToggleSession(session.id, e.target.checked)}
												/>
												<span className="truncate">{session.title?.trim() || session.id}</span>
											</label>
										))}
								</div>
							</fieldset>
						) : null}

						<div className="space-y-1">
							<label
								htmlFor={integrationSelectId}
								className="block text-[11px] font-medium text-muted-foreground"
							>
								Task tích hợp cuối
							</label>
							<select
								id={integrationSelectId}
								data-testid="harness-unified-integration-select"
								value={selectedIntegrationId}
								disabled={isSubmitting}
								onChange={(e) => onIntegrationChange(e.target.value)}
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
						<div className="space-y-1">
							<label htmlFor={briefInputId} className="block text-[11px] font-medium text-muted-foreground">
								Mô tả mục tiêu (Brief)
							</label>
							<textarea
								id={briefInputId}
								data-testid="harness-unified-brief-input"
								rows={2}
								disabled={isSubmitting}
								placeholder="Mô tả ngắn yêu cầu cho batch…"
								value={brief}
								onChange={(e) => onBriefChange(e.target.value)}
								className="w-full rounded-(--radius-control) border border-border bg-background px-2 py-1.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
							/>
						</div>
						<div className="grid grid-cols-2 gap-2">
							<div className="space-y-1">
								<label htmlFor={batchInputId} className="block text-[11px] text-muted-foreground">
									Batch ID (tùy chọn)
								</label>
								<Input
									id={batchInputId}
									data-testid="harness-unified-batch-input"
									className="h-7 font-mono text-xs"
									placeholder="Để trống tự sinh"
									disabled={isSubmitting}
									value={batchIdInput}
									onChange={(e) => onBatchIdInputChange(e.target.value)}
								/>
							</div>
							<div className="space-y-1">
								<label
									htmlFor="harness-unified-max-parallel"
									className="block text-[11px] text-muted-foreground"
								>
									Song song tối đa
								</label>
								<Input
									id="harness-unified-max-parallel"
									data-testid="harness-unified-max-parallel-input"
									type="number"
									min={1}
									className="h-7 text-xs tabular-nums"
									disabled={isSubmitting}
									value={maxParallelInput}
									onChange={(e) => onMaxParallelInputChange(e.target.value)}
								/>
							</div>
						</div>
					</div>
				)}

				{preset === "full-studio" && runMode === "unattended" ? (
					<div
						className="space-y-2 rounded-(--radius-control) border border-border bg-surface/60 p-2"
						data-testid="harness-unified-overnight-options"
					>
						<div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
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
									data-testid="harness-unified-hours-input"
									className="h-7 px-1.5 text-xs tabular-nums"
									disabled={isSubmitting}
									value={hoursInput}
									onChange={(e) => onHoursInputChange(e.target.value)}
								/>
							</label>
							<label className="space-y-0.5 text-[10px] text-muted-foreground">
								<span>Max repair</span>
								<Input
									type="number"
									min={1}
									data-testid="harness-unified-repair-input"
									className="h-7 px-1.5 text-xs tabular-nums"
									disabled={isSubmitting}
									value={maxRepairInput}
									onChange={(e) => onMaxRepairInputChange(e.target.value)}
								/>
							</label>
							<label className="space-y-0.5 text-[10px] text-muted-foreground">
								<span>Token budget</span>
								<Input
									type="number"
									min={0}
									data-testid="harness-unified-budget-input"
									className="h-7 px-1.5 text-xs tabular-nums"
									disabled={isSubmitting}
									value={maxTokenBudgetInput}
									onChange={(e) => onMaxTokenBudgetInputChange(e.target.value)}
								/>
							</label>
						</div>
						<label className="inline-flex items-center gap-1.5 text-[11px] text-foreground">
							<Checkbox
								checked={quarantineOnStuck}
								onCheckedChange={(v) => onQuarantineOnStuckChange(v === true)}
								disabled={isSubmitting}
								data-testid="harness-unified-quarantine-checkbox"
							/>
							<span>Cách ly node kẹt để các node độc lập chạy tiếp</span>
						</label>
					</div>
				) : null}

				<Button
					type="button"
					size="sm"
					variant="primary"
					className="w-full"
					data-testid="harness-unified-start-btn"
					disabled={isSubmitting || isActive}
					onClick={onStart}
				>
					<Play className="size-3.5" aria-hidden="true" />
					<span>{isSubmitting ? "Đang khởi chạy…" : "Bắt đầu Unified Run"}</span>
				</Button>

				{errorMessage ? (
					<p role="alert" className="text-xs text-destructive" data-testid="harness-unified-error">
						{errorMessage}
					</p>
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

				<div className="border-t border-border pt-2 text-[11px]" data-testid="harness-unified-roles">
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
