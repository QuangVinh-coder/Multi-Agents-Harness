import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessGrantPanel } from "./HarnessGrantPanel";
import { HarnessStudioEvidenceSection } from "./HarnessStudioEvidenceSection";
import {
	fetchHarnessReview,
	fetchHarnessReviews,
	type HarnessBatchTrace,
	type HarnessDagNode,
	type HarnessEvidenceArtifact,
	type HarnessGrant,
	type HarnessProjectPolicy,
	type HarnessReviewSnapshot,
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

function jsonResp(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function renderPanel() {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={qc}>
			<HarnessGrantPanel sessionId="sess-v2" />
		</QueryClientProvider>,
	);
}

describe("HarnessGrantPanel V2 (Producer Badges, Escape Hatch, Protected Write Override & Trace Tab)", () => {
	const origFetch = globalThis.fetch;
	const nowIso = "2026-12-21T15:00:00Z";

	let currentGrant: HarnessGrant;
	let currentReview: HarnessReviewSnapshot | null;
	let currentPolicy: HarnessProjectPolicy;
	let currentEvidence: HarnessEvidenceArtifact[];
	let currentDagNodes: HarnessDagNode[];
	let currentTraces: HarnessBatchTrace[];
	let grantPutBodies: Record<string, unknown>[];

	beforeEach(() => {
		grantPutBodies = [];
		currentGrant = {
			sessionId: "sess-v2",
			scope: "frontend/src/**",
			role: "EXECUTOR",
			model: "gpt-5.4",
			ownerOlId: "OL-2026-12-21-V2",
			phase: "PHASE_2",
			approvalStatus: "PENDING_APPROVAL",
			decisionNote: "",
			dagNodeId: "p3-fe",
			updatedAt: nowIso,
		};
		currentReview = null;
		currentPolicy = {
			projectId: "proj-1",
			autonomyMode: "MANUAL_GRANTS",
			workspaceMode: "WORKTREE",
			protectedBranches: ["main", "master"],
			verificationProfile: "web",
			ignoreGlobs: [],
			autoPairSidecarExts: [".meta"],
			activeProcessNames: [],
			maxRedteamRounds: 2,
			maxRepairIterations: 3,
		};
		currentEvidence = [];
		currentDagNodes = [
			{
				id: "p3-fe",
				batchId: "batch-v2-1",
				projectId: "proj-1",
				sessionId: "sess-v2",
				phaseNo: 3,
				phaseKind: "SPECIALIST_EXEC",
				guildId: "guild.gameplay_ui",
				title: "UI Feature",
				dependsOnNodeIds: [],
				allowedFilesScope: "frontend/src/**",
				requiredMutexKeys: [],
				status: "RUNNING",
				seqOrder: 1,
			},
		];
		currentTraces = [
			{
				seq: 1,
				id: "tr-eh-1",
				projectId: "proj-1",
				batchId: "batch-v2-1",
				nodeId: "p3-fe",
				phaseNo: 3,
				stepKind: "ESCAPE_HATCH",
				status: "BLOCKED",
				actorRole: "EXECUTOR",
				durationMs: 50,
				payload: {
					code: "SPEC_AMBIGUOUS",
					summary: "Unclear whether empty state shows CTA or redirect",
					attemptedSteps: ["Read DESIGN.md", "Checked existing routes"],
					missingPrerequisite: "Owner decision on empty-state UX",
					evidencePaths: ["docs/ux-question.md"],
				},
				createdAt: nowIso,
			},
		];

		globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (url.endsWith("/api/v1/sessions/sess-v2/harness-grant") && method === "GET") {
				return jsonResp(currentGrant);
			}
			if (url.endsWith("/api/v1/sessions/sess-v2/harness-grant") && method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				grantPutBodies.push(body);
				currentGrant = { ...currentGrant, ...(body as Partial<HarnessGrant>) };
				return jsonResp(currentGrant);
			}
			if (url.endsWith("/api/v1/sessions/sess-v2/harness-grant/approve") && method === "POST") {
				currentGrant = { ...currentGrant, approvalStatus: "APPROVED_WAITING_RUN" };
				return jsonResp(currentGrant);
			}
			if (url.endsWith("/api/v1/sessions/sess-v2/harness-review") && method === "GET") {
				return currentReview ? jsonResp(currentReview) : jsonResp({ error: "not found" }, 404);
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-policy") && method === "GET") {
				return jsonResp(currentPolicy);
			}
			if (url.includes("/api/v1/projects/proj-1/harness-dag") && method === "GET") {
				return jsonResp({ projectId: "proj-1", batchId: "batch-v2-1", nodes: currentDagNodes, leases: [] });
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-runs") && method === "GET") {
				return jsonResp({ projectId: "proj-1", runs: [] });
			}
			if (url.includes("/api/v1/projects/proj-1/harness-runs/batch-v2-1/trace") && method === "GET") {
				return jsonResp({ projectId: "proj-1", batchId: "batch-v2-1", traces: currentTraces });
			}
			if (url.endsWith("/api/v1/sessions/sess-v2/harness-evidence") && method === "GET") {
				return jsonResp({ projectId: "proj-1", sessionId: "sess-v2", artifacts: currentEvidence });
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-evidence") && method === "GET") {
				return jsonResp({ projectId: "proj-1", artifacts: currentEvidence });
			}
			if (url.endsWith("/api/v1/projects") && method === "GET") {
				return jsonResp({ projects: [{ id: "proj-1", name: "Proj 1", kind: "single_repo", path: "/tmp/p1" }] });
			}
			if (url.endsWith("/api/v1/sessions") && method === "GET") {
				return jsonResp({
					sessions: [{ id: "sess-v2", projectId: "proj-1", kind: "worker", harness: "codex", displayName: "V2 Task", status: "idle", activity: { state: "idle", lastActivityAt: nowIso }, prs: [], updatedAt: nowIso }],
				});
			}
			if (url.endsWith("/api/v1/settings") && method === "GET") {
				return jsonResp({ localEnabled: true, client: "", defaultSessionMode: "chat", chatHarnesses: [], trackerIntakeEnabled: false });
			}
			if (url.endsWith("/api/v1/harness/role-configs") && method === "GET") {
				return jsonResp({ roleConfigs: [] });
			}
			if (url.includes("/harness-contract")) return jsonResp({ error: "not found" }, 404);
			if (url.includes("/harness-experience")) return jsonResp({ projectId: "proj-1", memories: [] });
			return jsonResp({ error: "unexpected" }, 404);
		}) as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.fetch = origFetch;
	});

	it("renders distinct EvidenceProducerBadge for harness_runner, independent_qa, and executor with Layer 2 trust hint", async () => {
		currentGrant.approvalStatus = "RUNNING";
		currentEvidence = [
			{
				id: "ev-runner",
				projectId: "proj-1",
				sessionId: "sess-v2",
				runId: "r1",
				kind: "test_report",
				producer: "harness_runner",
				filePath: "runner-evidence/report.json",
				sha256: "1111111111111111",
				metrics: {},
				verifiedRevision: "rev-1",
			},
			{
				id: "ev-qa",
				projectId: "proj-1",
				sessionId: "sess-v2",
				runId: "r1",
				kind: "browser_screenshot",
				producer: "independent_qa",
				filePath: "qa-evidence/home.png",
				sha256: "2222222222222222",
				metrics: {},
				verifiedRevision: "rev-1",
			},
			{
				id: "ev-exec",
				projectId: "proj-1",
				sessionId: "sess-v2",
				runId: "r1",
				kind: "http_transcript",
				producer: "executor",
				filePath: "tmp/self-report.json",
				sha256: "3333333333333333",
				metrics: {},
				verifiedRevision: "rev-1",
			},
		];

		renderPanel();

		expect(await screen.findByTestId("evidence-producer-ev-runner")).toHaveTextContent("Runner Verified");
		expect(screen.getByTestId("evidence-producer-ev-qa")).toHaveTextContent("Independent QA");
		expect(screen.getByTestId("evidence-producer-ev-exec")).toHaveTextContent("Self-reported (Executor)");
		expect(screen.getByTestId("evidence-trust-hint-ev-exec")).toHaveTextContent("Lớp 2");
		expect(screen.queryByTestId("evidence-trust-hint-ev-runner")).not.toBeInTheDocument();
		expect(screen.queryByTestId("evidence-trust-hint-ev-qa")).not.toBeInTheDocument();
	});

	it("renders non-punitive BLOCKED_WITH_EVIDENCE decision card with 0 penalty and opens Trace tab", async () => {
		currentGrant.approvalStatus = "RUNNING";
		currentReview = {
			state: {
				sessionId: "sess-v2",
				activeRunId: "",
				activePid: 0,
				activeStage: "BLOCKED_WITH_EVIDENCE",
				reviewStatus: "BLOCKED_WITH_EVIDENCE",
				lintAttempts: 0,
				qaFailCount: 0,
				currentRevision: "rev-1",
				lastLintDigest: "",
				lintCmd: "npm run lint",
				testCmd: "npm test",
				escalationLocked: false,
				needsYouReason: "[SPEC_AMBIGUOUS] Unclear whether empty state shows CTA or redirect · Xử lý: Owner",
				updatedAt: nowIso,
			},
			rounds: [],
		};

		renderPanel();

		const card = await screen.findByTestId("harness-blocked-with-evidence-card");
		expect(card).toBeInTheDocument();
		expect(screen.queryByTestId("harness-needs-you-alert")).not.toBeInTheDocument();
		expect(screen.getByTestId("harness-escape-hatch-badge")).toHaveTextContent("SPEC_AMBIGUOUS");
		expect(screen.getByTestId("harness-escape-zero-penalty")).toHaveTextContent("0 phạt bộ đếm lỗi");
		expect(screen.getByTestId("harness-escape-summary")).toHaveTextContent("Unclear whether empty state shows CTA or redirect");
		await waitFor(() => {
			expect(screen.getByTestId("harness-escape-missing")).toHaveTextContent("Owner decision on empty-state UX");
			expect(screen.getByTestId("harness-escape-steps")).toHaveTextContent("Read DESIGN.md");
			expect(screen.getByTestId("harness-escape-evidence-paths")).toHaveTextContent("docs/ux-question.md");
		});

		fireEvent.click(screen.getByTestId("harness-escape-open-trace-btn"));
		expect(await screen.findByTestId("harness-batch-trace-panel")).toBeInTheDocument();
		expect(await screen.findByTestId("trace-row-1")).toHaveTextContent("ESCAPE_HATCH");
	});

	it("enforces per-grant allowProtectedVerificationWrite default false, sends true when checked by Owner, and locks disabled under Zero-Touch", async () => {
		const first = renderPanel();

		const cb = await screen.findByTestId("harness-grant-protected-write-checkbox");
		expect(cb).toHaveAttribute("aria-checked", "false");
		expect(cb).not.toBeDisabled();
		expect(screen.getByTestId("harness-grant-protected-write-box")).toHaveTextContent(".agents/packs/**");
		expect(screen.getByTestId("harness-grant-protected-write-box")).toHaveTextContent(".harness/policy/**");

		fireEvent.click(cb);
		expect(cb).toHaveAttribute("aria-checked", "true");

		fireEvent.click(screen.getByTestId("harness-grant-approve-btn"));
		await waitFor(() => {
			expect(grantPutBodies).toContainEqual(
				expect.objectContaining({ allowProtectedVerificationWrite: true }),
			);
		});
		first.unmount();

		// Under Zero-Touch (Auto-Approve), checkbox MUST be forced unchecked & disabled!
		currentGrant = { ...currentGrant, approvalStatus: "PENDING_APPROVAL", allowProtectedVerificationWrite: true };
		currentPolicy = { ...currentPolicy, autonomyMode: "ZERO_TOUCH_DEV_LEASE" };
		renderPanel();

		const lockedCb = await screen.findByTestId("harness-grant-protected-write-checkbox");
		await waitFor(() => {
			expect(lockedCb).toBeDisabled();
			expect(lockedCb).toHaveAttribute("aria-checked", "false");
		});
		expect(screen.getByTestId("harness-grant-protected-write-auto-disabled")).toBeInTheDocument();
	});

	it("renders HarnessStudioEvidenceSection cleanly when review evidence artifacts omit or null metrics", async () => {
		const omittedMetricsArtifact = {
			id: "ev-omitted-metrics",
			projectId: "proj-1",
			sessionId: "sess-v2",
			runId: "pre-review-sess-v2",
			kind: "test_report",
			producer: "executor",
			filePath: "QA_Artifacts/test_report.json",
			sha256: "37bf277c994d16a1deadbeef",
			metrics: undefined as unknown as Record<string, unknown>,
			verifiedRevision: "snap:877c91a4995bd664",
		} satisfies HarnessEvidenceArtifact;
		const nullMetricsArtifact = {
			id: "ev-null-metrics",
			projectId: "proj-1",
			sessionId: "sess-v2",
			runId: "run-runner-1",
			kind: "http_transcript",
			producer: "harness_runner",
			filePath: "QA_Artifacts/http_transcript.txt",
			sha256: "474f72ec8629957ddeadbeef",
			metrics: null as unknown as Record<string, unknown>,
			verifiedRevision: "snap:877c91a4995bd664",
		} satisfies HarnessEvidenceArtifact;

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
		});
		render(
			<QueryClientProvider client={queryClient}>
				<HarnessStudioEvidenceSection
					projectId="proj-1"
					sessionId="sess-v2"
					currentRevision="snap:877c91a4995bd664"
					reviewEvidenceArtifacts={[omittedMetricsArtifact, nullMetricsArtifact]}
					sortedRounds={[]}
				/>
			</QueryClientProvider>,
		);

		expect(await screen.findByTestId("evidence-artifact-card-ev-omitted-metrics")).toBeInTheDocument();
		expect(screen.getByTestId("evidence-producer-ev-omitted-metrics")).toHaveTextContent(
			"Self-reported (Executor)",
		);
		expect(screen.getByTestId("evidence-sha256-ev-omitted-metrics")).toHaveTextContent(
			"sha256:37bf277c994d…",
		);
		expect(screen.getByTestId("evidence-revision-ev-omitted-metrics")).toHaveTextContent(
			"rev:snap:877c91a4995bd664",
		);
		expect(screen.queryByTestId("evidence-metrics-ev-omitted-metrics")).not.toBeInTheDocument();

		expect(screen.getByTestId("evidence-artifact-card-ev-null-metrics")).toBeInTheDocument();
		expect(screen.getByTestId("evidence-producer-ev-null-metrics")).toHaveTextContent(
			"Runner Verified",
		);
		expect(screen.getByTestId("evidence-sha256-ev-null-metrics")).toHaveTextContent(
			"sha256:474f72ec8629…",
		);
		expect(screen.getByTestId("evidence-revision-ev-null-metrics")).toHaveTextContent(
			"rev:snap:877c91a4995bd664",
		);
		expect(screen.queryByTestId("evidence-metrics-ev-null-metrics")).not.toBeInTheDocument();
	});

	it("normalizes omitted metrics on review state and round evidenceArtifacts in fetchHarnessReview and fetchHarnessReviews", async () => {
		const rawReviewPayload = {
			state: {
				sessionId: "sess-v2",
				activeRunId: "",
				activePid: 0,
				activeStage: "IDLE",
				reviewStatus: "NEEDS_YOU",
				lintAttempts: 0,
				qaFailCount: 0,
				currentRevision: "snap:877c91a4995bd664",
				lastLintDigest: "",
				lintCmd: "node --version",
				testCmd: "node --version",
				escalationLocked: false,
				needsYouReason: "[QA] QA_EVIDENCE_MISSING",
				evidenceArtifacts: [
					{
						id: "ev-state-omitted",
						projectId: "proj-1",
						sessionId: "sess-v2",
						runId: "pre-review-sess-v2",
						kind: "test_report",
						producer: "executor",
						filePath: "QA_Artifacts/test_report.json",
						sha256: "37bf277c994d16a1",
						verifiedRevision: "snap:877c91a4995bd664",
					},
				],
				updatedAt: nowIso,
			},
			rounds: [
				{
					id: "round-1",
					sessionId: "sess-v2",
					runId: "run-1",
					stage: "QA",
					roundNo: 1,
					revision: "snap:877c91a4995bd664",
					status: "QA_EVIDENCE_MISSING",
					executorProvider: "codex",
					executorModel: "gpt-5.6-luna",
					reviewerProvider: "agy",
					reviewerModel: "gemini-helium-medium",
					summary: "Evidence missing",
					findings: [],
					evidenceArtifacts: [
						{
							id: "ev-round-omitted",
							projectId: "proj-1",
							sessionId: "sess-v2",
							runId: "run-1",
							kind: "http_transcript",
							producer: "harness_runner",
							filePath: "QA_Artifacts/http_transcript.txt",
							sha256: "474f72ec8629957d",
							metrics: null,
							verifiedRevision: "snap:877c91a4995bd664",
						},
					],
					startedAt: nowIso,
				},
			],
		};

		globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
			const requestUrl = String(input);
			if (requestUrl.endsWith("/api/v1/sessions/sess-v2/harness-review")) {
				return jsonResp(rawReviewPayload);
			}
			if (requestUrl.endsWith("/api/v1/harness/reviews")) {
				return jsonResp({ reviews: [rawReviewPayload] });
			}
			return jsonResp({ error: "unexpected" }, 404);
		}) as unknown as typeof fetch;

		const singleSnapshot = await fetchHarnessReview("sess-v2");
		expect(singleSnapshot).not.toBeNull();
		expect(singleSnapshot?.state.evidenceArtifacts?.[0]?.metrics).toEqual({});
		expect(singleSnapshot?.rounds[0]?.evidenceArtifacts?.[0]?.metrics).toEqual({});

		const reviewMap = await fetchHarnessReviews();
		const listedSnapshot = reviewMap.get("sess-v2");
		expect(listedSnapshot).toBeDefined();
		expect(listedSnapshot?.state.evidenceArtifacts?.[0]?.metrics).toEqual({});
		expect(listedSnapshot?.rounds[0]?.evidenceArtifacts?.[0]?.metrics).toEqual({});
	});
});
