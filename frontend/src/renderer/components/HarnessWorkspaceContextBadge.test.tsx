import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessUnifiedRunBar } from "./HarnessUnifiedRunBar";
import { HarnessWorkspaceContextBadge } from "./HarnessWorkspaceContextBadge";
import { ChatComposer } from "./chat/ChatComposer";
import { useOrchestratorUnifiedRunComposer } from "./chat/useOrchestratorUnifiedRunComposer";
import { TooltipProvider } from "./ui/tooltip";
import type { HarnessProjectPolicy, HarnessWorkplace, ProjectHarnessPacksResponse } from "../lib/harness-grant-api";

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

function workplaceOf(overrides?: Partial<HarnessWorkplace>): HarnessWorkplace {
	return {
		projectId: "proj-1",
		folder: "D:\\Work\\Shop",
		tasksShareFolder: true,
		branch: "work",
		branchState: "named",
		uncommittedFiles: 7,
		filesCounted: true,
		sentence: "You work directly in the project folder `D:\\Work\\Shop` on the checked-out branch `work`.",
		waiting: [],
		copies: [],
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
	/** Null means that the workplace cannot be read; the badge then shows what the settings know. */
	let mockWorkplace: HarnessWorkplace | null;
	let policyFetchCount: number;
	let mockPacks: ProjectHarnessPacksResponse;

	beforeEach(() => {
		window.localStorage.clear();
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		policyFetchCount = 0;
		mockPolicy = basePolicy();
		mockWorkplace = null;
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
			if (mockWorkplace && url.endsWith("/api/v1/projects/proj-1/harness-workplace") && method === "GET") {
				return jsonResp(mockWorkplace);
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

	it("shows folder, branch, and file count, and in the panel word for word the sentence for the AI", async () => {
		const onRefresh = vi.fn();
		const { rerender } = render(
			<HarnessWorkspaceContextBadge
				policy={basePolicy({ defaultBranch: "develop" })}
				workplace={workplaceOf()}
				onRefresh={onRefresh}
			/>,
		);

		const pill = screen.getByTestId("orchestrator-workspace-context-badge");
		expect(pill.textContent).toBe("Shop·work·7 file chưa commit");
		expect(pill).not.toHaveAttribute("data-workspace-warning");
		expect(pill).toHaveAttribute("data-composer-chrome");

		fireEvent.click(pill);
		const popover = await screen.findByTestId("orchestrator-workspace-context-badge-popover");
		expect(screen.getByTestId("workspace-folder")).toHaveTextContent("D:\\Work\\Shop");
		expect(screen.getByTestId("workspace-file-count")).toHaveTextContent("7 file chưa commit");
		expect(screen.getByTestId("workspace-ai-sentence").textContent).toBe(workplaceOf().sentence);
		expect(popover).toHaveTextContent("develop");
		expect(popover).toHaveTextContent("Cài đặt → Phân vai Harness");
		expect(popover).not.toHaveTextContent(/Worktree|In-Place/);

		fireEvent.click(screen.getByTestId("workspace-context-refresh-btn"));
		expect(onRefresh).toHaveBeenCalledTimes(1);

		// An unknown branch is called unknown: the default branch never takes its place.
		rerender(
			<HarnessWorkspaceContextBadge
				policy={basePolicy({ currentBranch: "", defaultBranch: "develop" })}
				workplace={workplaceOf({ branch: undefined, branchState: "unreadable", filesCounted: false })}
			/>,
		);
		expect(screen.getByTestId("orchestrator-workspace-context-badge").textContent).toBe("Shop·chưa rõ nhánh");
		rerender(<HarnessWorkspaceContextBadge policy={basePolicy({ currentBranch: "", defaultBranch: "develop" })} />);
		expect(screen.getByTestId("orchestrator-workspace-context-badge")).toHaveTextContent("chưa rõ nhánh");
		expect(screen.getByTestId("orchestrator-workspace-context-badge")).not.toHaveTextContent("develop");
	});

	it("warns on a protected branch and on a detached HEAD, and says that several repositories keep copies", async () => {
		const { rerender } = render(
			<HarnessWorkspaceContextBadge
				policy={basePolicy()}
				workplace={workplaceOf({ branch: "main", refusal: "no task that writes can start" })}
			/>,
		);

		const pill = screen.getByTestId("orchestrator-workspace-context-badge");
		expect(pill).toHaveTextContent("main");
		expect(pill).toHaveAttribute("data-workspace-warning", "true");

		fireEvent.click(pill);
		const popover = await screen.findByTestId("orchestrator-workspace-context-badge-popover");
		expect(popover).toHaveTextContent("Nhánh bảo vệ");
		expect(popover).toHaveTextContent("Task ghi file sẽ bị từ chối");

		rerender(
			<HarnessWorkspaceContextBadge
				policy={basePolicy()}
				workplace={workplaceOf({ branch: undefined, branchState: "detached", commit: "1a2b3c4", refusal: "no branch" })}
			/>,
		);
		expect(screen.getByTestId("orchestrator-workspace-context-badge")).toHaveTextContent("HEAD rời (1a2b3c4)");
		expect(screen.getByTestId("orchestrator-workspace-context-badge")).toHaveAttribute("data-workspace-warning", "true");
		expect(screen.getByTestId("orchestrator-workspace-context-badge-popover")).toHaveTextContent("Detached HEAD");

		rerender(
			<HarnessWorkspaceContextBadge
				policy={basePolicy()}
				workplace={workplaceOf({ tasksShareFolder: false, sentence: undefined })}
			/>,
		);
		expect(screen.getByTestId("workspace-copies-note")).toHaveTextContent("mỗi task làm việc trong một bản sao riêng");
		expect(screen.queryByTestId("workspace-ai-sentence")).not.toBeInTheDocument();
		expect(screen.getByTestId("orchestrator-workspace-context-badge")).not.toHaveAttribute("data-workspace-warning");
	});

	it("hides early warning in Chat mode, shows it in Quick/Standard/Full Studio, refetches on config open & refresh", async () => {
		mockWorkplace = workplaceOf({ branch: "main", refusal: "no task that writes can start" });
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
		expect(badge).toHaveTextContent("main");
		expect(badge).toHaveAttribute("data-workspace-warning", "true");
		expect(screen.queryByTestId("orchestrator-in-place-branch-warning")).not.toBeInTheDocument();

		// Quick, Standard, Full Studio all say early that the run will be refused, and what to do
		for (const modeId of ["orchestrator-mode-quick", "orchestrator-mode-standard", "orchestrator-mode-full-studio"]) {
			fireEvent.click(screen.getByTestId(modeId));
			const warning = await screen.findByTestId("orchestrator-in-place-branch-warning");
			expect(warning).toHaveTextContent('nhánh được bảo vệ "main"');
			expect(warning).toHaveTextContent("Hãy checkout sang một nhánh làm việc");
			expect(warning).not.toHaveTextContent("Worktree");
			expect(warning).not.toHaveAttribute("data-composer-notice");
		}

		// Opening Config popover triggers lightweight refetch and displays workspace section
		const fetchesBeforeConfigOpen = policyFetchCount;
		fireEvent.click(screen.getByTestId("orchestrator-unified-config-trigger"));
		const workspaceSection = await screen.findByTestId("orchestrator-unified-workspace-section");
		expect(workspaceSection).toHaveTextContent("D:\\Work\\Shop");
		expect(workspaceSection).toHaveTextContent("Cấu hình nhánh bảo vệ & profile: Cài đặt → Phân vai Harness");
		expect(workspaceSection).not.toHaveTextContent("Đổi chế độ tại:");
		await waitFor(() => expect(policyFetchCount).toBeGreaterThan(fetchesBeforeConfigOpen));

		// Simulate checkout to Vinh_dev outside app, then click refresh inside Config popover -> clears warning
		mockWorkplace = workplaceOf({ branch: "Vinh_dev" });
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
		mockWorkplace = workplaceOf({ branch: "Vinh_dev" });
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={qc}>
				<HarnessUnifiedRunBar projectId="proj-1" />
			</QueryClientProvider>,
		);

		expect(await screen.findByTestId("harness-unified-pack-badge")).toHaveTextContent("go-daemon");
		const boardBadge = await screen.findByTestId("harness-unified-workspace-context-badge");
		expect(boardBadge.textContent).toBe("Shop·Vinh_dev·7 file chưa commit");
	});
});
