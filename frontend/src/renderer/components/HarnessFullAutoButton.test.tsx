import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessFullAutoButton } from "./HarnessFullAutoButton";
import { applyHarnessGrantToSession, type HarnessFullAutoSnapshot, type HarnessReviewSnapshot, type HarnessRoleConfig } from "../lib/harness-grant-api";
import type { WorkspaceSession } from "../types/workspace";

vi.mock("../lib/api-client", () => ({
	getApiBaseUrl: () => "http://127.0.0.1:3001",
	eventStreamBaseUrl: (base: string) => base,
	subscribeApiBaseUrl: () => () => {},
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

function renderWithQueryClient(projectId = "proj-1") {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<HarnessFullAutoButton projectId={projectId} />
		</QueryClientProvider>,
	);
}

describe("HarnessFullAutoButton", () => {
	const originalEventSource = globalThis.EventSource;
	const originalFetch = globalThis.fetch;

	let currentSnapshot: HarnessFullAutoSnapshot;
	let roleConfigs: HarnessRoleConfig[];
	let fetchSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		MockEventSource.instances = [];
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

		currentSnapshot = { run: null, items: [] };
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
			if (url.endsWith("/api/v1/projects/proj-1/harness-full-auto/start") && method === "POST") {
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					mode: "until_done" | "timed";
					durationHours?: number;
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

		const stopButton = screen.getByTestId("harness-full-auto-stop");
		expect(stopButton).not.toBeDisabled();
		fireEvent.click(stopButton);

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-full-auto/stop",
				expect.objectContaining({ method: "POST" }),
			);
		});
		await waitFor(() => {
			expect(screen.getByTestId("harness-full-auto-stop")).toBeDisabled();
		});
		expect(screen.getByTestId("harness-full-auto-stop")).toHaveTextContent("Đang dừng");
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
		expect(projected.displayStatus).toBe("Needs you · missing connector github-pat");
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
		expect(projected.kanbanColumn).toBe("needs_review");
		expect(projected.displayStatus).toBe("Chờ Task A");
	});
});
