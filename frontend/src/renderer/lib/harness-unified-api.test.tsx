import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applyHarnessGrantToSession,
	continueHarnessUnifiedRun,
	effectiveReviewStage,
	fetchHarnessBatchTrace,
	fetchHarnessBuiltinPacks,
	fetchProjectHarnessPacks,
	HARNESS_BATCH_TRACE_QUERY_ROOT,
	HARNESS_UNIFIED_RUNS_QUERY_ROOT,
	harnessBatchTraceFilteredQueryKey,
	harnessUnifiedRunsQueryKey,
	isBlockedWithEvidenceDisplayStatus,
	putHarnessGrant,
	replayHarnessUnifiedRun,
	reportHarnessBlocked,
	startHarnessUnifiedRun,
	stopHarnessUnifiedRun,
	useHarnessEventsSubscription,
	type HarnessBatchTrace,
	type HarnessGrant,
	type HarnessReviewSnapshot,
	type HarnessUnifiedRun,
} from "./harness-grant-api";
import type { WorkspaceSession } from "../types/workspace";

vi.mock("./api-client", () => ({
	eventStreamBaseUrl: (url: string) => url,
	getApiBaseUrl: () => "http://127.0.0.1:3148",
	subscribeApiBaseUrl: () => () => {},
}));

class EventSourceStub extends EventTarget {
	static instances: EventSourceStub[] = [];
	readyState = 1;
	constructor(readonly url: string) {
		super();
		EventSourceStub.instances.push(this);
	}
	close() {
		this.readyState = 2;
	}
}

afterEach(() => {
	cleanup();
	EventSourceStub.instances = [];
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("V2 Unified API, SSE Sync & BLOCKED_WITH_EVIDENCE projection", () => {
	it("calls packs, unified-runs lifecycle, trace filters, report-blocked, and putHarnessGrant endpoints", async () => {
		const calls: Array<{ url: string; method: string; body?: unknown }> = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = (init?.method ?? "GET").toUpperCase();
				const body = init?.body ? JSON.parse(String(init.body)) : undefined;
				calls.push({ url, method, body });
				if (url.endsWith("/api/v1/harness/packs")) return Response.json({ packs: [{ id: "generic" }] });
				if (url.endsWith("/api/v1/projects/p1/harness-packs")) {
					return Response.json({ projectId: "p1", activePackId: "go-daemon", detectedPackId: "go-daemon", packs: [], resolvedCommands: { lintCmd: "go vet ./...", testCmd: "go test ./...", realAppTestCmd: "" } });
				}
				if (url.includes("/trace")) return Response.json({ projectId: "p1", batchId: "b1", traces: [{ seq: 1, id: "t1", projectId: "p1", batchId: "b1", phaseNo: 3, stepKind: "LINT_TEST", status: "PASS", durationMs: 12, createdAt: "2026-12-21T00:00:00Z" }] });
				if (url.includes("/report-blocked")) {
					return Response.json({ state: { sessionId: "s1", activeRunId: "", activePid: 0, activeStage: "BLOCKED_WITH_EVIDENCE", reviewStatus: "BLOCKED_WITH_EVIDENCE", lintAttempts: 0, qaFailCount: 0, currentRevision: "r1", lastLintDigest: "", lintCmd: "", testCmd: "", escalationLocked: false, updatedAt: "2026-12-21T00:00:00Z" }, rounds: [] });
				}
				if (url.includes("/harness-grant")) return Response.json({ sessionId: "s1", allowProtectedVerificationWrite: true });
				return Response.json({ batchId: "b1", projectId: "p1", packId: "go-daemon", preset: "quick", runMode: "step", status: "RUNNING", currentPhase: 3, completedPhase: 0, maxRepairIterations: 3, totalNodes: 1, doneNodes: [], quarantinedNodes: [], blockedNodes: [], startedAt: "", updatedAt: "" });
			}),
		);

		expect(await fetchHarnessBuiltinPacks()).toHaveLength(1);
		expect((await fetchProjectHarnessPacks("p1")).detectedPackId).toBe("go-daemon");
		await startHarnessUnifiedRun("p1", { preset: "quick", runMode: "step", sessionIds: ["s1"] });
		await continueHarnessUnifiedRun("p1", "b1");
		await stopHarnessUnifiedRun("p1", "b1");
		await replayHarnessUnifiedRun("p1", "b1", { fromNodeId: "n1", resetDownstream: true, runMode: "step" });
		const traces = await fetchHarnessBatchTrace("p1", "b1", { nodeId: "n1", phaseNo: 3, stepKind: "LINT_TEST", afterSeq: 2, limit: 50 });
		expect(traces).toHaveLength(1);
		const snap = await reportHarnessBlocked("s1", { code: "ENV_BLOCKED", summary: "Missing SDK" });
		expect(snap.state.reviewStatus).toBe("BLOCKED_WITH_EVIDENCE");
		await putHarnessGrant("s1", { scope: "backend/**", role: "EXECUTOR", model: "gpt-5.4", ownerOlId: "OL-1", phase: "PHASE_2", allowProtectedVerificationWrite: true });

		expect(calls.some((c) => c.url.includes("nodeId=n1") && c.url.includes("phaseNo=3") && c.url.includes("stepKind=LINT_TEST") && c.url.includes("afterSeq=2") && c.url.includes("limit=50"))).toBe(true);
		expect(calls.some((c) => c.url.endsWith("/sessions/s1/harness-grant") && (c.body as { allowProtectedVerificationWrite?: boolean })?.allowProtectedVerificationWrite === true)).toBe(true);
	});

	it("optimistically patches and invalidates caches for exact SSE events harness_unified_run_updated and harness_trace_appended", () => {
		vi.useFakeTimers();
		vi.stubGlobal("EventSource", EventSourceStub);
		const qc = new QueryClient();
		const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
		const traceKey = harnessBatchTraceFilteredQueryKey("p1", "b1", {});
		qc.setQueryData<HarnessUnifiedRun[]>(harnessUnifiedRunsQueryKey("p1"), []);
		qc.setQueryData<HarnessBatchTrace[]>(traceKey, []);

		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={qc}>{children}</QueryClientProvider>
		);
		const sub = renderHook(() => useHarnessEventsSubscription(), { wrapper });
		const src = EventSourceStub.instances[0]!;

		src.dispatchEvent(
			new MessageEvent("harness_unified_run_updated", {
				data: JSON.stringify({
					type: "harness_unified_run_updated",
					projectId: "p1",
					payload: { batchId: "b1", projectId: "p1", preset: "standard", runMode: "step", status: "AWAITING_STEP_APPROVAL", currentPhase: 2, completedPhase: 2, pausedAtPhase: 2, totalNodes: 2, doneNodes: ["n1"], quarantinedNodes: [], blockedNodes: [] },
				}),
			}),
		);
		expect(qc.getQueryData<HarnessUnifiedRun[]>(harnessUnifiedRunsQueryKey("p1"))?.[0]?.status).toBe("AWAITING_STEP_APPROVAL");

		src.dispatchEvent(
			new MessageEvent("harness_trace_appended", {
				data: JSON.stringify({
					type: "harness_trace_appended",
					projectId: "p1",
					payload: { seq: 7, id: "t7", projectId: "p1", batchId: "b1", phaseNo: 2, stepKind: "PHASE_PAUSED_STEP", status: "PAUSED", durationMs: 10, createdAt: "2026-12-21T00:00:00Z" },
				}),
			}),
		);
		expect(qc.getQueryData<HarnessBatchTrace[]>(traceKey)?.map((t) => t.seq)).toEqual([7]);

		vi.advanceTimersByTime(200);
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: HARNESS_UNIFIED_RUNS_QUERY_ROOT });
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: HARNESS_BATCH_TRACE_QUERY_ROOT });
		sub.unmount();
	});

	it("projects BLOCKED_WITH_EVIDENCE as a distinct decision state rather than a hard QA failure", () => {
		const session = {
			id: "s1", projectId: "p1", workspaceId: "p1", kind: "worker", provider: "codex",
			status: "idle", kanbanColumn: "building", displayStatus: "Idle", title: "Task",
			updatedAt: "2026-12-21T00:00:00Z", isTerminated: false,
		} as unknown as WorkspaceSession;
		const grant: HarnessGrant = {
			sessionId: "s1", scope: "src/**", role: "EXECUTOR", model: "gpt-5.4",
			ownerOlId: "OL-1", phase: "PHASE_2", approvalStatus: "RUNNING", decisionNote: "", updatedAt: "2026-12-21T00:00:00Z",
		};
		const review: HarnessReviewSnapshot = {
			state: {
				sessionId: "s1", activeRunId: "", activePid: 0, activeStage: "BLOCKED_WITH_EVIDENCE",
				reviewStatus: "BLOCKED_WITH_EVIDENCE", lintAttempts: 0, qaFailCount: 0, currentRevision: "r1",
				lastLintDigest: "", lintCmd: "", testCmd: "", escalationLocked: false,
				needsYouReason: "[ENV_BLOCKED] Missing Unity license · Xử lý: Owner",
				updatedAt: "2026-12-21T00:00:00Z",
			},
			rounds: [],
		};

		expect(effectiveReviewStage(review.state)).toBe("BLOCKED_WITH_EVIDENCE");
		const projected = applyHarnessGrantToSession(session, grant, review);
		expect(projected.kanbanColumn).toBe("needs_review");
		expect(projected.displayStatus).toContain("Cần quyết định");
		expect(projected.displayStatus).toContain("[ENV_BLOCKED]");
		expect(projected.displayStatus).not.toContain("QA lỗi");
		expect(isBlockedWithEvidenceDisplayStatus(projected.displayStatus)).toBe(true);
	});
});
