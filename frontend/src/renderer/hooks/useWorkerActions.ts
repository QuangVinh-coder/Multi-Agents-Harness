import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiErrorException } from "../lib/api-error-exception";
import { clientForSessionHost } from "../lib/host-clients";
import { usesPreviewWorkspaceData } from "../lib/preview-mode";
import type { WorkspaceSession } from "../types/workspace";
import { orchestratorChildrenQueryKey, type OrchestratorChildView } from "./useOrchestratorChildren";

/**
 * Row actions in the orchestrator inspector's Workers list: message a worker
 * and kill it via the session's daemon. Browser preview has no daemon, so there
 * they succeed locally.
 */
export function useWorkerActions(orchestrator: WorkspaceSession) {
	const queryClient = useQueryClient();
	const preview = usesPreviewWorkspaceData;

	const sendMessage = useMutation({
		mutationFn: async ({ worker, text }: { worker: OrchestratorChildView; text: string }) => {
			if (preview) return;
			const { error } = await clientForSessionHost(orchestrator.hostId).POST("/api/v1/sessions/{sessionId}/send", {
				params: { path: { sessionId: worker.id } },
				body: { message: text, userAuthored: true },
			});
			if (error) throw apiErrorException(error, "Failed to send message to worker");
		},
	});

	const kill = useMutation({
		mutationFn: async (worker: OrchestratorChildView) => {
			if (preview) return;
			const { error } = await clientForSessionHost(orchestrator.hostId).DELETE("/api/v1/sessions/{sessionId}", {
				params: { path: { sessionId: worker.id } },
			});
			if (error) throw apiErrorException(error, "Failed to terminate worker");
		},
		onSettled: () => queryClient.invalidateQueries({ queryKey: orchestratorChildrenQueryKey }),
	});

	return { sendMessage, kill };
}
