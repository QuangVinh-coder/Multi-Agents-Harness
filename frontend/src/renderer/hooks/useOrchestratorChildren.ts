import { useQuery } from "@tanstack/react-query";
import { mockOrchestratorChildren } from "../lib/mock-data";
import { usesPreviewWorkspaceData } from "../lib/preview-mode";
import type {
	AgentProvider,
	PullRequestFacts,
	SessionActivity,
	SessionStatus,
	WorkspaceSession,
} from "../types/workspace";

export const orchestratorChildrenQueryKey = ["orchestrator-session-children"] as const;

/**
 * One worker session as the orchestrator inspector renders it. Structurally
 * compatible with the session shape getSessionStatusDotView consumes, so the
 * sidebar's status-dot presentation applies unchanged.
 */
export type OrchestratorChildView = {
	id: string;
	title: string;
	provider: AgentProvider;
	status: SessionStatus;
	activity: SessionActivity | null;
	isTerminated: boolean;
	updatedAt: string;
	prs: PullRequestFacts[];
	/** The worker's branch, for search and Copy branch. */
	branch: string;
	/** Why the worker has not started yet. */
	startupError?: { code: string; message: string; at: string };
	/** `terminated` once AO stopped trying to start it. */
	runtimeState?: string;
};

/** Live children first (newest activity first), history last. */
export function sortChildViews(children: OrchestratorChildView[]): OrchestratorChildView[] {
	return [...children].sort((a, b) => Number(a.isTerminated) - Number(b.isTerminated));
}

/**
 * Worker sessions shown in the orchestrator inspector's Workers section.
 * In browser preview mode the demo orchestrator serves mock children.
 */
export function useOrchestratorChildren(session: WorkspaceSession) {
	const preview = usesPreviewWorkspaceData && session.kind === "orchestrator";
	return useQuery({
		queryKey: [...orchestratorChildrenQueryKey, session.id],
		enabled: preview,
		retry: 1,
		refetchInterval: false,
		queryFn: async (): Promise<OrchestratorChildView[]> => {
			if (preview) {
				return sortChildViews(mockOrchestratorChildren[session.id] ?? []);
			}
			return [];
		},
	});
}
