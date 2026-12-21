import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessFullAutoButton, HarnessStudioDagToolbar } from "./HarnessFullAutoButton";
import {
	applyHarnessGrantToSession,
	type HarnessDagNode,
	type HarnessFullAutoSnapshot,
	type HarnessResourceLease,
	type HarnessReviewSnapshot,
	type HarnessRoleConfig,
} from "../lib/harness-grant-api";
import type { WorkspaceSession } from "../types/workspace";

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
		if (type === "message" && this.onmessage) {
			this.onmessage(event);
		}
		for (const listener of this.listeners.get(type) ?? []) {
			listener(event);
		}
	}

	close() {
		this.readyState = 2;
	}
}

function createJsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function renderWithQueryClient(projectId = "proj-1", includeToolbar = false) {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={queryClient}>
			{includeToolbar ? <HarnessStudioDagToolbar projectId={projectId} /> : null}
			<HarnessFullAutoButton projectId={projectId} />
		</QueryClientProvider>,
	);
}

describe("HarnessFullAutoButton", () => {
	const originalEventSource = globalThis.EventSource;
	const originalFetch = globalThis.fetch;

	let currentSnapshot: HarnessFullAutoSnapshot;
	let roleConfigs: HarnessRoleConfig[];
	let mockProjects: Array<Record<string, unknown>>;
	let mockSessions: Array<Record<string, unknown>>;
	let mockGrants: Array<Record<string, unknown>>;
	let mockReviews: Record<string, HarnessReviewSnapshot>;
	let mockDagBatchId: string;
	let mockDagNodes: HarnessDagNode[];
	let mockDagBatchRunStatus: string | undefined;
	let mockDagBatchRun: Record<string, unknown> | undefined;
	let mockLeases: HarnessResourceLease[];
	let mockSnapshotLeases: HarnessResourceLease[] | undefined;
	let failRunDagStatus: { status: number; message: string } | null;
	let fetchSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		MockEventSource.instances = [];
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

		currentSnapshot = { run: null, items: [] };
		mockDagBatchId = "studio-batch-1";
		mockDagNodes = [];
		mockDagBatchRunStatus = undefined;
		mockDagBatchRun = undefined;
		mockLeases = [];
		mockSnapshotLeases = undefined;
		failRunDagStatus = null;
		mockProjects = [
			{ id: "proj-1", name: "Project 1", kind: "single_repo", path: "/tmp/proj-1" },
			{ id: "proj-2", name: "Project 2", kind: "single_repo", path: "/tmp/proj-2" },
		];
		const nowIso = "2026-12-09T12:00:00Z";
		mockSessions = [
			{
				id: "sess-orch",
				projectId: "proj-1",
				kind: "orchestrator",
				harness: "claude",
				displayName: "Orchestrator",
				status: "working",
				activity: { state: "active", lastActivityAt: nowIso },
				prs: [],
				updatedAt: nowIso,
			},
			{
				id: "sess-pending",
				projectId: "proj-1",
				kind: "worker",
				harness: "codex",
				displayName: "Pending Task",
				status: "idle",
				activity: { state: "idle", lastActivityAt: nowIso },
				prs: [],
				updatedAt: nowIso,
			},
			{
				id: "sess-qa-pass",
				projectId: "proj-1",
				kind: "worker",
				harness: "codex",
				displayName: "Already Ready",
				status: "idle",
				activity: { state: "idle", lastActivityAt: nowIso },
				prs: [],
				updatedAt: nowIso,
			},
			{
				id: "sess-other-proj",
				projectId: "proj-2",
				kind: "worker",
				harness: "codex",
				displayName: "Other Project Worker",
				status: "idle",
				activity: { state: "idle", lastActivityAt: nowIso },
				prs: [],
				updatedAt: nowIso,
			},
			{
				id: "sess-w1",
				projectId: "proj-1",
				kind: "worker",
				harness: "codex",
				displayName: "Feature A",
				status: "idle",
				activity: { state: "idle", lastActivityAt: nowIso },
				prs: [],
				updatedAt: nowIso,
			},
			{
				id: "sess-int",
				projectId: "proj-1",
				kind: "worker",
				harness: "codex",
				displayName: "Final Integration",
				status: "idle",
				activity: { state: "idle", lastActivityAt: nowIso },
				prs: [],
				updatedAt: nowIso,
			},
		];
		mockGrants = [
			{
				sessionId: "sess-orch",
				scope: ".",
				role: "ORCHESTRATOR",
				model: "claude-opus-4",
				ownerOlId: "OL-1",
				phase: "PHASE_2",
				approvalStatus: "RUNNING",
				decisionNote: "",
				updatedAt: nowIso,
			},
			{
				sessionId: "sess-pending",
				scope: "a.ts",
				role: "EXECUTOR",
				model: "gpt-6.2-sol",
				ownerOlId: "OL-1",
				phase: "PHASE_2",
				approvalStatus: "PENDING_APPROVAL",
				decisionNote: "",
				updatedAt: nowIso,
			},
			{
				sessionId: "sess-qa-pass",
				scope: "b.ts",
				role: "EXECUTOR",
				model: "gpt-6.2-sol",
				ownerOlId: "OL-1",
				phase: "PHASE_2",
				approvalStatus: "APPROVED_WAITING_RUN",
				decisionNote: "",
				updatedAt: nowIso,
			},
			{
				sessionId: "sess-other-proj",
				scope: "c.ts",
				role: "EXECUTOR",
				model: "gpt-6.2-sol",
				ownerOlId: "OL-1",
				phase: "PHASE_2",
				approvalStatus: "APPROVED_WAITING_RUN",
				decisionNote: "",
				updatedAt: nowIso,
			},
			{
				sessionId: "sess-w1",
				scope: "d.ts",
				role: "EXECUTOR",
				model: "gpt-6.2-sol",
				ownerOlId: "OL-1",
				phase: "PHASE_2",
				approvalStatus: "APPROVED_WAITING_RUN",
				decisionNote: "",
				updatedAt: nowIso,
			},
			{
				sessionId: "sess-int",
				scope: ".",
				role: "EXECUTOR",
				model: "gpt-6.2-sol",
				ownerOlId: "OL-1",
				phase: "PHASE_2",
				approvalStatus: "RUNNING",
				decisionNote: "",
				updatedAt: nowIso,
			},
		];
		mockReviews = {
			"sess-qa-pass": {
				state: {
					sessionId: "sess-qa-pass",
					activeRunId: "",
					activePid: 0,
					activeStage: "QA_PASS",
					reviewStatus: "QA_PASS",
					lintAttempts: 0,
					qaFailCount: 0,
					currentRevision: "rev-pass",
					lastLintDigest: "",
					lintCmd: "",
					testCmd: "",
					escalationLocked: false,
					updatedAt: nowIso,
				},
				rounds: [],
			},
			"sess-int": {
				state: {
					sessionId: "sess-int",
					activeRunId: "",
					activePid: 0,
					activeStage: "IDLE",
					reviewStatus: "IDLE",
					lintAttempts: 0,
					qaFailCount: 0,
					currentRevision: "",
					lastLintDigest: "",
					lintCmd: "",
					testCmd: "",
					escalationLocked: false,
					updatedAt: nowIso,
				},
				rounds: [],
			},
		};
		roleConfigs = [
			{
				scopeType: "PROJECT",
				scopeId: "proj-1",
				role: "ORCHESTRATOR",
				provider: "claude",
				model: "claude-opus-4",
				effort: "high",
			},
			{
				scopeType: "PROJECT",
				scopeId: "proj-1",
				role: "EXECUTOR",
				provider: "codex",
				model: "gpt-5.3-codex",
				effort: "medium",
			},
			{
				scopeType: "PROJECT",
				scopeId: "proj-1",
				role: "QA",
				provider: "codex",
				model: "gpt-5.3-codex",
				effort: "low",
			},
			{
				scopeType: "PROJECT",
				scopeId: "proj-1",
				role: "CTO",
				provider: "claude",
				model: "claude-opus-4",
				effort: "high",
			},
		];

		fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();

			if (url.endsWith("/api/v1/projects/proj-1/harness-full-auto") && method === "GET") {
				return createJsonResponse(currentSnapshot);
			}
			if (url.endsWith("/api/v1/harness/role-configs") && method === "GET") {
				return createJsonResponse({ roleConfigs });
			}
			if (url.endsWith("/api/v1/projects") && method === "GET") {
				return createJsonResponse({ projects: mockProjects });
			}
			if (url.endsWith("/api/v1/sessions") && method === "GET") {
				return createJsonResponse({ sessions: mockSessions });
			}
			if (url.endsWith("/api/v1/settings") && method === "GET") {
				return createJsonResponse({
					localEnabled: true,
					client: "",
					defaultSessionMode: "chat",
					chatHarnesses: [],
					trackerIntakeEnabled: false,
				});
			}
			if (url.endsWith("/api/v1/harness/grants") && method === "GET") {
				return createJsonResponse({ grants: mockGrants });
			}
			if (url.endsWith("/api/v1/harness/reviews") && method === "GET") {
				return createJsonResponse({ reviews: Object.values(mockReviews) });
			}
			const reviewMatch = url.match(/\/api\/v1\/sessions\/([^/]+)\/harness-review$/);
			if (reviewMatch && method === "GET") {
				const review = mockReviews[decodeURIComponent(reviewMatch[1] ?? "")];
				return review ? createJsonResponse(review) : createJsonResponse({ error: "not found" }, 404);
			}
			if (/\/api\/v1\/projects\/proj-1\/harness-full-auto\/start(?:-selected)?$/.test(url) && method === "POST") {
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					mode: "until_done" | "timed";
					durationHours?: number;
					integrationSessionId?: string;
				};
				currentSnapshot = {
					run: {
						id: "batch-1",
						projectId: "proj-1",
						mode: body.mode,
						durationHours: body.durationHours ?? 0,
						status: "RUNNING",
						startedAt: new Date().toISOString(),
						deadlineAt:
							body.mode === "timed"
								? new Date(Date.now() + (body.durationHours ?? 8) * 3600_000).toISOString()
								: undefined,
						totalCount: 4,
						doneCount: 1,
						blockedCount: 0,
						...(body.integrationSessionId ? { integrationSessionId: body.integrationSessionId } : {}),
						updatedAt: new Date().toISOString(),
					},
					items: [],
				};
				return createJsonResponse(currentSnapshot);
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-full-auto/stop") && method === "POST") {
				currentSnapshot = {
					...currentSnapshot,
					run: currentSnapshot.run
						? {
								...currentSnapshot.run,
								status: "STOPPING",
								updatedAt: new Date().toISOString(),
							}
						: null,
				};
				return createJsonResponse(currentSnapshot);
			}
			if (
				/\/api\/v1\/projects\/proj-1\/harness-dag(?:\/[^/]+)?$/.test(url) &&
				method === "GET"
			) {
				return createJsonResponse({
					projectId: "proj-1",
					batchId: mockDagBatchId,
					currentPhase: mockDagNodes.length > 0 ? 3 : 0,
					...(mockDagBatchRunStatus ? { batchRunStatus: mockDagBatchRunStatus } : {}),
					...(mockDagBatchRun ? { batchRun: mockDagBatchRun } : {}),
					nodes: mockDagNodes,
					leases: mockSnapshotLeases ?? mockLeases,
				});
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-leases") && method === "GET") {
				return createJsonResponse({
					projectId: "proj-1",
					leases: mockLeases,
				});
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-policy") && method === "GET") {
				return createJsonResponse({
					projectId: "proj-1",
					autonomyMode: "MANUAL_GRANTS",
					workspaceMode: "WORKTREE",
					verificationProfile: "generic",
					protectedBranches: ["main", "master"],
				});
			}
			const runDagMatch = url.match(/\/api\/v1\/projects\/proj-1\/harness-dag\/([^/]+)\/run$/);
			if (runDagMatch && method === "POST") {
				if (failRunDagStatus) {
					return createJsonResponse(
						{ error: { message: failRunDagStatus.message } },
						failRunDagStatus.status,
					);
				}
				const batchId = decodeURIComponent(runDagMatch[1] ?? "latest");
				mockDagNodes = mockDagNodes.map((n) =>
					n.status === "PENDING" ? { ...n, status: "RUNNING" } : n,
				);
				return createJsonResponse({
					batchId,
					projectId: "proj-1",
					status: "RUNNING",
					currentPhase: 3,
					doneNodes: 1,
					quarantinedNodes: 1,
					blockedNodes: 0,
				});
			}
			return createJsonResponse({ error: "unexpected request" }, 404);
		});

		globalThis.fetch = fetchSpy as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		globalThis.EventSource = originalEventSource;
		globalThis.fetch = originalFetch;
	});

	it("toggles Full Auto ON and OFF in one click via the switch", async () => {
		renderWithQueryClient();

		const toggle = await screen.findByTestId("harness-full-auto-switch");
		expect(toggle).toHaveAttribute("role", "switch");
		expect(toggle).toHaveAttribute("aria-checked", "false");

		fireEvent.click(toggle);

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/start",
				expect.objectContaining({
					method: "POST",
					body: JSON.stringify({ mode: "until_done" }),
				}),
			);
		});
		expect(await screen.findByTestId("harness-full-auto-progress")).toHaveTextContent("1/4");
		expect(screen.getByTestId("harness-full-auto-switch")).toHaveAttribute("aria-checked", "true");

		fireEvent.click(screen.getByTestId("harness-full-auto-switch"));
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/stop",
				expect.objectContaining({ method: "POST" }),
			);
		});
	});

	it("opens idle menu with 2 choices, default 8h, and role summary", async () => {
		renderWithQueryClient();

		const trigger = await screen.findByTestId("harness-full-auto-trigger");
		fireEvent.click(trigger);

		expect(await screen.findByTestId("harness-full-auto-until-done")).toHaveTextContent("Đến khi xong");
		const hoursInput = screen.getByTestId("harness-full-auto-hours-input") as HTMLInputElement;
		expect(hoursInput.value).toBe("8");

		const rolesBox = screen.getByTestId("harness-full-auto-roles");
		expect(rolesBox).toHaveTextContent("Orchestrator:");
		expect(rolesBox).toHaveTextContent("claude / claude-opus-4 (high)");
		expect(rolesBox).toHaveTextContent("Executor:");
		expect(rolesBox).toHaveTextContent("codex / gpt-5.3-codex (medium)");
		expect(rolesBox).toHaveTextContent("QA:");
		expect(rolesBox).toHaveTextContent("CTO:");
	});

	it("starts until_done and timed batches with expected payloads", async () => {
		renderWithQueryClient();

		fireEvent.click(await screen.findByTestId("harness-full-auto-trigger"));
		fireEvent.click(await screen.findByTestId("harness-full-auto-until-done"));

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/start",
				expect.objectContaining({
					method: "POST",
					body: JSON.stringify({ mode: "until_done" }),
				}),
			);
		});
		expect(await screen.findByTestId("harness-full-auto-progress")).toHaveTextContent("1/4");

		// Reset to idle for timed test
		cleanup();
		currentSnapshot = { run: null, items: [] };
		renderWithQueryClient();

		fireEvent.click(await screen.findByTestId("harness-full-auto-trigger"));
		const hoursInput = await screen.findByTestId("harness-full-auto-hours-input");
		fireEvent.change(hoursInput, { target: { value: "6" } });
		fireEvent.click(screen.getByTestId("harness-full-auto-timed-start"));

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/start",
				expect.objectContaining({
					method: "POST",
					body: JSON.stringify({ mode: "timed", durationHours: 6 }),
				}),
			);
		});
	});

	it("starts Full Auto for the selected task only", async () => {
		renderWithQueryClient();
		fireEvent.click(await screen.findByTestId("harness-full-auto-trigger"));
		fireEvent.click(await screen.findByRole("checkbox", { name: "Feature A" }));
		fireEvent.click(screen.getByTestId("harness-full-auto-until-done"));
		await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
			"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/start-selected",
			expect.objectContaining({ method: "POST", body: JSON.stringify({ mode: "until_done", sessionIds: ["sess-w1"] }) }),
		));
	});

	it("clears selected tasks after a scoped batch starts so 1-touch switch does not reuse stale IDs", async () => {
		renderWithQueryClient();
		fireEvent.click(await screen.findByTestId("harness-full-auto-trigger"));
		fireEvent.click(await screen.findByRole("checkbox", { name: "Feature A" }));
		fireEvent.click(screen.getByTestId("harness-full-auto-until-done"));
		await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
			"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/start-selected",
			expect.objectContaining({ method: "POST", body: JSON.stringify({ mode: "until_done", sessionIds: ["sess-w1"] }) }),
		));

		// Batch completes and Feature A reaches QA_PASS via SSE.
		const sse = MockEventSource.instances[MockEventSource.instances.length - 1];
		act(() => {
			sse.emit("harness_full_auto_updated", {
				type: "harness_full_auto_updated",
				projectId: "proj-1",
				payload: {
					run: {
						id: "batch-1",
						projectId: "proj-1",
						mode: "until_done",
						durationHours: 0,
						status: "COMPLETED",
						startedAt: new Date().toISOString(),
						totalCount: 1,
						doneCount: 1,
						blockedCount: 0,
						updatedAt: new Date().toISOString(),
					},
					items: [],
				},
			});
		});

		const toggle = await screen.findByTestId("harness-full-auto-switch");
		await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
		fetchSpy.mockClear();

		fireEvent.click(toggle);
		await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
			"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/start",
			expect.objectContaining({ method: "POST", body: JSON.stringify({ mode: "until_done" }) }),
		));
	});

	it("opens the popover to surface errors when 1-touch switch fails to start", async () => {
		renderWithQueryClient();
		const toggle = await screen.findByTestId("harness-full-auto-switch");
		fetchSpy.mockImplementationOnce(async () => createJsonResponse({ error: { message: "Không còn task đủ điều kiện" } }, 412));

		fireEvent.click(toggle);
		expect(await screen.findByTestId("harness-full-auto-error")).toHaveTextContent("Không còn task đủ điều kiện");
	});

	it("renders running done/total, live countdown, and disables stop while STOPPING", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const baseNow = new Date("2026-12-09T12:00:00.000Z");
		vi.setSystemTime(baseNow);

		currentSnapshot = {
			run: {
				id: "batch-2",
				projectId: "proj-1",
				mode: "timed",
				durationHours: 2,
				status: "RUNNING",
				startedAt: baseNow.toISOString(),
				deadlineAt: new Date(baseNow.getTime() + 5405_000).toISOString(), // 01:30:05
				totalCount: 5,
				doneCount: 2,
				blockedCount: 0,
				updatedAt: baseNow.toISOString(),
			},
			items: [],
		};

		renderWithQueryClient();

		expect(await screen.findByTestId("harness-full-auto-progress")).toHaveTextContent("2/5");
		const initialRemaining = screen.getByTestId("harness-full-auto-remaining").textContent ?? "";
		expect(initialRemaining).toMatch(/^01:30:0[0-5]$/);

		await act(async () => {
			await vi.advanceTimersByTimeAsync(3000);
		});
		const afterRemaining = screen.getByTestId("harness-full-auto-remaining").textContent ?? "";
		expect(afterRemaining).toMatch(/^01:(29:5\d|30:0[0-2])$/);
		expect(afterRemaining).not.toBe(initialRemaining);

		const toggleSwitch = screen.getByTestId("harness-full-auto-switch");
		expect(toggleSwitch).toHaveAttribute("aria-checked", "true");
		expect(toggleSwitch).not.toBeDisabled();
		fireEvent.click(toggleSwitch);

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/stop",
				expect.objectContaining({ method: "POST" }),
			);
		});
		await waitFor(() => {
			expect(screen.getByTestId("harness-full-auto-switch")).toBeDisabled();
		});
		expect(screen.getByTestId("harness-full-auto-stopping")).toHaveTextContent("Đang dừng");
	});

	it("updates live on harness_full_auto_updated SSE event", async () => {
		renderWithQueryClient();

		expect(await screen.findByTestId("harness-full-auto-trigger")).toBeInTheDocument();
		expect(MockEventSource.instances.length).toBeGreaterThan(0);

		const sse = MockEventSource.instances[MockEventSource.instances.length - 1];
		const updatedSnapshot: HarnessFullAutoSnapshot = {
			run: {
				id: "batch-sse",
				projectId: "proj-1",
				mode: "until_done",
				durationHours: 0,
				status: "RUNNING",
				startedAt: new Date().toISOString(),
				totalCount: 3,
				doneCount: 1,
				blockedCount: 0,
				updatedAt: new Date().toISOString(),
			},
			items: [],
		};

		act(() => {
			sse.emit("harness_full_auto_updated", {
				type: "harness_full_auto_updated",
				projectId: "proj-1",
				payload: updatedSnapshot,
			});
		});

		expect(await screen.findByTestId("harness-full-auto-progress")).toHaveTextContent("1/3");
	});

	it("filters integration task options and sends integrationSessionId in both until_done and timed modes", async () => {
		renderWithQueryClient();

		fireEvent.click(await screen.findByTestId("harness-full-auto-trigger"));
		const select = (await screen.findByTestId("harness-full-auto-integration-select")) as HTMLSelectElement;
		expect(select.value).toBe("");

		await waitFor(() => {
			const optionValues = Array.from(select.options).map((opt) => opt.value);
			expect(optionValues).toEqual(["", "sess-w1", "sess-int"]);
		});
		const optionLabels = Array.from(select.options).map((opt) => opt.textContent);
		expect(optionLabels).toEqual(["Không chọn", "Feature A", "Final Integration"]);

		fireEvent.change(select, { target: { value: "sess-int" } });
		expect(select.value).toBe("sess-int");

		fireEvent.click(screen.getByTestId("harness-full-auto-until-done"));
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/start",
				expect.objectContaining({
					method: "POST",
					body: JSON.stringify({ mode: "until_done", integrationSessionId: "sess-int" }),
				}),
			);
		});
		expect(await screen.findByTestId("harness-full-auto-integration-summary")).toHaveTextContent("Final Integration");

		// Reset to idle for timed mode verification.
		cleanup();
		currentSnapshot = { run: null, items: [] };
		renderWithQueryClient();

		fireEvent.click(await screen.findByTestId("harness-full-auto-trigger"));
		const timedSelect = (await screen.findByTestId("harness-full-auto-integration-select")) as HTMLSelectElement;
		await waitFor(() => {
			expect(Array.from(timedSelect.options).map((opt) => opt.value)).toContain("sess-int");
		});
		fireEvent.change(timedSelect, { target: { value: "sess-int" } });
		fireEvent.change(screen.getByTestId("harness-full-auto-hours-input"), { target: { value: "4" } });
		fireEvent.click(screen.getByTestId("harness-full-auto-timed-start"));

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/start",
				expect.objectContaining({
					method: "POST",
					body: JSON.stringify({ mode: "timed", durationHours: 4, integrationSessionId: "sess-int" }),
				}),
			);
		});
		expect(await screen.findByTestId("harness-full-auto-integration-summary")).toHaveTextContent("Final Integration");
	});

	it("renders 6-Phase Studio DAG, 4 hardware mutex lease pills, QUARANTINED node badges, Run Studio DAG action, and live SSE refresh", async () => {
		mockDagBatchId = "studio-batch-42";
		mockDagNodes = [
			{
				id: "dag-1",
				batchId: "studio-batch-42",
				projectId: "proj-1",
				sessionId: "sess-orch",
				phaseNo: 1,
				phaseKind: "INTAKE_DAG",
				guildId: "guild.harness_meta",
				title: "Intake DAG",
				dependsOnNodeIds: [],
				allowedFilesScope: ".harness/**",
				requiredMutexKeys: [],
				status: "DONE",
				seqOrder: 1,
			},
			{
				id: "dag-2",
				batchId: "studio-batch-42",
				projectId: "proj-1",
				sessionId: "sess-orch",
				phaseNo: 2,
				phaseKind: "QUALITY_CONTRACT",
				guildId: "guild.qa_perf_redteam",
				title: "Lock Quality Contract",
				dependsOnNodeIds: ["dag-1"],
				allowedFilesScope: ".harness/**",
				requiredMutexKeys: [],
				status: "DONE",
				seqOrder: 2,
			},
			{
				id: "dag-3-quarantined",
				batchId: "studio-batch-42",
				projectId: "proj-1",
				sessionId: "sess-w1",
				phaseNo: 3,
				phaseKind: "SPECIALIST_EXEC",
				guildId: "guild.3d_techart",
				title: "Boss Character Mesh",
				dependsOnNodeIds: ["dag-2"],
				allowedFilesScope: "Assets/Characters/Boss/**",
				requiredMutexKeys: ["blender:5.2"],
				status: "QUARANTINED",
				blockReason: "CTO fallback exhausted: zero-area UV faces in Boss.fbx",
				seqOrder: 3,
			},
			{
				id: "dag-4-waiting",
				batchId: "studio-batch-42",
				projectId: "proj-1",
				sessionId: "sess-int",
				phaseNo: 3,
				phaseKind: "SPECIALIST_EXEC",
				guildId: "guild.vfx_rendering",
				title: "Boss Aura Shader",
				dependsOnNodeIds: ["dag-2"],
				allowedFilesScope: "Assets/VFX/**",
				requiredMutexKeys: ["gpu:0"],
				status: "PENDING",
				seqOrder: 4,
			},
		];
		mockLeases = [
			{
				resourceKey: "gpu:0",
				projectId: "proj-1",
				holderSessionId: "sess-other",
				holderRunId: "run-gpu",
				acquiredAt: "2026-12-20T00:00:00Z",
				expiresAt: "2099-01-01T00:00:00Z",
			},
			{
				resourceKey: "workspace:Vinh_dev",
				projectId: "proj-1",
				holderSessionId: "sess-other",
				holderRunId: "run-branch",
				branchName: "Vinh_dev",
				acquiredAt: "2026-12-20T00:00:00Z",
				expiresAt: "2099-01-01T00:00:00Z",
			},
		];

		renderWithQueryClient("proj-1", true);

		// 6-Phase Studio DAG bar on Board
		const bar = await screen.findByTestId("harness-studio-dag-bar");
		expect(bar).toHaveTextContent("1. Intake DAG");
		expect(bar).toHaveTextContent("2. Quality Contract");
		expect(bar).toHaveTextContent("3. Specialist Exec");
		expect(bar).toHaveTextContent("4. Integrated UAT");
		expect(bar).toHaveTextContent("5. Black-Box RedTeam");
		expect(bar).toHaveTextContent("6. Release & Distill");

		// QUARANTINED pill + waiting count + 4 hardware mutex lease pills
		expect(screen.getByTestId("studio-dag-quarantined-count")).toHaveTextContent(
			"QUARANTINED · 1",
		);
		expect(screen.getByTestId("harness-toolbar-quarantined")).toHaveTextContent(
			"QUARANTINED · 1",
		);
		expect(screen.getByTestId("studio-dag-waiting-count")).toHaveTextContent("1 chờ phụ thuộc");

		const leaseStrip = screen.getByTestId("studio-hardware-leases-strip");
		expect(leaseStrip).toHaveTextContent("GPU");
		expect(leaseStrip).toHaveTextContent("Blender 5.2");
		expect(leaseStrip).toHaveTextContent("Unity 6");
		expect(leaseStrip).toHaveTextContent("Branch Lease");

		// Open Full Auto / Studio DAG Popover -> inspect DAG dependency queue & quarantined node
		fireEvent.click(screen.getByTestId("harness-full-auto-trigger"));
		expect(await screen.findByTestId("harness-popover-dag-queue")).toBeInTheDocument();
		expect(
			screen.getByTestId("studio-dag-node-quarantined-dag-3-quarantined"),
		).toHaveTextContent("QUARANTINED");
		expect(
			screen.getByTestId("studio-dag-queue-item-dag-3-quarantined"),
		).toHaveTextContent("zero-area UV faces in Boss.fbx");
		expect(screen.getByTestId("studio-dag-queue-item-dag-4-waiting")).toHaveTextContent(
			"Chờ Mutex: GPU",
		);

		// Trigger Run Studio DAG -> POST /api/v1/projects/proj-1/harness-dag/studio-batch-42/run
		fireEvent.click(screen.getByTestId("harness-run-studio-dag-btn"));
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-dag/studio-batch-42/run",
				expect.objectContaining({ method: "POST" }),
			);
		});

		// Live SSE update when lease is released and DAG node completes -> UI updates without F5!
		mockLeases = [];
		mockDagNodes = mockDagNodes.map((n) =>
			n.id === "dag-4-waiting" ? { ...n, status: "DONE" } : n,
		);
		const sse = MockEventSource.instances[MockEventSource.instances.length - 1]!;
		act(() => {
			sse.emit("harness_lease_updated", {
				type: "harness_lease_updated",
				projectId: "proj-1",
			});
			sse.emit("harness_dag_updated", {
				type: "harness_dag_updated",
				projectId: "proj-1",
			});
		});

		await waitFor(() => {
			expect(screen.queryByTestId("studio-dag-waiting-count")).not.toBeInTheDocument();
			expect(screen.queryByTestId("harness-toolbar-active-leases")).not.toBeInTheDocument();
		});
	});

	it("M4: normalizes QA_VERIFIER / BLACKBOX_HACKER role aliases and renders QUARANTINED Full Auto items consistently", async () => {
		roleConfigs = [
			{
				scopeType: "PROJECT",
				scopeId: "proj-1",
				role: "QA_VERIFIER",
				provider: "agy",
				model: "gemini-4-carbon-high",
				effort: "high",
			},
			{
				scopeType: "PROJECT",
				scopeId: "proj-1",
				role: "BLACKBOX_HACKER",
				provider: "claude-code",
				model: "claude-opus-4-6",
				effort: "high",
			},
		];
		currentSnapshot = {
			run: {
				id: "batch-q",
				projectId: "proj-1",
				mode: "until_done",
				durationHours: 0,
				status: "RUNNING",
				startedAt: "2026-12-20T12:00:00Z",
				totalCount: 2,
				doneCount: 1,
				blockedCount: 1,
				updatedAt: "2026-12-20T12:05:00Z",
			},
			items: [
				{
					batchId: "batch-q",
					sessionId: "sess-w1",
					worktreePath: "/tmp/wt-1",
					seqOrder: 1,
					isIntegration: false,
					status: "BLOCKED",
					blockReason: "[QUARANTINED] CTO fallback exhausted",
					updatedAt: "2026-12-20T12:05:00Z",
				},
			],
		};

		renderWithQueryClient("proj-1");

		expect(await screen.findByTestId("harness-toolbar-quarantined")).toHaveTextContent(
			"QUARANTINED · 1",
		);
		expect(screen.queryByText("1 bị chặn")).not.toBeInTheDocument();

		fireEvent.click(screen.getByTestId("harness-full-auto-trigger"));
		const rolesBox = await screen.findByTestId("harness-full-auto-roles");
		expect(rolesBox).toHaveTextContent("QA:");
		expect(rolesBox).toHaveTextContent("agy / gemini-4-carbon-high (high)");
		expect(rolesBox).toHaveTextContent("Red-Team:");
		expect(rolesBox).toHaveTextContent("claude-code / claude-opus-4-6 (high)");
	});

	it("H-03: disables Run Studio DAG when batchRunStatus is RUNNING and surfaces both runDag rejection and batchRun.error on toolbar & popover", async () => {
		mockDagBatchId = "studio-batch-h03";
		mockDagNodes = [
			{
				id: "dag-p1",
				batchId: "studio-batch-h03",
				projectId: "proj-1",
				sessionId: "sess-w1",
				phaseNo: 3,
				phaseKind: "SPECIALIST_EXEC",
				guildId: "guild.gameplay_ui",
				title: "Combat HUD",
				dependsOnNodeIds: [],
				allowedFilesScope: "Assets/UI/**",
				requiredMutexKeys: [],
				status: "PENDING",
				seqOrder: 1,
			},
		];
		mockDagBatchRunStatus = "RUNNING";
		mockDagBatchRun = {
			batchId: "studio-batch-h03",
			projectId: "proj-1",
			status: "RUNNING",
			currentPhase: 2,
		};

		const first = renderWithQueryClient("proj-1", true);

		// Even though no node is RUNNING yet (Phase 1-2), batchRunStatus === RUNNING disables both Run Studio DAG buttons.
		const toolbarBtn = await screen.findByTestId("toolbar-run-studio-dag-btn");
		expect(toolbarBtn).toBeDisabled();
		fireEvent.click(screen.getByTestId("harness-full-auto-trigger"));
		expect(await screen.findByTestId("harness-run-studio-dag-btn")).toBeDisabled();

		first.unmount();

		// When batchRun fails in background, batchRun.error is surfaced in BOTH toolbar and popover.
		mockDagBatchRunStatus = "FAILED";
		mockDagBatchRun = {
			batchId: "studio-batch-h03",
			projectId: "proj-1",
			status: "FAILED",
			currentPhase: 2,
			error: "Phase 2 Quality Contract failed: missing AC rubric",
		};
		const second = renderWithQueryClient("proj-1", true);
		expect(await screen.findByTestId("toolbar-studio-dag-error")).toHaveTextContent(
			"Phase 2 Quality Contract failed: missing AC rubric",
		);
		fireEvent.click(screen.getByTestId("harness-full-auto-trigger"));
		expect(await screen.findByTestId("harness-studio-dag-error")).toHaveTextContent(
			"Phase 2 Quality Contract failed: missing AC rubric",
		);

		// Clicking toolbar Run Studio DAG when backend rejects 412 surfaces the rejection error on the toolbar.
		failRunDagStatus = { status: 412, message: "Quality Contract required before run" };
		fireEvent.click(screen.getByTestId("toolbar-run-studio-dag-btn"));
		expect(await screen.findByTestId("toolbar-studio-dag-error")).toHaveTextContent(
			"Quality Contract required before run",
		);
		second.unmount();
	});

	it("M-05: clears ghost hardware mutex locks on authoritative empty [] and drops expired leases automatically", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const baseNow = new Date("2026-12-21T12:00:00.000Z");
		vi.setSystemTime(baseNow);

		// 1. Authoritative leasesQuery [] must clear stale leases still sitting in DAG snapshot.
		mockDagNodes = [
			{
				id: "dag-m05",
				batchId: "studio-batch-1",
				projectId: "proj-1",
				sessionId: "sess-w1",
				phaseNo: 3,
				phaseKind: "SPECIALIST_EXEC",
				guildId: "guild.vfx_rendering",
				title: "URP Shader",
				dependsOnNodeIds: [],
				allowedFilesScope: "Assets/VFX/**",
				requiredMutexKeys: ["gpu:0"],
				status: "PENDING",
				seqOrder: 1,
			},
		];
		mockSnapshotLeases = [
			{
				resourceKey: "gpu:0",
				projectId: "proj-1",
				holderSessionId: "sess-ghost",
				holderRunId: "run-ghost",
				acquiredAt: baseNow.toISOString(),
				expiresAt: new Date(baseNow.getTime() + 60_000).toISOString(),
			},
		];
		mockLeases = [];

		const first = renderWithQueryClient("proj-1", true);
		await screen.findByTestId("harness-studio-dag-bar");
		await waitFor(() => {
			expect(screen.getByTestId("studio-lease-pill-gpu")).toHaveAttribute(
				"data-lease-held",
				"false",
			);
			expect(screen.queryByTestId("harness-toolbar-active-leases")).not.toBeInTheDocument();
		});
		first.unmount();

		// 2. Active lease with short expiresAt drops off automatically without Full Auto deadline.
		mockSnapshotLeases = undefined;
		mockLeases = [
			{
				resourceKey: "gpu:0",
				projectId: "proj-1",
				holderSessionId: "sess-live",
				holderRunId: "run-live",
				acquiredAt: baseNow.toISOString(),
				expiresAt: new Date(baseNow.getTime() + 2_000).toISOString(),
			},
		];
		renderWithQueryClient("proj-1", true);
		await waitFor(() => {
			expect(screen.getByTestId("studio-lease-pill-gpu")).toHaveAttribute(
				"data-lease-held",
				"true",
			);
			expect(screen.getByTestId("harness-toolbar-active-leases")).toHaveTextContent("GPU");
		});

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2_200);
		});

		await waitFor(() => {
			expect(screen.getByTestId("studio-lease-pill-gpu")).toHaveAttribute(
				"data-lease-held",
				"false",
			);
			expect(screen.queryByTestId("harness-toolbar-active-leases")).not.toBeInTheDocument();
		});
	});

	it("M-06: opens the popover to surface errors when toggling Full Auto OFF fails", async () => {
		currentSnapshot = {
			run: {
				id: "batch-stop-err",
				projectId: "proj-1",
				mode: "until_done",
				durationHours: 0,
				status: "RUNNING",
				startedAt: "2026-12-21T12:00:00Z",
				totalCount: 2,
				doneCount: 0,
				blockedCount: 0,
				updatedAt: "2026-12-21T12:00:00Z",
			},
			items: [],
		};

		renderWithQueryClient("proj-1");

		await screen.findByTestId("harness-full-auto-progress");
		const toggle = screen.getByTestId("harness-full-auto-switch");
		expect(toggle).toHaveAttribute("aria-checked", "true");

		fetchSpy.mockImplementationOnce(async () =>
			createJsonResponse({ error: { message: "Không thể dừng batch đang khóa merge" } }, 409),
		);

		fireEvent.click(toggle);
		expect(await screen.findByTestId("harness-full-auto-error")).toHaveTextContent(
			"Không thể dừng batch đang khóa merge",
		);
	});
});


describe("applyHarnessGrantToSession blocker and waiting projection", () => {
	const baseSession = {
		id: "sess-1",
		projectId: "proj-1",
		workspaceId: "ws-1",
		kind: "worker",
		provider: "agy",
		status: "idle",
		kanbanColumn: "building",
		displayStatus: "Idle",
		title: "Implement feature",
		updatedAt: "2026-12-09T12:00:00Z",
		createdAt: "2026-12-09T12:00:00Z",
		isTerminated: false,
	} as unknown as WorkspaceSession;

	it("projects NEEDS_YOU with reason even when Grant is missing or CLI turn ended", () => {
		const review: HarnessReviewSnapshot = {
			state: {
				sessionId: "sess-1",
				activeRunId: "",
				activePid: 0,
				activeStage: "IDLE",
				reviewStatus: "NEEDS_YOU",
				needsYouReason: "missing connector github-pat",
				lintAttempts: 0,
				qaFailCount: 0,
				currentRevision: "",
				lastLintDigest: "",
				lintCmd: "",
				testCmd: "",
				escalationLocked: false,
				updatedAt: "2026-12-09T12:00:00Z",
			},
			rounds: [],
		};
		const projected = applyHarnessGrantToSession(baseSession, undefined, review);
		expect(projected.kanbanColumn).toBe("needs_review");
		expect(projected.status).toBe("needs_input");
		expect(projected.displayStatus).toBe("Thiếu cấu hình/quyền · Owner · missing connector github-pat");

		const qaReason = "Owner cần cấp tài khoản staging";
		review.state.needsYouReason = qaReason;
		review.rounds.push({
			id: "qa-2",
			sessionId: baseSession.id,
			runId: "run-2",
			stage: "QA_REVIEW",
			roundNo: 1,
			revision: "abc",
			status: "QA_BLOCKED",
			executorProvider: "codex",
			executorModel: "executor",
			reviewerProvider: "codex",
			reviewerModel: "reviewer",
			summary: qaReason,
			findings: [],
			startedAt: "2026-12-09T12:00:00Z",
		});
		const blockedQA = applyHarnessGrantToSession(baseSession, undefined, review);
		expect(blockedQA.kanbanColumn).toBe("needs_review");
		expect(blockedQA.displayStatus).toBe(`Needs you · QA chưa kiểm xong · ${qaReason}`);

		review.state.needsYouReason = "Lỗi kiểm tra mới";
		const nextBlocker = applyHarnessGrantToSession(baseSession, undefined, review);
		expect(nextBlocker.displayStatus).toBe("Needs you · Lỗi kiểm tra mới");
	});

	it("projects dependency label when waiting on another task", () => {
		const grant = {
			sessionId: "sess-2",
			scope: "b.txt",
			role: "EXECUTOR",
			model: "gemini-4-neon",
			ownerOlId: "OL-1",
			phase: "PHASE_2",
			approvalStatus: "APPROVED_WAITING_RUN" as const,
			decisionNote: "",
			updatedAt: "2026-12-09T12:00:00Z",
		};
		const projected = applyHarnessGrantToSession(baseSession, grant, undefined, "Task A");
		expect(projected.kanbanColumn).toBe("building");
		expect(projected.displayStatus).toBe("Chờ Task A");
	});

	it("shows a batch startup blocker even before the task has a review", () => {
		const projected = applyHarnessGrantToSession(baseSession, undefined, undefined, undefined, {
			batchId: "batch-1",
			sessionId: baseSession.id,
			worktreePath: "worktree",
			seqOrder: 1,
			isIntegration: false,
			status: "BLOCKED",
			blockReason: "Reviewer model matches the author model",
			updatedAt: "2026-12-09T12:00:00Z",
		});
		expect(projected.kanbanColumn).toBe("needs_review");
		expect(projected.displayStatus).toContain("Reviewer model matches the author model");
	});
});
