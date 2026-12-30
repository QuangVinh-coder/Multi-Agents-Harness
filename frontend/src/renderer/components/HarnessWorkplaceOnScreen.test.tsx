import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessBatchTrace, HarnessUnifiedRun, HarnessWorkplace } from "../lib/harness-grant-api";
import type { WorkspaceSession } from "../types/workspace";
import { useOrchestratorUnifiedRunComposer } from "./chat/useOrchestratorUnifiedRunComposer";
import { BoardSessionCardAdapter } from "./SessionsBoardAdapters";
import { TooltipProvider } from "./ui/tooltip";

vi.mock("../lib/api-client", () => ({
	getApiBaseUrl: () => "http://127.0.0.1:3001",
	hasTrustedApiBaseUrl: () => true,
	eventStreamBaseUrl: (base: string) => base,
	subscribeApiBaseUrl: () => () => {},
	apiErrorCode: () => undefined,
	apiErrorMessage: (_error: unknown, fallback = "Request failed") => fallback,
	apiClient: { GET: async () => ({ data: undefined, response: new Response("{}") }) },
}));

class SilentEventSource {
	readyState = 1;
	addEventListener() {}
	removeEventListener() {}
	close() {}
}

const REFRESH_MS = 10_000;
const startedAt = "2026-12-25T10:00:00Z";
const run: HarnessUnifiedRun = {
	batchId: "b-1", projectId: "p", packId: "generic", preset: "standard", runMode: "unattended", status: "RUNNING",
	currentPhase: 3, completedPhase: 2, maxRepairIterations: 3, totalNodes: 2, doneNodes: [], quarantinedNodes: [],
	blockedNodes: [], startedAt, updatedAt: startedAt,
};
const traces: HarnessBatchTrace[] = [
	{ seq: 1, id: "t-1", projectId: "p", batchId: "b-1", phaseNo: 3, stepKind: "NODE_START", status: "OK", durationMs: 0, createdAt: startedAt, sessionId: "shop-9" },
];

/** The daemon as far as this screen sees it. A test changes these and the screen has to follow. */
let workplace: HarnessWorkplace;
let runs: HarnessUnifiedRun[];
let answerToStart: () => Response;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function daemon(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const path = new URL(String(input)).pathname.replace("/api/v1/projects/p", "");
	if (init?.method === "POST" && path === "/harness-runs") return answerToStart();
	if (path === "/harness-workplace") return json(workplace);
	if (path === "/harness-runs") return json({ projectId: "p", runs });
	if (path.endsWith("/trace")) return json({ projectId: "p", batchId: "b-1", traces });
	if (path === "/harness-policy") return json({ projectId: "p", workspacePath: workplace.folder, defaultBranch: "main" });
	return json({}, 404);
}

function OrchestratorScreen() {
	const unified = useOrchestratorUnifiedRunComposer({ projectId: "p", sessionId: "orch-1" });
	return (
		<>
			{unified.statusStrip}
			{unified.modeBar}
			<button type="button" onClick={() => void unified.submitOverride?.onSubmit("").catch(() => undefined)}>start</button>
			<p data-testid="start-error">{unified.submitOverride?.error}</p>
			{unified.traceSheet}
		</>
	);
}

function open(screenPart: React.ReactElement) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<TooltipProvider>{screenPart}</TooltipProvider>
		</QueryClientProvider>,
	);
}

const card = (change: Partial<WorkspaceSession> = {}) => (
	<BoardSessionCardAdapter
		onOpen={() => {}}
		session={{
			id: "shop-1", workspaceId: "p", workspaceName: "Shop", title: "Shop prices", provider: "codex", kind: "worker",
			branch: "old-branch", status: "idle", updatedAt: startedAt, prs: [], ...change,
		} as WorkspaceSession}
	/>
);

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

beforeEach(() => {
	globalThis.EventSource = SilentEventSource as unknown as typeof EventSource;
	globalThis.fetch = vi.fn(daemon) as unknown as typeof fetch;
	runs = [run];
	answerToStart = () => json(run, 202);
	workplace = {
		projectId: "p", folder: "D:\\Work\\Shop", tasksShareFolder: true, branch: "work", branchState: "named",
		uncommittedFiles: 7, filesCounted: true, sentence: "You work directly in the project folder.", waiting: [],
		copies: [{ sessionId: "shop-9", folder: "C:\\ao\\worktrees\\shop-9", branch: "ao/shop-9/root", branchState: "named" }],
	};
});

afterEach(() => {
	vi.useRealTimers();
	cleanup();
	globalThis.fetch = originalFetch;
	globalThis.EventSource = originalEventSource;
});

describe("the workplace on the screen", () => {
	it("is the same on badge, status strip, Trace, and board card", async () => {
		open(
			<>
				<OrchestratorScreen />
				{card()}
			</>,
		);
		expect((await screen.findByTestId("orchestrator-workspace-context-badge")).textContent).toBe("Shop·work·7 file chưa commit");
		expect((await screen.findByTestId("orchestrator-unified-place")).textContent).toBe("D:\\Work\\Shop·work·7 file chưa commit");
		const cardPlace = await screen.findByTestId("board-card-place");
		expect(cardPlace.textContent).toBe("work · Shop · 7 file chưa commit");
		expect(cardPlace).toHaveAttribute("title", "D:\\Work\\Shop · work · 7 file chưa commit");
		expect(screen.queryByText("old-branch")).not.toBeInTheDocument();

		fireEvent.click(screen.getByTestId("orchestrator-unified-trace-btn"));
		expect((await screen.findByTestId("trace-place")).textContent).toBe("D:\\Work\\Shop·work·7 file chưa commit");
		expect((await screen.findByTestId("trace-place-1")).textContent).toBe("C:\\ao\\worktrees\\shop-9·ao/shop-9/root");
	});

	it("follows a checkout in a terminal without a reload", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		open(
			<>
				<OrchestratorScreen />
				{card()}
			</>,
		);
		expect(await screen.findByTestId("board-card-place")).toHaveTextContent("work · Shop");
		workplace = { ...workplace, branch: "feature/cart", uncommittedFiles: 9 };
		await act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
		await waitFor(() => expect(screen.getByTestId("board-card-place").textContent).toBe("feature/cart · Shop · 9 file chưa commit"));
		expect(screen.getByTestId("orchestrator-workspace-context-badge").textContent).toBe("Shop·feature/cart·9 file chưa commit");
	});

	it("shows on the card of a task with its own copy that copy", async () => {
		open(card({ id: "shop-9" }));
		expect((await screen.findByTestId("board-card-place")).textContent).toBe("ao/shop-9/root · shop-9");
	});
});

describe("a task that waits for the project folder", () => {
	it("says on its card for whom it waits", async () => {
		open(card({
			title: "Shop cart", provisionState: "provisioning",
			provisionSteps: [{ id: "folder", status: "running", detail: "Shop prices" }, { id: "agent", status: "pending" }],
		}));
		expect(await screen.findByTestId("session-status")).toHaveTextContent('Chờ "Shop prices" xong trong thư mục dự án');
		expect((await screen.findByTestId("board-card-place")).textContent).toBe("work · Shop · 7 file chưa commit");
	});

	it("is named above the orchestrator's message box, also while no run exists", async () => {
		runs = [];
		workplace = {
			...workplace,
			working: { sessionId: "shop-1", name: "Shop prices" }, waiting: [{ sessionId: "shop-2", name: "Shop cart" }],
		};
		open(<OrchestratorScreen />);
		expect(await screen.findByTestId("orchestrator-folder-queue")).toHaveTextContent(
			'"Shop cart" đang chờ "Shop prices" xong trong thư mục dự án, rồi sẽ tự chạy.',
		);
	});

	it("is not announced while nobody waits", async () => {
		open(<OrchestratorScreen />);
		expect(await screen.findByTestId("orchestrator-unified-place")).toBeInTheDocument();
		expect(screen.queryByTestId("orchestrator-folder-queue")).not.toBeInTheDocument();
	});
});

describe("a refused run", () => {
	const refusals = [
		{
			code: "HARNESS_PROTECTED_BRANCH_LEASE", details: { folder: "D:\\Work\\Shop", branch: "main", branchState: "named" },
			text: 'Thư mục D:\\Work\\Shop đang đứng trên nhánh được bảo vệ "main"',
		},
		{
			code: "HARNESS_TASK_IN_COPY", details: { tasks: [{ sessionId: "shop-9", name: "Old cart", folder: "C:\\ao\\worktrees\\shop-9" }] },
			text: '"Old cart" (C:\\ao\\worktrees\\shop-9)',
		},
	];

	it.each(refusals)("says on the orchestrator's screen why: $code", async ({ code, details, text }) => {
		runs = [];
		answerToStart = () => json({ error: "conflict", code, message: "english text", details }, 409);
		open(<OrchestratorScreen />);
		fireEvent.click(await screen.findByTestId("orchestrator-mode-quick"));
		fireEvent.click(screen.getByRole("button", { name: "start" }));
		await waitFor(() => expect(screen.getByTestId("start-error")).toHaveTextContent(text));
		expect(within(screen.getByTestId("start-error")).queryByText(/english text/)).not.toBeInTheDocument();
	});
});
