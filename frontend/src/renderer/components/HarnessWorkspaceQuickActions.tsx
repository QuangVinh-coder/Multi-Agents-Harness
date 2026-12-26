import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, GitBranch, RotateCw } from "@/components/app-icons";
import { workspaceQueryKeyForHost } from "../hooks/useWorkspaceQuery";
import {
	HARNESS_STUDIO_POLICY_QUERY_ROOT,
	useUpdateProjectDefaultBranch,
	type HarnessProjectPolicy,
	type HarnessWorkplace,
} from "../lib/harness-grant-api";
import { OrchestratorSpawnError, spawnOrchestrator } from "../lib/spawn-orchestrator";
import type { OrchestratorSpawnSource } from "../lib/orchestrator-spawn-sources";
import { cn } from "../lib/utils";
import { useUiStore } from "../stores/ui-store";
import { Button } from "./ui/button";

/**
 * Whether new copies of the project would start from another branch than the one the user has checked out. That matters only
 * where tasks get copies, so not in a project whose tasks work in the project folder.
 */
export function hasCopyBranchDrift(policy?: HarnessProjectPolicy | null, workplace?: HarnessWorkplace): boolean {
	if (!policy || policy.detachedHead || workplace?.tasksShareFolder) return false;
	const currentBranch = policy.currentBranch?.trim() || "";
	const defaultBranch = policy.defaultBranch?.trim() || "";
	return Boolean(currentBranch && defaultBranch && currentBranch.toLowerCase() !== defaultBranch.toLowerCase());
}

/** Whether the orchestrator that runs now still lives in a copy from an older version and so misses the files of its tasks. */
export function hasOrchestratorWorkspaceMismatch(policy?: HarnessProjectPolicy | null): boolean {
	return policy?.orchestratorWorkspaceMismatch === true;
}

export interface HarnessWorkspaceQuickActionsProps {
	projectId: string;
	policy: HarnessProjectPolicy;
	workplace?: HarnessWorkplace;
	isScratch?: boolean;
	restartSource?: OrchestratorSpawnSource;
	onOrchestratorRestarted?: (newSessionId: string) => void;
}

/** The buttons under the workplace details. Nothing is shown while there is nothing to do. */
export function HarnessWorkspaceQuickActions({
	projectId,
	policy,
	workplace,
	isScratch = false,
	restartSource = "restart",
	onOrchestratorRestarted,
}: HarnessWorkspaceQuickActionsProps) {
	const queryClient = useQueryClient();
	const setProjectRestarting = useUiStore((state) => state.setProjectRestarting);
	const setOrchestratorReplacementError = useUiStore((state) => state.setOrchestratorReplacementError);

	const updateDefaultBranch = useUpdateProjectDefaultBranch(projectId);

	const [defaultBranchUpdated, setDefaultBranchUpdated] = useState(false);
	const [isRestarting, setIsRestarting] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);

	useEffect(() => {
		setDefaultBranchUpdated(false);
		setActionError(null);
	}, [projectId]);

	const currentBranch = policy.currentBranch?.trim() || "";
	const defaultBranch = policy.defaultBranch?.trim() || "";
	const hasDrift = hasCopyBranchDrift(policy, workplace);
	const hasMismatch = hasOrchestratorWorkspaceMismatch(policy);
	const showRestartPrompt = hasMismatch || defaultBranchUpdated;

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

	if (!hasDrift && !showRestartPrompt && !actionError) return null;

	return (
		<div className="space-y-2 border-t border-border/70 pt-2 text-[11px]" data-testid="workspace-quick-actions">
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
							Thư mục dự án đang ở <span className="font-mono font-semibold">{currentBranch}</span>, nhưng
							task có bản sao riêng sẽ rẽ từ <span className="font-mono font-semibold">{defaultBranch}</span>.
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
						{hasMismatch
							? "Orchestrator hiện tại đang chạy trong một bản sao cũ của dự án nên không thấy file mà các task viết. Khởi động lại để nó làm việc ngay trong thư mục dự án."
							: "Đã cập nhật nhánh gốc. Khởi động lại Orchestrator để phiên mới đồng bộ nhánh gốc mới."}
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
