import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessUnifiedRunBar } from "./HarnessUnifiedRunBar";
import type {
	HarnessBatchTrace,
	HarnessResourceLease,
	HarnessRoleConfig,
	HarnessUnifiedRun,
	ProjectHarnessPacksResponse,
} from "../lib/harness-grant-api";

vi.mock("../lib/api-client", () => ({
	getApiBaseUrl: () => "http://127.0.0.1:3001",
	hasTrustedApiBaseUrl: () => true,
	eventStreamBaseUrl: (base: string) => base,
	subscribeApiBaseUrl: () => () => {},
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

function renderBar(projectId = "proj-1") {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={qc}>
			<HarnessUnifiedRunBar projectId={projectId} />
		</QueryClientProvider>,
	);
}

describe("HarnessUnifiedRunBar", () => {
	const origES = globalThis.EventSource;
	const origFetch = globalThis.fetch;

	let specialistTasksAvailable: boolean;
	let mockPacks: ProjectHarnessPacksResponse;
	let mockRuns: HarnessUnifiedRun[];
	let mockTraces: HarnessBatchTrace[];
	let mockLeases: HarnessResourceLease[];
	let roleConfigs: HarnessRoleConfig[];
	let startPayloads: Record<string, unknown>[];
	let fetchSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		MockEventSource.instances = [];
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		const nowIso = "2026-12-21T12:00:00Z";
		startPayloads = [];
		specialistTasksAvailable = true;
		mockRuns = [];
		mockTraces = [];
		mockLeases = [];
		mockPacks = {
			projectId: "proj-1",
			activePackId: "web-fullstack",
			detectedPackId: "web-fullstack",
			packs: [
				{
					apiVersion: "harness.v2/pack",
					id: "web-fullstack",
					displayName: "Web Fullstack",
					legacyVerificationProfile: "web",
					guildCount: 4,
					detect: { weight: 80 },
					workspace: {
						defaultMode: "WORKTREE",
						protectedBranches: ["main", "master"],
						ignoreGlobs: [],
						autoPairSidecarExts: [],
						activeProcessNames: [],
					},
					verification: {
						protectedVerificationGlobs: ["e2e/**"],
						defaultCommands: {},
						evidenceKinds: [],
						sliceLimits: { maxFilesPerNode: 12, maxDiffLines: 600, enforcement: "warn" },
					},
					redTeamPolicy: {
						mode: "loopback_http_and_browser",
						allowedMcpServers: ["cua"],
						allowCodexLoopbackHttpProbe: true,
						promptRules: [],
					},
					guilds: [],
				},
				{
					apiVersion: "harness.v2/pack",
					id: "go-daemon",
					displayName: "Go Daemon",
					legacyVerificationProfile: "go-daemon",
					guildCount: 3,
					detect: { weight: 70 },
					workspace: {
						defaultMode: "WORKTREE",
						protectedBranches: ["main", "master"],
						ignoreGlobs: [],
						autoPairSidecarExts: [],
						activeProcessNames: [],
					},
					verification: {
						protectedVerificationGlobs: [],
						defaultCommands: {},
						evidenceKinds: [],
						sliceLimits: { maxFilesPerNode: 12, maxDiffLines: 600, enforcement: "warn" },
					},
					redTeamPolicy: {
						mode: "loopback_http",
						allowedMcpServers: [],
						allowCodexLoopbackHttpProbe: true,
						promptRules: [],
					},
					guilds: [],
				},
			],
			resolvedCommands: {
				shell: "powershell",
				lintCmd: "npm run typecheck",
				testCmd: "npm test",
				realAppTestCmd: "npx playwright test",
			},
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
			if (url.endsWith("/api/v1/projects/proj-1/harness-packs") && method === "GET") {
				return jsonResp(mockPacks);
			}
			if (url.includes("/api/v1/projects/proj-1/harness-runs") && url.endsWith("/continue") && method === "POST") {
				const updated: HarnessUnifiedRun = {
					...mockRuns[0]!,
					status: "RUNNING",
					pausedAtPhase: 0,
					currentPhase: 3,
					updatedAt: new Date().toISOString(),
				};
				mockRuns = [updated];
				return jsonResp(updated);
			}
			if (url.includes("/api/v1/projects/proj-1/harness-runs") && url.endsWith("/stop") && method === "POST") {
				const updated: HarnessUnifiedRun = {
					...mockRuns[0]!,
					status: "STOPPING",
					updatedAt: new Date().toISOString(),
				};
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
				const created: HarnessUnifiedRun = {
					batchId: (typeof body.batchId === "string" && body.batchId) || "batch-new-1",
					projectId: "proj-1",
					packId: (typeof body.packId === "string" && body.packId) || "web-fullstack",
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
			if (url.endsWith("/api/v1/projects/proj-1/harness-leases") && method === "GET") {
				return jsonResp({ projectId: "proj-1", leases: mockLeases });
			}
			if (url.endsWith("/api/v1/harness/role-configs") && method === "GET") {
				return jsonResp({ roleConfigs });
			}
			if (url.endsWith("/api/v1/projects") && method === "GET") {
				return jsonResp({ projects: [{ id: "proj-1", name: "Web App", kind: "single_repo", path: "/tmp/proj-1" }] });
			}
			if (url.endsWith("/api/v1/sessions") && method === "GET") {
				return jsonResp({
					sessions: [
						{ id: "sess-w1", projectId: "proj-1", kind: "worker", harness: "codex", displayName: "Feature A", status: "idle", activity: { state: "idle", lastActivityAt: nowIso }, prs: [], updatedAt: nowIso },
						{ id: "sess-int", projectId: "proj-1", kind: "worker", harness: "codex", displayName: "Integration", status: "idle", activity: { state: "idle", lastActivityAt: nowIso }, prs: [], updatedAt: nowIso },
					],
				});
			}
			if (url.endsWith("/api/v1/settings") && method === "GET") {
				return jsonResp({ localEnabled: true, client: "", defaultSessionMode: "chat", chatHarnesses: [], trackerIntakeEnabled: false });
			}
			if (url.endsWith("/api/v1/harness/grants") && method === "GET") {
				return jsonResp({
					grants: [
						{ sessionId: "sess-w1", scope: "src/a.ts", role: "EXECUTOR", model: "gpt-5.4", ownerOlId: "OL-1", phase: "PHASE_2", approvalStatus: "APPROVED_WAITING_RUN", decisionNote: "", updatedAt: nowIso },
						{ sessionId: "sess-int", scope: "src/**", role: "EXECUTOR", model: "gpt-5.4", ownerOlId: "OL-1", phase: "PHASE_2", approvalStatus: "RUNNING", decisionNote: "", updatedAt: nowIso },
					],
				});
			}
			if (url.endsWith("/api/v1/harness/reviews") && method === "GET") {
				return jsonResp({ reviews: [] });
			}
			return jsonResp({ error: "unexpected" }, 404);
		});
		globalThis.fetch = fetchSpy as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.EventSource = origES;
		globalThis.fetch = origFetch;
	});

	it("checks the selected batch before offering a Standard or Full Studio start", async () => {
		renderBar();
		fireEvent.click(await screen.findByTestId("harness-unified-trigger"));
		fireEvent.click(await screen.findByTestId("harness-unified-preset-standard"));
		fireEvent.change(screen.getByTestId("harness-unified-batch-input"), { target: { value: "no-tasks" } });
		expect(await screen.findByText(/Chưa có task nào/)).toHaveTextContent("3A.1");
		for (const preset of ["standard", "full-studio"]) {
			fireEvent.click(screen.getByTestId("harness-unified-preset-" + preset));
			expect(screen.queryByTestId("harness-unified-brief-input")).toBeNull();
			expect(screen.getByTestId("harness-unified-start-btn")).toBeDisabled();
		}
		expect(startPayloads).toEqual([]);
	});

	it("submits preset=quick x runMode=step with selected sessionIds, offers no integration task, and hides Run Mode / mode badge", async () => {
		renderBar();
		expect(await screen.findByTestId("harness-unified-pack-badge")).toHaveTextContent("web-fullstack");

		fireEvent.click(screen.getByTestId("harness-unified-trigger"));
		expect(await screen.findByTestId("harness-unified-resolved-commands")).toHaveTextContent("npm run typecheck");
		expect(screen.getByTestId("harness-unified-resolved-commands")).toHaveTextContent("shell: powershell");
		expect(screen.queryByTestId("harness-unified-mode-step")).not.toBeInTheDocument();
		expect(screen.queryByTestId("harness-unified-mode-unattended")).not.toBeInTheDocument();
		expect(screen.queryByTestId("harness-unified-overnight-options")).not.toBeInTheDocument();

		fireEvent.click(await screen.findByRole("checkbox", { name: "Feature A" }));
		expect(screen.getByRole("checkbox", { name: "Integration" })).toBeEnabled();
		expect(screen.queryByTestId("harness-unified-integration-select")).not.toBeInTheDocument();
		fireEvent.click(screen.getByTestId("harness-unified-start-btn"));

		await waitFor(() => {
			expect(startPayloads).toContainEqual({
				preset: "quick",
				runMode: "step",
				sessionIds: ["sess-w1"],
			});
		});
		expect(await screen.findByTestId("harness-unified-run-active")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-unified-mode-badge")).not.toBeInTheDocument();
	});

	it("hides Step/Overnight in standard and forces runMode=step without Overnight guardrails even after selecting full-studio unattended", async () => {
		renderBar();
		fireEvent.click(await screen.findByTestId("harness-unified-trigger"));

		fireEvent.click(await screen.findByTestId("harness-unified-preset-full-studio"));
		expect(screen.getByTestId("harness-unified-mode-step")).toBeInTheDocument();
		expect(screen.getByTestId("harness-unified-mode-unattended")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("harness-unified-mode-unattended"));
		expect(screen.getByTestId("harness-unified-overnight-options")).toBeInTheDocument();

		fireEvent.click(screen.getByTestId("harness-unified-preset-standard"));
		expect(screen.queryByTestId("harness-unified-mode-step")).not.toBeInTheDocument();
		expect(screen.queryByTestId("harness-unified-mode-unattended")).not.toBeInTheDocument();
		expect(screen.queryByTestId("harness-unified-overnight-options")).not.toBeInTheDocument();

		expect(screen.queryByTestId("harness-unified-brief-input")).toBeNull();
		fireEvent.change(screen.getByTestId("harness-unified-max-parallel-input"), {
			target: { value: "3" },
		});
		fireEvent.click(screen.getByTestId("harness-unified-start-btn"));

		await waitFor(() => {
			expect(startPayloads).toContainEqual({
				preset: "standard",
				runMode: "step",
				maxParallel: 3,
			});
		});
		expect(await screen.findByTestId("harness-unified-run-active")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-unified-mode-badge")).not.toBeInTheDocument();
	});

	it("shows Step/Overnight in full-studio, submits Overnight guardrails with maxParallel and no extra description, and renders mode badge", async () => {
		renderBar();
		fireEvent.click(await screen.findByTestId("harness-unified-trigger"));

		fireEvent.click(await screen.findByTestId("harness-unified-preset-full-studio"));
		expect(screen.getByTestId("harness-unified-mode-step")).toBeInTheDocument();
		expect(screen.getByTestId("harness-unified-mode-unattended")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-unified-overnight-options")).not.toBeInTheDocument();

		fireEvent.click(screen.getByTestId("harness-unified-mode-unattended"));
		expect(screen.getByTestId("harness-unified-overnight-options")).toBeInTheDocument();

		expect(screen.queryByTestId("harness-unified-brief-input")).toBeNull();
		fireEvent.change(screen.getByTestId("harness-unified-max-parallel-input"), {
			target: { value: "3" },
		});
		expect(screen.queryByTestId("harness-unified-hours-input")).not.toBeInTheDocument();
		fireEvent.change(screen.getByTestId("harness-unified-repair-input"), {
			target: { value: "4" },
		});
		fireEvent.change(screen.getByTestId("harness-unified-budget-input"), {
			target: { value: "250000" },
		});
		fireEvent.click(screen.getByTestId("harness-unified-start-btn"));

		await waitFor(() => {
			expect(startPayloads).toContainEqual({
				preset: "full-studio",
				runMode: "unattended",
				maxParallel: 3,
				maxRepairIterations: 4,
				maxTokenBudget: 250000,
				quarantineOnStuck: true,
			});
		});
		expect(startPayloads).toHaveLength(1);
		expect(startPayloads[0]).not.toHaveProperty("durationHours");
		expect(await screen.findByTestId("harness-unified-mode-badge")).toHaveTextContent("Overnight");
	});

	it("submits preset=full-studio x runMode=step with explicit packId and batchId and displays Step mode badge", async () => {
		renderBar();
		fireEvent.click(await screen.findByTestId("harness-unified-trigger"));

		fireEvent.change(await screen.findByTestId("harness-unified-pack-select"), {
			target: { value: "go-daemon" },
		});
		expect(screen.queryByText("shell: powershell")).not.toBeInTheDocument();
		fireEvent.click(screen.getByTestId("harness-unified-preset-full-studio"));
		fireEvent.change(screen.getByTestId("harness-unified-batch-input"), {
			target: { value: "batch-release-9" },
		});
		fireEvent.click(screen.getByTestId("harness-unified-start-btn"));

		await waitFor(() => {
			expect(startPayloads).toContainEqual({
				preset: "full-studio",
				runMode: "step",
				packId: "go-daemon",
				batchId: "batch-release-9",
				maxParallel: 2,
			});
		});
		expect(await screen.findByTestId("harness-unified-mode-badge")).toHaveTextContent("Step");
	});

	it("renders Continue on AWAITING_STEP_APPROVAL, triggers /continue and /stop, updates live via harness_unified_run_updated SSE, and opens Trace drawer", async () => {
		const nowIso = "2026-12-21T12:00:00Z";
		mockRuns = [
			{
				batchId: "batch-step-1",
				projectId: "proj-1",
				packId: "web-fullstack",
				preset: "standard",
				runMode: "step",
				status: "AWAITING_STEP_APPROVAL",
				currentPhase: 2,
				completedPhase: 2,
				pausedAtPhase: 2,
				maxRepairIterations: 3,
				totalNodes: 4,
				doneNodes: ["n1", "n2"],
				quarantinedNodes: ["n-q"],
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
				batchId: "batch-step-1",
				phaseNo: 2,
				stepKind: "PHASE_PAUSED_STEP",
				status: "PAUSED",
				durationMs: 420,
				createdAt: nowIso,
			},
		];

		renderBar();

		const continueBtn = await screen.findByTestId("harness-unified-continue-btn");
		expect(screen.getByTestId("harness-unified-status-badge")).toHaveTextContent("Chờ duyệt · Pha 2");
		expect(screen.getByTestId("harness-unified-progress")).toHaveTextContent("2/4");
		expect(screen.getByTestId("harness-unified-quarantined-badge")).toHaveTextContent("QUARANTINED · 1");

		fireEvent.click(continueBtn);
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-runs/batch-step-1/continue",
				expect.objectContaining({ method: "POST" }),
			);
		});

		const stopBtn = await screen.findByTestId("harness-unified-stop-btn");
		fireEvent.click(stopBtn);
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-runs/batch-step-1/stop",
				expect.objectContaining({ method: "POST" }),
			);
		});
		await waitFor(() => expect(screen.getByTestId("harness-unified-stop-btn")).toBeDisabled());

		// SSE live update completes run without reload
		const sse = MockEventSource.instances[MockEventSource.instances.length - 1]!;
		act(() => {
			sse.emit("harness_unified_run_updated", {
				type: "harness_unified_run_updated",
				projectId: "proj-1",
				payload: {
					...mockRuns[0]!,
					status: "COMPLETED",
					doneNodes: ["n1", "n2", "n3", "n4"],
					quarantinedNodes: [],
				},
			});
		});
		await waitFor(() => {
			expect(screen.getByTestId("harness-unified-status-badge")).toHaveTextContent("Hoàn tất");
			expect(screen.getByTestId("harness-unified-progress")).toHaveTextContent("4/4");
		});

		// Open Trace drawer
		fireEvent.click(screen.getByTestId("harness-unified-trace-btn"));
		expect(await screen.findByTestId("harness-unified-trace-drawer")).toBeInTheDocument();
		expect(await screen.findByTestId("trace-row-1")).toHaveTextContent("PHASE_PAUSED_STEP");
	});
});
