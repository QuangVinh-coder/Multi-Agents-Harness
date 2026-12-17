import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { aoBridge } from "../../lib/bridge";
import { useUiStore } from "../../stores/ui-store";
import { FirstRunOnboarding } from "./FirstRunOnboarding";

const mocks = vi.hoisted(() => ({
	workspaces: [] as Array<{ id: string; kind: string }>,
	isSuccess: true,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => vi.fn(),
}));

vi.mock("../../lib/shell-context", () => ({
	useShell: () => ({ daemonStatus: { state: "ready" } }),
}));

vi.mock("../../hooks/useWorkspaceQuery", () => ({
	useWorkspaceQuery: () => ({ data: mocks.workspaces, isSuccess: mocks.isSuccess }),
}));

function renderOnboarding() {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<FirstRunOnboarding />
		</QueryClientProvider>,
	);
}

describe("FirstRunOnboarding local projects gate", () => {
	let markSeen: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		mocks.workspaces = [];
		mocks.isSuccess = true;
		vi.spyOn(aoBridge.appState, "getFirstRunProjectPrompt").mockResolvedValue("pending");
		markSeen = vi.spyOn(aoBridge.appState, "markFirstRunProjectPromptSeen").mockResolvedValue(undefined);
	});

	it("stays closed while workspaces are loading and retires when a local project exists", async () => {
		mocks.isSuccess = false;
		const { container, rerender } = renderOnboarding();
		await waitFor(() => expect(aoBridge.appState.getFirstRunProjectPrompt).toHaveBeenCalled());
		await Promise.resolve();
		expect(useUiStore.getState().firstRunOnboardingOpen).toBe(false);
		expect(container).toBeEmptyDOMElement();

		mocks.isSuccess = true;
		mocks.workspaces = [{ id: "local-1", kind: "git" }];
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<FirstRunOnboarding />
			</QueryClientProvider>,
		);
		await waitFor(() => expect(markSeen).toHaveBeenCalled());
		expect(useUiStore.getState().firstRunOnboardingOpen).toBe(false);
		expect(container).toBeEmptyDOMElement();
	});
});
