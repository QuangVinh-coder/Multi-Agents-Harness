import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useUiStore } from "../stores/ui-store";
import { STANDALONE_WORKSPACE_ID } from "../types/workspace";

// Every New Task entry point (⌘N / Ctrl+Shift+N, sidebar, topbar, board, home,
// command palette) raises the ui-store `newTaskRequest` signal. The shell is
// mounted on every route, so this opens the new chat page from anywhere; the
// nonce lets a repeat request for the same project fire again.
export function NewTaskNavigator() {
	const navigate = useNavigate();
	const router = useRouter();
	const newTaskRequest = useUiStore((state) => state.newTaskRequest);
	const lastNonce = useRef(newTaskRequest?.nonce ?? 0);

	useEffect(() => {
		if (!newTaskRequest || newTaskRequest.nonce === lastNonce.current) return;
		const { projectId, hostId, report } = newTaskRequest;
		lastNonce.current = newTaskRequest.nonce;
		void navigate({
			to: "/new",
			search: {
				project: projectId === STANDALONE_WORKSPACE_ID ? undefined : projectId,
				host: hostId,
				report,
			},
			// A new task from the new chat page replaces it rather than stacking history.
			replace: Boolean(router.matchRoute({ to: "/new" })),
		});
	}, [router, navigate, newTaskRequest]);

	return null;
}
