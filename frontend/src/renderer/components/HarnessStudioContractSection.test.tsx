import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessStudioContractSection } from "./HarnessStudioContractSection";

vi.mock("../lib/api-client", () => ({
	getApiBaseUrl: () => "http://127.0.0.1:3001",
	hasTrustedApiBaseUrl: () => true,
	eventStreamBaseUrl: (base: string) => base,
	subscribeApiBaseUrl: () => () => {},
	apiErrorCode: (error: unknown) => (error as { code?: string } | null)?.code,
	apiErrorMessage: (error: unknown, fallback = "Request failed") =>
		error instanceof Error ? error.message : fallback,
}));

class MockEventSource {
	readyState = 1;
	onopen: ((event: Event) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	addEventListener() {}
	removeEventListener() {}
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

describe("HarnessStudioContractSection — Pre-Execution Impact & Hazard Audit", () => {
	const origES = globalThis.EventSource;
	const origFetch = globalThis.fetch;

	let mockContract: Record<string, unknown>;

	function renderSection(targetContractId = "contract-1") {
		const qc = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		return render(
			<QueryClientProvider client={qc}>
				<HarnessStudioContractSection
					projectId="proj-1"
					sessionId="sess-1"
					targetContractId={targetContractId}
					activeStage="PENDING"
					failedAcIds={new Set<string>()}
				/>
			</QueryClientProvider>,
		);
	}

	beforeEach(() => {
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
		mockContract = {
			id: "contract-1",
			projectId: "proj-1",
			rootSessionId: "sess-1",
			normalizedBrief: "Add safe workspace policy switch and impact audit rendering",
			architectProvider: "agy",
			architectModel: "gemini-4-neon-high",
			acceptanceCriteria: [
				{
					id: "AC-1",
					title: "Preserve project config fields on defaultBranch update",
					mandatory: true,
					status: "PENDING",
				},
			],
		};

		globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/harness-contract")) {
				return jsonResp({ contract: mockContract });
			}
			return jsonResp({ error: "unexpected" }, 404);
		}) as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.EventSource = origES;
		globalThis.fetch = origFetch;
	});

	it("shows the verification method from the worker's single batch contract before the grant is stamped", async () => {
		mockContract.rootSessionId = "other-root";
		mockContract.acceptanceCriteria = [
			{ id: "AC-1", title: "Check the file", verificationMethod: "Read the complete file and compare both lines." },
			{ id: "AC-2", title: "No procedure", verificationMethod: "  " },
		];
		renderSection("");
		expect(await screen.findByTestId("quality-ac-verification-AC-1")).toHaveTextContent(
			"Read the complete file and compare both lines.",
		);
		expect(screen.queryByTestId("quality-ac-verification-AC-2")).not.toBeInTheDocument();
	});

	it("keeps the exact contract when multiple sessions share one project", async () => {
		const otherContract = { ...mockContract, id: "other-contract", normalizedBrief: "Unrelated contract" };
		globalThis.fetch = vi.fn(async () => jsonResp({ contracts: [otherContract, mockContract] }));
		renderSection();
		expect(await screen.findByTestId("harness-quality-contract")).toHaveTextContent(String(mockContract.normalizedBrief));
		expect(screen.queryByText("Unrelated contract")).not.toBeInTheDocument();
	});

	it("renders Impact & Hazard Audit with both string and object items when present", async () => {
		mockContract.interfaceContracts = {
			impactAudit: {
				hazards: [
					"RetireForReplacement must never call ForceDestroy on primary project.Path",
					{ path: "ChatComposer.tsx", summary: "Do not steal focus inside composer chrome controls" },
				],
				forbiddenTouches: [
					"backend/internal/storage/sqlite/migrations/*",
					{ path: "frontend/src/api/schema.ts", rule: "Regenerate via npm run api only" },
				],
				blastRadiusCallers: [
					"SessionView.tsx:SessionChatSurface",
					{ file: "HarnessUnifiedRunBar.tsx", symbol: "HarnessWorkspaceContextBadge", description: "Board header pill" },
				],
				regressionTests: [
					"npx vitest run --config vite.renderer.config.ts src/renderer/components/HarnessGrantPanel.test.tsx",
					{ command: "npm run typecheck", reason: "Verify strict TS contract" },
				],
				harnessPrecedenceNote:
					"Harness V2 automated lease & QualityContract gates override legacy manual pause rituals.",
			},
			apiContract: { version: 2 },
		};

		renderSection();

		const block = await screen.findByTestId("harness-quality-contract-impact-audit");
		expect(block).toHaveTextContent("Pre-Execution Impact & Hazard Audit");
		expect(block).toHaveTextContent("2 hazards · 2 callers · 2 forbidden · 2 tests");

		const hazards = screen.getByTestId("impact-audit-hazards");
		expect(hazards).toHaveTextContent("RetireForReplacement must never call ForceDestroy on primary project.Path");
		expect(hazards).toHaveTextContent("ChatComposer.tsx — Do not steal focus inside composer chrome controls");

		const forbidden = screen.getByTestId("impact-audit-forbidden");
		expect(forbidden).toHaveTextContent("backend/internal/storage/sqlite/migrations/*");
		expect(forbidden).toHaveTextContent("frontend/src/api/schema.ts — Regenerate via npm run api only");

		const callers = screen.getByTestId("impact-audit-callers");
		expect(callers).toHaveTextContent("SessionView.tsx:SessionChatSurface");
		expect(callers).toHaveTextContent("HarnessUnifiedRunBar.tsx — Board header pill");

		const regTests = screen.getByTestId("impact-audit-regression-tests");
		expect(regTests).toHaveTextContent("HarnessGrantPanel.test.tsx");
		expect(regTests).toHaveTextContent("npm run typecheck");

		expect(screen.getByTestId("impact-audit-precedence-note")).toHaveTextContent(
			"Harness V2 automated lease & QualityContract gates override legacy manual pause rituals.",
		);
	});

	it("hides Impact & Hazard Audit completely when impactAudit is absent or empty", async () => {
		mockContract.interfaceContracts = {
			siblingContract: { endpoint: "/api/v1/projects/{id}" },
			impactAudit: {
				hazards: [],
				forbiddenTouches: [],
				blastRadiusCallers: [],
				regressionTests: [],
				harnessPrecedenceNote: "   ",
			},
		};

		renderSection();

		expect(await screen.findByTestId("harness-quality-contract")).toHaveTextContent("Quality Contract (1 AC)");
		expect(screen.queryByTestId("harness-quality-contract-impact-audit")).not.toBeInTheDocument();
	});
});
