import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applyHarnessGrantToSession,
	effectiveReviewStage,
	fetchProjectHarnessCommands,
	formatHarnessReviewBlocker,
	updateProjectHarnessCommands,
	useHarnessEventsSubscription,
	useHarnessReviews,
	useProjectHarnessCommands,
	useUpdateProjectHarnessCommands,
	type HarnessFullAutoItem,
	type HarnessGrant,
	type HarnessReviewSnapshot,
} from "./harness-grant-api";
import { SSE_BACKOFF_INIT_MS } from "./sse-backoff";
import type { WorkspaceSession } from "../types/workspace";

vi.mock("./api-client", () => ({
	eventStreamBaseUrl: (url: string) => url,
	getApiBaseUrl: () => "http://127.0.0.1:3148",
	subscribeApiBaseUrl: () => () => {},
}));

class EventSourceStub extends EventTarget {
	static instances: EventSourceStub[] = [];
	readyState = 0;
	onerror?: () => void;
	onopen?: () => void;
	constructor(readonly url: string) {
		super();
		EventSourceStub.instances.push(this);
	}
	close() {
		this.readyState = 2;
	}
	refuse() {
		this.close();
		this.onerror?.();
	}
}

afterEach(() => {
	cleanup();
	EventSourceStub.instances = [];
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("backs off refused streams, resumes their cursor, and cancels retries on unmount", () => {
	vi.useFakeTimers();
	vi.spyOn(Math, "random").mockReturnValue(0);
	vi.stubGlobal("EventSource", EventSourceStub);
	const client = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const subscription = renderHook(() => useHarnessEventsSubscription(), { wrapper });
	const first = EventSourceStub.instances[0];
	first.dispatchEvent(new MessageEvent("cursor", { lastEventId: "21" }));
	first.refuse();
	first.refuse();
	vi.advanceTimersByTime(SSE_BACKOFF_INIT_MS / 2 - 1);
	expect(EventSourceStub.instances).toHaveLength(1);
	vi.advanceTimersByTime(1);
	const second = EventSourceStub.instances[1];
	expect(second.url).toContain("?after=21");
	second.refuse();
	vi.advanceTimersByTime(SSE_BACKOFF_INIT_MS - 1);
	expect(EventSourceStub.instances).toHaveLength(2);
	vi.advanceTimersByTime(1);
	const third = EventSourceStub.instances[2];
	third.readyState = 1;
	third.onopen?.();
	third.refuse();
	vi.advanceTimersByTime(SSE_BACKOFF_INIT_MS / 2);
	expect(EventSourceStub.instances).toHaveLength(4);
	EventSourceStub.instances[3].refuse();
	subscription.unmount();
	vi.advanceTimersByTime(60_000);
	expect(EventSourceStub.instances).toHaveLength(4);
});

it.each([
	["LINT", "LINT_TEST", "LINT_TEST"],
	["QA", "QA_REVIEW", "QA_REVIEW"],
	["REVIEW", "QA_REVIEW", "QA_REVIEW"],
	["FIX", "EXECUTOR_FIX", "EXECUTOR_FIX"],
	["IDLE", "QA_PASS", "QA_PASS"],
])("maps the persisted %s stage to the same column as the review read", (activeStage, reviewStatus, expected) => {
	expect(effectiveReviewStage({ activeStage, reviewStatus })).toBe(expected);
	expect(effectiveReviewStage({ activeStage: expected, reviewStatus })).toBe(expected);
});

describe("applyHarnessGrantToSession 5 status categories and blocker clarity", () => {
	const baseSession = {
		id: "sess-1",
		projectId: "proj-1",
		workspaceId: "ws-1",
		kind: "worker",
		provider: "agy",
		status: "idle",
		kanbanColumn: "building",
		displayStatus: "Idle",
		title: "Task 1",
		updatedAt: "2026-12-16T12:00:00Z",
		createdAt: "2026-12-16T12:00:00Z",
		isTerminated: false,
	} as unknown as WorkspaceSession;

	const runningGrant: HarnessGrant = {
		sessionId: "sess-1",
		scope: "frontend/",
		role: "EXECUTOR",
		model: "gemini-4-hydrogen-medium",
		ownerOlId: "OL-1",
		phase: "PHASE_2",
		approvalStatus: "RUNNING",
		decisionNote: "",
		updatedAt: "2026-12-16T12:00:00Z",
	};

	const makeReview = (
		overrides: Partial<HarnessReviewSnapshot["state"]>,
		rounds: HarnessReviewSnapshot["rounds"] = [],
	): HarnessReviewSnapshot => ({
		state: {
			sessionId: "sess-1",
			activeRunId: "",
			activePid: 0,
			activeStage: "IDLE",
			reviewStatus: "IDLE",
			lintAttempts: 0,
			qaFailCount: 0,
			currentRevision: "sha-1",
			lastLintDigest: "",
			lintCmd: "",
			testCmd: "",
			escalationLocked: false,
			updatedAt: "2026-12-16T12:00:00Z",
			...overrides,
		},
		rounds,
	});

	it("labels category (a) running/validating/fix/ready states", () => {
		expect(applyHarnessGrantToSession(baseSession, runningGrant).displayStatus).toBe("Working");

		const lintReview = makeReview({ activeRunId: "run-1", activeStage: "LINT", reviewStatus: "LINT_TEST" });
		const lintCard = applyHarnessGrantToSession(baseSession, runningGrant, lintReview);
		expect(lintCard.kanbanColumn).toBe("validating");
		expect(lintCard.displayStatus).toBe("Verifying");

		const qaReview = makeReview({ activeRunId: "run-2", activeStage: "QA", reviewStatus: "QA_REVIEW" });
		const qaCard = applyHarnessGrantToSession(baseSession, runningGrant, qaReview);
		expect(qaCard.kanbanColumn).toBe("validating");
		expect(qaCard.displayStatus).toBe("Verifying");

		const fixReview = makeReview({ activeRunId: "run-3", activeStage: "FIX", reviewStatus: "EXECUTOR_FIX" });
		const fixCard = applyHarnessGrantToSession(baseSession, runningGrant, fixReview);
		expect(fixCard.kanbanColumn).toBe("building");
		expect(fixCard.displayStatus).toBe("Working");

		const passReview = makeReview({ activeStage: "IDLE", reviewStatus: "QA_PASS" });
		const passCard = applyHarnessGrantToSession(baseSession, runningGrant, passReview);
		expect(passCard.kanbanColumn).toBe("ready");
		expect(passCard.displayStatus).toBe("Ready");
	});

	it("labels category (b) waiting on another task", () => {
		const waitingGrant: HarnessGrant = { ...runningGrant, approvalStatus: "APPROVED_WAITING_RUN" };
		const card = applyHarnessGrantToSession(baseSession, waitingGrant, undefined, "Task Core");
		expect(card.kanbanColumn).toBe("building");
		expect(card.displayStatus).toBe("Chờ Task Core");
	});

	it("labels category (c) missing config/permission and pending Owner Grant approval", () => {
		const pendingGrant: HarnessGrant = { ...runningGrant, approvalStatus: "PENDING_APPROVAL" };
		const pendingCard = applyHarnessGrantToSession(baseSession, pendingGrant);
		expect(pendingCard.kanbanColumn).toBe("needs_review");
		expect(pendingCard.displayStatus).toBe("Chờ duyệt Harness · Owner");

		const missingConfigReview = makeReview({
			reviewStatus: "NEEDS_YOU",
			needsYouReason: "Thiếu cấu hình provider/model cho QA",
		});
		const missingCard = applyHarnessGrantToSession(baseSession, runningGrant, missingConfigReview);
		expect(missingCard.kanbanColumn).toBe("needs_review");
		expect(missingCard.displayStatus).toBe("Thiếu cấu hình/quyền · Owner · Thiếu cấu hình provider/model cho QA");
	});

	it("labels category (d) QA confirmed bug/findings", () => {
		const qaFailReview = makeReview(
			{ activeStage: "IDLE", reviewStatus: "QA_FAIL" },
			[
				{
					id: "r1",
					sessionId: "sess-1",
					runId: "run-1",
					stage: "QA_REVIEW",
					roundNo: 1,
					revision: "sha-1",
					status: "QA_FAIL",
					executorProvider: "agy",
					executorModel: "gemini-4-hydrogen-medium",
					reviewerProvider: "codex",
					reviewerModel: "gpt-6-luna",
					summary: "Nút Lưu không gửi request khi form trống",
					findings: [],
					startedAt: "2026-12-16T12:00:00Z",
				},
			],
		);
		const card = applyHarnessGrantToSession(baseSession, runningGrant, qaFailReview);
		expect(card.kanbanColumn).toBe("needs_review");
		expect(card.displayStatus).toBe("QA lỗi · Nút Lưu không gửi request khi form trống");
	});

	it("labels category (e) stale / revision mismatch", () => {
		const staleReview = makeReview({ activeStage: "STALE", reviewStatus: "STALE", staleReason: "worktree changed" });
		const card = applyHarnessGrantToSession(baseSession, runningGrant, staleReview);
		expect(card.kanbanColumn).toBe("needs_review");
		expect(card.displayStatus).toBe("Cần kiểm lại · mã thay đổi");
	});

	it("renders structured blocker reasons without truncation or clutter", () => {
		const structured = "[Bước] QA_REVIEW · Lý do: Thiếu biến môi trường STAGING_TOKEN · Xử lý: Owner thêm token vào Settings rồi bấm Chạy lại";
		const review = makeReview({ reviewStatus: "NEEDS_YOU", needsYouReason: structured });
		expect(formatHarnessReviewBlocker(review)).toBe(structured);
		expect(applyHarnessGrantToSession(baseSession, runningGrant, review).displayStatus).toBe(structured);
	});

	it("does not let an old BLOCKED batchItem keep a card stuck in Needs you once QA_PASS or activeRunId is set", () => {
		const oldBlockedItem: HarnessFullAutoItem = {
			batchId: "batch-old",
			sessionId: "sess-1",
			worktreePath: "wt-1",
			seqOrder: 1,
			isIntegration: false,
			status: "BLOCKED",
			blockReason: "Lỗi tạm thời ở batch cũ",
			updatedAt: "2026-12-16T13:00:00Z",
		};

		const passedReview = makeReview({
			activeStage: "IDLE",
			reviewStatus: "QA_PASS",
			updatedAt: "2026-12-16T12:00:00Z",
		});
		const passedCard = applyHarnessGrantToSession(baseSession, runningGrant, passedReview, undefined, oldBlockedItem);
		expect(passedCard.kanbanColumn).toBe("ready");
		expect(passedCard.displayStatus).toBe("Ready");

		const activeReview = makeReview({
			activeRunId: "run-active",
			activeStage: "QA_REVIEW",
			reviewStatus: "QA_REVIEW",
			updatedAt: "2026-12-16T12:00:00Z",
		});
		const activeCard = applyHarnessGrantToSession(baseSession, runningGrant, activeReview, undefined, oldBlockedItem);
		expect(activeCard.kanbanColumn).toBe("validating");
		expect(activeCard.displayStatus).toBe("Verifying");
	});
});

it("batches useHarnessReviews into a single GET /api/v1/harness/reviews request", async () => {
	const snapshot1: HarnessReviewSnapshot = {
		state: {
			sessionId: "sess-1",
			activeRunId: "run-1",
			activePid: 0,
			activeStage: "QA_REVIEW",
			reviewStatus: "QA_REVIEW",
			lintAttempts: 0,
			qaFailCount: 0,
			currentRevision: "sha-1",
			lastLintDigest: "",
			lintCmd: "",
			testCmd: "",
			escalationLocked: false,
			updatedAt: "2026-12-16T12:00:00Z",
		},
		rounds: [],
	};
	const snapshot2: HarnessReviewSnapshot = {
		state: {
			...snapshot1.state,
			sessionId: "sess-2",
			activeRunId: "",
			activeStage: "IDLE",
			reviewStatus: "QA_PASS",
		},
		rounds: [],
	};
	const fetchMock = vi.fn().mockResolvedValue(
		new Response(JSON.stringify({ reviews: [snapshot1, snapshot2] }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		}),
	);
	vi.stubGlobal("fetch", fetchMock);
	vi.stubGlobal("EventSource", EventSourceStub);

	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);

	const { result } = renderHook(() => useHarnessReviews(["sess-1", "sess-2", "sess-3"]), { wrapper });

	await waitFor(() => expect(result.current.size).toBe(2));
	expect(result.current.get("sess-1")?.state.reviewStatus).toBe("QA_REVIEW");
	expect(result.current.get("sess-2")?.state.reviewStatus).toBe("QA_PASS");
	expect(fetchMock).toHaveBeenCalledTimes(1);
	expect(fetchMock.mock.calls[0]?.[0]).toBe("http://127.0.0.1:3148/api/v1/harness/reviews");
});

describe("Project Harness Commands API and hooks", () => {
	it("fetches and updates project harness commands via GET/PUT /api/v1/projects/{id}/harness-commands", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url === "http://127.0.0.1:3148/api/v1/projects/proj%2F1/harness-commands" && method === "GET") {
				return new Response(
					JSON.stringify({ lintCmd: "npm run lint", testCmd: "npm test" }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url === "http://127.0.0.1:3148/api/v1/projects/proj%2F1/harness-commands" && method === "PUT") {
				const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				expect(Object.keys(parsed).sort()).toEqual(["lintCmd", "realAppTestCmd", "testCmd"]);
				return new Response(JSON.stringify(parsed), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const fetched = await fetchProjectHarnessCommands("proj/1");
		expect(fetched).toEqual({
			lintCmd: "npm run lint",
			testCmd: "npm test",
			realAppTestCmd: "",
		});

		const updated = await updateProjectHarnessCommands("proj/1", {
			lintCmd: "go vet ./...",
			testCmd: "go test ./...",
			realAppTestCmd: "node tests/e2e.mjs",
		});
		expect(updated).toEqual({
			lintCmd: "go vet ./...",
			testCmd: "go test ./...",
			realAppTestCmd: "node tests/e2e.mjs",
		});
	});

	it("useProjectHarnessCommands and useUpdateProjectHarnessCommands load and persist commands", async () => {
		let state = {
			lintCmd: "npm run lint",
			testCmd: "npm test",
			realAppTestCmd: "",
		};
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url === "http://127.0.0.1:3148/api/v1/projects/proj-9/harness-commands" && method === "GET") {
				return new Response(JSON.stringify(state), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url === "http://127.0.0.1:3148/api/v1/projects/proj-9/harness-commands" && method === "PUT") {
				const parsed = JSON.parse(String(init?.body ?? "{}")) as {
					lintCmd: string;
					testCmd: string;
					realAppTestCmd?: string;
				};
				// Verify strict DTO fields only (no stray projectId key).
				expect(parsed).not.toHaveProperty("projectId");
				state = {
					lintCmd: parsed.lintCmd,
					testCmd: parsed.testCmd,
					realAppTestCmd: parsed.realAppTestCmd ?? "",
				};
				return new Response(JSON.stringify(state), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const client = new QueryClient({
			defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
		});
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);

		const { result } = renderHook(
			() => ({
				query: useProjectHarnessCommands("proj-9"),
				mutation: useUpdateProjectHarnessCommands("proj-9"),
			}),
			{ wrapper },
		);

		await waitFor(() => expect(result.current.query.data).toEqual(state));

		await result.current.mutation.mutateAsync({
			lintCmd: "npm run typecheck",
			testCmd: "npm test",
			realAppTestCmd: "node tests/real.mjs",
		});

		await waitFor(() =>
			expect(result.current.query.data).toEqual({
				lintCmd: "npm run typecheck",
				testCmd: "npm test",
				realAppTestCmd: "node tests/real.mjs",
			}),
		);
	});
});
