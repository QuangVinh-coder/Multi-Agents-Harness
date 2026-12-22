import { AlertTriangle, Folder, GitBranch, RefreshCw } from "@/components/app-icons";
import type { HarnessProjectPolicy } from "../lib/harness-studio-types";
import type { OrchestratorSpawnSource } from "../lib/orchestrator-spawn-sources";
import { cn } from "../lib/utils";
import {
	HarnessWorkspaceQuickActions,
	hasOrchestratorWorkspaceMismatch,
	hasWorktreeBranchDrift,
} from "./HarnessWorkspaceQuickActions";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

export { hasOrchestratorWorkspaceMismatch, hasWorktreeBranchDrift };

export function isInPlaceWorkspacePolicy(policy?: HarnessProjectPolicy | null): boolean {
	return policy?.workspaceMode?.trim().toUpperCase() === "IN_PLACE_BRANCH_LEASE";
}

export function isInPlaceBranchRisk(policy?: HarnessProjectPolicy | null): boolean {
	return Boolean(
		policy && isInPlaceWorkspacePolicy(policy) && (policy.currentBranchProtected || policy.detachedHead),
	);
}

export function workspaceModeShortLabel(workspaceMode?: string): string {
	return workspaceMode?.trim().toUpperCase() === "IN_PLACE_BRANCH_LEASE" ? "In-Place" : "Worktree";
}

export function workspaceModeFullLabel(workspaceMode?: string): string {
	return workspaceMode?.trim().toUpperCase() === "IN_PLACE_BRANCH_LEASE"
		? "Trực tiếp trên nhánh (In-Place)"
		: "Worktree cô lập";
}

export interface HarnessWorkspaceDetailsBlockProps {
	policy: HarnessProjectPolicy;
	projectId?: string;
	disableModeSwitch?: boolean;
	isScratch?: boolean;
	restartSource?: OrchestratorSpawnSource;
	onOrchestratorRestarted?: (newSessionId: string) => void;
	onRefresh?: () => void;
	isRefreshing?: boolean;
	refreshTestId?: string;
}

export function HarnessWorkspaceDetailsBlock({
	policy,
	projectId,
	disableModeSwitch = false,
	isScratch = false,
	restartSource = "restart",
	onOrchestratorRestarted,
	onRefresh,
	isRefreshing = false,
	refreshTestId = "workspace-context-refresh-btn",
}: HarnessWorkspaceDetailsBlockProps) {
	const modeLabel = workspaceModeFullLabel(policy.workspaceMode);
	const currentBranch = policy.currentBranch?.trim() || "";
	const defaultBranch = policy.defaultBranch?.trim() || "";
	const workspacePath = policy.workspacePath?.trim() || "";
	const branchDisplay = policy.detachedHead ? "Detached HEAD" : currentBranch || "Chưa xác định";

	return (
		<div className="space-y-1.5 text-[11px]">
			<div className="flex items-start justify-between gap-2">
				<span className="shrink-0 text-muted-foreground">Chế độ:</span>
				<span className="text-right font-medium text-foreground">{modeLabel}</span>
			</div>

			<div className="flex items-center justify-between gap-2">
				<span className="shrink-0 text-muted-foreground">Nhánh đang checkout:</span>
				<div className="flex min-w-0 items-center justify-end gap-1">
					<span
						className={cn(
							"truncate font-mono text-[11px]",
							policy.detachedHead || policy.currentBranchProtected
								? "font-medium text-amber-950 dark:text-amber-200"
								: "text-foreground",
						)}
						title={branchDisplay}
					>
						{branchDisplay}
					</span>
					{policy.currentBranchProtected ? (
						<span className="shrink-0 rounded border border-amber-600/50 bg-amber-500/15 px-1 py-0.5 text-[9.5px] font-semibold leading-none text-amber-950 dark:border-amber-400/50 dark:bg-amber-500/20 dark:text-amber-100">
							Nhánh bảo vệ
						</span>
					) : null}
					{onRefresh ? (
						<button
							type="button"
							aria-label="Làm mới nhánh Git"
							title="Đọc lại nhánh Git hiện tại từ đĩa"
							data-testid={refreshTestId}
							disabled={isRefreshing}
							onClick={onRefresh}
							className="inline-flex size-5 shrink-0 items-center justify-center rounded border border-border/80 bg-background text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50"
						>
							<RefreshCw className={cn("size-2.5", isRefreshing && "animate-spin")} aria-hidden="true" />
						</button>
					) : null}
				</div>
			</div>

			<div className="flex items-center justify-between gap-2">
				<span className="shrink-0 text-muted-foreground">Nhánh gốc:</span>
				<span className="truncate font-mono text-[11px] text-foreground" title={defaultBranch || undefined}>
					{defaultBranch || "—"}
				</span>
			</div>

			<div className="flex items-center justify-between gap-2">
				<span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
					<Folder className="size-3 shrink-0" aria-hidden="true" />
					<span>Thư mục dự án:</span>
				</span>
				<span
					className="min-w-0 truncate font-mono text-[10.5px] text-foreground"
					title={workspacePath || undefined}
				>
					{workspacePath || "—"}
				</span>
			</div>

			{projectId ? (
				<HarnessWorkspaceQuickActions
					projectId={projectId}
					policy={policy}
					disableModeSwitch={disableModeSwitch}
					isScratch={isScratch}
					restartSource={restartSource}
					onOrchestratorRestarted={onOrchestratorRestarted}
				/>
			) : null}

			<p className="border-t border-border/70 pt-1.5 text-[10.5px] leading-snug text-muted-foreground">
				{projectId ? (
					<>
						Cấu hình nhánh bảo vệ &amp; profile:{" "}
						<span className="font-medium text-foreground">Cài đặt → Phân vai Harness</span>
					</>
				) : (
					<>
						Đổi chế độ tại:{" "}
						<span className="font-medium text-foreground">Cài đặt → Phân vai Harness (Studio Policy)</span>
					</>
				)}
			</p>
		</div>
	);
}

export interface HarnessWorkspaceContextBadgeProps {
	policy?: HarnessProjectPolicy | null;
	projectId?: string;
	disableModeSwitch?: boolean;
	isScratch?: boolean;
	restartSource?: OrchestratorSpawnSource;
	onOrchestratorRestarted?: (newSessionId: string) => void;
	onRefresh?: () => void;
	isRefreshing?: boolean;
	testId?: string;
	popoverTestId?: string;
	side?: "top" | "bottom" | "left" | "right";
	align?: "start" | "center" | "end";
	className?: string;
}

export function HarnessWorkspaceContextBadge({
	policy,
	projectId,
	disableModeSwitch = false,
	isScratch = false,
	restartSource = "restart",
	onOrchestratorRestarted,
	onRefresh,
	isRefreshing = false,
	testId = "orchestrator-workspace-context-badge",
	popoverTestId,
	side = "top",
	align = "end",
	className,
}: HarnessWorkspaceContextBadgeProps) {
	if (!policy) return null;

	const modeShort = workspaceModeShortLabel(policy.workspaceMode);
	const modeFull = workspaceModeFullLabel(policy.workspaceMode);
	const isRisk = isInPlaceBranchRisk(policy);
	const hasDrift = hasWorktreeBranchDrift(policy);
	const hasMismatch = hasOrchestratorWorkspaceMismatch(policy);
	const showAdvisoryDot = hasMismatch || hasDrift;
	const branchText = policy.detachedHead
		? "HEAD rời"
		: policy.currentBranch?.trim() || policy.defaultBranch?.trim() || "";

	const tooltipParts = [
		modeFull,
		branchText ? `Nhánh: ${branchText}` : "",
		hasMismatch ? "Orchestrator đang chạy khác chế độ hiện tại" : "",
		hasDrift ? `Lệch nhánh gốc (${policy.defaultBranch?.trim()})` : "",
		policy.workspacePath?.trim() || "",
	].filter(Boolean);

	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type="button"
					data-composer-chrome=""
					data-testid={testId}
					data-workspace-mode={policy.workspaceMode}
					data-workspace-warning={isRisk ? "true" : undefined}
					data-workspace-drift={hasDrift ? "true" : undefined}
					data-orchestrator-mismatch={hasMismatch ? "true" : undefined}
					title={tooltipParts.join(" · ")}
					className={cn(
						"inline-flex h-6 max-w-full items-center gap-1 rounded-(--radius-control) border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
						isRisk
							? "border-amber-600/50 bg-amber-500/15 text-amber-950 hover:bg-amber-500/20 dark:border-amber-400/50 dark:bg-amber-500/20 dark:text-amber-100 dark:hover:bg-amber-500/25"
							: "border-border bg-surface/80 text-foreground hover:bg-surface",
						className,
					)}
				>
					{isRisk ? (
						<AlertTriangle
							className="size-3 shrink-0 text-amber-700 dark:text-amber-300"
							aria-hidden="true"
						/>
					) : (
						<GitBranch className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
					)}
					<span className="shrink-0">{modeShort}</span>
					{branchText ? (
						<>
							<span className="opacity-60" aria-hidden="true">·</span>
							<span className="max-w-[140px] truncate font-mono text-[10.5px]">{branchText}</span>
						</>
					) : null}
					{showAdvisoryDot ? (
						<span
							className="size-1.5 shrink-0 rounded-full bg-amber-500"
							data-testid={`${testId}-advisory-dot`}
							aria-hidden="true"
						/>
					) : null}
				</button>
			</PopoverTrigger>

			<PopoverContent
				side={side}
				align={align}
				className="w-80 p-3"
				data-testid={popoverTestId ?? `${testId}-popover`}
			>
				<div className="space-y-2">
					<div className="flex items-center justify-between gap-2 border-b border-border/70 pb-1.5">
						<span className="text-xs font-semibold text-foreground">Không gian làm việc</span>
						{isRisk ? (
							<span className="inline-flex items-center gap-1 rounded border border-rose-600/45 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-950 dark:border-rose-400/50 dark:bg-rose-500/20 dark:text-rose-100">
								<AlertTriangle className="size-2.5 shrink-0" aria-hidden="true" />
								<span>Sẽ bị chặn 409</span>
							</span>
						) : null}
					</div>
					<HarnessWorkspaceDetailsBlock
						policy={policy}
						projectId={projectId}
						disableModeSwitch={disableModeSwitch}
						isScratch={isScratch}
						restartSource={restartSource}
						onOrchestratorRestarted={onOrchestratorRestarted}
						onRefresh={onRefresh}
						isRefreshing={isRefreshing}
					/>
				</div>
			</PopoverContent>
		</Popover>
	);
}
