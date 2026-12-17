import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessGrantPanel } from "./HarnessGrantPanel";
import type { HarnessGrant, HarnessReviewSnapshot, HarnessRoleConfig } from "../lib/harness-grant-api";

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
	readonly url: string;
	readyState = 1;
	onopen: ((event: Event) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;

	constructor(url: string) {
		this.url = url;
	}

	addEventListener() {}
	removeEventListener() {}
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

function renderPanel(sessionId = "sess-1") {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<HarnessGrantPanel sessionId={sessionId} />
		</QueryClientProvider>,
	);
}

describe("HarnessGrantPanel", () => {
	const originalEventSource = globalThis.EventSource;
	const originalFetch = globalThis.fetch;

	let currentGrant: HarnessGrant;
	let currentReview: HarnessReviewSnapshot | null;
	let roleConfigs: HarnessRoleConfig[];
	let fetchSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		const nowIso = "2026-12-16T12:00:00Z";
		currentReview = null;
		currentGrant = {
			sessionId: "sess-1",
			scope: "frontend/src/renderer/components/HarnessGrantPanel.tsx",
			role: "EXECUTOR",
			model: "stale-model",
			ownerOlId: "",
			phase: "PHASE_2",
			approvalStatus: "PENDING_APPROVAL",
			decisionNote: "",
			updatedAt: nowIso,
		};
		roleConfigs = [
			{
				scopeType: "PROJECT",
				scopeId: "proj-1",
				role: "EXECUTOR",
				provider: "codex",
				model: "gpt-5.4-effective",
				effort: "medium",
			},
		];

		fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();

			if (url.endsWith("/api/v1/sessions/sess-1/harness-grant") && method === "GET") {
				return createJsonResponse(currentGrant);
			}
			if (url.endsWith("/api/v1/sessions/sess-1/harness-review") && method === "GET") {
				return currentReview
					? createJsonResponse(currentReview)
					: createJsonResponse({ error: "not found" }, 404);
			}
			if (url.endsWith("/api/v1/projects") && method === "GET") {
				return createJsonResponse({
					projects: [{ id: "proj-1", name: "Project 1", kind: "single_repo", path: "/tmp/proj-1" }],
				});
			}
			if (url.endsWith("/api/v1/sessions") && method === "GET") {
				return createJsonResponse({
					sessions: [
						{
							id: "sess-1",
							projectId: "proj-1",
							kind: "worker",
							harness: "codex",
							displayName: "Worker 1",
							status: "idle",
							activity: { state: "idle", lastActivityAt: nowIso },
							prs: [],
							updatedAt: nowIso,
						},
					],
				});
			}
			if (url.endsWith("/api/v1/settings") && method === "GET") {
				return createJsonResponse({
					localEnabled: true,
					cloudEnabled: false,
					cloudControlPlaneUrl: "",
					client: "",
					defaultSessionMode: "chat",
					chatHarnesses: [],
					trackerIntakeEnabled: false,
				});
			}
			if (url.endsWith("/api/v1/harness/role-configs") && method === "GET") {
				return createJsonResponse({ roleConfigs });
			}
			if (url.endsWith("/api/v1/sessions/sess-1/harness-grant") && method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Partial<HarnessGrant>;
				currentGrant = {
					...currentGrant,
					...body,
					updatedAt: new Date().toISOString(),
				};
				return createJsonResponse(currentGrant);
			}
			if (url.endsWith("/api/v1/sessions/sess-1/harness-grant/approve") && method === "POST") {
				currentGrant = {
					...currentGrant,
					approvalStatus: "APPROVED_WAITING_RUN",
					updatedAt: new Date().toISOString(),
				};
				return createJsonResponse(currentGrant);
			}
			return createJsonResponse({ error: "unexpected request" }, 404);
		});

		globalThis.fetch = fetchSpy as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.EventSource = originalEventSource;
		globalThis.fetch = originalFetch;
	});

	it("allows 1-click approve when ownerOlId is empty and syncs stale EXECUTOR model", async () => {
		renderPanel("sess-1");

		const approveBtn = await screen.findByTestId("harness-grant-approve-btn");
		expect(approveBtn).not.toBeDisabled();
		expect(screen.queryByTestId("harness-grant-incomplete-warning")).not.toBeInTheDocument();

		await waitFor(() => {
			expect(screen.getByTestId("harness-grant-model-val")).toHaveTextContent("gpt-5.4-effective");
		});
		const olText = screen.getByTestId("harness-grant-ol-val").textContent ?? "";
		expect(olText).toMatch(/^OL-\d{4}-\d{2}-\d{2}-sess-1$/);

		fireEvent.click(approveBtn);

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/sessions/sess-1/harness-grant",
				expect.objectContaining({
					method: "PUT",
					body: JSON.stringify({
						scope: "frontend/src/renderer/components/HarnessGrantPanel.tsx",
						role: "EXECUTOR",
						model: "gpt-5.4-effective",
						ownerOlId: olText,
						phase: "PHASE_2",
					}),
				}),
			);
		});

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/sessions/sess-1/harness-grant/approve",
				expect.objectContaining({ method: "POST" }),
			);
		});
	});

	it("still disables approve when scope is missing", async () => {
		currentGrant.scope = "";
		renderPanel("sess-1");

		const approveBtn = await screen.findByTestId("harness-grant-approve-btn");
		expect(approveBtn).toBeDisabled();
		expect(screen.getByTestId("harness-grant-incomplete-warning")).toHaveTextContent("Phạm vi (scope)");
	});

	it("shows Vietnamese Settings -> Phân vai -> Theo dự án hint when lintCmd/testCmd is missing", async () => {
		currentGrant.approvalStatus = "RUNNING";
		currentReview = {
			state: {
				sessionId: "sess-1",
				activeRunId: "",
				activePid: 0,
				activeStage: "IDLE",
				reviewStatus: "NEEDS_YOU",
				lintAttempts: 0,
				qaFailCount: 0,
				currentRevision: "abc123456789",
				lastLintDigest: "",
				lintCmd: "",
				testCmd: "",
				escalationLocked: false,
				needsYouReason:
					"[Bước] INIT · Lý do: Missing Owner-configured lintCmd/testCmd on project · Xử lý: Configure project lintCmd/testCmd in Settings and resume",
				updatedAt: "2026-12-16T12:00:00Z",
			},
			rounds: [],
		};
		renderPanel("sess-1");

		const hint = await screen.findByTestId("harness-missing-commands-hint");
		expect(hint).toHaveTextContent("Settings -> Phân vai -> Theo dự án");
	});

	it("does not show missing commands hint for normal lint failures, and surfaces CTO escalation lock clearly", async () => {
		currentGrant.approvalStatus = "RUNNING";
		currentReview = {
			state: {
				sessionId: "sess-1",
				activeRunId: "",
				activePid: 0,
				activeStage: "IDLE",
				reviewStatus: "CTO_ARBITRATION",
				lintAttempts: 0,
				qaFailCount: 2,
				currentRevision: "abc123456789",
				lastLintDigest: "",
				lintCmd: "npm run lint",
				testCmd: "npm test",
				escalationLocked: true,
				updatedAt: "2026-12-16T12:00:00Z",
			},
			rounds: [],
		};
		renderPanel("sess-1");

		const alert = await screen.findByTestId("harness-needs-you-alert");
		expect(alert).toHaveTextContent("Chờ CTO phân xử");
		expect(screen.getByTestId("harness-cto-escalation-hint")).toHaveTextContent("QA Fail 2/2");
		expect(screen.queryByTestId("harness-missing-commands-hint")).not.toBeInTheDocument();
		expect(screen.getByTestId("harness-run-btn")).toBeDisabled();
	});
});
