import { AlertTriangle, Folder, GitBranch, RefreshCw } from "@/components/app-icons";
import type { HarnessProjectPolicy } from "../lib/harness-studio-types";
import {
	branchTextOf,
	fileCountTextOf,
	folderNameOf,
	placeOfPolicy,
	placeSummary,
	type HarnessWorkplace,
} from "../lib/harness-workplace";
import type { OrchestratorSpawnSource } from "../lib/orchestrator-spawn-sources";
import { cn } from "../lib/utils";
import {
	hasCopyBranchDrift,
	HarnessWorkspaceQuickActions,
	hasOrchestratorWorkspaceMismatch,
} from "./HarnessWorkspaceQuickActions";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

/**
 * Whether the daemon refuses every task that writes, because the project folder is on a protected branch or on none. The
 * daemon's own answer decides; the project's settings stand in while that answer cannot be read.
 */
export function isWritingRefused(policy?: HarnessProjectPolicy | null, workplace?: HarnessWorkplace): boolean {
	if (workplace) return Boolean(workplace.refusal);
	return Boolean(policy?.currentBranchProtected || policy?.detachedHead);
}

export interface HarnessWorkspaceDetailsBlockProps {
	policy: HarnessProjectPolicy;
	workplace?: HarnessWorkplace;
	projectId?: string;
	isScratch?: boolean;
	restartSource?: OrchestratorSpawnSource;
	onOrchestratorRestarted?: (newSessionId: string) => void;
	onRefresh?: () => void;
	isRefreshing?: boolean;
	refreshTestId?: string;
	/** Also show, word for word, what an AI is told about the place. */
	showsSentence?: boolean;
}

/** Folder, branch, and uncommitted files of the project. */
export function HarnessWorkspaceDetailsBlock({
	policy,
	workplace,
	projectId,
	isScratch = false,
	restartSource = "restart",
	onOrchestratorRestarted,
	onRefresh,
	isRefreshing = false,
	refreshTestId = "workspace-context-refresh-btn",
	showsSentence = false,
}: HarnessWorkspaceDetailsBlockProps) {
	const place = workplace ?? placeOfPolicy(policy);
	const defaultBranch = policy.defaultBranch?.trim() || "";
	const branchText = place.branchState === "detached" ? `Detached HEAD, ${branchTextOf(place)}` : branchTextOf(place);
	const isRefused = isWritingRefused(policy, workplace);

	return (
		<div className="space-y-1.5 text-[11px]">
			<div className="flex items-center justify-between gap-2">
				<span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
					<Folder className="size-3 shrink-0" aria-hidden="true" />
					<span>Thư mục dự án:</span>
				</span>
				<span
					className="min-w-0 truncate font-mono text-[10.5px] text-foreground"
					data-testid="workspace-folder"
					title={place.folder || undefined}
				>
					{place.folder || "—"}
				</span>
			</div>

			<div className="flex items-center justify-between gap-2">
				<span className="shrink-0 text-muted-foreground">Nhánh đang checkout:</span>
				<div className="flex min-w-0 items-center justify-end gap-1">
					<span
						className={cn(
							"truncate font-mono text-[11px]",
							isRefused ? "font-medium text-amber-950 dark:text-amber-200" : "text-foreground",
						)}
						title={branchText}
					>
						{branchText}
					</span>
					{isRefused && place.branchState === "named" ? (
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
				<span className="shrink-0 text-muted-foreground">Thay đổi trong thư mục:</span>
				<span className="text-right tabular-nums text-foreground" data-testid="workspace-file-count">
					{fileCountTextOf(place) || "chưa đếm được"}
				</span>
			</div>

			<div className="flex items-center justify-between gap-2">
				<span className="shrink-0 text-muted-foreground">Nhánh gốc:</span>
				<span className="truncate font-mono text-[11px] text-foreground" title={defaultBranch || undefined}>
					{defaultBranch || "—"}
				</span>
			</div>

			{workplace && !workplace.tasksShareFolder ? (
				<p className="text-[10.5px] leading-snug text-muted-foreground" data-testid="workspace-copies-note">
					Dự án này có nhiều kho Git, nên mỗi task làm việc trong một bản sao riêng và không thấy các file chưa
					commit của thư mục dự án.
				</p>
			) : null}

			{showsSentence && workplace?.sentence ? (
				<div className="space-y-1 border-t border-border/70 pt-1.5">
					<p className="text-muted-foreground">AI viết code nhận đúng câu này:</p>
					<p
						className="rounded bg-surface/80 px-2 py-1.5 text-[10.5px] leading-snug text-foreground select-text"
						data-testid="workspace-ai-sentence"
						lang="en"
					>
						{workplace.sentence}
					</p>
				</div>
			) : null}

			{projectId ? (
				<HarnessWorkspaceQuickActions
					projectId={projectId}
					policy={policy}
					workplace={workplace}
					isScratch={isScratch}
					restartSource={restartSource}
					onOrchestratorRestarted={onOrchestratorRestarted}
				/>
			) : null}

			<p className="border-t border-border/70 pt-1.5 text-[10.5px] leading-snug text-muted-foreground">
				Cấu hình nhánh bảo vệ &amp; profile:{" "}
				<span className="font-medium text-foreground">Cài đặt → Phân vai Harness</span>
			</p>
		</div>
	);
}

export interface HarnessWorkspaceContextBadgeProps {
	policy?: HarnessProjectPolicy | null;
	/** Where the tasks work now. Without it the badge shows what the project's settings know about folder and branch. */
	workplace?: HarnessWorkplace;
	projectId?: string;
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

/** Folder, checked-out branch, and uncommitted files at a glance. A click opens the details. */
export function HarnessWorkspaceContextBadge({
	policy,
	workplace,
	projectId,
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

	const place = workplace ?? placeOfPolicy(policy);
	const isRefused = isWritingRefused(policy, workplace);
	const hasDrift = hasCopyBranchDrift(policy, workplace);
	const hasMismatch = hasOrchestratorWorkspaceMismatch(policy);
	const folderName = folderNameOf(place.folder);
	const fileCountText = fileCountTextOf(place);
	const separator = <span className="opacity-60" aria-hidden="true">·</span>;

	const tooltipParts = [
		placeSummary(place),
		hasMismatch ? "Orchestrator đang chạy trong một bản sao cũ" : "",
		hasDrift ? `Lệch nhánh gốc (${policy.defaultBranch?.trim()})` : "",
	].filter(Boolean);

	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type="button"
					data-composer-chrome=""
					data-testid={testId}
					data-workspace-warning={isRefused ? "true" : undefined}
					data-workspace-drift={hasDrift ? "true" : undefined}
					data-orchestrator-mismatch={hasMismatch ? "true" : undefined}
					title={tooltipParts.join(" · ")}
					className={cn(
						"inline-flex h-6 max-w-full items-center gap-1 rounded-(--radius-control) border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
						isRefused
							? "border-amber-600/50 bg-amber-500/15 text-amber-950 hover:bg-amber-500/20 dark:border-amber-400/50 dark:bg-amber-500/20 dark:text-amber-100 dark:hover:bg-amber-500/25"
							: "border-border bg-surface/80 text-foreground hover:bg-surface",
						className,
					)}
				>
					{isRefused ? (
						<AlertTriangle
							className="size-3 shrink-0 text-amber-700 dark:text-amber-300"
							aria-hidden="true"
						/>
					) : (
						<GitBranch className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
					)}
					{folderName ? (
						<>
							<span className="max-w-[140px] truncate @max-[1480px]/workspace-topbar:max-w-14">{folderName}</span>
							{separator}
						</>
					) : null}
					<span className="max-w-[140px] truncate font-mono text-[10.5px]">{branchTextOf(place)}</span>
					{fileCountText ? (
						// In a narrow page header the badge gives way to the buttons beside it; the count is in its title and panel.
						<span className="inline-flex shrink-0 items-center gap-1 @max-[1480px]/workspace-topbar:hidden">
							{separator}
							<span className="tabular-nums text-muted-foreground">{fileCountText}</span>
						</span>
					) : null}
					{hasMismatch || hasDrift ? (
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
				className="w-96 p-3"
				data-testid={popoverTestId ?? `${testId}-popover`}
			>
				<div className="space-y-2">
					<div className="flex items-center justify-between gap-2 border-b border-border/70 pb-1.5">
						<span className="text-xs font-semibold text-foreground">Nơi làm việc của task</span>
						{isRefused ? (
							<span className="inline-flex items-center gap-1 rounded border border-rose-600/45 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-950 dark:border-rose-400/50 dark:bg-rose-500/20 dark:text-rose-100">
								<AlertTriangle className="size-2.5 shrink-0" aria-hidden="true" />
								<span>Task ghi file sẽ bị từ chối</span>
							</span>
						) : null}
					</div>
					<HarnessWorkspaceDetailsBlock
						showsSentence
						policy={policy}
						workplace={workplace}
						projectId={projectId}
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
