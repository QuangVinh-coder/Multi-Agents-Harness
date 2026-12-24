import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import type { HarnessBatchTrace, HarnessUnifiedRun } from "../lib/harness-grant-api";
import { summarizeTracePayload, TRACE_STEP_KINDS } from "../lib/harness-trace-format";
import { TooltipProvider } from "./ui/tooltip";
import { useOrchestratorUnifiedRunComposer } from "./chat/useOrchestratorUnifiedRunComposer";

type TaskUndo = components["schemas"]["HarnessloopTaskUndoStatus"];

vi.mock("../lib/api-client", () => ({
	getApiBaseUrl: () => "http://127.0.0.1:3001",
	hasTrustedApiBaseUrl: () => true,
	eventStreamBaseUrl: (base: string) => base,
	subscribeApiBaseUrl: () => () => {},
	apiErrorCode: () => undefined,
	apiErrorMessage: (_error: unknown, fallback = "Request failed") => fallback,
	apiClient: { GET: async () => ({ data: undefined, response: new Response("{}") }) },
}));

class MockEventSource {
	static instances: MockEventSource[] = [];
	readyState = 1;
	onopen: ((event: Event) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	private listeners = new Map<string, Set<(event: Event) => void>>();
	constructor(readonly url: string) {
		MockEventSource.instances.push(this);
	}
	addEventListener(type: string, listener: (event: Event) => void) {
		this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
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

const run = (batchId: string, status = "COMPLETED"): HarnessUnifiedRun => ({
	batchId, projectId: "p", packId: "generic", preset: "quick", runMode: "unattended", status, currentPhase: 3,
	completedPhase: 3, maxRepairIterations: 3, totalNodes: 1, doneNodes: [], quarantinedNodes: ["n-1"], blockedNodes: [],
	startedAt: "2026-12-24T10:00:00Z", updatedAt: "2026-12-24T10:00:00Z",
});

const undone = (change: Partial<TaskUndo> = {}): TaskUndo => ({
	projectId: "p", batchId: "b-new", nodeId: "n-1", sessionId: "s-1", title: "Shop prices", state: "UNDONE",
	reason: "tests failed", changedAt: "2026-12-24T10:00:00Z", filesRemoved: ["src/new.js", "src/extra.js"], filesPutBack: ["src/price.js"],
	filesNotPutBack: [], filesLeft: [], filesUnfinished: [], commitsLeftBehind: [], canRestore: true, copiesExpired: false, ...change,
});

/** The daemon as far as this screen sees it: runs, undone tasks, and what happened to the requests that change something. */
let runs: HarnessUnifiedRun[];
let tasks: TaskUndo[];
let traces: HarnessBatchTrace[];
let posts: { path: string; body: unknown }[];
let answerRestore: () => Promise<Response> | Response;
let listFails: boolean;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const refuse = (code: string, files?: string[], status = 409) => () =>
	json({ error: "conflict", code, message: `english text for ${code}`, ...(files ? { details: { files } } : {}) }, status);

async function daemon(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const url = new URL(String(input));
	const path = url.pathname.replace("/api/v1/projects/p", "");
	if ((init?.method ?? "GET") === "POST") {
		posts.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
		if (path.endsWith("/restore")) return answerRestore();
		if (path.endsWith("/replay")) return json(run("b-new", "RUNNING"), 202);
	}
	if (path === "/harness-runs") return json({ projectId: "p", runs });
	if (path.endsWith("/trace")) return json({ projectId: "p", batchId: "b-new", traces });
	if (path === "/harness-task-undos") {
		if (listFails) return json({ message: "disk error" }, 500);
		return json({ projectId: "p", tasks: tasks.filter((task) => task.batchId === url.searchParams.get("batchId")) });
	}
	return json({}, 404);
}

function OrchestratorScreen() {
	const unified = useOrchestratorUnifiedRunComposer({ projectId: "p", sessionId: "orch-1" });
	return (
		<>
			{unified.statusStrip}
			{unified.traceSheet}
		</>
	);
}

function openScreen() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<OrchestratorScreen />
			</TooltipProvider>
		</QueryClientProvider>,
	);
}

const row = (nodeId = "n-1") => screen.findByTestId(`task-undo-${nodeId}`);
const unfold = (inRow: HTMLElement) => fireEvent.click(within(inRow).getByRole("button", { expanded: false }));
const press = async (name: string) => fireEvent.click(within(await row()).getByRole("button", { name }));

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

beforeEach(() => {
	MockEventSource.instances = [];
	globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
	globalThis.fetch = vi.fn(daemon) as unknown as typeof fetch;
	runs = [run("b-new"), run("b-old")];
	tasks = [undone()];
	traces = [];
	posts = [];
	listFails = false;
	answerRestore = () => {
		tasks = [undone({ state: "RESTORED", canRestore: false, filesRemoved: [], filesPutBack: ["src/new.js", "src/price.js"] })];
		return json({ batchId: "b-new", nodeId: "n-1", filesPutBack: ["src/new.js", "src/price.js"], filesRemoved: [] });
	};
});

afterEach(() => {
	cleanup();
	globalThis.fetch = originalFetch;
	globalThis.EventSource = originalEventSource;
});

describe("undone tasks on the orchestrator's screen", () => {
	it("shows one folded line per task and every name behind it, with the cause", async () => {
		tasks = [
			undone({
				filesNotPutBack: [".env.local"], filesLeft: ["config/token.txt"], commitsLeftBehind: ["a1b2c3 save progress"],
			}),
			undone({ nodeId: "n-2", title: "Second task", filesRemoved: ["docs/note.md"], filesPutBack: [] }),
		];
		openScreen();
		const first = await row();
		const line = within(first).getByRole("button", { expanded: false });
		expect(line.textContent).toContain("Shop prices");
		for (const count of ["2 đã xóa", "1 đã trả lại", "1 không trả lại được", "1 để nguyên", "1 commit còn lại"]) {
			expect(line.textContent).toContain(count);
		}
		expect(within(first).getByText("src/new.js")).not.toBeVisible();

		unfold(first);
		for (const name of ["src/new.js", "src/extra.js", "src/price.js", ".env.local", "config/token.txt", "a1b2c3 save progress"]) {
			expect(within(first).getByText(name)).toBeVisible();
		}
		expect(within(first).getByText(/không có bản sao/)).toBeVisible();
		expect(within(first).getByText(/tên giống tệp bí mật/)).toBeVisible();
		expect(within(first).getByText(/tests failed/)).toBeVisible();

		const second = await row("n-2");
		unfold(second);
		expect(within(second).getByText("docs/note.md")).toBeVisible();
		for (const empty of [/trả lại/, /không có bản sao/, /bí mật/, /khóa/, /Commit/]) {
			expect(within(second).queryByText(empty)).toBeNull();
		}
	});

	it("keeps 200 files and very long names reachable", async () => {
		const names = Array.from({ length: 200 }, (_, i) => `src/${"very-long-folder-name/".repeat(8)}file-${i}.js`);
		tasks = [undone({ filesRemoved: names })];
		openScreen();
		const shown = await row();
		unfold(shown);
		for (const name of names) expect(within(shown).getByText(name)).toBeVisible();
	});

	it("says nothing about a run without undone tasks", async () => {
		tasks = [];
		openScreen();
		await screen.findByTestId("orchestrator-unified-trace-btn");
		await waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url).includes("harness-task-undos"))).toBe(true));
		expect(screen.queryByTestId("harness-task-undo-card")).toBeNull();
	});

	it("does not stay silent when the list cannot be read", async () => {
		listFails = true;
		openScreen();
		expect(await screen.findByText(/Chưa đọc được danh sách việc đã hoàn tác/)).toHaveAttribute("role", "alert");
	});

	it("follows the daemon's events without a reload", async () => {
		tasks = [];
		openScreen();
		await screen.findByTestId("orchestrator-unified-trace-btn");
		const tell = (type: string, payload: object) =>
			act(() => {
				for (const source of MockEventSource.instances) source.emit(type, { type, projectId: "p", payload });
			});
		tasks = [undone()];
		tell("harness_trace_appended", { batchId: "b-new", nodeId: "n-1" });
		expect(await row()).toHaveAttribute("data-state", "UNDONE");
		tasks = [undone({ state: "RESTORED", canRestore: false })];
		tell("harness_trace_appended", { batchId: "b-new", nodeId: "n-1" });
		await waitFor(async () => expect(await row()).toHaveAttribute("data-state", "RESTORED"));
		tasks = []; // a new start has the task in its hands
		tell("harness_dag_updated", { batchId: "b-new" });
		await waitFor(() => expect(screen.queryByTestId("harness-task-undo-card")).toBeNull());
	});

	it("still shows what happened when the copies are gone, but offers no Restore", async () => {
		tasks = [undone({ canRestore: false, copiesExpired: true })];
		openScreen();
		const shown = await row();
		unfold(shown);
		expect(within(shown).getByText("src/new.js")).toBeVisible();
		expect(within(shown).getByText(/Đã quá thời hạn giữ bản sao/)).toBeVisible();
		expect(within(shown).queryByRole("button", { name: "Khôi phục" })).toBeNull();
		expect(within(shown).getByRole("button", { name: "Làm lại" })).toBeEnabled();
	});

	it("shows the card of an older run that is chosen in the Trace sheet", async () => {
		tasks = [undone({ batchId: "b-old", title: "Older task" })];
		openScreen();
		fireEvent.click(await screen.findByTestId("orchestrator-unified-trace-btn"));
		const sheet = await screen.findByTestId("orchestrator-unified-trace-drawer");
		expect(within(sheet).queryByTestId("harness-task-undo-card")).toBeNull();
		fireEvent.change(within(sheet).getByTestId("trace-batch-select"), { target: { value: "b-old" } });
		const card = await within(sheet).findByTestId("harness-task-undo-card");
		expect(within(card).getByText("Older task")).toBeVisible();
		fireEvent.click(within(card).getByRole("button", { name: "Khôi phục" }));
		await waitFor(() => expect(posts.map((post) => post.path)).toEqual(["/harness-runs/b-old/nodes/n-1/restore"]));
	});
});

describe("Restore", () => {
	it("needs one click, cannot be pressed twice while it works, and starts nothing else", async () => {
		let finish = () => {};
		const normal = answerRestore;
		answerRestore = () => new Promise((resolve) => (finish = () => resolve(normal())));
		openScreen();
		const button = within(await row()).getByRole("button", { name: "Khôi phục" });
		act(() => {
			button.click();
			button.click(); // the second half of a double click comes before the screen is drawn again
		});
		const working = await screen.findByRole("button", { name: "Đang khôi phục…" });
		expect(working).toBeDisabled();
		expect(screen.queryByRole("dialog")).toBeNull();
		await act(async () => finish());

		await waitFor(async () => expect(await row()).toHaveAttribute("data-state", "RESTORED"));
		expect(within(await row()).getByText(/Đã khôi phục, chưa được kiểm tra lại/)).toBeVisible();
		expect(within(await row()).queryByRole("button", { name: "Khôi phục" })).toBeNull();
		expect(posts.map((post) => post.path)).toEqual(["/harness-runs/b-new/nodes/n-1/restore"]);
	});

	const refusals: [code: string, files: string[], text: RegExp, status?: number][] = [
		["HARNESS_TASK_RESTORE_CONFLICT", ["src/price.js"], /chưa thay đổi tệp nào: các tệp này đã bị sửa sau khi hoàn tác/],
		["HARNESS_TASK_FOLDER_BUSY", [], /đang có lượt chạy hoặc lượt kiểm tra trong thư mục này/],
		["HARNESS_TASK_FILES_LOCKED", ["assets/big.bin"], /đang bị chương trình khác khóa.*bấm Khôi phục để làm nốt/],
		["HARNESS_PROTECTED_BRANCH_LEASE", [], /nhánh được bảo vệ/],
		["HARNESS_TASK_NOT_UNDONE", [], /Không có gì để khôi phục/],
		["HARNESS_TASK_NOT_FOUND", [], /Không có gì để khôi phục/, 404],
	];
	it.each(refusals)("explains %s in plain words and names the files", async (code, files, text, status = 409) => {
		answerRestore = refuse(code, files.length > 0 ? files : undefined, status);
		openScreen();
		await press("Khôi phục");
		const alert = await within(await row()).findByRole("alert");
		expect(alert.textContent).toMatch(text);
		expect(alert.textContent).not.toMatch(/HARNESS_|english text/);
		for (const file of files) expect(within(alert).getByText(file)).toBeVisible();
	});

	it("forgets the answer about a running run once that run has ended", async () => {
		runs = [run("b-new", "RUNNING")];
		answerRestore = refuse("HARNESS_TASK_FOLDER_BUSY");
		openScreen();
		await press("Khôi phục");
		expect(await within(await row()).findByRole("alert")).toBeVisible();
		runs = [run("b-new")];
		act(() => {
			for (const source of MockEventSource.instances) {
				source.emit("harness_unified_run_updated", { type: "harness_unified_run_updated", projectId: "p", payload: { batchId: "b-new" } });
			}
		});
		await waitFor(async () => expect(within(await row()).queryByRole("alert")).toBeNull());
		expect(within(await row()).getByRole("button", { name: "Khôi phục" })).toBeEnabled();
	});

	it("goes on with a second press after a file was locked", async () => {
		const works = answerRestore;
		answerRestore = () => {
			tasks = [undone({ state: "RESTORE_UNFINISHED", filesUnfinished: ["assets/big.bin"] })];
			return refuse("HARNESS_TASK_FILES_LOCKED", ["assets/big.bin"])();
		};
		openScreen();
		await press("Khôi phục");
		await waitFor(async () => expect(await row()).toHaveAttribute("data-state", "RESTORE_UNFINISHED"));
		answerRestore = works;
		await waitFor(async () => expect(within(await row()).getByRole("button", { name: "Khôi phục" })).toBeEnabled());
		await press("Khôi phục");
		await waitFor(async () => expect(await row()).toHaveAttribute("data-state", "RESTORED"));
		expect(within(await row()).queryByRole("alert")).toBeNull();
		expect(posts).toHaveLength(2);
	});

	it("is not offered while an undo is unfinished, and the card names the locked file", async () => {
		tasks = [undone({ state: "UNDO_UNFINISHED", canRestore: false, filesUnfinished: ["assets/big.bin"] })];
		openScreen();
		const shown = await row();
		expect(within(shown).getByRole("button", { expanded: false }).textContent).toContain("Hoàn tác chưa xong · 1 đang bị khóa");
		unfold(shown);
		expect(within(shown).getByText("assets/big.bin")).toBeVisible();
		expect(within(shown).getByText(/Lượt chạy tiếp theo sẽ hoàn tác nốt/)).toBeVisible();
		expect(within(shown).queryByRole("button", { name: "Khôi phục" })).toBeNull();
	});
});

describe("the next step", () => {
	it.each([
		["Làm lại", "UNDONE"],
		["Kiểm lại", "RESTORED"],
	] as const)("%s repeats this one task through the existing Replay", async (name, state) => {
		tasks = [undone({ state, canRestore: state === "UNDONE" })];
		openScreen();
		const other = name === "Làm lại" ? "Kiểm lại" : "Làm lại";
		expect(within(await row()).queryByRole("button", { name: other })).toBeNull();
		await press(name);
		await waitFor(() => expect(posts).toHaveLength(1));
		expect(posts).toEqual([{ path: "/harness-runs/b-new/replay", body: { fromNodeId: "n-1", resetDownstream: true } }]);
	});

	it("waits for the end of a run that is still working, and says so", async () => {
		runs = [run("b-new", "RUNNING")];
		openScreen();
		const shown = await row();
		expect(within(shown).getByRole("button", { name: "Làm lại" })).toBeDisabled();
		expect(within(shown).getByText(/Đợi lượt chạy này xong/)).toBeVisible();
		expect(within(shown).getByRole("button", { name: "Khôi phục" })).toBeEnabled(); // the daemon answers why not
	});
});

describe("undo and Restore in the trace", () => {
	it("prints the names of the files and offers no Restore in the line", async () => {
		const lists = {
			filesRemoved: ["src/new.js"], filesPutBack: ["src/price.js"], filesNotPutBack: [".env.local"], filesLeft: ["token.txt"],
			filesUnfinished: ["assets/big.bin"], commitsLeftBehind: ["a1b2c3"],
		};
		const text = summarizeTracePayload(lists).join("\n");
		for (const names of Object.values(lists)) expect(text).toContain(names[0]);
		expect(summarizeTracePayload({ filesRemoved: [], filesPutBack: [] })).toEqual([]);
		expect(TRACE_STEP_KINDS).toContain("TASK_RESTORED");

		tasks = [];
		traces = [
			{
				seq: 7, id: "t-7", projectId: "p", batchId: "b-new", nodeId: "n-1", phaseNo: 3, stepKind: "TASK_RESTORED",
				status: "COMPLETED", actorRole: "OWNER", durationMs: 0, payload: { filesPutBack: ["src/new.js"] }, createdAt: "2026-12-24T10:00:00Z",
			},
		];
		openScreen();
		fireEvent.click(await screen.findByTestId("orchestrator-unified-trace-btn"));
		const line = await screen.findByTestId("trace-row-7");
		expect(line.textContent).toContain("src/new.js");
		expect(within(line).queryByRole("button")).toBeNull();
	});
});
