import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, GitBranch, RotateCw } from "@/components/app-icons";
import { workspaceQueryKeyForHost } from "../hooks/useWorkspaceQuery";
import {
	HARNESS_STUDIO_POLICY_QUERY_ROOT,
	useUpdateHarnessProjectPolicy,
	useUpdateProjectDefaultBranch,
	type HarnessProjectPolicy,
	type HarnessWorkspaceMode,
} from "../lib/harness-grant-api";
import { OrchestratorSpawnError, spawnOrchestrator } from "../lib/spawn-orchestrator";
import type { OrchestratorSpawnSource } from "../lib/orchestrator-spawn-sources";
import { cn } from "../lib/utils";
import { useUiStore } from "../stores/ui-store";
import { Button } from "./ui/button";

export function isInPlaceModeValue(workspaceMode?: string): boolean {
	return workspaceMode?.trim().toUpperCase() === "IN_PLACE_BRANCH_LEASE";
}

export function hasWorktreeBranchDrift(policy?: HarnessProjectPolicy | null): boolean {
	if (!policy || isInPlaceModeValue(policy.workspaceMode) || policy.detachedHead) return false;
	const current = policy.currentBranch?.trim() || "";
	const base = policy.defaultBranch?.trim() || "";
	return Boolean(current && base && current.toLowerCase() !== base.toLowerCase());
}

export function hasOrchestratorWorkspaceMismatch(policy?: HarnessProjectPolicy | null): boolean {
	return policy?.orchestratorWorkspaceMismatch === true;
}

function shortWorkspaceModeName(workspaceMode?: string): string {
	return isInPlaceModeValue(workspaceMode) ? "In-Place" : "Worktree";
}

export interface HarnessWorkspaceQuickActionsProps {
	projectId: string;
	policy: HarnessProjectPolicy;
	disableModeSwitch?: boolean;
	isScratch?: boolean;
	restartSource?: OrchestratorSpawnSource;
	onOrchestratorRestarted?: (newSessionId: string) => void;
}

export function HarnessWorkspaceQuickActions({
	projectId,
	policy,
	disableModeSwitch = false,
	isScratch = false,
	restartSource = "restart",
	onOrchestratorRestarted,
}: HarnessWorkspaceQuickActionsProps) {
	const queryClient = useQueryClient();
	const setProjectRestarting = useUiStore((state) => state.setProjectRestarting);
	const setOrchestratorReplacementError = useUiStore((state) => state.setOrchestratorReplacementError);

	const updatePolicy = useUpdateHarnessProjectPolicy(projectId);
	const updateDefaultBranch = useUpdateProjectDefaultBranch(projectId);

	const [defaultBranchUpdated, setDefaultBranchUpdated] = useState(false);
	const [isRestarting, setIsRestarting] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);

	useEffect(() => {
		setDefaultBranchUpdated(false);
		setActionError(null);
	}, [projectId]);

	const isInPlace = isInPlaceModeValue(policy.workspaceMode);
	const currentBranch = policy.currentBranch?.trim() || "";
	const defaultBranch = policy.defaultBranch?.trim() || "";
	const hasDrift = hasWorktreeBranchDrift(policy);
	const hasMismatch = hasOrchestratorWorkspaceMismatch(policy);
	const showRestartPrompt = hasMismatch || defaultBranchUpdated;

	const modeSwitchDisabled = disableModeSwitch || updatePolicy.isPending || isRestarting;

	const handleSwitchMode = async (nextMode: HarnessWorkspaceMode) => {
		if (modeSwitchDisabled) return;
		if ((nextMode === "IN_PLACE_BRANCH_LEASE") === isInPlace) return;
		setActionError(null);
		try {
			await updatePolicy.mutateAsync({ workspaceMode: nextMode });
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "Không thể đổi chế độ không gian làm việc");
		}
	};

	const handleSetDefaultBranch = async () => {
		if (!currentBranch || policy.detachedHead || isScratch || updateDefaultBranch.isPending || isRestarting) {
			return;
		}
		setActionError(null);
		try {
			await updateDefaultBranch.mutateAsync(currentBranch);
			setDefaultBranchUpdated(true);
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "Không thể cập nhật nhánh gốc");
		}
	};

	const handleRestartOrchestrator = async () => {
		if (isRestarting) return;
		setActionError(null);
		setIsRestarting(true);
		setProjectRestarting(projectId, true);
		try {
			const newSessionId = await spawnOrchestrator(projectId, restartSource, true);
			setOrchestratorReplacementError(projectId, null);
			await Promise.allSettled([
				queryClient.invalidateQueries({ queryKey: workspaceQueryKeyForHost() }),
				queryClient.invalidateQueries({ queryKey: HARNESS_STUDIO_POLICY_QUERY_ROOT }),
			]);
			setDefaultBranchUpdated(false);
			onOrchestratorRestarted?.(newSessionId);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Không thể khởi động lại Orchestrator";
			setActionError(message);
			setOrchestratorReplacementError(projectId, {
				message,
				...(error instanceof OrchestratorSpawnError
					? { code: error.code, requestId: error.requestId, details: error.details }
					: {}),
			});
			await Promise.allSettled([
				queryClient.invalidateQueries({ queryKey: workspaceQueryKeyForHost() }),
				queryClient.invalidateQueries({ queryKey: HARNESS_STUDIO_POLICY_QUERY_ROOT }),
			]);
		} finally {
			setProjectRestarting(projectId, false);
			setIsRestarting(false);
		}
	};

	return (
		<div className="space-y-2 border-t border-border/70 pt-2 text-[11px]" data-testid="workspace-quick-actions">
			<div className="flex items-center justify-between gap-2">
				<span className="shrink-0 text-muted-foreground">Đổi nhanh:</span>
				<div
					role="radiogroup"
					aria-label="Chuyển nhanh chế độ không gian làm việc"
					data-testid="workspace-mode-quick-switch"
					title={disableModeSwitch ? "Đang có Unified Run hoạt động — tạm khóa đổi chế độ" : undefined}
					className="inline-flex items-center gap-0.5 rounded-(--radius-control) border border-border/80 bg-surface/70 p-0.5"
				>
					<button
						type="button"
						role="radio"
						aria-checked={!isInPlace}
						disabled={modeSwitchDisabled}
						data-testid="workspace-mode-switch-worktree"
						onClick={() => void handleSwitchMode("WORKTREE")}
						className={cn(
							"inline-flex h-5.5 items-center rounded-[calc(var(--radius-control)-2px)] px-2 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50",
							!isInPlace
								? "bg-background text-foreground shadow-xs ring-1 ring-border"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						Worktree
					</button>
					<button
						type="button"
						role="radio"
						aria-checked={isInPlace}
						disabled={modeSwitchDisabled}
						data-testid="workspace-mode-switch-in-place"
						onClick={() => void handleSwitchMode("IN_PLACE_BRANCH_LEASE")}
						className={cn(
							"inline-flex h-5.5 items-center rounded-[calc(var(--radius-control)-2px)] px-2 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50",
							isInPlace
								? "bg-sky-600/15 text-sky-950 ring-1 ring-sky-600/45 dark:bg-sky-500/20 dark:text-sky-100 dark:ring-sky-400/50"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						In-Place
					</button>
				</div>
			</div>

			{hasDrift ? (
				<div
					data-testid="workspace-branch-drift-notice"
					className="space-y-1.5 rounded-(--radius-control) border border-amber-600/45 bg-amber-500/12 p-2 text-[10.5px] leading-snug text-amber-950 dark:border-amber-400/45 dark:bg-amber-500/15 dark:text-amber-100"
				>
					<div className="flex items-start gap-1.5">
						<AlertTriangle
							className="mt-0.5 size-3 shrink-0 text-amber-700 dark:text-amber-300"
							aria-hidden="true"
						/>
						<p className="min-w-0">
							Repo chính đang ở <span className="font-mono font-semibold">{currentBranch}</span>, nhưng
							Worktree mới sẽ rẽ từ <span className="font-mono font-semibold">{defaultBranch}</span>.
						</p>
					</div>
					{!isScratch ? (
						<Button
							type="button"
							size="xs"
							variant="outline"
							data-testid="workspace-set-default-branch-btn"
							disabled={updateDefaultBranch.isPending || isRestarting}
							onClick={() => void handleSetDefaultBranch()}
							className="h-6 w-full justify-center gap-1 border-amber-600/45 bg-background/80 text-[10.5px] text-amber-950 hover:bg-background dark:border-amber-400/45 dark:text-amber-100"
						>
							<GitBranch className="size-3 shrink-0" aria-hidden="true" />
							<span className="truncate">
								{updateDefaultBranch.isPending
									? "Đang cập nhật nhánh gốc…"
									: `Đặt "${currentBranch}" làm nhánh gốc`}
							</span>
						</Button>
					) : null}
				</div>
			) : null}

			{showRestartPrompt ? (
				<div
					data-testid="workspace-restart-orchestrator-notice"
					className="space-y-1.5 rounded-(--radius-control) border border-sky-600/40 bg-sky-500/10 p-2 text-[10.5px] leading-snug text-sky-950 dark:border-sky-400/45 dark:bg-sky-500/15 dark:text-sky-100"
				>
					<p className="min-w-0">
						{hasMismatch ? (
							<>
								Orchestrator hiện tại đang chạy chế độ{" "}
								<span className="font-semibold">
									{shortWorkspaceModeName(policy.orchestratorWorkspaceMode)}
								</span>{" "}
								khác chính sách{" "}
								<span className="font-semibold">{shortWorkspaceModeName(policy.workspaceMode)}</span>.
							</>
						) : (
							"Đã cập nhật nhánh gốc. Khởi động lại Orchestrator để phiên mới đồng bộ nhánh gốc mới."
						)}
					</p>
					<Button
						type="button"
						size="xs"
						variant="accent"
						data-testid="workspace-restart-orchestrator-btn"
						disabled={isRestarting}
						onClick={() => void handleRestartOrchestrator()}
						className="h-6 w-full justify-center gap-1 text-[10.5px]"
					>
						<RotateCw className={cn("size-3 shrink-0", isRestarting && "animate-spin")} aria-hidden="true" />
						<span>{isRestarting ? "Đang khởi động lại…" : "Khởi động lại Orchestrator"}</span>
					</Button>
				</div>
			) : null}

			{actionError ? (
				<p
					role="alert"
					data-testid="workspace-quick-action-error"
					className="text-[10.5px] leading-snug text-rose-800 dark:text-rose-200"
				>
					{actionError}
				</p>
			) : null}
		</div>
	);
}
