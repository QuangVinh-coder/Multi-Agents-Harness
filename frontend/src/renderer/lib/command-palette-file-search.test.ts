import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	COMMAND_PALETTE_FILE_SEARCH_LIMIT,
	commandPaletteContentSearchQueryOptions,
	commandPaletteFileSearchAvailable,
	commandPaletteFileSearchQueryOptions,
	markSearchMatches,
} from "./command-palette-file-search";

const { localGet, remoteGet } = vi.hoisted(() => ({ localGet: vi.fn(), remoteGet: vi.fn() }));

vi.mock("./host-clients", () => ({
	clientForSessionHost: (hostId?: string) => ({ GET: hostId ? remoteGet : localGet }),
}));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe("command palette file search", () => {
	it("uses the bounded local or connected-host workspace search", async () => {
		localGet.mockResolvedValue({ data: { results: [{ path: "src/App.tsx", status: "modified", binary: false }], truncated: false } });
		remoteGet.mockResolvedValue({ data: { results: [{ path: "README.md", status: "unmodified", binary: false }], truncated: false } });
		const local = commandPaletteFileSearchQueryOptions({
			target: { projectId: "p", sessionId: "s" }, query: "App", errorMessage: "failed",
		});
		const remote = commandPaletteFileSearchQueryOptions({
			target: { projectId: "p", sessionId: "s", hostId: "host-a" }, query: "read", errorMessage: "failed",
		});

		expect(local.queryKey).toEqual(["session-workspace-search", "s", "App", COMMAND_PALETTE_FILE_SEARCH_LIMIT]);
		expect(remote.queryKey).toEqual(["session-workspace-search", "host-a", "s", "read", COMMAND_PALETTE_FILE_SEARCH_LIMIT]);
		expect((await local.queryFn()).results[0]?.path).toBe("src/App.tsx");
		expect((await remote.queryFn()).results[0]?.path).toBe("README.md");
		expect(localGet).toHaveBeenCalledWith(
			"/api/v1/sessions/{sessionId}/workspace/search",
			expect.objectContaining({ params: { path: { sessionId: "s" }, query: { query: "App", limit: 20 } } }),
		);
		expect(remoteGet).toHaveBeenCalledTimes(1);
	});

	it("reports file search available whenever a target is present", () => {
		expect(commandPaletteFileSearchAvailable({ projectId: "p", sessionId: "s" })).toBe(true);
		expect(commandPaletteFileSearchAvailable(undefined)).toBe(false);
	});
});

describe("command palette content search", () => {
	it("marks every case-insensitive match", () => {
		expect(markSearchMatches("Needle and needle", "needle")).toBe("\u0002Needle\u0003 and \u0002needle\u0003");
		expect(markSearchMatches("nothing", "needle")).toBe("nothing");
	});

	it("searches a session's lines through its daemon", async () => {
		localGet.mockResolvedValue({
			data: { results: [{ path: "src/app.ts", line: 3, text: "a \u0002needle\u0003" }] },
		});
		const options = commandPaletteContentSearchQueryOptions({ projectId: "p", sessionId: "s" }, "needle", "failed");
		expect(await options.queryFn()).toEqual({ results: [{ path: "src/app.ts", line: 3, text: "a \u0002needle\u0003" }] });
		expect(localGet).toHaveBeenCalledWith(
			"/api/v1/sessions/{sessionId}/workspace/search/content",
			expect.objectContaining({ params: { path: { sessionId: "s" }, query: { query: "needle" } } }),
		);
	});
});
