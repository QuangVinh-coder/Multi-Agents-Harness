// @vitest-environment node
import { AoError } from "../../../packages/shared/telemetry/ao-error";
import { describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalIdentityUnavailableError, computerName, registerRemotesIpc, remotesFilePath, type RemotesIpcDeps } from "./remotes-main";
import { RemoteRegistry } from "./remote-registry";
import { createLocalHostIdentity, IncompatibleRemoteVersionError, type RemoteHealth } from "./remote-request";
import { ExpectedIpcError, installIpcErrorCapture, resetMainErrorCaptureForTests, setMainErrorSink } from "./main-error-capture";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

// ipcMain stand-in: records what was registered and lets a test invoke it.
function fakeIpc() {
	const handlers = new Map<string, Handler>();
	return {
		ipcMain: { handle: (channel: string, handler: Handler) => void handlers.set(channel, handler) },
		invoke: (channel: string, ...args: unknown[]) => {
			const handler = handlers.get(channel);
			if (!handler) throw new Error(`no handler for ${channel}`);
			return handler({}, ...args);
		},
		channels: () => [...handlers.keys()].sort(),
	};
}

function registerRemotes(
	ipcMain: Parameters<typeof registerRemotesIpc>[0],
	deps: Omit<RemotesIpcDeps, "localIdentity"> & Partial<Pick<RemotesIpcDeps, "localIdentity">>,
): ReturnType<typeof registerRemotesIpc> {
	return registerRemotesIpc(ipcMain, {
		localIdentity: async () => "h_this_mac",
		pair: async () => ({ kind: "unsupported" }),
		authErrorCode: async () => undefined,
		deviceName: async () => "Test Mac",
		...deps,
	});
}

async function tempFile(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "ao-remotes-main-"));
	const path = join(dir, "remotes.json");
	await writeFile(path, `{"remotes":[{"hostId":"h_workbox","label":"workbox","url":"http://192.0.2.1:1","password":"old"}]}`, "utf8");
	await chmod(path, 0o600);
	return path;
}

describe("remotesFilePath", () => {
	it("keeps an isolated AO_DATA_DIR out of the real home credentials", () => {
		vi.stubEnv("AO_DATA_DIR", "/tmp/ao-remote-proof");
		try {
			expect(remotesFilePath()).toBe(join("/tmp/ao-remote-proof", "remotes.json"));
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("computerName", () => {
	it("prefers the macOS Computer Name and falls back to the host name", async () => {
		await expect(computerName(async () => ({ stdout: "Dhruv’s Mac mini\n" }), "darwin", () => "Dhruvs-Mac-mini.local")).resolves.toBe("Dhruv’s Mac mini");
		await expect(computerName(async () => { throw new Error("scutil missing"); }, "darwin", () => "Dhruvs-Mac-mini.local")).resolves.toBe("Dhruvs-Mac-mini");
		await expect(computerName(async () => ({ stdout: "unused" }), "linux", () => "build-box")).resolves.toBe("build-box");
	});
});

describe("registerRemotesIpc", () => {
	it.each(["offline", "unauthorized", "unexpected"])("classifies %s IPC rejection without changing it", async (state) => {
		resetMainErrorCaptureForTests();
		try {
			const ipc = fakeIpc();
			installIpcErrorCapture(ipc.ipcMain as never);
			const capture = vi.fn();
			setMainErrorSink(capture);
			const unexpected = new TypeError("unexpected probe failure");
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				identity: async () => "h_workbox",
				probe: async () => {
					if (state === "unexpected") throw unexpected;
					return state === "unauthorized" ? "unauthorized" : "offline";
				},
			});
			const result = ipc.invoke("remotes:connect", "http://192.0.2.1:1", "h_workbox");
			if (state === "unexpected") {
				await expect(result).rejects.toBe(unexpected);
				expect(capture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ category: "ipc", reason: "handler", error: unexpected }));
			} else {
				await expect(result).rejects.toThrow(`is ${state}`);
				expect(capture).not.toHaveBeenCalled();
			}
		} finally { resetMainErrorCaptureForTests(); }
	});

	it("preserves the code on a remotes:list failure requested by the renderer", async () => {
		resetMainErrorCaptureForTests();
		try {
			const ipc = fakeIpc();
			const capture = vi.fn();
			setMainErrorSink(capture);
			const error = new AoError("REMOTES_READ_FAILED", "Could not read remote hosts");
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				localIdentity: async () => { throw error; },
			});
			await expect(ipc.invoke("remotes:list", true)).resolves.toEqual({ code: error.code, message: error.toString() });
			expect(capture).toHaveBeenCalledExactlyOnceWith({ category: "ipc", reason: "handler", error, detail: "channel:remotes:list" });
			await expect(ipc.invoke("remotes:list")).rejects.toBe(error);
		} finally { resetMainErrorCaptureForTests(); }
	});

	it("hides this installation without deleting its record", async () => {
		const file = await tempFile();
		const original = await readFile(file, "utf8");
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, {
			file, registry: new RemoteRegistry(async () => { throw new Error("unused"); }), localIdentity: async () => "h_workbox",
		});
		await expect(ipc.invoke("remotes:list")).resolves.toEqual([]);
		expect(await readFile(file, "utf8")).toBe(original);
	});

	it.each(["remotes:add", "remotes:update", "remotes:connect", "remotes:previewUrl", "remotes:resolvePreviewUrl", "remotes:externalUrl", "remotes:hostUpdate", "remotes:startHostUpdate"])("rejects direct self access through %s before credentials or proxies", async (channel) => {
		const file = await tempFile();
		const original = await readFile(file, "utf8");
		const probe = vi.fn(async () => "online" as const);
		const start = vi.fn(async () => { throw new Error("proxy must not start"); });
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(start), localIdentity: async () => "h_workbox", identity: async () => "h_workbox", probe });
		const args = channel === "remotes:add" ? [{ label: "self", url: "https://self.example", password: "new" }]
			: channel === "remotes:update" ? ["http://192.0.2.1:1", { password: "new" }]
			: channel.includes("Preview") || channel === "remotes:previewUrl" ? ["h_workbox", "s_1", "http://localhost:3000"]
			: channel === "remotes:externalUrl" ? ["h_workbox", "https://ao-preview-0123456789abcdef0123456789abcdef.localhost:41000/"]
			: ["http://192.0.2.1:1"];
		await expect(ipc.invoke(channel, ...args)).rejects.toThrow(/itself/);
		expect(probe).not.toHaveBeenCalled();
		expect(start).not.toHaveBeenCalled();
		expect(await readFile(file, "utf8")).toBe(original);
	});

	it("reads and starts a host update with the saved credential, even across API versions", async () => {
		const file = await tempFile();
		const read = vi.fn(async () => ({ version: "0.14.10", supported: true, state: "idle" as const }));
		const start = vi.fn(async (_entry: unknown, _version?: string) => ({ version: "0.14.10", supported: true, state: "updating" as const }));
		const check = vi.fn(async () => "0.15.0");
		let identity: (entry: unknown) => Promise<string> = async () => "h_workbox";
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(async () => { throw new Error("unused"); }), identity: (entry) => identity(entry), hostUpdate: { read, start, check } });
		await expect(ipc.invoke("remotes:hostUpdate", "http://192.0.2.1:1")).resolves.toMatchObject({ version: "0.14.10" });
		expect(read).toHaveBeenCalledWith(expect.objectContaining({ hostId: "h_workbox", password: "old" }));

		identity = async () => { throw new IncompatibleRemoteVersionError("h_workbox"); };
		await expect(ipc.invoke("remotes:startHostUpdate", "http://192.0.2.1:1")).resolves.toMatchObject({ state: "updating" });
		expect(start).toHaveBeenCalledOnce();
		expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: "h_workbox" }), undefined);
		await expect(ipc.invoke("remotes:checkHostUpdate", "http://192.0.2.1:1")).resolves.toBe("0.15.0");
		expect(check).toHaveBeenCalledWith(expect.objectContaining({ hostId: "h_workbox", password: "old" }));
		await ipc.invoke("remotes:startHostUpdate", "http://192.0.2.1:1", "0.15.0");
		expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: "h_workbox" }), "0.15.0");

		identity = async () => { throw new IncompatibleRemoteVersionError("h_imposter"); };
		await expect(ipc.invoke("remotes:startHostUpdate", "http://192.0.2.1:1")).rejects.toThrow(/identity changed/);
		identity = async () => { throw new Error("offline"); };
		await expect(ipc.invoke("remotes:hostUpdate", "http://192.0.2.1:1")).resolves.toBeNull();
		await expect(ipc.invoke("remotes:hostUpdate", "http://192.0.2.9:1")).rejects.toThrow(/not saved/);
		await expect(ipc.invoke("remotes:checkHostUpdate", "http://192.0.2.1:1")).rejects.toThrow(/offline/);
		expect(start).toHaveBeenCalledTimes(2);
		expect(check).toHaveBeenCalledOnce();
	});

	it("refuses an address that resolves to self under another saved host ID before authentication", async () => {
		const file = await tempFile();
		const probe = vi.fn(async () => "online" as const);
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(async () => { throw new Error("unused"); }), identity: async () => "h_this_mac", probe });
		await expect(ipc.invoke("remotes:update", "http://192.0.2.1:1", { url: "https://self.example" })).rejects.toThrow(/itself/);
		expect(probe).not.toHaveBeenCalled();
	});

	it("defers new connections while identity is unknown, then recovers without changing the password", async () => {
		const file = await tempFile();
		const identity = vi.fn(async () => "h_workbox");
		const probe = vi.fn(async () => "online" as const);
		let localHostId: string | null = null;
		const start = vi.fn(async () => ({ base: "http://127.0.0.1:5000/token", previewUrl: (_sessionId: string, sourceUrl: string) => sourceUrl, resolvePreviewUrl: (_sessionId: string, viewedUrl: string) => viewedUrl, agentBrowserUrl: async () => "", isAgentBrowserUrl: () => false, isRenderUrl: () => false, externalUrl: (url: string) => url, openLoopbackTunnel: async () => { throw new Error("no tunnel"); }, loopbackReach: async () => false, close: async () => {} }));
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(start), identity, probe, localIdentity: async () => localHostId });
		await expect(ipc.invoke("remotes:list")).resolves.toHaveLength(1);
		await expect(ipc.invoke("remotes:connect", "http://192.0.2.1:1")).rejects.toThrow(/ is offline$/);
		expect(identity).not.toHaveBeenCalled();
		expect(probe).not.toHaveBeenCalled();
		expect(start).not.toHaveBeenCalled();
		localHostId = "h_this_mac";
		await expect(ipc.invoke("remotes:connect", "http://192.0.2.1:1")).resolves.toMatchObject({ hostId: "h_workbox" });
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ password: "old" }));
		localHostId = null;
		await expect(ipc.invoke("remotes:connect", "http://192.0.2.1:1")).resolves.toMatchObject({ hostId: "h_workbox" });
		expect(start).toHaveBeenCalledOnce();
		expect(probe).toHaveBeenCalledOnce();
	});

	it.each(["remotes:add", "remotes:update"])("defers %s without presenting a credential when local identity is unknown", async (channel) => {
		const file = await tempFile();
		const original = await readFile(file, "utf8");
		const identity = vi.fn(async () => "h_workbox");
		const probe = vi.fn(async () => "online" as const);
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(async () => { throw new Error("unused"); }), localIdentity: async () => null, identity, probe });
		const args = channel === "remotes:add" ? [{ label: "Other", url: "https://other.example", password: "new" }]
			: ["http://192.0.2.1:1", { password: "new" }];
		await expect(ipc.invoke(channel, ...args)).rejects.toThrow(/ is offline$/);
		expect(identity).not.toHaveBeenCalled();
		expect(probe).not.toHaveBeenCalled();
		expect(await readFile(file, "utf8")).toBe(original);
	});

	it.each(["http://192.0.2.1:3011", "https://other.trycloudflare.com:443"])("preserves another host's pairing through %s", async (url) => {
		const file = await tempFile();
		await writeFile(file, JSON.stringify({ remotes: [{ hostId: "h_workbox", label: "Other", url, password: "original" }] }));
		const original = await readFile(file, "utf8");
		const probe = vi.fn(async () => "online" as const);
		const start = vi.fn(async () => ({ base: "http://127.0.0.1:5000/token", previewUrl: (_sessionId: string, sourceUrl: string) => sourceUrl, resolvePreviewUrl: (_sessionId: string, viewedUrl: string) => viewedUrl, agentBrowserUrl: async () => "", isAgentBrowserUrl: () => false, isRenderUrl: () => false, externalUrl: (url: string) => url, openLoopbackTunnel: async () => { throw new Error("no tunnel"); }, loopbackReach: async () => false, close: async () => {} }));
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(start), identity: async () => "h_workbox", probe });
		await expect(ipc.invoke("remotes:connect", url)).resolves.toMatchObject({ hostId: "h_workbox", url });
		expect(probe).toHaveBeenCalledWith(expect.objectContaining({ url, password: "original" }));
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ url, password: "original" }));
		expect(await readFile(file, "utf8")).toBe(original);
	});

	it("retains an existing verified remote if local identity becomes unavailable during its probe", async () => {
		const file = await tempFile();
		const close = vi.fn(async () => {});
		const registry = new RemoteRegistry(async () => ({ base: "http://127.0.0.1:5000/token", previewUrl: (_sessionId, sourceUrl) => sourceUrl, resolvePreviewUrl: (_sessionId, viewedUrl) => viewedUrl, agentBrowserUrl: async () => "", isAgentBrowserUrl: () => false, isRenderUrl: () => false, externalUrl: (url: string) => url, openLoopbackTunnel: async () => { throw new Error("no tunnel"); }, loopbackReach: async () => false, close }));
		await registry.connect({ hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1", password: "old" });
		let localHostId: string | null = "h_this_mac";
		const probe = vi.fn(async () => { localHostId = null; return "online" as const; });
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry, identity: async () => "h_workbox", localIdentity: async () => localHostId, probe });
		await expect(ipc.invoke("remotes:connect", "http://192.0.2.1:1")).resolves.toMatchObject({ hostId: "h_workbox" });
		expect(close).not.toHaveBeenCalled();
	});

	it("invalidates identity on a same-port restart before allowing another remote connection", async () => {
		const file = await tempFile();
		let generation = 1;
		const localProbe = vi.fn().mockResolvedValueOnce("h_this_mac").mockRejectedValueOnce(new Error("starting")).mockResolvedValueOnce("h_workbox");
		const localIdentity = createLocalHostIdentity(() => ({ port: 4011, generation }), localProbe);
		const start = vi.fn(async () => { throw new Error("unused"); });
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(start), localIdentity });
		await expect(ipc.invoke("remotes:list")).resolves.toHaveLength(1);
		generation++;
		await expect(ipc.invoke("remotes:connect", "http://192.0.2.1:1")).rejects.toThrow(/ is offline$/);
		await expect(ipc.invoke("remotes:list")).resolves.toEqual([]);
		await expect(ipc.invoke("remotes:connect", "http://192.0.2.1:1")).rejects.toThrow(/itself/);
		expect(start).not.toHaveBeenCalled();
	});

	it("does not authenticate after local identity changes while identity is pending", async () => {
		const file = await tempFile();
		let localHostId = "h_this_mac";
		const probe = vi.fn(async () => "online" as const);
		const start = vi.fn(async () => { throw new Error("proxy must not start"); });
		let finish!: (hostId: string) => void;
		const identity = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(start), localIdentity: async () => localHostId, identity, probe });
		const pending = ipc.invoke("remotes:connect", "http://192.0.2.1:1");
		await vi.waitFor(() => expect(identity).toHaveBeenCalled());
		localHostId = "h_workbox";
		finish("h_workbox");
		await expect(pending).rejects.toThrow(/changed/);
		expect(probe).not.toHaveBeenCalled();
		expect(start).not.toHaveBeenCalled();
	});

	it("saves the observed host ID and authenticates only after the identity probe", async () => {
		const requests: Array<{ path: string; authorization: string | undefined }> = [];
		const server = createServer((request, response) => {
			requests.push({ path: request.url ?? "", authorization: request.headers.authorization });
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify(request.url === "/api/v1/identity"
				? { hostId: "h_new", apiVersion: 1 }
				: { status: "ok", service: "agent-orchestrator-daemon", pid: 1234 }));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("missing test port");
			const url = `http://127.0.0.1:${address.port}`;
			const file = await tempFile();
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file,
				registry: new RemoteRegistry(async () => { throw new Error("unused"); }),
			});
			await expect(ipc.invoke("remotes:add", { label: "mini", url, password: "secret" })).resolves.toBe("online");
			const saved = JSON.parse(await readFile(file, "utf8")).remotes as Array<{ url: string; hostId: string }>;
			expect(saved.find((entry) => entry.url === url)?.hostId).toBe("h_new");
			expect(requests[0]).toEqual({ path: "/api/v1/identity", authorization: undefined });
			expect(requests.filter((request) => request.authorization)).toEqual([
				{ path: "/healthz", authorization: "Bearer secret" },
			]);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("refuses a changed host before sending the saved password", async () => {
		let authenticated = false;
		const server = createServer((request, response) => {
			if (request.headers.authorization) authenticated = true;
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify(request.url === "/api/v1/identity"
				? { hostId: "h_other", apiVersion: 1 }
				: { status: "ok", service: "agent-orchestrator-daemon", pid: 1234 }));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("missing test port");
			const url = `http://127.0.0.1:${address.port}`;
			const file = await tempFile();
			await writeFile(file, JSON.stringify({ remotes: [{ label: "workbox", url, password: "secret", hostId: "h_expected" }] }));
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file,
				registry: new RemoteRegistry(async () => { throw new Error("proxy must not start"); }),
			});
			await expect(ipc.invoke("remotes:connect", url)).rejects.toThrow(/identity|host/i);
			expect(authenticated).toBe(false);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("reports an incompatible host before sending or saving its credential", async () => {
		let authenticated = false;
		const server = createServer((request, response) => {
			if (request.headers.authorization) authenticated = true;
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify({ hostId: "h_new", apiVersion: 2 }));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("missing test port");
			const url = `http://127.0.0.1:${address.port}`;
			const file = await tempFile();
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file,
				registry: new RemoteRegistry(async () => { throw new Error("proxy must not start"); }),
			});
			await expect(ipc.invoke("remotes:add", { label: "new", url, password: "secret" })).resolves.toBe("incompatible");
			expect(authenticated).toBe(false);
			expect((JSON.parse(await readFile(file, "utf8")).remotes as Array<{ url: string }>).some((host) => host.url === url)).toBe(false);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("keeps the real host connected when another saved host points at its URL", async () => {
		const file = await tempFile();
		const url = "http://127.0.0.1:9123";
		await writeFile(file, JSON.stringify({ remotes: [
			{ hostId: "h_a", label: "A", url, password: "a" },
			{ hostId: "h_b", label: "B", url, password: "b" },
		] }));
		const closed = vi.fn().mockResolvedValue(undefined);
		const registry = new RemoteRegistry(async () => ({ base: "http://127.0.0.1:5000/token", previewUrl: (_sessionId, sourceUrl) => sourceUrl, resolvePreviewUrl: (_sessionId, viewedUrl) => viewedUrl, agentBrowserUrl: async () => "", isAgentBrowserUrl: () => false, isRenderUrl: () => false, externalUrl: (url: string) => url, openLoopbackTunnel: async () => { throw new Error("no tunnel"); }, loopbackReach: async () => false, close: closed }));
		await registry.connect({ hostId: "h_b", label: "B", url, password: "b" });
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file, registry, identity: async () => "h_b", probe: async () => "online" });

		await expect(ipc.invoke("remotes:connect", url, "h_a")).rejects.toThrow(/identity changed/);
		await expect(ipc.invoke("remotes:connect", url, "h_b")).resolves.toMatchObject({ hostId: "h_b" });
		expect(closed).not.toHaveBeenCalled();
	});

	it("reports an unreachable new address as offline without changing the saved host", async () => {
		const file = await tempFile();
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, {
			file,
			registry: new RemoteRegistry(async () => { throw new Error("proxy must not start"); }),
			identity: async () => { throw new TypeError("fetch failed"); },
		});

		await expect(ipc.invoke("remotes:update", "http://192.0.2.1:1", { url: "https://new.trycloudflare.com" })).resolves.toBe("offline");
		expect((JSON.parse(await readFile(file, "utf8")).remotes as Array<{ url: string }>)[0].url).toBe("http://192.0.2.1:1");
	});

	it("lists hosts without their passwords", async () => {
		const ipc = fakeIpc();
		registerRemotes(ipc.ipcMain, { file: await tempFile(), registry: new RemoteRegistry(async () => { throw new Error("unused"); }) });
		await expect(ipc.invoke("remotes:list")).resolves.toEqual([{ hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1" }]);
	});

	it("saves a new host only after it answers as a daemon", async () => {
		const ipc = fakeIpc();
		const file = await tempFile();
		const probe = vi.fn().mockResolvedValueOnce("offline" as const).mockResolvedValueOnce("online" as const);
		registerRemotes(ipc.ipcMain, {
			file,
			registry: new RemoteRegistry(async () => { throw new Error("unused"); }),
			probe,
			identity: async () => "h_mini",
		});
		const mini = { label: "mini", url: "http://192.0.2.9:9", password: "m" };

		await expect(ipc.invoke("remotes:add", mini)).resolves.toBe("offline");
		expect(JSON.parse(await readFile(file, "utf8")).remotes).toHaveLength(1);

		await expect(ipc.invoke("remotes:add", mini)).resolves.toBe("online");
		expect(JSON.parse(await readFile(file, "utf8")).remotes).toHaveLength(2);
		expect(JSON.parse(await readFile(file, "utf8")).remotes[1].hostId).toBe("h_mini");
	});

	it("drops the proxy of a removed host", async () => {
		const ipc = fakeIpc();
		const closed = vi.fn().mockResolvedValue(undefined);
		const registry = new RemoteRegistry(async () => ({ base: "http://127.0.0.1:7654/token", previewUrl: (_sessionId, sourceUrl) => sourceUrl, resolvePreviewUrl: (_sessionId, viewedUrl) => viewedUrl, agentBrowserUrl: async () => "", isAgentBrowserUrl: () => false, isRenderUrl: () => false, externalUrl: (url: string) => url, openLoopbackTunnel: async () => { throw new Error("no tunnel"); }, loopbackReach: async () => false, close: closed }));
		await registry.connect({ hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1", password: "old" });
		registerRemotes(ipc.ipcMain, { file: await tempFile(), registry });
		await ipc.invoke("remotes:remove", "http://192.0.2.1:1");
		expect(closed).toHaveBeenCalledOnce();
	});

	describe("device tokens", () => {
		const token = "aod_" + "c".repeat(64);
		const proxy = () => vi.fn(async () => ({ base: "http://127.0.0.1:5000/token", previewUrl: (_sessionId: string, sourceUrl: string) => sourceUrl, resolvePreviewUrl: (_sessionId: string, viewedUrl: string) => viewedUrl, agentBrowserUrl: async () => "", isAgentBrowserUrl: () => false, isRenderUrl: () => false, externalUrl: (url: string) => url, openLoopbackTunnel: async () => { throw new Error("no tunnel"); }, loopbackReach: async () => false, close: async () => {} }));
		const saved = async (file: string) => (JSON.parse(await readFile(file, "utf8")) as { remotes: Array<Record<string, unknown>> }).remotes;
		type Pair = NonNullable<RemotesIpcDeps["pair"]>;

		it.each([
			["a one-time code", "pairing-code" as const, undefined],
			["the pairing password", "password" as const, "typed-secret"],
		])("adds a host with %s and saves this device's own token", async (_name, credential, fallbackPassword) => {
			const file = await tempFile();
			const pair = vi.fn<Pair>(async () => ({ kind: "paired", token, credential }));
			const probe = vi.fn(async () => "online" as const);
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(proxy()), identity: async () => "h_new", probe, pair });
			await expect(ipc.invoke("remotes:add", { label: "New", url: "https://new.example", password: "typed-secret" })).resolves.toBe("online");
			expect(pair).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: "https://new.example", hostId: "h_new" }), "typed-secret", { name: "Test Mac", platform: process.platform });
			expect(probe).toHaveBeenCalledWith(expect.objectContaining({ password: token }));
			expect((await saved(file)).find((entry) => entry.hostId === "h_new")).toEqual({
				hostId: "h_new", label: "New", url: "https://new.example", password: token, ...(fallbackPassword ? { fallbackPassword } : {}),
			});
		});

		it("adds a host without device tokens with the typed password, and saves nothing for a refused one", async () => {
			const file = await tempFile();
			const outcomes: Array<Awaited<ReturnType<Pair>>> = [{ kind: "unsupported" }, { kind: "unauthorized" }];
			const probe = vi.fn(async () => "online" as const);
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(proxy()), identity: async () => "h_new", probe, pair: async () => outcomes.shift()! });
			await expect(ipc.invoke("remotes:add", { label: "New", url: "https://new.example", password: "typed-secret" })).resolves.toBe("online");
			expect((await saved(file)).find((entry) => entry.hostId === "h_new")).toMatchObject({ password: "typed-secret" });
			probe.mockClear();
			await expect(ipc.invoke("remotes:add", { label: "Other", url: "https://other.example", password: "wrong" })).resolves.toBe("unauthorized");
			expect(probe).not.toHaveBeenCalled();
			expect(await saved(file)).toHaveLength(2);
		});

		it("swaps a saved pairing password for this device's own token on connect, keeping the password", async () => {
			const file = await tempFile();
			const pair = vi.fn<Pair>(async () => ({ kind: "paired", token, credential: "password" }));
			const start = proxy();
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(start), identity: async () => "h_workbox", probe: async () => "online", pair });
			await expect(ipc.invoke("remotes:connect", "http://192.0.2.1:1")).resolves.toMatchObject({ hostId: "h_workbox" });
			expect(pair).toHaveBeenCalledExactlyOnceWith(expect.anything(), "old", expect.anything());
			expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ password: token }));
			expect(await saved(file)).toEqual([{ hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1", password: token, fallbackPassword: "old" }]);
			await ipc.invoke("remotes:connect", "http://192.0.2.1:1");
			expect(pair).toHaveBeenCalledOnce();
			expect(start).toHaveBeenCalledOnce();
		});

		it("asks a host without device tokens once, and never swaps under a live connection", async () => {
			const file = await tempFile();
			const outcomes: Array<Awaited<ReturnType<Pair>>> = [{ kind: "offline" }, { kind: "unsupported" }];
			const pair = vi.fn<Pair>(async () => outcomes.shift() ?? { kind: "paired", token, credential: "password" });
			const start = proxy();
			const registry = new RemoteRegistry(start);
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, { file, registry, identity: async () => "h_workbox", probe: async () => "online", pair });
			await ipc.invoke("remotes:connect", "http://192.0.2.1:1");
			expect(pair).toHaveBeenCalledTimes(1);
			// Connected: the new credential would restart the proxy, so no swap.
			await ipc.invoke("remotes:connect", "http://192.0.2.1:1");
			expect(pair).toHaveBeenCalledTimes(1);
			await registry.disconnect("http://192.0.2.1:1");
			await ipc.invoke("remotes:connect", "http://192.0.2.1:1");
			await registry.disconnect("http://192.0.2.1:1");
			await ipc.invoke("remotes:connect", "http://192.0.2.1:1");
			expect(pair).toHaveBeenCalledTimes(2);
			expect(await saved(file)).toMatchObject([{ password: "old" }]);
		});

		it.each([
			["a host that went back to a release without device tokens", "BAD_PASSWORD", "old"],
			["a host that removed this device", "DEVICE_REVOKED", token],
			["a host whose answer could not be read", undefined, token],
		])("handles a refused token from %s", async (_name, code, expectedPassword) => {
			const file = await tempFile();
			await writeFile(file, JSON.stringify({ remotes: [{ hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1", password: token, fallbackPassword: "old" }] }));
			const start = proxy();
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file, registry: new RemoteRegistry(start), identity: async () => "h_workbox",
				probe: async (entry) => entry.password === "old" ? "online" : "unauthorized",
				authErrorCode: async () => code,
			});
			const connected = ipc.invoke("remotes:connect", "http://192.0.2.1:1");
			if (code !== "BAD_PASSWORD") {
				// Removed on purpose: the kept password must not bring the device back.
				await expect(connected).rejects.toThrow(/is unauthorized$/);
				expect(start).not.toHaveBeenCalled();
				expect(await saved(file)).toMatchObject([{ password: token, fallbackPassword: "old" }]);
			} else {
				await expect(connected).resolves.toMatchObject({ hostId: "h_workbox" });
				expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ password: "old" }));
				expect(await saved(file)).toEqual([{ hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1", password: expectedPassword }]);
			}
		});

		it("reuses an issued token when the probe after pairing failed, and saves only an online host", async () => {
			const file = await tempFile();
			const pair = vi.fn<Pair>(async () => ({ kind: "paired", token, credential: "pairing-code" }));
			const answers: RemoteHealth[] = ["offline", "online", "offline", "online"];
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file, registry: new RemoteRegistry(proxy()), identity: async (entry) => entry.url === "https://new.example" ? "h_new" : "h_workbox",
				probe: async () => answers.shift()!, pair,
			});
			await expect(ipc.invoke("remotes:add", { label: "New", url: "https://new.example", password: "Code1234" })).resolves.toBe("offline");
			expect((await saved(file)).find((entry) => entry.hostId === "h_new")).toBeUndefined();
			// The retry sends the spent code again; the token issued for it is used instead.
			await expect(ipc.invoke("remotes:add", { label: "New", url: "https://new.example", password: "Code1234" })).resolves.toBe("online");
			expect((await saved(file)).find((entry) => entry.hostId === "h_new")).toMatchObject({ password: token });
			expect(pair).toHaveBeenCalledOnce();
			await expect(ipc.invoke("remotes:update", "http://192.0.2.1:1", { password: "Code5678" })).resolves.toBe("offline");
			expect((await saved(file)).find((entry) => entry.hostId === "h_workbox")).toMatchObject({ password: "old" });
			await expect(ipc.invoke("remotes:update", "http://192.0.2.1:1", { password: "Code5678" })).resolves.toBe("online");
			expect((await saved(file)).find((entry) => entry.hostId === "h_workbox")).toMatchObject({ password: token });
			expect(pair).toHaveBeenCalledTimes(2);
		});

		it("pairs a newly typed code instead of reusing an earlier attempt's token", async () => {
			const file = await tempFile();
			const pair = vi.fn<Pair>(async () => ({ kind: "paired", token, credential: "pairing-code" }));
			const answers: RemoteHealth[] = ["offline", "online"];
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(proxy()), identity: async () => "h_new", probe: async () => answers.shift()!, pair });
			await expect(ipc.invoke("remotes:add", { label: "New", url: "https://new.example", password: "Code1234" })).resolves.toBe("offline");
			await expect(ipc.invoke("remotes:add", { label: "New", url: "https://new.example", password: "Code5678" })).resolves.toBe("online");
			expect(pair).toHaveBeenLastCalledWith(expect.anything(), "Code5678", expect.anything());
			expect(pair).toHaveBeenCalledTimes(2);
		});

		it("swaps a newly typed code when a saved host is edited", async () => {
			const file = await tempFile();
			const pair = vi.fn<Pair>(async () => ({ kind: "paired", token, credential: "pairing-code" }));
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, { file, registry: new RemoteRegistry(proxy()), identity: async () => "h_workbox", probe: async () => "online", pair });
			await expect(ipc.invoke("remotes:update", "http://192.0.2.1:1", { password: "Code1234" })).resolves.toBe("online");
			expect(pair).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ hostId: "h_workbox" }), "Code1234", expect.anything());
			expect(await saved(file)).toEqual([{ hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1", password: token }]);
			await expect(ipc.invoke("remotes:update", "http://192.0.2.1:1", { label: "renamed" })).resolves.toBe("online");
			expect(pair).toHaveBeenCalledOnce();
		});
	});

	describe("computer use on another computer", () => {
		const daemonAt = (calls: Array<{ url: string; init: RequestInit }>, status = 200, body: unknown = { allowRemote: false, target: { hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1" } }) =>
			(async (url: string | URL | Request, init?: RequestInit) => {
				calls.push({ url: String(url), init: init ?? {} });
				return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
			}) as typeof fetch;

		it("gives the local daemon the saved credential and returns only what the daemon says", async () => {
			const calls: Array<{ url: string; init: RequestInit }> = [];
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				identity: async () => "h_workbox",
				localDaemonBase: () => "http://127.0.0.1:3001",
				daemonFetch: daemonAt(calls),
			});
			const result = await ipc.invoke("remotes:setComputerUseTarget", "h_workbox");
			expect(calls).toHaveLength(1);
			expect(calls[0].url).toBe("http://127.0.0.1:3001/api/v1/computer-use/remote/target");
			expect(calls[0].init.method).toBe("PUT");
			expect(JSON.parse(String(calls[0].init.body))).toEqual({ hostId: "h_workbox", label: "workbox", url: "http://192.0.2.1:1", credential: "old", callerName: "Test Mac" });
			expect(JSON.stringify(result)).not.toContain("old");

			await ipc.invoke("remotes:setComputerUseTarget", "h_workbox", "ao-7");
			expect(JSON.parse(String(calls[1].init.body))).toMatchObject({ hostId: "h_workbox", sessionId: "ao-7" });
		});

		it("refuses a host whose address now answers as another machine, before the daemon gets the credential", async () => {
			const calls: Array<{ url: string; init: RequestInit }> = [];
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				identity: async () => "h_other",
				localDaemonBase: () => "http://127.0.0.1:3001",
				daemonFetch: daemonAt(calls),
			});
			await expect(ipc.invoke("remotes:setComputerUseTarget", "h_workbox")).rejects.toThrow(/Another computer/);
			expect(calls).toHaveLength(0);
		});

		it("refuses a computer that is not a saved host, and this computer itself", async () => {
			const calls: Array<{ url: string; init: RequestInit }> = [];
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				identity: async () => "h_workbox",
				localIdentity: async () => "h_workbox",
				localDaemonBase: () => "http://127.0.0.1:3001",
				daemonFetch: daemonAt(calls),
			});
			await expect(ipc.invoke("remotes:setComputerUseTarget", "h_unknown")).rejects.toThrow(/not one of your remote hosts/);
			await expect(ipc.invoke("remotes:setComputerUseTarget", "h_workbox")).rejects.toThrow(/itself/);
			expect(calls).toHaveLength(0);
		});

		it("passes on the daemon's refusal", async () => {
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				identity: async () => "h_workbox",
				localDaemonBase: () => "http://127.0.0.1:3001",
				daemonFetch: daemonAt([], 400, { code: "COMPUTER_USE_REMOTE_INVALID", message: "url must be the remote host's http or https address." }),
			});
			await expect(ipc.invoke("remotes:setComputerUseTarget", "h_workbox")).rejects.toThrow(/http or https address/);
		});

		// The daemon keeps its own copy of the chosen computer's credential.
		const daemonWithTarget = (calls: Array<{ url: string; init: RequestInit }>, hostId: string | null) =>
			(async (url: string | URL | Request, init?: RequestInit) => {
				calls.push({ url: String(url), init: init ?? {} });
				const body = hostId ? { allowRemote: false, target: { hostId, label: "workbox", url: "http://192.0.2.1:1" }, activity: [] } : { allowRemote: false, activity: [] };
				return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
			}) as typeof fetch;
		const writes = (calls: Array<{ url: string; init: RequestInit }>) => calls.filter((call) => call.init.method === "PUT" || call.init.method === "DELETE");

		it("clears the daemon's target when its host is removed, and leaves another host's", async () => {
			for (const [target, cleared] of [["h_workbox", true], ["h_other", false]] as const) {
				const calls: Array<{ url: string; init: RequestInit }> = [];
				const ipc = fakeIpc();
				registerRemotes(ipc.ipcMain, {
					file: await tempFile(),
					registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
					localDaemonBase: () => "http://127.0.0.1:3001",
					daemonFetch: daemonWithTarget(calls, target),
				});
				await ipc.invoke("remotes:remove", "http://192.0.2.1:1");
				expect(writes(calls).map((call) => [call.init.method, call.url])).toEqual(
					cleared ? [["DELETE", "http://127.0.0.1:3001/api/v1/computer-use/remote/target"]] : [],
				);
			}
		});

		it("sends the daemon the new credential when the chosen host's password changes", async () => {
			const calls: Array<{ url: string; init: RequestInit }> = [];
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				identity: async () => "h_workbox",
				probe: async () => "online",
				localDaemonBase: () => "http://127.0.0.1:3001",
				daemonFetch: daemonWithTarget(calls, "h_workbox"),
			});
			await expect(ipc.invoke("remotes:update", "http://192.0.2.1:1", { password: "new-secret" })).resolves.toBe("online");
			const sent = writes(calls);
			expect(sent).toHaveLength(1);
			expect(sent[0].init.method).toBe("PUT");
			expect(JSON.parse(String(sent[0].init.body))).toMatchObject({ hostId: "h_workbox", credential: "new-secret" });
		});

		it("sends the daemon this device's own token when connect swaps the pairing password for it", async () => {
			const calls: Array<{ url: string; init: RequestInit }> = [];
			const token = "aod_" + "d".repeat(64);
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(vi.fn(async () => ({ base: "http://127.0.0.1:5000/token", previewUrl: (_s: string, u: string) => u, resolvePreviewUrl: (_s: string, u: string) => u, agentBrowserUrl: async () => "", isAgentBrowserUrl: () => false, isRenderUrl: () => false, externalUrl: (u: string) => u, openLoopbackTunnel: async () => { throw new Error("no tunnel"); }, loopbackReach: async () => false, close: async () => {} }))),
				identity: async () => "h_workbox",
				probe: async () => "online",
				pair: async () => ({ kind: "paired", token, credential: "password" }),
				localDaemonBase: () => "http://127.0.0.1:3001",
				daemonFetch: daemonWithTarget(calls, "h_workbox"),
			});
			await ipc.invoke("remotes:connect", "http://192.0.2.1:1");
			const sent = writes(calls);
			expect(sent).toHaveLength(1);
			expect(JSON.parse(String(sent[0].init.body))).toMatchObject({ hostId: "h_workbox", credential: token });
		});

		it("leaves the daemon's copy alone when an edit to the chosen host is not saved because the host is offline", async () => {
			const calls: Array<{ url: string; init: RequestInit }> = [];
			const ipc = fakeIpc();
			registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				identity: async () => "h_workbox",
				probe: async () => "offline",
				localDaemonBase: () => "http://127.0.0.1:3001",
				daemonFetch: daemonWithTarget(calls, "h_workbox"),
			});
			await expect(ipc.invoke("remotes:update", "http://192.0.2.1:1", { password: "new-secret" })).resolves.toBe("offline");
			// The saved host still holds the old credential, as the daemon does.
			expect(writes(calls)).toEqual([]);
		});

		it("brings the daemon's copy up to date when the daemon comes back", async () => {
			const calls: Array<{ url: string; init: RequestInit }> = [];
			let daemonUp = false;
			const ipc = fakeIpc();
			const remotes = registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				identity: async () => "h_workbox",
				probe: async () => "online",
				localDaemonBase: () => (daemonUp ? "http://127.0.0.1:3001" : null),
				daemonFetch: daemonWithTarget(calls, "h_workbox"),
			});
			// Edited while the daemon was down: nothing reached it.
			await ipc.invoke("remotes:update", "http://192.0.2.1:1", { password: "new-secret" });
			expect(calls).toEqual([]);
			daemonUp = true;
			await remotes.syncComputerUseTarget();
			const sent = writes(calls);
			expect(sent).toHaveLength(1);
			expect(JSON.parse(String(sent[0].init.body))).toMatchObject({ hostId: "h_workbox", credential: "new-secret" });
		});

		it("clears the daemon's target when the daemon comes back after its host was removed", async () => {
			const calls: Array<{ url: string; init: RequestInit }> = [];
			let daemonUp = false;
			const ipc = fakeIpc();
			const remotes = registerRemotes(ipc.ipcMain, {
				file: await tempFile(),
				registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
				localDaemonBase: () => (daemonUp ? "http://127.0.0.1:3001" : null),
				daemonFetch: daemonWithTarget(calls, "h_workbox"),
			});
			await ipc.invoke("remotes:remove", "http://192.0.2.1:1");
			expect(calls).toEqual([]);
			daemonUp = true;
			await remotes.syncComputerUseTarget();
			expect(writes(calls).map((call) => call.init.method)).toEqual(["DELETE"]);
		});
	});
});

it.each([
	new ExpectedIpcError("Remote hosts unavailable"),
	new LocalIdentityUnavailableError(),
])("marks expected remotes:list failures even when the subclass has its own code", async (error) => {
	const ipc = fakeIpc();
	registerRemotes(ipc.ipcMain, {
		file: await tempFile(),
		registry: new RemoteRegistry(async () => { throw new Error("must not connect"); }),
		localIdentity: async () => { throw error; },
	});
	await expect(ipc.invoke("remotes:list", true)).resolves.toEqual({ code: error.code, message: error.toString(), expected: true });
	await expect(ipc.invoke("remotes:list")).rejects.toBe(error);
});
