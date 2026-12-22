import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessUnifiedRunBar } from "./HarnessUnifiedRunBar";
import { HarnessWorkspaceContextBadge } from "./HarnessWorkspaceContextBadge";
import { ChatComposer } from "./chat/ChatComposer";
import { useOrchestratorUnifiedRunComposer } from "./chat/useOrchestratorUnifiedRunComposer";
import { TooltipProvider } from "./ui/tooltip";
import type { HarnessProjectPolicy, ProjectHarnessPacksResponse } from "../lib/harness-grant-api";

vi.mock("../lib/api-client", () => ({
	getApiBaseUrl: () => "http://127.0.0.1:3001",
	hasTrustedApiBaseUrl: () => true,
	eventStreamBaseUrl: (base: string) => base,
	subscribeApiBaseUrl: () => () => {},
	apiErrorCode: (error: unknown) => (error as { code?: string } | null)?.code,
	apiErrorMessage: (error: unknown, fallback = "Request failed") =>
		error instanceof Error ? error.message : fallback,
	apiClient: {
		GET: async (path: string) => {
			const res = await globalThis.fetch(`http://127.0.0.1:3001${path}`);
			const payload = await res.json().catch(() => undefined);
			return res.ok ? { data: payload, response: res } : { error: payload, response: res };
		},
	},
}));

class MockEventSource {
	readyState = 1;
	onopen: ((event: Event) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	addEventListener() {}
	removeEventListener() {}
	close() {
		this.readyState = 2;
	}
}

function jsonResp(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function basePolicy(overrides?: Partial<HarnessProjectPolicy>): HarnessProjectPolicy {
	return {
		projectId: "proj-1",
		autonomyMode: "MANUAL_GRANTS",
		workspaceMode: "WORKTREE",
		protectedBranches: ["main", "master"],
		verificationProfile: "go-daemon",
		ignoreGlobs: [],
		autoPairSidecarExts: [".meta"],
		activeProcessNames: [],
		maxRedteamRounds: 2,
		maxRepairIterations: 3,
		workspacePath: "D:/Multi-Agents-Harness",
		defaultBranch: "main",
		currentBranch: "Vinh_dev",
		detachedHead: false,
		currentBranchProtected: false,
		...overrides,
	};
}

function OrchestratorComposerHarness({ projectId }: { projectId?: string }) {
	const unified = useOrchestratorUnifiedRunComposer({ projectId, sessionId: "orch-1" });
	return (
		<ChatComposer
			onSend={async () => {}}
			notice={unified.statusStrip}
			modeBar={unified.modeBar}
			submitOverride={unified.submitOverride}
			draftSessionId="orch-1"
			draftSessionIncarnation="orch-1"
		/>
	);
}

describe("HarnessWorkspaceContextBadge & Live Workspace Context", () => {
	const origES = globalThis.EventSource;
	const origFetch = globalThis.fetch;

	let mockPolicy: HarnessProjectPolicy;
	let policyFetchCount: number;
	let mockPacks: ProjectHarnessPacksResponse;

	beforeEach(() => {
		window.localStorage.clear();
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		policyFetchCount = 0;
		mockPolicy = basePolicy();
		mockPacks = {
			projectId: "proj-1",
			activePackId: "go-daemon",
			detectedPackId: "go-daemon",
			packs: [],
			resolvedCommands: { lintCmd: "go vet ./...", testCmd: "go test ./...", realAppTestCmd: "" },
		};

		globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url.endsWith("/api/v1/projects/proj-1/harness-policy") && method === "GET") {
				policyFetchCount += 1;
				return jsonResp(mockPolicy);
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-packs") && method === "GET") return jsonResp(mockPacks);
			if (url.endsWith("/api/v1/projects/proj-1/harness-runs") && method === "GET") {
				return jsonResp({ projectId: "proj-1", runs: [] });
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-leases") && method === "GET") {
				return jsonResp({ projectId: "proj-1", leases: [] });
			}
			if (url.endsWith("/api/v1/harness/role-configs") && method === "GET") return jsonResp({ roleConfigs: [] });
			if (url.endsWith("/api/v1/projects") && method === "GET") {
				return jsonResp({ projects: [{ id: "proj-1", name: "Harness", kind: "single_repo", path: "D:/Multi-Agents-Harness" }] });
			}
			if (url.endsWith("/api/v1/sessions") && method === "GET") return jsonResp({ sessions: [] });
			if (url.endsWith("/api/v1/settings") && method === "GET") {
				return jsonResp({ localEnabled: true, client: "", defaultSessionMode: "chat", chatHarnesses: [], trackerIntakeEnabled: false });
			}
			if (url.endsWith("/api/v1/harness/grants") && method === "GET") return jsonResp({ grants: [] });
			if (url.endsWith("/api/v1/harness/reviews") && method === "GET") return jsonResp({ reviews: [] });
			return jsonResp({ error: "unexpected" }, 404);
		}) as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.EventSource = origES;
		globalThis.fetch = origFetch;
	});

	it("renders Worktree · Vinh_dev, fallback labels, and 4-row mini-popover details", async () => {
		const onRefresh = vi.fn();
		const { rerender } = render(
			<HarnessWorkspaceContextBadge policy={basePolicy()} onRefresh={onRefresh} />,
		);

		const pill = screen.getByTestId("orchestrator-workspace-context-badge");
		expect(pill).toHaveTextContent("Worktree");
		expect(pill).toHaveTextContent("Vinh_dev");
		expect(pill).not.toHaveAttribute("data-workspace-warning");
		expect(pill).toHaveAttribute("data-composer-chrome");

		fireEvent.click(pill);
		const popover = await screen.findByTestId("orchestrator-workspace-context-badge-popover");
		expect(popover).toHaveTextContent("Worktree cô lập");
		expect(popover).toHaveTextContent("Vinh_dev");
		expect(popover).toHaveTextContent("main");
		expect(popover).toHaveTextContent("D:/Multi-Agents-Harness");
		expect(popover).toHaveTextContent("Cài đặt → Phân vai Harness (Studio Policy)");

		fireEvent.click(screen.getByTestId("workspace-context-refresh-btn"));
		expect(onRefresh).toHaveBeenCalledTimes(1);

		// Fallback to defaultBranch when currentBranch is empty, and mode-only when both are empty
		rerender(<HarnessWorkspaceContextBadge policy={basePolicy({ currentBranch: "", defaultBranch: "develop" })} />);
		expect(screen.getByTestId("orchestrator-workspace-context-badge")).toHaveTextContent("develop");

		rerender(<HarnessWorkspaceContextBadge policy={basePolicy({ currentBranch: "", defaultBranch: "" })} />);
		expect(screen.getByTestId("orchestrator-workspace-context-badge").textContent).toBe("Worktree");
	});

	it("renders In-Place · main protected warning and Detached HEAD badge state", async () => {
		const { rerender } = render(
			<HarnessWorkspaceContextBadge
				policy={basePolicy({
					workspaceMode: "IN_PLACE_BRANCH_LEASE",
					currentBranch: "main",
					currentBranchProtected: true,
				})}
			/>,
		);

		const pill = screen.getByTestId("orchestrator-workspace-context-badge");
		expect(pill).toHaveTextContent("In-Place");
		expect(pill).toHaveTextContent("main");
		expect(pill).toHaveAttribute("data-workspace-warning", "true");

		fireEvent.click(pill);
		const popover = await screen.findByTestId("orchestrator-workspace-context-badge-popover");
		expect(popover).toHaveTextContent("Trực tiếp trên nhánh (In-Place)");
		expect(popover).toHaveTextContent("Nhánh bảo vệ");
		expect(popover).toHaveTextContent("Sẽ bị chặn 409");

		rerender(
			<HarnessWorkspaceContextBadge
				policy={basePolicy({
					workspaceMode: "IN_PLACE_BRANCH_LEASE",
					currentBranch: "",
					detachedHead: true,
					currentBranchProtected: true,
				})}
			/>,
		);
		expect(screen.getByTestId("orchestrator-workspace-context-badge")).toHaveTextContent("HEAD rời");
		expect(screen.getByTestId("orchestrator-workspace-context-badge")).toHaveAttribute("data-workspace-warning", "true");
		expect(screen.getByTestId("orchestrator-workspace-context-badge-popover")).toHaveTextContent("Detached HEAD");
	});

	it("hides early warning in Chat mode, shows it in Quick/Standard/Full Studio, refetches on config open & refresh", async () => {
		mockPolicy = basePolicy({
			workspaceMode: "IN_PLACE_BRANCH_LEASE",
			currentBranch: "main",
			currentBranchProtected: true,
		});
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={qc}>
				<TooltipProvider>
					<OrchestratorComposerHarness projectId="proj-1" />
				</TooltipProvider>
			</QueryClientProvider>,
		);

		// Visible even in default Chat mode, but early warning banner stays hidden in Chat
		const badge = await screen.findByTestId("orchestrator-workspace-context-badge");
		expect(badge).toHaveTextContent("In-Place");
		expect(badge).toHaveTextContent("main");
		expect(badge).toHaveAttribute("data-workspace-warning", "true");
		expect(screen.queryByTestId("orchestrator-in-place-branch-warning")).not.toBeInTheDocument();

		// Quick, Standard, Full Studio all surface the early 409 warning without data-composer-notice
		for (const modeId of ["orchestrator-mode-quick", "orchestrator-mode-standard", "orchestrator-mode-full-studio"]) {
			fireEvent.click(screen.getByTestId(modeId));
			const warning = await screen.findByTestId("orchestrator-in-place-branch-warning");
			expect(warning).toHaveTextContent("409");
			expect(warning).toHaveTextContent("main");
			expect(warning).toHaveTextContent(
				"Hãy git checkout sang nhánh phát triển hoặc bấm nhãn không gian làm việc ngay bên dưới để đổi nhanh sang Worktree.",
			);
			expect(warning).not.toHaveAttribute("data-composer-notice");
		}

		// Opening Config popover triggers lightweight refetch and displays workspace section
		const fetchesBeforeConfigOpen = policyFetchCount;
		fireEvent.click(screen.getByTestId("orchestrator-unified-config-trigger"));
		const workspaceSection = await screen.findByTestId("orchestrator-unified-workspace-section");
		expect(workspaceSection).toHaveTextContent("Trực tiếp trên nhánh (In-Place)");
		expect(workspaceSection).toHaveTextContent("Cấu hình nhánh bảo vệ & profile: Cài đặt → Phân vai Harness");
		expect(workspaceSection).not.toHaveTextContent("Đổi chế độ tại:");
		await waitFor(() => expect(policyFetchCount).toBeGreaterThan(fetchesBeforeConfigOpen));

		// Simulate checkout to Vinh_dev outside app, then click refresh inside Config popover -> clears warning
		mockPolicy = basePolicy({
			workspaceMode: "IN_PLACE_BRANCH_LEASE",
			currentBranch: "Vinh_dev",
			currentBranchProtected: false,
		});
		fireEvent.click(screen.getByTestId("orchestrator-config-workspace-refresh-btn"));
		await waitFor(() => {
			expect(screen.getByTestId("orchestrator-workspace-context-badge")).toHaveTextContent("Vinh_dev");
			expect(screen.queryByTestId("orchestrator-in-place-branch-warning")).not.toBeInTheDocument();
		});
	});

	it("shows Detached HEAD early warning in Unified modes and stays hidden when projectId is omitted (Worker/Scratchpad/Remote)", async () => {
		mockPolicy = basePolicy({
			workspaceMode: "IN_PLACE_BRANCH_LEASE",
			currentBranch: "",
			detachedHead: true,
			currentBranchProtected: true,
		});
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const { rerender } = render(
			<QueryClientProvider client={qc}>
				<TooltipProvider>
					<OrchestratorComposerHarness projectId="proj-1" />
				</TooltipProvider>
			</QueryClientProvider>,
		);

		expect(await screen.findByTestId("orchestrator-workspace-context-badge")).toHaveTextContent("HEAD rời");
		fireEvent.click(screen.getByTestId("orchestrator-mode-standard"));
		expect(await screen.findByTestId("orchestrator-in-place-branch-warning")).toHaveTextContent("Detached HEAD");

		// Omitting projectId (Worker / Scratchpad / Remote) renders neither badge nor warning
		rerender(
			<QueryClientProvider client={qc}>
				<TooltipProvider>
					<OrchestratorComposerHarness projectId={undefined} />
				</TooltipProvider>
			</QueryClientProvider>,
		);
		expect(screen.queryByTestId("orchestrator-workspace-context-badge")).not.toBeInTheDocument();
		expect(screen.queryByTestId("orchestrator-in-place-branch-warning")).not.toBeInTheDocument();
	});

	it("renders workspace context badge next to Pack badge on HarnessUnifiedRunBar (Board) when policy loads", async () => {
		mockPolicy = basePolicy({ workspaceMode: "WORKTREE", currentBranch: "Vinh_dev" });
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={qc}>
				<HarnessUnifiedRunBar projectId="proj-1" />
			</QueryClientProvider>,
		);

		expect(await screen.findByTestId("harness-unified-pack-badge")).toHaveTextContent("go-daemon");
		const boardBadge = await screen.findByTestId("harness-unified-workspace-context-badge");
		expect(boardBadge).toHaveTextContent("Worktree");
		expect(boardBadge).toHaveTextContent("Vinh_dev");
	});
});
