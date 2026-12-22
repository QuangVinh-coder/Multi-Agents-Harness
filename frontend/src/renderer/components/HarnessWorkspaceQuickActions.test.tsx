import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessWorkspaceContextBadge } from "./HarnessWorkspaceContextBadge";
import { HarnessWorkspaceQuickActions } from "./HarnessWorkspaceQuickActions";
import type { HarnessProjectPolicy } from "../lib/harness-grant-api";
import { useUiStore } from "../stores/ui-store";

const spawnOrchestratorMock = vi.fn();

vi.mock("../lib/api-client", () => ({
	getApiBaseUrl: () => "http://127.0.0.1:3001",
	hasTrustedApiBaseUrl: () => true,
	eventStreamBaseUrl: (base: string) => base,
	subscribeApiBaseUrl: () => () => {},
	apiErrorCode: (error: unknown) => (error as { code?: string } | null)?.code,
	apiErrorMessage: (error: unknown, fallback = "Request failed") =>
		error instanceof Error ? error.message : fallback,
}));

vi.mock("../lib/spawn-orchestrator", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../lib/spawn-orchestrator")>();
	return {
		...actual,
		spawnOrchestrator: (...args: unknown[]) => spawnOrchestratorMock(...args),
	};
});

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
		autonomyMode: "ZERO_TOUCH_DEV_LEASE",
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
		orchestratorWorkspaceMode: "WORKTREE",
		orchestratorWorkspaceMismatch: false,
		...overrides,
	};
}

describe("HarnessWorkspaceQuickActions & Drift/Mismatch UX", () => {
	const origES = globalThis.EventSource;
	const origFetch = globalThis.fetch;

	let policyPutPayloads: Record<string, unknown>[];
	let projectPutPayloads: Record<string, unknown>[];
	let failNextPolicyPut: string | null;
	let mockProjectDetail: Record<string, unknown>;

	function renderWithQuery(ui: React.ReactElement) {
		const qc = new QueryClient({
			defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
		});
		const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
		const view = render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
		return { ...view, qc, invalidateSpy };
	}

	beforeEach(() => {
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		spawnOrchestratorMock.mockReset();
		policyPutPayloads = [];
		projectPutPayloads = [];
		failNextPolicyPut = null;
		mockProjectDetail = {
			status: "ok",
			project: {
				id: "proj-1",
				name: "Multi-Agents-Harness",
				kind: "single_repo",
				config: {
					defaultBranch: "main",
					postCreate: ["npm ci"],
					worker: { agent: "codex", model: "gpt-5.4" },
					orchestrator: { agent: "claude-code", agentConfig: { model: "claude-opus-4-6" } },
					sessionPrefix: "mah",
				},
			},
		};

		globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url.endsWith("/api/v1/projects/proj-1/harness-policy") && method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				policyPutPayloads.push(body);
				if (failNextPolicyPut) {
					const message = failNextPolicyPut;
					failNextPolicyPut = null;
					return jsonResp({ error: { message } }, 409);
				}
				const nextMode = String(body.workspaceMode ?? "WORKTREE");
				return jsonResp(
					basePolicy({
						workspaceMode: nextMode,
						orchestratorWorkspaceMode: "WORKTREE",
						orchestratorWorkspaceMismatch: nextMode !== "WORKTREE",
					}),
				);
			}
			if (url.endsWith("/api/v1/projects/proj-1") && method === "GET") {
				return jsonResp(mockProjectDetail);
			}
			if (url.endsWith("/api/v1/projects/proj-1") && method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				projectPutPayloads.push(body);
				return jsonResp({ status: "ok", project: { id: "proj-1", name: body.displayName, config: body.config } });
			}
			return jsonResp({ error: "unexpected" }, 404);
		}) as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.EventSource = origES;
		globalThis.fetch = origFetch;
	});

	it("switches Worktree <-> In-Place sending ONLY { workspaceMode }, surfaces inline errors, and respects disableModeSwitch", async () => {
		const { rerender, qc } = renderWithQuery(
			<HarnessWorkspaceQuickActions projectId="proj-1" policy={basePolicy()} />,
		);

		const worktreeBtn = screen.getByTestId("workspace-mode-switch-worktree");
		const inPlaceBtn = screen.getByTestId("workspace-mode-switch-in-place");
		expect(worktreeBtn).toHaveAttribute("aria-checked", "true");
		expect(inPlaceBtn).toHaveAttribute("aria-checked", "false");

		fireEvent.click(inPlaceBtn);
		await waitFor(() => {
			expect(policyPutPayloads).toEqual([{ workspaceMode: "IN_PLACE_BRANCH_LEASE" }]);
		});

		failNextPolicyPut = "Policy locked during active lease";
		rerender(
			<QueryClientProvider client={qc}>
				<HarnessWorkspaceQuickActions
					projectId="proj-1"
					policy={basePolicy({ workspaceMode: "IN_PLACE_BRANCH_LEASE" })}
				/>
			</QueryClientProvider>,
		);
		fireEvent.click(screen.getByTestId("workspace-mode-switch-worktree"));
		expect(await screen.findByTestId("workspace-quick-action-error")).toHaveTextContent(
			"Policy locked during active lease",
		);

		rerender(
			<QueryClientProvider client={qc}>
				<HarnessWorkspaceQuickActions projectId="proj-1" policy={basePolicy()} disableModeSwitch />
			</QueryClientProvider>,
		);
		expect(screen.getByTestId("workspace-mode-switch-worktree")).toBeDisabled();
		expect(screen.getByTestId("workspace-mode-switch-in-place")).toBeDisabled();
	});

	it("shows Worktree branch drift notice, updates defaultBranch preserving full config, and prompts Orchestrator restart", async () => {
		const { invalidateSpy } = renderWithQuery(
			<HarnessWorkspaceContextBadge projectId="proj-1" policy={basePolicy()} />,
		);

		const pill = screen.getByTestId("orchestrator-workspace-context-badge");
		expect(pill).toHaveAttribute("data-workspace-drift", "true");
		expect(screen.getByTestId("orchestrator-workspace-context-badge-advisory-dot")).toBeInTheDocument();

		fireEvent.click(pill);
		const driftBox = await screen.findByTestId("workspace-branch-drift-notice");
		expect(driftBox).toHaveTextContent("Vinh_dev");
		expect(driftBox).toHaveTextContent("main");

		const setBtn = screen.getByTestId("workspace-set-default-branch-btn");
		expect(setBtn).toHaveTextContent('Đặt "Vinh_dev" làm nhánh gốc');
		fireEvent.click(setBtn);

		await waitFor(() => {
			expect(projectPutPayloads).toHaveLength(1);
		});
		expect(projectPutPayloads[0]).toEqual({
			displayName: "Multi-Agents-Harness",
			config: {
				defaultBranch: "Vinh_dev",
				postCreate: ["npm ci"],
				worker: { agent: "codex", model: "gpt-5.4" },
				orchestrator: { agent: "claude-code", agentConfig: { model: "claude-opus-4-6" } },
				sessionPrefix: "mah",
			},
		});

		expect(await screen.findByTestId("workspace-restart-orchestrator-btn")).toBeInTheDocument();
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["harness", "studio-policy"] });
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["project", "proj-1"] });
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["project-config", "proj-1"] });
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["workspaces"] });
	});

	it("surfaces Orchestrator mismatch advisory dot + 1-click Restart and navigates to the new session", async () => {
		spawnOrchestratorMock.mockResolvedValue("orch-session-new");
		const onRestarted = vi.fn();

		const { invalidateSpy } = renderWithQuery(
			<HarnessWorkspaceContextBadge
				projectId="proj-1"
				policy={basePolicy({
					workspaceMode: "IN_PLACE_BRANCH_LEASE",
					currentBranch: "Vinh_dev",
					defaultBranch: "main",
					orchestratorWorkspaceMode: "WORKTREE",
					orchestratorWorkspaceMismatch: true,
				})}
				restartSource="restart"
				onOrchestratorRestarted={onRestarted}
			/>,
		);

		const pill = screen.getByTestId("orchestrator-workspace-context-badge");
		expect(pill).toHaveAttribute("data-orchestrator-mismatch", "true");
		expect(pill).not.toHaveAttribute("data-workspace-drift");
		expect(screen.getByTestId("orchestrator-workspace-context-badge-advisory-dot")).toBeInTheDocument();

		fireEvent.click(pill);
		expect(screen.queryByTestId("workspace-branch-drift-notice")).not.toBeInTheDocument();
		const restartNotice = await screen.findByTestId("workspace-restart-orchestrator-notice");
		expect(restartNotice).toHaveTextContent("Worktree");
		expect(restartNotice).toHaveTextContent("In-Place");

		fireEvent.click(screen.getByTestId("workspace-restart-orchestrator-btn"));

		await waitFor(() => {
			expect(spawnOrchestratorMock).toHaveBeenCalledWith("proj-1", "restart", true);
			expect(onRestarted).toHaveBeenCalledWith("orch-session-new");
		});
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["workspaces"] });
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["harness", "studio-policy"] });
		expect(useUiStore.getState().restartingProjectIds.has("proj-1")).toBe(false);
	});

	it("omits quick actions in read-only mode (no projectId) and skips drift on case-insensitive match or Detached HEAD", async () => {
		const { rerender, qc } = renderWithQuery(
			<HarnessWorkspaceContextBadge
				policy={basePolicy({
					currentBranch: "MAIN",
					defaultBranch: "main",
				})}
			/>,
		);

		const pill = screen.getByTestId("orchestrator-workspace-context-badge");
		expect(pill).not.toHaveAttribute("data-workspace-drift");
		expect(screen.queryByTestId("orchestrator-workspace-context-badge-advisory-dot")).not.toBeInTheDocument();

		fireEvent.click(pill);
		expect(await screen.findByTestId("orchestrator-workspace-context-badge-popover")).toBeInTheDocument();
		expect(screen.queryByTestId("workspace-quick-actions")).not.toBeInTheDocument();

		rerender(
			<QueryClientProvider client={qc}>
				<HarnessWorkspaceQuickActions
					projectId="proj-1"
					policy={basePolicy({ detachedHead: true, currentBranch: "", defaultBranch: "main" })}
				/>
			</QueryClientProvider>,
		);
		expect(screen.queryByTestId("workspace-branch-drift-notice")).not.toBeInTheDocument();
	});
});
