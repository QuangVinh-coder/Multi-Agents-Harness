import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessGrantPanel } from "./HarnessGrantPanel";
import type {
	HarnessEvidenceArtifact,
	HarnessExperienceMemory,
	HarnessGrant,
	HarnessQualityContract,
	HarnessReviewSnapshot,
	HarnessRoleConfig,
	HarnessStudioGuild,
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
	let currentContract: HarnessQualityContract | null;
	let currentEvidence: HarnessEvidenceArtifact[];
	let projectEvidence: HarnessEvidenceArtifact[];
	let currentMemories: HarnessExperienceMemory[];
	let roleConfigs: HarnessRoleConfig[];
	let studioGuilds: HarnessStudioGuild[];
	let fetchSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		MockEventSource.instances = [];
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		const nowIso = "2026-12-16T12:00:00Z";
		currentReview = null;
		currentContract = null;
		currentEvidence = [];
		projectEvidence = [];
		currentMemories = [];
		studioGuilds = [];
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
					client: "",
					defaultSessionMode: "chat",
					chatHarnesses: [],
					trackerIntakeEnabled: false,
				});
			}
			if (url.endsWith("/api/v1/harness/role-configs") && method === "GET") {
				return createJsonResponse({ roleConfigs });
			}
			if (
				(url.endsWith("/api/v1/projects/proj-1/harness-guilds") ||
					url.includes("/api/v1/harness/guilds")) &&
				method === "GET"
			) {
				return createJsonResponse({ projectId: "proj-1", guilds: studioGuilds });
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
				const body = JSON.parse(String(init?.body ?? "{}")) as { note?: string };
				currentGrant = {
					...currentGrant,
					approvalStatus: "APPROVED_WAITING_RUN",
					decisionNote: body.note ?? "",
					updatedAt: new Date().toISOString(),
				};
				return createJsonResponse(currentGrant);
			}
			if (url.endsWith("/api/v1/sessions/sess-1/harness-grant/reject") && method === "POST") {
				const body = JSON.parse(String(init?.body ?? "{}")) as { note?: string };
				currentGrant = {
					...currentGrant,
					approvalStatus: "REJECTED",
					decisionNote: body.note ?? "",
					updatedAt: new Date().toISOString(),
				};
				return createJsonResponse(currentGrant);
			}
			if (url.endsWith("/api/v1/sessions/sess-1/harness-contract") && method === "GET") {
				return currentContract
					? createJsonResponse({ projectId: "proj-1", contract: currentContract })
					: createJsonResponse({ error: "not found" }, 404);
			}
			if (url.includes("/api/v1/projects/proj-1/harness-contracts") && method === "GET") {
				return createJsonResponse({
					projectId: "proj-1",
					contract: currentContract,
					contracts: currentContract ? [currentContract] : [],
				});
			}
			if (url.endsWith("/api/v1/sessions/sess-1/harness-evidence") && method === "GET") {
				return createJsonResponse({
					projectId: "proj-1",
					sessionId: "sess-1",
					artifacts: currentEvidence,
				});
			}
			if (url.endsWith("/api/v1/projects/proj-1/harness-evidence") && method === "GET") {
				return createJsonResponse({
					projectId: "proj-1",
					artifacts: [...currentEvidence, ...projectEvidence],
				});
			}
			if (url.includes("/api/v1/projects/proj-1/harness-experience") && method === "GET") {
				return createJsonResponse({
					projectId: "proj-1",
					guildId: "all",
					memories: currentMemories,
				});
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

	it("renders Quality Contract checklist, Multimodal Evidence Gallery, distinct Black-Box Hacker PoC cards, and Learned Experience Memory badges with live SSE updates", async () => {
		currentGrant = {
			...currentGrant,
			approvalStatus: "RUNNING",
			guildId: "guild.3d_techart",
			qualityContractId: "qc-studio-1",
		};
		currentContract = {
			id: "qc-studio-1",
			projectId: "proj-1",
			normalizedBrief: "Deliver hero katana 3D mesh, URP shader, and hit SFX",
			architectProvider: "claude-code",
			architectModel: "claude-opus-4-7",
			acceptanceCriteria: [
				{
					id: "AC-1",
					title: "6-view silhouette & manifold topology",
					guildId: "guild.3d_techart",
					mandatory: true,
					antiMockRule: "No placeholder cube; real Blender 5.2 export required",
					requiredEvidenceKind: "contact_sheet_6view",
					status: "PASS",
				},
				{
					id: "AC-2",
					title: "Inventory equip packet validation",
					guildId: "guild.netcode_backend",
					mandatory: true,
					antiMockRule: "Server authoritative signature check",
				},
			],
		};
		currentReview = {
			state: {
				sessionId: "sess-1",
				activeRunId: "",
				activePid: 0,
				activeStage: "REDTEAM_FAIL",
				reviewStatus: "REDTEAM_FAIL",
				lintAttempts: 1,
				qaFailCount: 0,
				redteamFailCount: 1,
				currentPhase: 5,
				qualityContractId: "qc-studio-1",
				currentRevision: "abcdef1234567890",
				realAppVerifiedRevision: "abcdef1234567890",
				lastLintDigest: "",
				lintCmd: "npm run lint",
				testCmd: "npm test",
				escalationLocked: false,
				updatedAt: "2026-12-20T12:00:00Z",
			},
			rounds: [
				{
					id: "round-rt-1",
					sessionId: "sess-1",
					runId: "run-1",
					stage: "BLACKBOX_REDTEAM",
					roundNo: 2,
					revision: "abcdef1234567890",
					status: "REDTEAM_FAIL",
					reviewerRole: " QA_MIXED ",
					executorProvider: "codex",
					executorModel: "gpt-5.4",
					reviewerProvider: "claude-code",
					reviewerModel: "claude-opus-4-7",
					summary: "1 QA defect and 1 reproducible Black-Box PoC",
					findings: [
						{
							acId: "AC-2",
							scope: "Assets/Scripts/EquipService.cs",
							line: 48,
							evidence: "Missing null-guard on weapon slot index",
							suggestion: "Clamp slotIndex to [0, MaxSlots - 1]",
						},
						{
							acId: "RT-POC-1",
							scope: "POST /rpc/equip",
							severity: "CRITICAL",
							evidence: "Negative item quantity duplicates katana stack",
							attackVector: "Replay equip RPC with quantity = -1 under lag spike",
							pocSteps: [
								"Connect two clients to local authoritative host",
								"Send POST /rpc/equip with {\"slot\":0,\"qty\":-1}",
								"Observe inventory stack wraps to 65535",
							],
						},
					],
					startedAt: "2026-12-20T12:00:00Z",
				},
			],
		};
		currentEvidence = [
			{
				id: "ev-contact-6",
				projectId: "proj-1",
				sessionId: "sess-1",
				runId: "run-1",
				acId: "AC-1",
				guildId: "guild.3d_techart",
				kind: "contact_sheet_6view",
				filePath: "artifacts/katana_6view.png",
				sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
				metrics: { fps: 120, vramMb: 3072, audioOffsetMs: 8 },
				verifiedRevision: "abcdef1234567890",
			},
		];
		currentMemories = [
			{
				id: "mem-distilled-1",
				projectId: "proj-1",
				guildId: "guild.3d_techart",
				sourceSessionId: "sess-1",
				defectFingerprint: "unsigned-qty-wrap",
				severity: "CRITICAL",
				symptom: "Negative RPC quantity wraps uint16 inventory count",
				rootCause: "Unchecked signed-to-unsigned cast in RPC decoder",
				guardrailRule: "Reject qty <= 0 at DTO boundary before inventory mutation",
				promotedGateCmd: "go test ./internal/inventory -run TestNegativeQty",
				hitCount: 3,
				status: "PROMOTED",
			},
		];

		renderPanel("sess-1");

		// Quality Contract checklist (AC-1 PASS, AC-2 FAIL due to active finding)
		expect(await screen.findByTestId("harness-quality-contract")).toHaveTextContent(
			"Quality Contract (2 AC)",
		);
		expect(screen.getByTestId("quality-ac-guild-AC-1")).toHaveTextContent(
			"03 · guild.3d_techart",
		);
		expect(screen.getByTestId("quality-ac-mandatory-AC-1")).toHaveTextContent("Bắt buộc");
		expect(screen.getByTestId("quality-ac-antimock-AC-1")).toHaveTextContent(
			"No placeholder cube",
		);
		expect(screen.getByTestId("quality-ac-status-AC-1")).toHaveTextContent("PASS");
		expect(screen.getByTestId("quality-ac-status-AC-2")).toHaveTextContent("FAIL");

		// Standard QA finding vs visually distinct Black-Box Hacker PoC card
		expect(screen.getByTestId("harness-review-findings")).toHaveTextContent(
			"Missing null-guard on weapon slot index",
		);
		expect(screen.getByTestId("harness-redteam-findings")).toHaveTextContent(
			"Black-Box Hacker Findings (PoC)",
		);
		expect(screen.getByTestId("redteam-attack-vector-0")).toHaveTextContent(
			"Replay equip RPC with quantity = -1 under lag spike",
		);
		expect(screen.getByTestId("redteam-poc-steps-0")).toHaveTextContent(
			"Observe inventory stack wraps to 65535",
		);

		// Multimodal Evidence Gallery with preview img, sha256, verifiedRevision, and FPS/VRAM/Audio pills
		expect(await screen.findByTestId("harness-evidence-gallery")).toHaveTextContent(
			"Multimodal Evidence Gallery (1)",
		);
		expect(screen.getByTestId("evidence-kind-ev-contact-6")).toHaveTextContent(
			"6-view Contact Sheet",
		);
		expect(screen.getByTestId("evidence-preview-img-ev-contact-6")).toHaveAttribute(
			"src",
			"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-evidence/ev-contact-6/raw",
		);
		expect(screen.getByTestId("evidence-sha256-ev-contact-6")).toHaveTextContent(
			"sha256:9f86d081884c…",
		);
		expect(screen.getByTestId("evidence-revision-ev-contact-6")).toHaveTextContent(
			"rev:abcdef123456",
		);
		const metricsEl = screen.getByTestId("evidence-metrics-ev-contact-6");
		expect(metricsEl).toHaveTextContent("120 FPS");
		expect(metricsEl).toHaveTextContent("VRAM 3072 MB");
		expect(metricsEl).toHaveTextContent("Audio +8 ms");

		// Learned Experience Memory badge
		const memBadge = await screen.findByTestId("learned-memory-badge-mem-distilled-1");
		expect(memBadge).toHaveTextContent("03 · guild.3d_techart");
		expect(memBadge).toHaveTextContent("Hit ×3");
		expect(memBadge).toHaveTextContent("PROMOTED");
		expect(memBadge).toHaveTextContent(
			"Reject qty <= 0 at DTO boundary before inventory mutation",
		);

		// Live SSE refresh when a new URP filmstrip artifact is registered -> gallery updates to (2) without F5!
		currentEvidence = [
			...currentEvidence,
			{
				id: "ev-urp-filmstrip",
				projectId: "proj-1",
				sessionId: "sess-1",
				runId: "run-1",
				kind: "urp_filmstrip_8frame",
				filePath: "artifacts/slash_urp_8frame.png",
				sha256: "1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff",
				metrics: { fps: 90 },
				verifiedRevision: "abcdef1234567890",
			},
		];
		const sse = MockEventSource.instances[MockEventSource.instances.length - 1]!;
		act(() => {
			sse.emit("harness_evidence_updated", {
				type: "harness_evidence_updated",
				projectId: "proj-1",
				sessionId: "sess-1",
			});
		});

		await waitFor(() => {
			expect(screen.getByTestId("harness-evidence-gallery")).toHaveTextContent(
				"Multimodal Evidence Gallery (2)",
			);
			expect(screen.getByTestId("evidence-kind-ev-urp-filmstrip")).toHaveTextContent(
				"URP 8-frame Filmstrip",
			);
		});
	});

	it("H4-UI: preserves guild-configured model over generic EXECUTOR model when displaying and approving a guild grant", async () => {
		currentGrant = {
			...currentGrant,
			guildId: "guild.3d_techart",
			model: "stale-model",
			approvalStatus: "PENDING_APPROVAL",
		};
		studioGuilds = [
			{
				scopeType: "PROJECT",
				scopeId: "proj-1",
				guildId: "guild.3d_techart",
				departmentNo: 3,
				displayName: "3D Modeling & TechArt",
				provider: "agy",
				model: "gemini-3.1-pro",
				effort: "high",
			},
		];

		renderPanel("sess-1");

		await waitFor(() => {
			expect(screen.getByTestId("harness-grant-model-val")).toHaveTextContent("gemini-3.1-pro");
		});
		const olText = screen.getByTestId("harness-grant-ol-val").textContent ?? "";

		fireEvent.click(screen.getByTestId("harness-grant-approve-btn"));

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/sessions/sess-1/harness-grant",
				expect.objectContaining({
					method: "PUT",
					body: JSON.stringify({
						scope: "frontend/src/renderer/components/HarnessGrantPanel.tsx",
						role: "EXECUTOR",
						model: "gemini-3.1-pro",
						ownerOlId: olText,
						phase: "PHASE_2",
						guildId: "guild.3d_techart",
					}),
				}),
			);
		});
	});

	it("H9: displays Phase 4 UAT and Phase 5 Red-Team project-level evidence alongside session artifacts with raw preview URLs", async () => {
		currentGrant = { ...currentGrant, approvalStatus: "RUNNING" };
		currentEvidence = [
			{
				id: "ev-session-1",
				projectId: "proj-1",
				sessionId: "sess-1",
				runId: "run-1",
				kind: "contact_sheet_6view",
				filePath: "QA_Artifacts/hero_6view.png",
				sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
				metrics: {},
				verifiedRevision: "rev-1",
			},
		];
		projectEvidence = [
			{
				id: "ev-uat-4",
				projectId: "proj-1",
				sessionId: "studio-uat-batch-1",
				runId: "studio-uat-batch-1",
				kind: "playmode_screenshot",
				filePath: "QA_Artifacts/playmode_boss.png",
				sha256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
				metrics: { fps: 60 },
				verifiedRevision: "rev-1",
			},
			{
				id: "ev-rt-5",
				projectId: "proj-1",
				sessionId: "studio-redteam-batch-1",
				runId: "studio-redteam-batch-1",
				kind: "redteam_poc",
				filePath: "studio-redteam-pocs/poc_1.json",
				sha256: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
				metrics: {},
				verifiedRevision: "rev-1",
			},
		];

		renderPanel("sess-1");

		expect(await screen.findByTestId("harness-evidence-gallery")).toHaveTextContent(
			"Multimodal Evidence Gallery (3)",
		);
		expect(screen.getByTestId("evidence-phase-ev-uat-4")).toHaveTextContent("Phase 4 UAT");
		expect(screen.getByTestId("evidence-phase-ev-rt-5")).toHaveTextContent("Phase 5 Red-Team");
		expect(screen.getByTestId("evidence-preview-img-ev-uat-4")).toHaveAttribute(
			"src",
			"http://127.0.0.1:3001/api/v1/projects/proj-1/harness-evidence/ev-uat-4/raw",
		);
	});

	it("H-02: does not render another session's Quality Contract via list[0] fallback", async () => {
		currentGrant = {
			...currentGrant,
			approvalStatus: "RUNNING",
			qualityContractId: undefined,
		};
		currentContract = {
			id: "qc-other-session",
			projectId: "proj-1",
			rootSessionId: "sess-other",
			normalizedBrief: "Contract belonging to another session",
			architectProvider: "claude-code",
			architectModel: "claude-opus-4-7",
			acceptanceCriteria: [
				{
					id: "AC-OTHER",
					title: "Should not bleed into sess-1",
					mandatory: true,
				},
			],
		};

		renderPanel("sess-1");

		await screen.findByTestId("harness-grant-panel");
		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/sessions/sess-1/harness-contract",
			);
		});
		expect(screen.queryByTestId("harness-quality-contract")).not.toBeInTheDocument();
	});

	it("M-03: captures and displays decisionNote on reject and sends explicit empty guildId on guild unassign", async () => {
		currentGrant = {
			...currentGrant,
			approvalStatus: "PENDING_APPROVAL",
			guildId: "guild.3d_techart",
			ownerOlId: "OL-2026-12-21-M03",
		};

		renderPanel("sess-1");

		const noteInput = await screen.findByTestId("harness-grant-note-input");
		fireEvent.change(noteInput, { target: { value: "Thu hẹp phạm vi về Assets/UI/**" } });
		fireEvent.click(screen.getByTestId("harness-grant-reject-btn"));

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/sessions/sess-1/harness-grant/reject",
				expect.objectContaining({
					method: "POST",
					body: JSON.stringify({ note: "Thu hẹp phạm vi về Assets/UI/**" }),
				}),
			);
		});

		expect(await screen.findByTestId("harness-grant-decision-note")).toHaveTextContent(
			"Thu hẹp phạm vi về Assets/UI/**",
		);

		// Edit Grant -> choose "Không gán phòng ban" -> Save sends explicit guildId: ""
		fireEvent.click(screen.getByRole("button", { name: "Sửa" }));
		const guildSelect = await screen.findByLabelText("Phòng ban Studio (Guild)");
		fireEvent.change(guildSelect, { target: { value: "" } });
		fireEvent.click(screen.getByTestId("harness-grant-save-btn"));

		await waitFor(() => {
			expect(fetchSpy).toHaveBeenCalledWith(
				"http://127.0.0.1:3001/api/v1/sessions/sess-1/harness-grant",
				expect.objectContaining({
					method: "PUT",
					body: expect.stringContaining('"guildId":""'),
				}),
			);
		});
		await waitFor(() => {
			expect(screen.queryByTestId("harness-grant-guild-val")).not.toBeInTheDocument();
		});
	});

	it("M-04: renders dedicated QUARANTINED badge & alert banner and disables Chạy Harness button", async () => {
		currentGrant = {
			...currentGrant,
			approvalStatus: "RUNNING",
		};
		currentReview = {
			state: {
				sessionId: "sess-1",
				activeRunId: "",
				activePid: 0,
				activeStage: "QUARANTINED",
				reviewStatus: "QUARANTINED",
				lintAttempts: 2,
				qaFailCount: 2,
				currentRevision: "rev-q",
				lastLintDigest: "",
				lintCmd: "npm run lint",
				testCmd: "npm test",
				escalationLocked: false,
				needsYouReason: "Rolled back after CTO recovery exhausted",
				updatedAt: "2026-12-21T12:00:00Z",
			},
			rounds: [],
		};

		renderPanel("sess-1");

		const badge = await screen.findByTestId("harness-review-stage-badge");
		expect(badge).toHaveTextContent("QUARANTINED");
		expect(badge.className).toContain("border-rose-600");

		const alert = screen.getByTestId("harness-needs-you-alert");
		expect(alert).toHaveTextContent("Đã cách ly (QUARANTINED)");
		expect(alert).toHaveTextContent("Rolled back after CTO recovery exhausted");
		expect(screen.getByTestId("harness-run-btn")).toBeDisabled();
	});
});
