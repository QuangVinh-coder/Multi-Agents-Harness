import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../ui/tooltip";
import { lexicalEditorText, typeInLexicalEditor } from "../../test/lexical";
import { ChatComposer } from "./ChatComposer";
import { useOrchestratorUnifiedRunComposer } from "./useOrchestratorUnifiedRunComposer";
import type {
	HarnessBatchTrace,
	HarnessResourceLease,
	HarnessRoleConfig,
	HarnessUnifiedRun,
	ProjectHarnessPacksResponse,
} from "../../lib/harness-grant-api";

vi.mock("../../lib/api-client", () => ({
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
	static instances: MockEventSource[] = [];
	readonly url: string;
	readyState = 1;
	onopen: ((event: Event) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	private listeners = new Map<string, Set<(event: Event) => void>>();
	constructor(url: string) {
		this.url = url;
		MockEventSource.instances.push(this);
	}
	addEventListener(type: string, listener: (event: Event) => void) {
		const set = this.listeners.get(type) ?? new Set();
		set.add(listener);
		this.listeners.set(type, set);
	}
	removeEventListener(type: string, listener: (event: Event) => void) {
		this.listeners.get(type)?.delete(listener);
	}
	emit(type: string, data: unknown) {
		const event = new MessageEvent(type, { data: JSON.stringify(data) });
		for (const listener of this.listeners.get(type) ?? []) listener(event);
	}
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

function ComposerHarness({
	projectId,
	sessionId = "orch-1",
	onSend,
	willQueue = false,
	disabled = false,
	sentMessages = ["Earlier chat prompt"],
}: {
	projectId?: string;
	sessionId?: string;
	onSend: (text: string) => Promise<void> | void;
	willQueue?: boolean;
	disabled?: boolean;
	sentMessages?: readonly string[];
}) {
	const unified = useOrchestratorUnifiedRunComposer({ projectId, sessionId });
	return (
		<>
			<ChatComposer
				onSend={onSend}
				notice={unified.statusStrip}
				modeBar={unified.modeBar}
				submitOverride={unified.submitOverride}
				willQueue={willQueue}
				disabled={disabled}
				onInterrupt={willQueue ? () => {} : undefined}
				sentMessages={sentMessages}
				draftSessionId={sessionId}
				draftSessionIncarnation={sessionId}
			/>
			{unified.traceSheet}
		</>
	);
}

describe("OrchestratorUnifiedRunComposer", () => {
	const origES = globalThis.EventSource;
	const origFetch = globalThis.fetch;

	let specialistTasksAvailable: boolean;
	let mockPacks: ProjectHarnessPacksResponse;
	let mockRuns: HarnessUnifiedRun[];
	let mockTraces: HarnessBatchTrace[];
	let mockLeases: HarnessResourceLease[];
	let roleConfigs: HarnessRoleConfig[];
	let startPayloads: Record<string, unknown>[];
	let startErrorResponse: { status: number; message: string } | null;
	let fetchSpy: ReturnType<typeof vi.fn>;
	let onSendSpy: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

	function renderHarness(props?: Partial<Parameters<typeof ComposerHarness>[0]>) {
		const qc = new QueryClient({
			defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
		});
		const ui = (overrideProps?: Partial<Parameters<typeof ComposerHarness>[0]>) => (
			<QueryClientProvider client={qc}>
				<TooltipProvider>
					<ComposerHarness
						projectId="proj-1"
						onSend={onSendSpy}
						{...props}
						{...overrideProps}
					/>
				</TooltipProvider>
			</QueryClientProvider>
		);
		const view = render(ui());
		return { ...view, rerenderWith: (next: Partial<Parameters<typeof ComposerHarness>[0]>) => view.rerender(ui(next)) };
	}

	beforeEach(() => {
		window.localStorage.clear();
		MockEventSource.instances = [];
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		const nowIso = "2026-12-21T12:00:00Z";
		startPayloads = [];
		startErrorResponse = null;
		specialistTasksAvailable = true;
		mockRuns = [];
		mockTraces = [];
		mockLeases = [];
		onSendSpy = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
		mockPacks = {
			projectId: "proj-1",
			activePackId: "go-daemon",
			detectedPackId: "go-daemon",
			packs: [
				{
					apiVersion: "harness.v2/pack", id: "go-daemon", displayName: "Go Daemon",
					legacyVerificationProfile: "go-daemon", guildCount: 3, detect: { weight: 80 },
					workspace: { defaultMode: "WORKTREE", protectedBranches: ["main"], ignoreGlobs: [], autoPairSidecarExts: [], activeProcessNames: [] },
					verification: { protectedVerificationGlobs: [], defaultCommands: {}, evidenceKinds: [], sliceLimits: { maxFilesPerNode: 12, maxDiffLines: 600, enforcement: "warn" } },
					redTeamPolicy: { mode: "loopback_http", allowedMcpServers: [], allowCodexLoopbackHttpProbe: true, promptRules: [] },
					guilds: [],
				},
				{
					apiVersion: "harness.v2/pack", id: "generic", displayName: "Generic",
					legacyVerificationProfile: "generic", guildCount: 2, detect: { weight: 10 },
					workspace: { defaultMode: "WORKTREE", protectedBranches: ["main"], ignoreGlobs: [], autoPairSidecarExts: [], activeProcessNames: [] },
					verification: { protectedVerificationGlobs: [], defaultCommands: {}, evidenceKinds: [], sliceLimits: { maxFilesPerNode: 12, maxDiffLines: 600, enforcement: "warn" } },
					redTeamPolicy: { mode: "loopback_http", allowedMcpServers: [], allowCodexLoopbackHttpProbe: true, promptRules: [] },
					guilds: [],
				},
			],
			resolvedCommands: { shell: "bash", lintCmd: "go vet ./...", testCmd: "go test ./...", realAppTestCmd: "" },
		};
		roleConfigs = [
			{ scopeType: "PROJECT", scopeId: "proj-1", role: "EXECUTOR", provider: "codex", model: "gpt-5.4", effort: "high" },
			{ scopeType: "PROJECT", scopeId: "proj-1", role: "TESTER", provider: "agy", model: "gemini-4-carbon-high", effort: "high" },
		];

		fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url.includes("/api/v1/projects/proj-1/harness-dag/") && method === "GET") {
				const nodes = [{ id: "intake", phaseNo: 1, phaseKind: "INTAKE_DAG" }];
				if (specialistTasksAvailable && !url.endsWith("/no-tasks")) {
					nodes.push({ id: "delivery", phaseNo: 3, phaseKind: "SPECIALIST_EXEC" });
				}
				return jsonResp({ projectId: "proj-1", nodes });
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-packs") && method === "GET") return jsonResp(mockPacks);
			if (url.includes("/api/v1/projects/proj-1/harness-runs/") && url.endsWith("/continue") && method === "POST") {
				const updated: HarnessUnifiedRun = { ...mockRuns[0]!, status: "RUNNING", pausedAtPhase: 0, currentPhase: 3 };
				mockRuns = [updated];
				return jsonResp(updated);
			}
			if (url.includes("/api/v1/projects/proj-1/harness-runs/") && url.endsWith("/stop") && method === "POST") {
				const updated: HarnessUnifiedRun = { ...mockRuns[0]!, status: "STOPPING" };
				mockRuns = [updated];
				return jsonResp(updated);
			}
			if (url.includes("/api/v1/projects/proj-1/harness-runs/") && url.includes("/trace") && method === "GET") {
				return jsonResp({ projectId: "proj-1", batchId: mockRuns[0]?.batchId ?? "b-1", traces: mockTraces });
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-runs") && method === "GET") {
				return jsonResp({ projectId: "proj-1", runs: mockRuns });
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-runs") && method === "POST") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				startPayloads.push(body);
				if (startErrorResponse) {
					return jsonResp({ error: { message: startErrorResponse.message } }, startErrorResponse.status);
				}
				const created: HarnessUnifiedRun = {
					batchId: (typeof body.batchId === "string" && body.batchId) || "batch-orch-1",
					projectId: "proj-1",
					packId: (typeof body.packId === "string" && body.packId) || "go-daemon",
					preset: String(body.preset ?? "quick"),
					runMode: String(body.runMode ?? "step"),
					status: "RUNNING",
					currentPhase: body.preset === "quick" ? 3 : 1,
					completedPhase: 0,
					maxRepairIterations: Number(body.maxRepairIterations ?? 3),
					totalNodes: 2,
					doneNodes: [],
					quarantinedNodes: [],
					blockedNodes: [],
					startedAt: nowIso,
					updatedAt: nowIso,
				};
				mockRuns = [created];
				return jsonResp(created, 202);
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-leases") && method === "GET") return jsonResp({ projectId: "proj-1", leases: mockLeases });
			if (url.endsWith("/api/v1/harness/role-configs") && method === "GET") return jsonResp({ roleConfigs });
			if (url.endsWith("/api/v1/projects") && method === "GET") {
				return jsonResp({ projects: [{ id: "proj-1", name: "Daemon", kind: "single_repo", path: "/tmp/proj-1" }] });
			}
			if (url.endsWith("/api/v1/sessions") && method === "GET") {
				return jsonResp({
					sessions: [
						{ id: "sess-w1", projectId: "proj-1", kind: "worker", harness: "codex", displayName: "Worker One", status: "idle", activity: { state: "idle", lastActivityAt: nowIso }, prs: [], updatedAt: nowIso },
						{ id: "sess-int", projectId: "proj-1", kind: "worker", harness: "codex", displayName: "Final Integration", status: "idle", activity: { state: "idle", lastActivityAt: nowIso }, prs: [], updatedAt: nowIso },
					],
				});
			}
			if (url.endsWith("/api/v1/settings") && method === "GET") {
				return jsonResp({ localEnabled: true, client: "", defaultSessionMode: "chat", chatHarnesses: [], trackerIntakeEnabled: false });
			}
			if (url.endsWith("/api/v1/harness/grants") && method === "GET") {
				return jsonResp({
					grants: [
						{ sessionId: "sess-w1", scope: "src/a.go", role: "EXECUTOR", model: "gpt-5.4", ownerOlId: "OL-1", phase: "PHASE_2", approvalStatus: "APPROVED_WAITING_RUN", decisionNote: "", updatedAt: nowIso },
						{ sessionId: "sess-int", scope: "src/**", role: "EXECUTOR", model: "gpt-5.4", ownerOlId: "OL-1", phase: "PHASE_2", approvalStatus: "RUNNING", decisionNote: "", updatedAt: nowIso },
					],
				});
			}
			if (url.endsWith("/api/v1/harness/reviews") && method === "GET") return jsonResp({ reviews: [] });
			return jsonResp({ error: "unexpected" }, 404);
		});
		globalThis.fetch = fetchSpy as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.EventSource = origES;
		globalThis.fetch = origFetch;
	});

	it("renders nothing when unifiedRunProjectId is omitted (worker/isolated isolation)", () => {
		renderHarness({ projectId: undefined });
		expect(screen.queryByTestId("orchestrator-unified-mode-bar")).not.toBeInTheDocument();
		expect(screen.queryByTestId("orchestrator-unified-status-strip")).not.toBeInTheDocument();
	});

	it("keeps Chat mode 100% ordinary without Unified Run controls or API calls", async () => {
		renderHarness();
		expect(screen.getByTestId("orchestrator-mode-chat")).toHaveAttribute("aria-checked", "true");
		expect(screen.queryByTestId("orchestrator-full-studio-run-mode")).not.toBeInTheDocument();
		expect(screen.queryByTestId("orchestrator-unified-config-trigger")).not.toBeInTheDocument();

		const textbox = screen.getByLabelText("Message the agent") as HTMLElement;
		await typeInLexicalEditor(textbox, "Hello orchestrator");
		await userEvent.keyboard("{Enter}");

		await waitFor(() => expect(onSendSpy).toHaveBeenCalledTimes(1));
		expect(onSendSpy.mock.calls[0]?.[0]).toBe("Hello orchestrator");
		expect(startPayloads).toEqual([]);
	});

	it("keeps a Chat draft across both empty plan notices without launching a run", async () => {
		specialistTasksAvailable = false;
		renderHarness();
		const editor = screen.getByLabelText("Message the agent") as HTMLElement;
		const draft = "Plan a release for Friday";
		await typeInLexicalEditor(editor, draft);
		for (const mode of ["standard", "full-studio"]) {
			fireEvent.click(screen.getByTestId("orchestrator-mode-" + mode));
			expect(await screen.findByText(/Chưa có task nào/)).toHaveTextContent("3A.1");
			expect(screen.getByTestId("orchestrator-unified-submit-btn")).toBeDisabled();
			fireEvent.keyDown(editor, { key: "Enter" });
			expect(lexicalEditorText(editor)).toContain(draft);
		}
		fireEvent.click(screen.getByTestId("orchestrator-mode-chat"));
		expect(screen.queryByText(/Chưa có task nào/)).toBeNull();
		expect(lexicalEditorText(editor)).toContain(draft);
		expect(startPayloads).toEqual([]);
		expect(onSendSpy).not.toHaveBeenCalled();
	});

	it("runs Quick mode on empty submit even while chat turn is running, hides Step/Overnight and mode badge", async () => {
		renderHarness({ willQueue: true, disabled: true });
		fireEvent.click(screen.getByTestId("orchestrator-mode-quick"));
		expect(screen.queryByTestId("orchestrator-full-studio-run-mode")).not.toBeInTheDocument();

		fireEvent.click(screen.getByTestId("orchestrator-unified-config-trigger"));
		fireEvent.click(await screen.findByRole("checkbox", { name: "Worker One" }));
		expect(screen.getByRole("checkbox", { name: "Final Integration" })).toBeEnabled();
		expect(screen.queryByTestId("orchestrator-unified-integration-select")).not.toBeInTheDocument();

		const submitBtn = screen.getByTestId("orchestrator-unified-submit-btn");
		expect(submitBtn).not.toBeDisabled();
		fireEvent.click(submitBtn);

		await waitFor(() => {
			expect(startPayloads).toContainEqual({
				preset: "quick",
				runMode: "step",
				rootSessionId: "orch-1",
				sessionIds: ["sess-w1"],
			});
		});
		expect(onSendSpy).not.toHaveBeenCalled();
		expect(await screen.findByTestId("orchestrator-unified-run-active")).toBeInTheDocument();
		expect(screen.queryByTestId("orchestrator-unified-mode-badge")).not.toBeInTheDocument();
	});

	it("runs Standard mode unattended without Overnight guardrails, clears draft on success, and disables ArrowUp recall", async () => {
		renderHarness({ sentMessages: ["Old chat message"] });
		fireEvent.click(screen.getByTestId("orchestrator-mode-standard"));
		expect(screen.queryByTestId("orchestrator-full-studio-run-mode")).not.toBeInTheDocument();

		fireEvent.click(screen.getByTestId("orchestrator-unified-config-trigger"));
		expect(screen.queryByTestId("orchestrator-unified-overnight-options")).not.toBeInTheDocument();
		fireEvent.change(screen.getByTestId("orchestrator-unified-max-parallel-input"), { target: { value: "3" } });
		fireEvent.change(screen.getByTestId("orchestrator-unified-batch-input"), { target: { value: "batch-std-1" } });

		const textbox = screen.getByLabelText("Message the agent") as HTMLElement;
		textbox.focus();
		fireEvent.keyDown(textbox, { key: "ArrowUp" });
		expect(lexicalEditorText(textbox)).not.toContain("Old chat message");

		await typeInLexicalEditor(textbox, "Build filter API");
		fireEvent.click(screen.getByTestId("orchestrator-unified-submit-btn"));

		await waitFor(() => {
			expect(startPayloads).toContainEqual({
				preset: "standard",
				runMode: "unattended",
				rootSessionId: "orch-1",
				brief: "Build filter API",
				batchId: "batch-std-1",
				maxParallel: 3,
			});
		});
		expect(onSendSpy).not.toHaveBeenCalled();
		await waitFor(() => expect(lexicalEditorText(textbox).trim()).toBe(""));
		expect(await screen.findByTestId("orchestrator-unified-run-active")).toBeInTheDocument();
		expect(screen.queryByTestId("orchestrator-unified-mode-badge")).not.toBeInTheDocument();
	});

	it("shows Step/Overnight toggle and Overnight guardrails ONLY in Full Studio mode", async () => {
		renderHarness();
		fireEvent.click(screen.getByTestId("orchestrator-mode-full-studio"));
		expect(screen.getByTestId("orchestrator-full-studio-run-mode")).toBeInTheDocument();
		expect(screen.getByTestId("orchestrator-run-mode-step")).toHaveAttribute("aria-checked", "true");

		// Step default hides Overnight guardrails
		fireEvent.click(screen.getByTestId("orchestrator-unified-config-trigger"));
		expect(screen.queryByTestId("orchestrator-unified-overnight-options")).not.toBeInTheDocument();

		// Switch to Overnight reveals guardrails
		fireEvent.click(screen.getByTestId("orchestrator-run-mode-unattended"));
		expect(await screen.findByTestId("orchestrator-unified-overnight-options")).toBeInTheDocument();
		await screen.findByRole("option", { name: /Generic \(generic\)/ });
		expect(await screen.findByTestId("orchestrator-unified-resolved-commands")).toHaveTextContent("shell: bash");
		fireEvent.change(screen.getByTestId("orchestrator-unified-pack-select"), { target: { value: "generic" } });
		expect(screen.queryByText("shell: bash")).not.toBeInTheDocument();
		expect(screen.queryByTestId("orchestrator-unified-hours-input")).not.toBeInTheDocument();
		fireEvent.change(screen.getByTestId("orchestrator-unified-repair-input"), { target: { value: "4" } });
		fireEvent.change(screen.getByTestId("orchestrator-unified-budget-input"), { target: { value: "150000" } });

		const textbox = screen.getByLabelText("Message the agent") as HTMLElement;
		await typeInLexicalEditor(textbox, "Overnight release polish");
		fireEvent.click(screen.getByTestId("orchestrator-unified-submit-btn"));

		await waitFor(() => {
			expect(startPayloads).toContainEqual({
				preset: "full-studio",
				runMode: "unattended",
				packId: "generic",
				rootSessionId: "orch-1",
				brief: "Overnight release polish",
				maxParallel: 2,
				maxRepairIterations: 4,
				maxTokenBudget: 150000,
				quarantineOnStuck: true,
			});
		});
		expect(startPayloads).toHaveLength(1);
		expect(startPayloads[0]).not.toHaveProperty("durationHours");
		expect(await screen.findByTestId("orchestrator-unified-mode-badge")).toHaveTextContent("Overnight");
	});

	it("morphs the composer Play button into Stop while a Unified Run is active and stops the active batch", async () => {
		const nowIso = "2026-12-21T12:00:00Z";
		mockRuns = [
			{
				batchId: "batch-active-1",
				projectId: "proj-1",
				packId: "go-daemon",
				preset: "standard",
				runMode: "unattended",
				status: "RUNNING",
				currentPhase: 3,
				completedPhase: 2,
				maxRepairIterations: 3,
				totalNodes: 2,
				doneNodes: [],
				quarantinedNodes: [],
				blockedNodes: [],
				startedAt: nowIso,
				updatedAt: nowIso,
			},
		];
		renderHarness();
		fireEvent.click(screen.getByTestId("orchestrator-mode-standard"));
		await screen.findByTestId("orchestrator-unified-run-active");

		const stopBtn = await screen.findByRole("button", { name: "Dừng Unified Run" });
		expect(stopBtn).toHaveAttribute("data-testid", "orchestrator-unified-submit-btn");
		expect(stopBtn).toHaveAttribute("type", "button");
		expect(stopBtn).not.toBeDisabled();
		expect(stopBtn.querySelector("svg")).not.toBeNull();
		const sendGroup = screen.getByRole("group", { name: "Send message controls" });
		expect(sendGroup.querySelectorAll("button")).toHaveLength(1);

		fireEvent.click(stopBtn);
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-runs/batch-active-1/stop",
				expect.objectContaining({ method: "POST" }),
			);
		});
		expect(startPayloads).toEqual([]);
		expect(onSendSpy).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.getByTestId("orchestrator-unified-submit-btn")).toBeDisabled());
		expect(screen.getByTestId("orchestrator-unified-submit-btn")).toHaveAttribute("aria-label", "Đang dừng Unified Run…");
	});

	it("preserves draft inline and does not trigger UnsentMessageStrip when Unified Run API fails", async () => {
		startErrorResponse = { status: 412, message: "No eligible DAG nodes found" };
		renderHarness();
		fireEvent.click(screen.getByTestId("orchestrator-mode-standard"));

		const textbox = screen.getByLabelText("Message the agent") as HTMLElement;
		await typeInLexicalEditor(textbox, "Keep this brief on error");
		fireEvent.click(screen.getByTestId("orchestrator-unified-submit-btn"));

		expect(await screen.findByTestId("orchestrator-unified-composer-error")).toHaveTextContent(
			"No eligible DAG nodes found",
		);
		expect(lexicalEditorText(textbox)).toContain("Keep this brief on error");
		expect(screen.queryByText(/Retry/i)).not.toBeInTheDocument();
		expect(onSendSpy).not.toHaveBeenCalled();
	});

	it("supports Continue/Stop, live SSE update, Trace drawer, and resets to Chat on session change", async () => {
		const nowIso = "2026-12-21T12:00:00Z";
		mockRuns = [
			{
				batchId: "batch-fs-1",
				projectId: "proj-1",
				packId: "go-daemon",
				preset: "full-studio",
				runMode: "step",
				status: "AWAITING_STEP_APPROVAL",
				currentPhase: 2,
				completedPhase: 2,
				pausedAtPhase: 2,
				maxRepairIterations: 3,
				totalNodes: 4,
				doneNodes: ["n1", "n2"],
				quarantinedNodes: ["nq"],
				blockedNodes: [],
				startedAt: nowIso,
				updatedAt: nowIso,
			},
		];
		mockTraces = [
			{
				seq: 1,
				id: "tr-1",
				projectId: "proj-1",
				batchId: "batch-fs-1",
				phaseNo: 2,
				stepKind: "PHASE_PAUSED_STEP",
				status: "PAUSED",
				durationMs: 320,
				createdAt: nowIso,
			},
		];

		const view = renderHarness();
		const statusStrip = await screen.findByTestId("orchestrator-unified-run-active");
		expect(statusStrip).not.toHaveAttribute("data-composer-notice");
		expect(screen.getByTestId("orchestrator-unified-mode-badge")).toHaveTextContent("Step");
		expect(screen.getByTestId("orchestrator-unified-status-badge")).toHaveTextContent("Chờ duyệt · Pha 2");
		expect(screen.getByTestId("orchestrator-unified-progress")).toHaveTextContent("2/4");
		expect(screen.getByTestId("orchestrator-unified-quarantined-badge")).toHaveTextContent("QUARANTINED · 1");

		fireEvent.click(screen.getByTestId("orchestrator-unified-continue-btn"));
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-runs/batch-fs-1/continue",
				expect.objectContaining({ method: "POST" }),
			);
		});

		fireEvent.click(screen.getByTestId("orchestrator-unified-stop-btn"));
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-runs/batch-fs-1/stop",
				expect.objectContaining({ method: "POST" }),
			);
		});

		const sse = MockEventSource.instances[MockEventSource.instances.length - 1]!;
		act(() => {
			sse.emit("harness_unified_run_updated", {
				type: "harness_unified_run_updated",
				projectId: "proj-1",
				payload: { ...mockRuns[0]!, status: "COMPLETED", doneNodes: ["n1", "n2", "n3", "n4"], quarantinedNodes: [] },
			});
		});
		await waitFor(() => {
			expect(screen.getByTestId("orchestrator-unified-status-badge")).toHaveTextContent("Hoàn tất");
			expect(screen.getByTestId("orchestrator-unified-progress")).toHaveTextContent("4/4");
		});

		fireEvent.click(screen.getByTestId("orchestrator-unified-trace-btn"));
		expect(await screen.findByTestId("orchestrator-unified-trace-drawer")).toBeInTheDocument();
		expect(await screen.findByTestId("trace-row-1")).toHaveTextContent("PHASE_PAUSED_STEP");

		// Switch mode to Full Studio, then switch session -> resets to Chat
		fireEvent.click(screen.getByTestId("orchestrator-mode-full-studio"));
		expect(screen.getByTestId("orchestrator-mode-full-studio")).toHaveAttribute("aria-checked", "true");
		view.rerenderWith({ sessionId: "orch-2" });
		await waitFor(() => {
			expect(screen.getByTestId("orchestrator-mode-chat")).toHaveAttribute("aria-checked", "true");
		});
	});
});
