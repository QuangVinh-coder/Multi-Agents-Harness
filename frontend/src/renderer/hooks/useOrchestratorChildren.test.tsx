import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceSession } from "../types/workspace";

const { previewMode } = vi.hoisted(() => ({
	previewMode: { value: false },
}));

vi.mock("../lib/preview-mode", () => ({
	get usesPreviewWorkspaceData() {
		return previewMode.value;
	},
}));

import { useOrchestratorChildren } from "./useOrchestratorChildren";

const session = (overrides: Partial<WorkspaceSession>): WorkspaceSession =>
	({
		id: "orch-1",
		terminalHandleId: "orch-1",
		workspaceId: "project-1",
		workspaceName: "demo",
		title: "Orchestrator",
		provider: "claude-code",
		kind: "orchestrator",
		status: "idle",
		isTerminated: false,
		createdAt: "2026-08-30T10:00:00Z",
		updatedAt: "2026-08-30T10:00:00Z",
		activity: null,
		prs: [],
		...overrides,
	}) as WorkspaceSession;

function wrapper({ children }: { children: ReactNode }) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useOrchestratorChildren", () => {
	beforeEach(() => {
		previewMode.value = false;
	});

	test("disabled outside preview mode and for non-orchestrators", async () => {
		const local = renderHook(() => useOrchestratorChildren(session({})), { wrapper });
		const worker = renderHook(() => useOrchestratorChildren(session({ kind: "worker" })), { wrapper });
		await Promise.resolve();
		expect(local.result.current.fetchStatus).toBe("idle");
		expect(worker.result.current.fetchStatus).toBe("idle");
	});

	test("preview mode serves mock children", async () => {
		previewMode.value = true;
		const { result } = renderHook(
			() => useOrchestratorChildren(session({ id: "ao-demo-orchestrator" })),
			{ wrapper },
		);
		await waitFor(() => expect(result.current.data).toBeDefined());
		expect(result.current.data!.length).toBeGreaterThan(0);
	});
});
