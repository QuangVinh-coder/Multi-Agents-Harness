import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applyHarnessGrantToSession,
	buildHarnessEvidenceRawUrl,
	computeDagWaitingBySession,
	effectiveReviewStage,
	fetchHarnessEvidenceArtifacts,
	fetchHarnessExperienceMemories,
	fetchHarnessQualityContracts,
	fetchHarnessStudioDagSnapshot,
	fetchProjectHarnessCommands,
	formatHarnessReviewBlocker,
	HARNESS_CONTRACTS_QUERY_ROOT,
	HARNESS_DAG_QUERY_ROOT,
	HARNESS_EVIDENCE_QUERY_ROOT,
	HARNESS_LEASES_QUERY_ROOT,
	HARNESS_MEMORIES_QUERY_ROOT,
	HARNESS_ROLE_CONFIGS_QUERY_KEY,
	HARNESS_STUDIO_GUILDS_QUERY_ROOT,
	HARNESS_STUDIO_POLICY_QUERY_ROOT,
	isHarnessReviewLoopActive,
	PROJECT_HARNESS_COMMANDS_QUERY_ROOT,
	runHarnessStudioDag,
	summarizeDagDependencyQueue,
	summarizeHardwareMutexLeases,
	summarizeStudioDagPhases,
	updateProjectHarnessCommands,
	useHarnessEventsSubscription,
	useHarnessReviews,
	useProjectHarnessCommands,
	useUpdateProjectHarnessCommands,
	type HarnessDagNode,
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
	["CTO", "CTO_RUNNING", "CTO_RUNNING"],
	["IDLE", "QA_PASS", "QA_PASS"],
])("maps the persisted %s stage to the same column as the review read", (activeStage, reviewStatus, expected) => {
	expect(effectiveReviewStage({ activeStage, reviewStatus })).toBe(expected);
	expect(effectiveReviewStage({ activeStage: expected, reviewStatus })).toBe(expected);
});

it("M-04: normalizes raw CTO stage to CTO_RUNNING and treats it as active loop", () => {
	expect(effectiveReviewStage({ activeStage: "CTO", reviewStatus: "" })).toBe("CTO_RUNNING");
	expect(
		isHarnessReviewLoopActive({
			sessionId: "sess-1",
			activeRunId: "",
			activePid: 0,
			activeStage: "CTO",
			reviewStatus: "",
			lintAttempts: 0,
			qaFailCount: 2,
			currentRevision: "rev-1",
			lastLintDigest: "",
			lintCmd: "",
			testCmd: "",
			escalationLocked: false,
			updatedAt: "2026-12-21T12:00:00Z",
		}),
	).toBe(true);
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

	it("preserves read-only pack shell from GET/PUT /harness-commands without sending shell in PUT body", async () => {
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const method = (init?.method ?? "GET").toUpperCase();
			if (method === "PUT") {
				const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				expect(parsed).not.toHaveProperty("shell");
				return new Response(JSON.stringify({ ...parsed, shell: "powershell" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(
				JSON.stringify({ shell: "powershell", lintCmd: "Write-Output ok", testCmd: "", realAppTestCmd: "" }),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);
		const fetched = await fetchProjectHarnessCommands("proj-shell");
		expect(fetched.shell).toBe("powershell");
		const updated = await updateProjectHarnessCommands("proj-shell", { lintCmd: "Write-Output ok", testCmd: "" });
		expect(updated.shell).toBe("powershell");
	});
});

describe("Studio DAG, Contracts, Evidence, Leases, Experience, and 5 Studio SSE events", () => {
	it("invalidates React Query caches live for all 5 new Studio SSE event types", () => {
		vi.useFakeTimers();
		vi.stubGlobal("EventSource", EventSourceStub);
		const client = new QueryClient();
		const invalidateSpy = vi.spyOn(client, "invalidateQueries");
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		const subscription = renderHook(() => useHarnessEventsSubscription(), { wrapper });
		const source = EventSourceStub.instances[0]!;

		const cases = [
			{ type: "harness_dag_updated", root: HARNESS_DAG_QUERY_ROOT },
			{ type: "harness_contract_updated", root: HARNESS_CONTRACTS_QUERY_ROOT },
			{ type: "harness_evidence_updated", root: HARNESS_EVIDENCE_QUERY_ROOT },
			{ type: "harness_lease_updated", root: HARNESS_LEASES_QUERY_ROOT },
			{ type: "harness_memory_updated", root: HARNESS_MEMORIES_QUERY_ROOT },
		] as const;

		for (const item of cases) {
			invalidateSpy.mockClear();
			source.dispatchEvent(
				new MessageEvent(item.type, {
					data: JSON.stringify({ type: item.type, projectId: "proj-1", sessionId: "sess-1" }),
				}),
			);
			vi.advanceTimersByTime(200);
			expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: item.root });
		}

		subscription.unmount();
	});

	it("queries session-scoped contract and evidence routes first, queries project experience, and posts Run Studio DAG", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url === "http://127.0.0.1:3148/api/v1/sessions/sess-7/harness-contract" && method === "GET") {
				return new Response(
					JSON.stringify({
						projectId: "proj-1",
						contract: {
							id: "qc-1",
							projectId: "proj-1",
							normalizedBrief: "Lock 3D pipeline contract",
							architectProvider: "claude-code",
							architectModel: "claude-opus-4-7",
							acceptanceCriteria: [
								{
									id: "AC-1",
									title: "6-view render matches silhouette",
									guildId: "guild.3d_techart",
									mandatory: true,
									antiMockRule: "Must render real Blender 5.2 FBX",
									requiredEvidenceKind: "contact_sheet_6view",
								},
							],
						},
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url === "http://127.0.0.1:3148/api/v1/sessions/sess-7/harness-evidence" && method === "GET") {
				return new Response(
					JSON.stringify({
						projectId: "proj-1",
						sessionId: "sess-7",
						artifacts: [
							{
								id: "ev-1",
								projectId: "proj-1",
								sessionId: "sess-7",
								runId: "run-1",
								acId: "AC-1",
								guildId: "guild.3d_techart",
								kind: "contact_sheet_6view",
								filePath: "artifacts/hero_6view.png",
								sha256: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
								metrics: { fps: 60, vramMb: 2048 },
								verifiedRevision: "rev-1",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (
				url === "http://127.0.0.1:3148/api/v1/projects/proj-1/harness-experience?guildId=guild.3d_techart" &&
				method === "GET"
			) {
				return new Response(
					JSON.stringify({
						projectId: "proj-1",
						guildId: "guild.3d_techart",
						memories: [
							{
								id: "mem-1",
								projectId: "proj-1",
								guildId: "guild.3d_techart",
								defectFingerprint: "inverted-normals",
								severity: "MAJOR",
								symptom: "Inverted normals on armor mesh",
								rootCause: "Negative scale unapplied before FBX export",
								guardrailRule: "Always run Ctrl+A Apply Scale & Recalculate Outside",
								hitCount: 4,
								status: "PROMOTED",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (
				url === "http://127.0.0.1:3148/api/v1/projects/proj-1/harness-dag/batch-overnight/run" &&
				method === "POST"
			) {
				return new Response(
					JSON.stringify({
						batchId: "batch-overnight",
						projectId: "proj-1",
						status: "COMPLETED_WITH_QUARANTINE",
						currentPhase: 6,
						doneNodes: 5,
						quarantinedNodes: 1,
						blockedNodes: 0,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const contracts = await fetchHarnessQualityContracts({ projectId: "proj-1", sessionId: "sess-7" });
		expect(contracts).toHaveLength(1);
		expect(contracts[0]?.id).toBe("qc-1");
		expect(contracts[0]?.acceptanceCriteria[0]?.guildId).toBe("guild.3d_techart");

		const evidence = await fetchHarnessEvidenceArtifacts({ projectId: "proj-1", sessionId: "sess-7" });
		expect(evidence).toHaveLength(1);
		expect(evidence[0]?.kind).toBe("contact_sheet_6view");

		const memories = await fetchHarnessExperienceMemories({
			projectId: "proj-1",
			guildId: "guild.3d_techart",
		});
		expect(memories).toHaveLength(1);
		expect(memories[0]?.status).toBe("PROMOTED");

		const runState = await runHarnessStudioDag("proj-1", "batch-overnight", {
			quarantineOnStuck: true,
		});
		expect(runState).toMatchObject({
			batchId: "batch-overnight",
			projectId: "proj-1",
			status: "COMPLETED_WITH_QUARANTINE",
			quarantinedNodes: 1,
		});
	});

	it("projects QUARANTINED DAG nodes onto phases, dependency queue, and Board cards", () => {
		const nodes: HarnessDagNode[] = [
			{
				id: "n-1",
				batchId: "b-1",
				projectId: "proj-1",
				sessionId: "sess-a",
				phaseNo: 3,
				phaseKind: "SPECIALIST_EXEC",
				guildId: "guild.3d_techart",
				title: "Hero Mesh",
				dependsOnNodeIds: [],
				allowedFilesScope: "Assets/Models/**",
				requiredMutexKeys: ["blender:5.2"],
				status: "QUARANTINED",
				blockReason: "CTO fallback exhausted: non-manifold UV island",
				seqOrder: 1,
			},
			{
				id: "n-2",
				batchId: "b-1",
				projectId: "proj-1",
				sessionId: "sess-b",
				phaseNo: 3,
				phaseKind: "SPECIALIST_EXEC",
				guildId: "guild.rig_anim",
				title: "Hero Rig",
				dependsOnNodeIds: ["n-1"],
				allowedFilesScope: "Assets/Rigs/**",
				requiredMutexKeys: [],
				status: "PENDING",
				seqOrder: 2,
			},
			{
				id: "n-3",
				batchId: "b-1",
				projectId: "proj-1",
				sessionId: "sess-c",
				phaseNo: 3,
				phaseKind: "SPECIALIST_EXEC",
				guildId: "guild.audio",
				title: "Combat SFX",
				dependsOnNodeIds: [],
				allowedFilesScope: "Assets/Audio/**",
				requiredMutexKeys: ["gpu:0"],
				status: "DONE",
				seqOrder: 3,
			},
		];
		const leases = [
			{
				resourceKey: "gpu:0",
				projectId: "proj-1",
				holderSessionId: "sess-gpu",
				holderRunId: "run-1",
				acquiredAt: "2026-12-20T00:00:00Z",
				expiresAt: "2099-01-01T00:00:00Z",
			},
		];

		const phases = summarizeStudioDagPhases(nodes);
		const phase3 = phases.find((p) => p.phaseNo === 3)!;
		expect(phase3.state).toBe("QUARANTINED");
		expect(phase3.quarantinedCount).toBe(1);
		expect(phase3.doneCount).toBe(1);
		expect(phase3.totalCount).toBe(3);

		const mutexPills = summarizeHardwareMutexLeases(leases, Date.parse("2026-12-20T01:00:00Z"));
		expect(mutexPills.find((p) => p.slotId === "gpu")?.held).toBe(true);
		expect(mutexPills.find((p) => p.slotId === "blender")?.held).toBe(false);

		const waiting = computeDagWaitingBySession(nodes, leases, []);
		expect(waiting.has("sess-a")).toBe(false);
		expect(waiting.get("sess-b")).toBe("Quarantined · Hero Mesh");

		const queue = summarizeDagDependencyQueue(nodes, leases, []);
		expect(queue).toHaveLength(2);
		expect(queue[0]).toMatchObject({
			nodeId: "n-1",
			status: "QUARANTINED",
			blockReason: "CTO fallback exhausted: non-manifold UV island",
		});

		const baseSession = {
			id: "sess-a",
			projectId: "proj-1",
			workspaceId: "proj-1",
			kind: "worker",
			provider: "codex",
			status: "idle",
			kanbanColumn: "building",
			displayStatus: "Idle",
			title: "Hero Mesh",
			updatedAt: "2026-12-20T00:00:00Z",
			isTerminated: false,
		} as unknown as WorkspaceSession;

		const projected = applyHarnessGrantToSession(
			baseSession,
			undefined,
			undefined,
			undefined,
			undefined,
			nodes[0],
		);
		expect(projected.kanbanColumn).toBe("needs_review");
		expect(projected.displayStatus).toBe(
			"QUARANTINED · CTO fallback exhausted: non-manifold UV island",
		);

		const quarantinedBatchItem: HarnessFullAutoItem = {
			batchId: "b-1",
			sessionId: "sess-a",
			worktreePath: "/tmp/wt",
			seqOrder: 1,
			isIntegration: false,
			status: "BLOCKED",
			blockReason: "[QUARANTINED] Rolled back after CTO escalation",
			updatedAt: "2026-12-20T00:00:00Z",
		};
		const projectedFromItem = applyHarnessGrantToSession(
			baseSession,
			undefined,
			undefined,
			undefined,
			quarantinedBatchItem,
		);
		expect(projectedFromItem.kanbanColumn).toBe("needs_review");
		expect(projectedFromItem.displayStatus).toBe("QUARANTINED · Rolled back after CTO escalation");
	});

	it("H9: builds raw evidence URLs via project/session raw routes with workspace blob fallback", () => {
		expect(
			buildHarnessEvidenceRawUrl({
				id: "ev-1",
				projectId: "proj/1",
				sessionId: "sess-1",
				runId: "run-1",
				kind: "contact_sheet_6view",
				filePath: "QA_Artifacts/hero.png",
				sha256: "abc",
				metrics: {},
				verifiedRevision: "rev-1",
			}),
		).toBe("http://127.0.0.1:3148/api/v1/projects/proj%2F1/harness-evidence/ev-1/raw");

		expect(
			buildHarnessEvidenceRawUrl({
				id: "ev-2",
				projectId: "",
				sessionId: "sess-1",
				runId: "run-1",
				kind: "playmode_screenshot",
				filePath: "QA_Artifacts/play.png",
				sha256: "abc",
				metrics: {},
				verifiedRevision: "rev-1",
			}),
		).toBe("http://127.0.0.1:3148/api/v1/sessions/sess-1/harness-evidence/ev-2/raw");

		expect(
			buildHarnessEvidenceRawUrl({
				id: "QA_Artifacts/unregistered.png",
				projectId: "proj-1",
				sessionId: "sess-1",
				runId: "run-1",
				kind: "playmode_screenshot",
				filePath: "QA_Artifacts/unregistered.png",
				sha256: "abc",
				metrics: {},
				verifiedRevision: "rev-1",
			}),
		).toBe(
			"http://127.0.0.1:3148/api/v1/sessions/sess-1/workspace/file/blob?path=QA_Artifacts%2Funregistered.png",
		);
	});

	it("M4: invalidates Guilds, Policy, Project Commands, and Role Configs on CDC SSE payload kinds", () => {
		vi.useFakeTimers();
		vi.stubGlobal("EventSource", EventSourceStub);
		const client = new QueryClient();
		const invalidateSpy = vi.spyOn(client, "invalidateQueries");
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		const subscription = renderHook(() => useHarnessEventsSubscription(), { wrapper });
		const source = EventSourceStub.instances[0]!;

		// Guild update via harness_dag_updated payload.kind
		invalidateSpy.mockClear();
		source.dispatchEvent(
			new MessageEvent("harness_dag_updated", {
				data: JSON.stringify({
					type: "harness_dag_updated",
					projectId: "proj-1",
					payload: { kind: "harness_studio_guild_updated", guildId: "guild.3d_techart" },
				}),
			}),
		);
		vi.advanceTimersByTime(200);
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: HARNESS_STUDIO_GUILDS_QUERY_ROOT });

		// Policy update via harness_dag_updated payload.kind also invalidates project commands
		invalidateSpy.mockClear();
		source.dispatchEvent(
			new MessageEvent("harness_dag_updated", {
				data: JSON.stringify({
					type: "harness_dag_updated",
					projectId: "proj-1",
					payload: { kind: "harness_studio_policy_updated", verificationProfile: "unity-3d-studio" },
				}),
			}),
		);
		vi.advanceTimersByTime(200);
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: HARNESS_STUDIO_POLICY_QUERY_ROOT });
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: PROJECT_HARNESS_COMMANDS_QUERY_ROOT });

		// Role config update via harness_review_updated payload.kind
		invalidateSpy.mockClear();
		source.dispatchEvent(
			new MessageEvent("harness_review_updated", {
				data: JSON.stringify({
					type: "harness_review_updated",
					projectId: "proj-1",
					payload: { kind: "harness_role_config_updated", role: "TESTER" },
				}),
			}),
		);
		vi.advanceTimersByTime(200);
		expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: HARNESS_ROLE_CONFIGS_QUERY_KEY });

		subscription.unmount();
	});

	it("H-03: fetchHarnessStudioDagSnapshot preserves batchRunStatus, batchRun.error, quarantinedNodes, and blockedNodes", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					projectId: "proj-1",
					batchId: "batch-99",
					currentPhase: 2,
					batchRunStatus: "FAILED",
					quarantinedNodes: ["n-q1"],
					blockedNodes: ["n-b1"],
					batchRun: {
						batchId: "batch-99",
						projectId: "proj-1",
						status: "FAILED",
						currentPhase: 2,
						completedPhase: 1,
						finalRevision: "sha-abc",
						error: "SPEC_QA timed out waiting for Quality Contract",
					},
					nodes: [],
					leases: [],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		vi.stubGlobal("fetch", fetchMock);

		const snap = await fetchHarnessStudioDagSnapshot("proj-1", "batch-99");
		expect(snap.batchRunStatus).toBe("FAILED");
		expect(snap.quarantinedNodes).toEqual(["n-q1"]);
		expect(snap.blockedNodes).toEqual(["n-b1"]);
		expect(snap.batchRun).toMatchObject({
			batchId: "batch-99",
			status: "FAILED",
			completedPhase: 1,
			finalRevision: "sha-abc",
			error: "SPEC_QA timed out waiting for Quality Contract",
		});
	});
});
