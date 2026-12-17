// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ArtifactSnapshotJob, artifactSnapshotUrl, parseArtifactSnapshotJob, parseArtifactSnapshotUrl } from "../shared/artifact-snapshot";
import {
	artifactSnapshotKey,
	SnapshotCancelledError,
	createArtifactSnapshotStore,
	registerArtifactSnapshotIpc,
	registerArtifactSnapshotProtocol,
	SNAPSHOT_DROPPED,
	SNAPSHOT_MAX_QUEUED,
	SnapshotUnavailableError,
} from "./artifact-snapshots";

const job = (overrides: Partial<ArtifactSnapshotJob> = {}): ArtifactSnapshotJob => ({
	sessionId: "s1",
	path: "report.html",
	name: "report.html",
	kind: "html",
	updatedAt: "2026-11-10T10:00:00Z",
	sessionTitle: "Session",
	theme: "dark",
	styleTheme: "",
	...overrides,
});

let directory: string;
beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "ao-snapshots-"));
});
afterEach(async () => {
	await fs.rm(directory, { force: true, recursive: true });
});

describe("artifactSnapshotKey", () => {
	it("changes with the file version and the theme, not with the URLs", () => {
		const base = artifactSnapshotKey(job());
		expect(artifactSnapshotKey(job({ updatedAt: "2026-11-10T11:00:00Z" }))).not.toBe(base);
		expect(artifactSnapshotKey(job({ theme: "light" }))).not.toBe(base);
		expect(artifactSnapshotKey(job({ styleTheme: "nord" }))).not.toBe(base);
		expect(artifactSnapshotKey(job({ hostId: "local" }))).not.toBe(base);
		expect(artifactSnapshotKey(job({ rawUrl: "http://127.0.0.1:9/x", inlineUrl: "http://a.localhost/y" }))).toBe(base);
	});

	it("keeps a 16:9 snapshot's key and URL as they were, and names a 5:4 tile's snapshot apart", () => {
		// The key a 16:9 snapshot had before there were other shapes, so files already cached still match.
		expect(artifactSnapshotKey(job())).toBe("2b93d0033eacf95ac234b0d6ce08e7848583a35c");
		expect(artifactSnapshotKey(job({ size: "16:9" }))).toBe(artifactSnapshotKey(job()));
		expect(artifactSnapshotUrl(job({ size: "16:9" }))).toBe(artifactSnapshotUrl(job()));
		expect(artifactSnapshotKey(job({ size: "5:4" }))).not.toBe(artifactSnapshotKey(job()));
		const tileUrl = artifactSnapshotUrl(job({ size: "5:4" }));
		expect(new URL(tileUrl).searchParams.get("z")).toBe("5:4");
		expect(parseArtifactSnapshotUrl(tileUrl)?.size).toBe("5:4");
		expect(artifactSnapshotKey(parseArtifactSnapshotUrl(tileUrl)!)).toBe(artifactSnapshotKey(job({ size: "5:4" })));
		expect(parseArtifactSnapshotUrl(`${artifactSnapshotUrl(job())}&z=3:2`)).toBeUndefined();
	});

	it("accepts a job's known shape and rejects any other", () => {
		expect(parseArtifactSnapshotJob(job({ size: "5:4" }))?.size).toBe("5:4");
		expect(parseArtifactSnapshotJob(job({ size: "16:9" }))?.size).toBeUndefined();
		expect(parseArtifactSnapshotJob({ ...job(), size: "3:2" })).toBeUndefined();
		expect(parseArtifactSnapshotJob({ ...job(), size: "toString" })).toBeUndefined();
	});
});

describe("artifact snapshot store", () => {
	it("renders a missing preview once, caches it on disk and serves it without rendering again", async () => {
		const render = vi.fn(async () => Buffer.from("webp-bytes"));
		const store = createArtifactSnapshotStore({ directory, render });
		expect(await store.get(job())).toBeNull();
		expect((await store.request(job()))?.toString()).toBe("webp-bytes");
		expect((await store.get(job()))?.toString()).toBe("webp-bytes");
		expect((await store.request(job()))?.toString()).toBe("webp-bytes");
		expect(render).toHaveBeenCalledTimes(1);
		const reopened = createArtifactSnapshotStore({ directory, render });
		expect((await reopened.get(job()))?.toString()).toBe("webp-bytes");
	});

	it("renders one artifact once however many cards ask at the same time", async () => {
		let release: (() => void) | undefined;
		const render = vi.fn(() => new Promise<Buffer>((resolve) => {
			release = () => resolve(Buffer.from("x"));
		}));
		const store = createArtifactSnapshotStore({ directory, render });
		const first = store.request(job());
		const second = store.request(job());
		await vi.waitFor(() => expect(render).toHaveBeenCalled());
		release?.();
		expect((await first)?.toString()).toBe("x");
		expect((await second)?.toString()).toBe("x");
		expect(render).toHaveBeenCalledTimes(1);
	});

	it("renders one preview at a time", async () => {
		let active = 0;
		let peak = 0;
		const render = vi.fn(async () => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active -= 1;
			return Buffer.from("x");
		});
		const store = createArtifactSnapshotStore({ directory, render });
		await Promise.all([1, 2, 3, 4, 5].map((n) => store.request(job({ path: `f${n}.html` }))));
		expect(render).toHaveBeenCalledTimes(5);
		expect(peak).toBe(1);
	});

	it("does not retry a failed render until the retry delay has passed", async () => {
		let clock = 1_000;
		const render = vi.fn<() => Promise<Buffer>>().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(Buffer.from("ok"));
		const store = createArtifactSnapshotStore({ directory, render, now: () => clock });
		expect(await store.request(job())).toBeNull();
		expect(await store.request(job())).toBeNull();
		expect(render).toHaveBeenCalledTimes(1);
		clock += 61_000;
		expect((await store.request(job()))?.toString()).toBe("ok");
	});

	it("never retries a file with nothing to draw", async () => {
		const render = vi.fn<() => Promise<Buffer>>().mockRejectedValue(new SnapshotUnavailableError("no preview"));
		let clock = 1_000;
		const store = createArtifactSnapshotStore({ directory, render, now: () => clock });
		expect(await store.request(job())).toBeNull();
		clock += 24 * 60 * 60 * 1000;
		expect(await store.request(job())).toBeNull();
		expect(render).toHaveBeenCalledTimes(1);
	});

	it("renders the newest request first, and tells a dropped request apart from a failure", async () => {
		const order: string[] = [];
		const gates: Array<() => void> = [];
		const render = vi.fn((request: ArtifactSnapshotJob) => new Promise<Buffer>((resolve) => {
			order.push(request.path);
			gates.push(() => resolve(Buffer.from("x")));
		}));
		const store = createArtifactSnapshotStore({ directory, render, gapMs: 0 });
		const first = store.request(job({ path: "first.html" }));
		await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
		// Each request reads the disk cache before it joins the queue: let both
		// reads settle and both requests join before the first render ends, so
		// the queue holds both when it picks the next one.
		// Neither is cached: the reads miss at once and in call order, so the two
		// requests join in the order they were made (two real reads can finish
		// the other way round under load, which made this flaky).
		const reads = vi.spyOn(fs, "readFile").mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
		const older = store.request(job({ path: "older.html" }));
		const newest = store.request(job({ path: "newest.html" }));
		await Promise.allSettled(reads.mock.results.map((result) => result.value));
		await new Promise((resolve) => setTimeout(resolve, 0));
		reads.mockRestore();
		gates.shift()?.();
		await first;
		await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
		expect(order[1]).toBe("newest.html");
		// A queue over its limit drops its oldest request, and says so.
		const fillers = Array.from({ length: SNAPSHOT_MAX_QUEUED + 1 }, (_, n) => store.request(job({ path: `fill-${n}.html` })));
		expect(await older).toBe(SNAPSHOT_DROPPED);
		// Let every remaining render finish, so nothing is still writing when the directory goes.
		const settled = Promise.all([newest, ...fillers]);
		const opener = setInterval(() => gates.splice(0).forEach((open) => open()), 2);
		await settled;
		clearInterval(opener);
	});

	it("drops every waiting request on cancel, renders nothing more, and does not hold a cancelled render against its file", async () => {
		const gates: Array<() => void> = [];
		const render = vi.fn((request: ArtifactSnapshotJob) => new Promise<Buffer>((resolve, reject) => {
			if (request.path === "cancelled.html") reject(new SnapshotCancelledError("window closed"));
			else gates.push(() => resolve(Buffer.from("x")));
		}));
		const store = createArtifactSnapshotStore({ directory, render, gapMs: 0 });
		const first = store.request(job({ path: "first.html" }));
		await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
		const waitingRequests = [1, 2, 3].map((n) => store.request(job({ path: `later-${n}.html` })));
		// A request reads the disk cache before it joins the queue; let all three get there.
		await new Promise((resolve) => setTimeout(resolve, 50));
		store.cancel();
		expect(await Promise.all(waitingRequests)).toEqual([SNAPSHOT_DROPPED, SNAPSHOT_DROPPED, SNAPSHOT_DROPPED]);
		gates.shift()?.();
		expect(await first).not.toBeNull();
		// Nothing waiting was started after the render under way ended.
		expect(render).toHaveBeenCalledTimes(1);
		// A render that was cancelled is not retried only after the delay: the file asks again at once.
		expect(await store.request(job({ path: "cancelled.html" }))).toBeNull();
		expect(await store.request(job({ path: "cancelled.html" }))).toBeNull();
		expect(render.mock.calls.filter(([request]) => request.path === "cancelled.html")).toHaveLength(2);
	});

	it("keeps another host's snapshot apart from this computer's", async () => {
		const hostJob = job({ path: "remote.html", hostId: "host-2", rawUrl: "http://ao-preview-abc.localhost:5000/remote.html?raw=true" });
		const cache = createArtifactSnapshotStore({ directory, render: async () => Buffer.from("x"), gapMs: 0 });
		expect(await cache.request(hostJob)).not.toBeNull();
		expect(await cache.get(hostJob)).not.toBeNull();
		expect(await cache.get(job({ path: "remote.html" }))).toBeNull();
	});

	it("prunes the oldest-read files once the cache is over its limit", async () => {
		const store = createArtifactSnapshotStore({ directory, render: async () => Buffer.alloc(10) });
		await fs.mkdir(directory, { recursive: true });
		for (let n = 0; n < 4_010; n++) {
			const file = path.join(directory, `${String(n).padStart(40, "0")}.webp`);
			await fs.writeFile(file, "x");
			await fs.utimes(file, new Date(1_000 + n), new Date(1_000 + n));
		}
		await store.prune();
		const left = await fs.readdir(directory);
		expect(left.length).toBe(4_000);
		expect(left).not.toContain(`${"0".padStart(40, "0")}.webp`);
		expect(left).toContain(`${"4009".padStart(40, "0")}.webp`);
	});
});

describe("registerArtifactSnapshotIpc", () => {
	it("renders only well-formed jobs, and answers whether the snapshot is now cached", async () => {
		const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
		const store = { request: vi.fn<(request: ArtifactSnapshotJob) => Promise<Buffer | null | typeof SNAPSHOT_DROPPED>>(async () => Buffer.from("b")) };
		registerArtifactSnapshotIpc({ ipcMain: { handle: (channel, handler) => void handlers.set(channel, handler as never) }, store });
		const request = handlers.get("artifactSnapshot:request")!;
		expect(await request({}, { nope: true })).toBe(false);
		expect(await request({}, job({ hostId: 42 as unknown as string }))).toBe(false);
		expect(store.request).not.toHaveBeenCalled();
		expect(await request({}, job({ hostId: "host-2" }))).toBe(true);
		expect(store.request).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: "host-2" }));
		expect(await request({}, job())).toBe(true);
		store.request.mockResolvedValueOnce(SNAPSHOT_DROPPED).mockResolvedValueOnce(null);
		expect(await request({}, job())).toBe(false);
		expect(await request({}, job())).toBe(false);
	});
});

describe("snapshot URLs", () => {
	it("name the same snapshot as the job they were made from", () => {
		const localJob = job({ hostId: "local", path: "dir/a b&c=?.html", styleTheme: "nord", theme: "light" });
		const parsed = parseArtifactSnapshotUrl(artifactSnapshotUrl(localJob));
		expect(parsed).toBeDefined();
		expect(artifactSnapshotKey(parsed!)).toBe(artifactSnapshotKey(localJob));
		expect(artifactSnapshotKey(parseArtifactSnapshotUrl(`${artifactSnapshotUrl(job())}&r=1`)!)).toBe(artifactSnapshotKey(job()));
	});

	it("name another host's snapshot apart from this computer's, and refuse any other URL", () => {
		const hostJob = job({ hostId: "host-2" });
		expect(artifactSnapshotKey(parseArtifactSnapshotUrl(artifactSnapshotUrl(hostJob))!)).toBe(artifactSnapshotKey(hostJob));
		expect(artifactSnapshotKey(hostJob)).not.toBe(artifactSnapshotKey(job()));
		expect(parseArtifactSnapshotUrl(artifactSnapshotUrl(job()).replace("://cache/", "://other/"))).toBeUndefined();
		expect(parseArtifactSnapshotUrl("https://example.com/?s=s1&p=a&u=1&t=dark&y=")).toBeUndefined();
		expect(parseArtifactSnapshotUrl("not a url")).toBeUndefined();
	});
});

describe("registerArtifactSnapshotProtocol", () => {
	it("serves a cached snapshot as a WebP and a missing one as an uncacheable 404", async () => {
		let handler: ((request: Request) => Promise<Response>) | undefined;
		const store = createArtifactSnapshotStore({ directory, render: async () => Buffer.from("webp-bytes") });
		registerArtifactSnapshotProtocol({ protocol: { handle: (_scheme, handle) => void (handler = handle as never) }, store });
		const missing = await handler!(new Request(artifactSnapshotUrl(job())));
		expect(missing.status).toBe(404);
		expect(missing.headers.get("cache-control")).toBe("no-store");
		await store.request(job());
		const found = await handler!(new Request(artifactSnapshotUrl(job())));
		expect(found.status).toBe(200);
		expect(found.headers.get("content-type")).toBe("image/webp");
		expect(Buffer.from(await found.arrayBuffer()).toString()).toBe("webp-bytes");
		expect(found.headers.get("cache-control")).toBe("max-age=31536000, immutable");
		await store.request(job({ hostId: "host-2" }));
		const remote = await handler!(new Request(artifactSnapshotUrl(job({ hostId: "host-2" }))));
		expect(remote.status).toBe(200);
		expect(remote.headers.get("cache-control")).toBe("max-age=31536000, immutable");
	});
});
