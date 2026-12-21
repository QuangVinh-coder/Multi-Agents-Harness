import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessBatchTracePanel } from "./HarnessBatchTracePanel";
import type { HarnessBatchTrace } from "../lib/harness-grant-api";

vi.mock("../lib/api-client", () => ({
	getApiBaseUrl: () => "http://127.0.0.1:3001",
	hasTrustedApiBaseUrl: () => true,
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

function renderTracePanel(batchId = "batch-trace-1") {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={qc}>
			<HarnessBatchTracePanel projectId="proj-1" batchId={batchId} />
		</QueryClientProvider>,
	);
}

describe("HarnessBatchTracePanel", () => {
	const origES = globalThis.EventSource;
	const origFetch = globalThis.fetch;

	let mockTraces: HarnessBatchTrace[];
	let traceRequestUrls: string[];
	let replayPayloads: Array<{ url: string; body: Record<string, unknown> }>;

	beforeEach(() => {
		MockEventSource.instances = [];
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		traceRequestUrls = [];
		replayPayloads = [];
		const nowIso = "2026-12-21T14:00:00Z";
		mockTraces = [
			{
				seq: 1,
				id: "tr-protected",
				projectId: "proj-1",
				batchId: "batch-trace-1",
				nodeId: "p3-backend",
				phaseNo: 3,
				stepKind: "PROTECTED_PATH_GATE",
				status: "FAIL",
				actorRole: "HARNESS_RUNNER",
				revision: "abcdef1234567890",
				durationMs: 145,
				payload: {
					errorCode: "PROTECTED_VERIFICATION_MODIFIED",
					protectedFiles: ["tests/e2e/auth.spec.ts"],
				},
				createdAt: nowIso,
			},
			{
				seq: 2,
				id: "tr-antimock",
				projectId: "proj-1",
				batchId: "batch-trace-1",
				nodeId: "p3-frontend",
				phaseNo: 3,
				stepKind: "EVIDENCE_CHECK",
				status: "FAIL",
				actorRole: "HARNESS_RUNNER",
				durationMs: 85,
				payload: {
					errorCode: "ANTIMOCK_UNTRUSTED_EVIDENCE_PRODUCER",
					producer: "executor",
				},
				createdAt: nowIso,
			},
			{
				seq: 3,
				id: "tr-escape",
				projectId: "proj-1",
				batchId: "batch-trace-1",
				nodeId: "p3-api",
				phaseNo: 3,
				stepKind: "ESCAPE_HATCH",
				status: "BLOCKED",
				actorRole: "EXECUTOR",
				durationMs: 0,
				payload: {
					code: "ENV_BLOCKED",
					summary: "Missing STAGING_DB_URL",
					missingPrerequisite: "STAGING_DB_URL env var",
				},
				createdAt: nowIso,
			},
			{
				seq: 4,
				id: "tr-slice",
				projectId: "proj-1",
				batchId: "batch-trace-1",
				nodeId: "p3-api",
				phaseNo: 3,
				stepKind: "SLICE_LIMIT_GATE",
				status: "WARN",
				durationMs: 32,
				payload: { filesChanged: 15, diffLines: 740, enforcement: "warn" },
				createdAt: nowIso,
			},
			{
				seq: 5,
				id: "tr-paused",
				projectId: "proj-1",
				batchId: "batch-trace-1",
				phaseNo: 4,
				stepKind: "PHASE_PAUSED_STEP",
				status: "PAUSED",
				durationMs: 10,
				createdAt: nowIso,
			},
		];

		globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url.includes("/harness-runs/batch-trace-1/trace") && method === "GET") {
				traceRequestUrls.push(url);
				const parsed = new URL(url);
				const nodeId = parsed.searchParams.get("nodeId") ?? "";
				const phaseNo = Number(parsed.searchParams.get("phaseNo") ?? "0");
				const stepKind = parsed.searchParams.get("stepKind") ?? "";
				const filtered = mockTraces.filter(
					(tr) =>
						(!nodeId || tr.nodeId === nodeId) &&
						(!phaseNo || tr.phaseNo === phaseNo) &&
						(!stepKind || tr.stepKind === stepKind),
				);
				return jsonResp({ projectId: "proj-1", batchId: "batch-trace-1", traces: filtered });
			}
			if (url.endsWith("/harness-runs/batch-trace-1/replay") && method === "POST") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				replayPayloads.push({ url, body });
				return jsonResp(
					{
						batchId: "batch-trace-1",
						projectId: "proj-1",
						packId: "web-fullstack",
						preset: "standard",
						runMode: body.runMode ?? "step",
						status: "RUNNING",
						currentPhase: 3,
						completedPhase: 2,
						maxRepairIterations: 3,
						totalNodes: 3,
						doneNodes: [],
						quarantinedNodes: [],
						blockedNodes: [],
						startedAt: nowIso,
						updatedAt: nowIso,
					},
					202,
				);
			}
			return jsonResp({ error: "unexpected" }, 404);
		}) as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.EventSource = origES;
		globalThis.fetch = origFetch;
	});

	it("highlights anti-bypass gate blocks and appends live traces via harness_trace_appended SSE", async () => {
		renderTracePanel();

		const row1 = await screen.findByTestId("trace-row-1");
		expect(row1).toHaveAttribute("data-gate-highlight", "protected_path");
		expect(row1).toHaveTextContent("PROTECTED_VERIFICATION_MODIFIED");
		expect(row1).toHaveTextContent("tests/e2e/auth.spec.ts");

		const row2 = screen.getByTestId("trace-row-2");
		expect(row2).toHaveAttribute("data-gate-highlight", "antimock_producer");
		expect(row2).toHaveTextContent("ANTIMOCK_UNTRUSTED_EVIDENCE_PRODUCER");

		const row3 = screen.getByTestId("trace-row-3");
		expect(row3).toHaveAttribute("data-gate-highlight", "escape_hatch");
		expect(row3).toHaveTextContent("Blocked with evidence · ENV_BLOCKED");

		const row4 = screen.getByTestId("trace-row-4");
		expect(row4).toHaveAttribute("data-gate-highlight", "slice_limit");
		expect(row4).toHaveTextContent("15 tệp · 740 dòng diff");

		// Live SSE append using exact event name "harness_trace_appended"
		const sse = MockEventSource.instances[MockEventSource.instances.length - 1]!;
		const liveTrace: HarnessBatchTrace = {
			seq: 6,
			id: "tr-live-6",
			projectId: "proj-1",
			batchId: "batch-trace-1",
			nodeId: "p3-backend",
			phaseNo: 3,
			stepKind: "QA_VERDICT",
			status: "PASS",
			actorRole: "QA_VERIFIER",
			provider: "agy",
			model: "gemini-4-carbon-high",
			durationMs: 1200,
			createdAt: "2026-12-21T14:05:00Z",
		};
		mockTraces = [...mockTraces, liveTrace];
		act(() => {
			sse.emit("harness_trace_appended", {
				type: "harness_trace_appended",
				projectId: "proj-1",
				payload: liveTrace,
			});
		});

		const row6 = await screen.findByTestId("trace-row-6");
		expect(row6).toHaveTextContent("QA_VERDICT");
		expect(row6).toHaveTextContent("agy / gemini-4-carbon-high");
	});

	it("applies phaseNo, nodeId, and stepKind filters to GET /trace", async () => {
		renderTracePanel();
		await screen.findByTestId("trace-row-1");

		fireEvent.change(screen.getByTestId("trace-filter-phase"), { target: { value: "3" } });
		fireEvent.change(screen.getByTestId("trace-filter-step-kind"), {
			target: { value: "ESCAPE_HATCH" },
		});
		fireEvent.change(screen.getByTestId("trace-filter-node"), { target: { value: "p3-api" } });

		await waitFor(() => {
			expect(
				traceRequestUrls.some(
					(u) =>
						u.includes("nodeId=p3-api") &&
						u.includes("phaseNo=3") &&
						u.includes("stepKind=ESCAPE_HATCH"),
				),
			).toBe(true);
		});
		await waitFor(() => {
			expect(screen.getByTestId("trace-row-3")).toBeInTheDocument();
			expect(screen.queryByTestId("trace-row-1")).not.toBeInTheDocument();
		});
	});

	it("submits inline Replay with fromNodeId, resetDownstream, runMode=step, and note", async () => {
		renderTracePanel();
		await screen.findByTestId("trace-row-3");

		fireEvent.click(screen.getByTestId("trace-replay-open-3"));
		expect(await screen.findByTestId("trace-replay-form-3")).toBeInTheDocument();

		fireEvent.change(screen.getByTestId("trace-replay-note"), {
			target: { value: "Đã cấp STAGING_DB_URL" },
		});
		fireEvent.click(screen.getByTestId("trace-replay-confirm-btn"));

		await waitFor(() => {
			expect(replayPayloads).toContainEqual({
				url: "http://127.0.0.1:3001/api/v1/projects/proj-1/harness-runs/batch-trace-1/replay",
				body: {
					fromNodeId: "p3-api",
					resetDownstream: true,
					runMode: "step",
					note: "Đã cấp STAGING_DB_URL",
				},
			});
		});
		expect(await screen.findByTestId("trace-replay-success")).toHaveTextContent("node p3-api");
	});

	it("submits inline Replay with fromPhase when row has no nodeId", async () => {
		renderTracePanel();
		await screen.findByTestId("trace-row-5");

		fireEvent.click(screen.getByTestId("trace-replay-open-5"));
		fireEvent.click(screen.getByTestId("trace-replay-reset-downstream")); // uncheck -> false
		fireEvent.click(screen.getByTestId("trace-replay-step-mode")); // uncheck -> omit runMode
		fireEvent.click(screen.getByTestId("trace-replay-confirm-btn"));

		await waitFor(() => {
			expect(replayPayloads).toContainEqual({
				url: "http://127.0.0.1:3001/api/v1/projects/proj-1/harness-runs/batch-trace-1/replay",
				body: {
					fromPhase: 4,
					resetDownstream: false,
				},
			});
		});
	});
});
