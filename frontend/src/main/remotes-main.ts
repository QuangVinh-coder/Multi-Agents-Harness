import { sentryErrorCode } from "../../../packages/shared/telemetry/ao-error";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { IncompatibleRemoteVersionError, checkHostUpdate, pairDevice, probeRemote, readAuthErrorCode, readHostUpdate, readRemoteIdentity, startHostUpdate, type HostUpdateView, type PairDeviceResult, type RemoteHealth } from "./remote-request";
import { findRemote, removeSavedRemote, toHostViews, updateSavedRemote } from "./remotes-ipc";
import type { RemoteRegistry } from "./remote-registry";
import { DEVICE_TOKEN_PREFIX, addRemote, holdsPairingPassword, readRemotes, updateRemote, type RemoteChanges, type RemoteEntry } from "./remotes-store";
import { captureMainError, ExpectedIpcError } from "./main-error-capture";

// An isolated desktop run must not read or write the real user's credentials.
// Without an override, keep the existing ~/.ao location.
export function remotesFilePath(): string {
	return path.join(process.env.AO_DATA_DIR?.trim() || path.join(os.homedir(), ".ao"), "remotes.json");
}

type RunFile = (file: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string }>;

/** The name other devices list this machine under: macOS's Computer Name
 * ("Dhruv’s Mac mini"), else the host name without its mDNS suffix. */
export async function computerName(
	run: RunFile = promisify(execFile),
	platform: NodeJS.Platform = process.platform,
	hostname: () => string = os.hostname,
): Promise<string> {
	if (platform === "darwin") {
		try {
			const name = (await run("/usr/sbin/scutil", ["--get", "ComputerName"], { timeout: 2_000 })).stdout.trim();
			if (name) return name;
		} catch {
			// No Computer Name set; the host name still identifies the machine.
		}
	}
	return hostname().replace(/\.local$/i, "");
}

// The slice of Electron's ipcMain these handlers need, so tests need no Electron.
type IpcMainLike = {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the listener
	// args must unify Electron's IpcMain (any[]) with a test fake (unknown[]),
	// and `never[]` rejects both; `any[]` here leaks nowhere past registration.
	handle(channel: string, listener: (event: unknown, ...args: any[]) => Promise<unknown>): void;
};

export type RemotesIpcDeps = {
	file: string;
	registry: RemoteRegistry;
	localIdentity: () => Promise<string | null>;
	/** The local daemon's loopback address, or null while it is not ready. */
	localDaemonBase?: () => string | null;
	/** Sends a request to the local daemon; injectable for tests. */
	daemonFetch?: typeof fetch;
	probe?: (entry: RemoteEntry) => Promise<RemoteHealth>;
	identity?: (entry: Pick<RemoteEntry, "url">) => Promise<string>;
	pair?: (entry: Pick<RemoteEntry, "url" | "hostId">, secret: string, device: { name: string; platform: string }) => Promise<PairDeviceResult>;
	authErrorCode?: (entry: RemoteEntry) => Promise<string | undefined>;
	deviceName?: () => Promise<string>;
	hostUpdate?: { read: (entry: RemoteEntry) => Promise<HostUpdateView | null>; start: (entry: RemoteEntry, version?: string) => Promise<HostUpdateView | null>; check: (entry: RemoteEntry) => Promise<string> };
};

export type RemotesIpc = {
	/**
	 * Brings the daemon's copy of the chosen computer up to date with the saved
	 * host: its current credential, or no target when the host is gone. Call
	 * whenever the daemon becomes ready, since changes made while it was down
	 * never reached it.
	 */
	syncComputerUseTarget: () => Promise<void>;
};

export class LocalIdentityUnavailableError extends ExpectedIpcError {
	override readonly code: string = "LOCAL_IDENTITY_UNAVAILABLE_ERROR";
	constructor() { super("Local Orchestrator identity is unavailable; remote connection is offline"); }
}

/**
 * Saved AO daemons in ~/.ao/remotes.json. Everything the renderer receives back
 * is password-free (see remotes-ipc.ts); a password only travels renderer -> main
 * when the user adds or edits one.
 */
export function registerRemotesIpc(
	ipcMain: IpcMainLike,
	{
		file, registry, localIdentity,
		probe = probeRemote, identity = readRemoteIdentity, pair = pairDevice, authErrorCode = readAuthErrorCode, deviceName = computerName,
		localDaemonBase = () => null, daemonFetch = fetch,
		hostUpdate = { read: readHostUpdate, start: startHostUpdate, check: checkHostUpdate },
	}: RemotesIpcDeps,
): RemotesIpc {
	const disconnect = (url: string) => registry.disconnect(url);
	const refuseSelf = (hostId: string | undefined, localHostId: string | null) => {
		if (localHostId && hostId === localHostId) throw new ExpectedIpcError("This Orchestrator installation is already available locally; a remote connection to itself is not allowed.");
	};
	const requireLocalIdentity = async () => {
		const hostId = await localIdentity();
		if (!hostId) throw new LocalIdentityUnavailableError();
		return hostId;
	};
	const checkConnectionContext = async (localHostId: string) => {
		const currentLocalHostId = await localIdentity();
		if (!currentLocalHostId) throw new LocalIdentityUnavailableError();
		if (currentLocalHostId !== localHostId) throw new ExpectedIpcError("Local Orchestrator identity changed; remote connection is offline");
	};
	const checkedProbe = async (entry: RemoteEntry): Promise<RemoteHealth> => {
		if (!entry.hostId) throw new ExpectedIpcError("remote host must be paired again to record its identity");
		const localHostId = await requireLocalIdentity();
		refuseSelf(entry.hostId, localHostId);
		let actual: string;
		try {
			actual = await identity(entry);
		} catch (error) {
			if (error instanceof IncompatibleRemoteVersionError) return "incompatible";
			return "offline";
		}
		refuseSelf(actual, localHostId);
		if (actual !== entry.hostId) throw new ExpectedIpcError(`remote host identity changed for ${entry.url}; connection refused`);
		await checkConnectionContext(localHostId);
		const health = await probe(entry);
		await checkConnectionContext(localHostId);
		return health;
	};
	const askAgainAt = new Map<string, number>();
	const ASK_AGAIN_MS = 60 * 60_000;
	// A password is kept as the fallback; a spent pairing code is not.
	const pairOwnToken = async (entry: RemoteEntry): Promise<{ entry: RemoteEntry; result: PairDeviceResult["kind"] }> => {
		const result = await pair(entry, entry.password, { name: await deviceName(), platform: process.platform });
		if (result.kind === "unsupported" && entry.hostId) askAgainAt.set(entry.hostId, Date.now() + ASK_AGAIN_MS);
		if (result.kind !== "paired") return { entry, result: result.kind };
		const { sealedPassword: _sealed, accountToken: _account, ...kept } = entry;
		return {
			entry: { ...kept, password: result.token, fallbackPassword: result.credential === "password" ? entry.password : undefined },
			result: "paired",
		};
	};
	// A token issued for an add or edit whose probe then failed, by host.
	// The code it replaced is spent, so a retry with the same code uses the token. In memory only.
	const unsaved = new Map<string, { typed: string } & Pick<RemoteEntry, "password" | "fallbackPassword">>();
	const pairOrReuse = async (typed: RemoteEntry) => {
		const kept = typed.hostId ? unsaved.get(typed.hostId) : undefined;
		if (kept?.typed !== typed.password) return pairOwnToken(typed);
		return { entry: { ...typed, password: kept.password, fallbackPassword: kept.fallbackPassword }, result: "paired" as const };
	};
	const remember = (typed: RemoteEntry, paired: Awaited<ReturnType<typeof pairOwnToken>>, health: RemoteHealth) => {
		if (!typed.hostId) return;
		if (paired.result === "paired" && health !== "online" && health !== "unauthorized") {
			unsaved.set(typed.hostId, { typed: typed.password, password: paired.entry.password, fallbackPassword: paired.entry.fallbackPassword });
		} else {
			unsaved.delete(typed.hostId);
		}
	};
	// Keep edits and connects ordered so an update cannot leave a stale proxy.
	// ponytail: one queue includes network probes; split by host if five-host setup is too slow.
	let pending: Promise<void> = Promise.resolve();
	const ordered = <T>(operation: () => Promise<T>): Promise<T> => {
		const result = pending.then(operation, operation);
		pending = result.then(() => undefined, () => undefined);
		return result;
	};
	const savedHost = async (hostId: string | undefined) =>
		hostId ? (await readRemotes(file)).find((entry) => entry.hostId === hostId) : undefined;
	// The local daemon keeps its own copy of the chosen computer's credential
	// for "Run computer use on". Removing that host or changing its address or
	// credential must not leave agents driving it with the old one, so each of
	// those updates or clears the daemon's copy.
	const putComputerUseTarget = async (base: string, entry: RemoteEntry, sessionId?: string) => daemonFetch(`${base}/api/v1/computer-use/remote/target`, {
		method: "PUT",
		redirect: "error",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ hostId: entry.hostId, label: entry.label, url: entry.url, credential: entry.password, callerName: await deviceName(), ...(sessionId ? { sessionId } : {}) }),
		signal: AbortSignal.timeout(8_000),
	});
	const clearComputerUseTarget = async (base: string) => {
		const response = await daemonFetch(`${base}/api/v1/computer-use/remote/target`, { method: "DELETE", redirect: "error", signal: AbortSignal.timeout(8_000) });
		if (!response.ok) throw new Error(`clearing the computer-use target failed (${response.status})`);
	};
	const daemonComputerUseTarget = async (base: string): Promise<string | undefined> => {
		const response = await daemonFetch(`${base}/api/v1/computer-use/remote`, { redirect: "error", signal: AbortSignal.timeout(8_000) });
		if (!response.ok) return undefined;
		const body = await response.json().catch(() => ({})) as { target?: { hostId?: string } };
		return body.target?.hostId;
	};
	/** Sends entry's credential to the daemon, or clears its target without one, when its target is hostId. Best effort. */
	const refreshComputerUseTarget = async (hostId: string | undefined, entry?: RemoteEntry) => {
		if (!hostId) return;
		const base = localDaemonBase();
		if (!base) return;
		try {
			if (await daemonComputerUseTarget(base) !== hostId) return;
			if (entry?.password && (await putComputerUseTarget(base, entry)).ok) return;
			await clearComputerUseTarget(base);
		} catch (error) {
			console.warn("[remotes] could not update the computer-use target", error);
		}
	};
	const syncComputerUseTarget = async () => {
		const base = localDaemonBase();
		if (!base) return;
		try {
			const hostId = await daemonComputerUseTarget(base);
			if (!hostId) return;
			const entries = await readRemotes(file);
			const entry = entries.find((item) => item.hostId === hostId);
			if (entry?.password && (await putComputerUseTarget(base, entry)).ok) return;
			await clearComputerUseTarget(base);
		} catch (error) {
			console.warn("[remotes] could not sync the computer-use target", error);
		}
	};

	ipcMain.handle("remotes:list", (_event, includeErrorCode?: true) => ordered(async () => {
		try {
			const localHostId = await localIdentity();
			const entries = await readRemotes(file);
			return toHostViews(entries.filter((entry) => !localHostId || entry.hostId !== localHostId));
		} catch (error) {
			// Electron only serializes the message of an IPC rejection. Send
			// coded failures as a structured result for the renderer bridge.
			const code = includeErrorCode === true ? sentryErrorCode(error) : undefined;
			if (!code || !(error instanceof Error)) throw error;
			captureMainError({ category: "ipc", reason: "handler", detail: "channel:remotes:list", error });
			return { code, message: error.toString(), ...(error instanceof ExpectedIpcError ? { expected: true } : {}) };
		}
	}));
	ipcMain.handle("remotes:add", async (_event, input: RemoteEntry) => ordered(async () => {
		const localHostId = await requireLocalIdentity();
		refuseSelf(input.hostId, localHostId);
		// Probe before saving: a host that never answered is worse than no host,
		// because it looks configured.
		let hostId: string;
		try {
			hostId = await identity(input);
		} catch (error) {
			if (error instanceof IncompatibleRemoteVersionError) return "incompatible" as RemoteHealth;
			return "offline" as RemoteHealth;
		}
		refuseSelf(hostId, localHostId);
		const typed: RemoteEntry = { label: input.label, url: input.url, password: input.password, hostId };
		await checkConnectionContext(localHostId);
		const paired = await pairOrReuse(typed);
		if (paired.result === "unauthorized") return "unauthorized" as RemoteHealth;
		const entry = paired.entry;
		const health = await checkedProbe(entry);
		remember(typed, paired, health);
		if (health === "online") {
			const previous = (await readRemotes(file)).find((saved) => saved.hostId === hostId);
			await addRemote(file, entry);
			if (previous && previous.url !== entry.url) await disconnect(previous.url);
			await disconnect(entry.url);
		}
		return health;
	}));
	ipcMain.handle("remotes:update", async (_event, url: string, changes: RemoteChanges) => ordered(async () => {
		const current = (await readRemotes(file)).find((entry) => entry.url === url);
		if (!current) throw new ExpectedIpcError("Host is not saved.");
		const editable: RemoteChanges = { label: changes.label, url: changes.url, password: changes.password };
		if (editable.password !== undefined) {
			const typed: RemoteEntry = { ...current, url: editable.url ?? url, password: editable.password, fallbackPassword: undefined, sealedFallbackPassword: undefined };
			const localHostId = await requireLocalIdentity();
			refuseSelf(typed.hostId, localHostId);
			let actual: string;
			try {
				actual = await identity(typed);
			} catch (error) {
				return error instanceof IncompatibleRemoteVersionError ? "incompatible" : "offline";
			}
			refuseSelf(actual, localHostId);
			if (typed.hostId && actual !== typed.hostId) throw new ExpectedIpcError(`remote host identity changed for ${typed.url}; connection refused`);
			await checkConnectionContext(localHostId);
			const paired = await pairOrReuse(typed);
			if (paired.result === "unauthorized") return "unauthorized";
			editable.password = paired.entry.password;
			editable.fallbackPassword = paired.entry.fallbackPassword;
			const health = await updateSavedRemote(file, url, editable, disconnect, (entry) => checkedProbe(entry));
			remember(typed, paired, health);
			// Only an edit the host answered is saved, so only then can the
			// daemon's copy be out of date.
			if (health === "online") await refreshComputerUseTarget(current.hostId, await savedHost(current.hostId));
			return health;
		}
		const health = await updateSavedRemote(file, url, editable, disconnect, (entry) => checkedProbe(entry));
		if (health === "online") await refreshComputerUseTarget(current.hostId, await savedHost(current.hostId));
		return health;
	}));
	ipcMain.handle("remotes:remove", async (_event, url: string) => ordered(async () => {
		const removed = (await readRemotes(file)).find((entry) => entry.url === url);
		if (!removed) throw new ExpectedIpcError("Host is not saved.");
		await removeSavedRemote(file, url, disconnect);
		await refreshComputerUseTarget(removed.hostId);
	}));
	ipcMain.handle("remotes:connect", async (_event, url: string, hostId?: string) => ordered(async () => {
		const entry = await findRemote(file, url, hostId);
		const localHostId = await localIdentity();
		refuseSelf(entry.hostId, localHostId);
		// A local restart must not retire an already verified, unchanged remote proxy.
		if (!localHostId) {
			const connected = registry.connected(entry);
			if (connected) return connected;
			throw new LocalIdentityUnavailableError();
		}
		let health: RemoteHealth;
		try { health = await checkedProbe(entry); }
		catch (error) {
			const connected = registry.connected(entry);
			if (error instanceof LocalIdentityUnavailableError && connected) return connected;
			throw error;
		}
		let current = entry;
		// Only a release without device tokens, as after a rollback, refuses a token with
		// BAD_PASSWORD; the kept password works there. Any other answer, or none, keeps it out.
		if (health === "unauthorized" && current.fallbackPassword && current.password.startsWith(DEVICE_TOKEN_PREFIX)
			&& await authErrorCode(current) === "BAD_PASSWORD") {
			const previous: RemoteEntry = { ...current, password: current.fallbackPassword, fallbackPassword: undefined };
			if (await checkedProbe(previous) === "online") {
				current = await updateRemote(file, url, { password: previous.password });
				health = "online";
			}
		}
		if (health !== "online") throw new ExpectedIpcError(`host ${url} is ${health}`);
		// Swap a pairing password for this device's own token, but never under a
		// live connection: the new credential restarts the host's proxy.
		if (holdsPairingPassword(current) && !registry.connected(current) && Date.now() >= (askAgainAt.get(current.hostId ?? "") ?? 0)) {
			const paired = await pairOwnToken(current);
			if (paired.result === "paired") {
				current = await updateRemote(file, url, { password: paired.entry.password, fallbackPassword: paired.entry.fallbackPassword });
			}
		}
		if (current.password !== entry.password) await refreshComputerUseTarget(current.hostId, current);
		return registry.connect(current);
	}));
	// "Run computer use on": the local daemon forwards this computer's
	// computer-use calls to the chosen machine, so it needs the credential this
	// desktop holds for it. It goes from here straight to the daemon's
	// loopback-only route; the renderer only ever names the machine. A session
	// ID names the chat it was chosen from, which moves to it.
	ipcMain.handle("remotes:setComputerUseTarget", async (_event, hostId: string, sessionId?: unknown) => ordered(async () => {
		const entry = (await readRemotes(file)).find((saved) => saved.hostId === hostId);
		if (!entry?.hostId) throw new ExpectedIpcError("That computer is not one of your remote hosts.");
		if (!entry.password) throw new ExpectedIpcError(`Connect to ${entry.label} again before running computer use on it.`);
		const localHostId = await requireLocalIdentity();
		refuseSelf(entry.hostId, localHostId);
		let actual: string;
		try {
			actual = await identity(entry);
		} catch {
			throw new ExpectedIpcError(`${entry.label} did not answer. Check that it is on and Orchestrator is running there.`);
		}
		if (actual !== entry.hostId) throw new ExpectedIpcError(`Another computer now answers at ${entry.label}'s address; connection refused.`);
		await checkConnectionContext(localHostId);
		const base = localDaemonBase();
		if (!base) throw new LocalIdentityUnavailableError();
		const response = await putComputerUseTarget(base, entry, typeof sessionId === "string" && sessionId ? sessionId : undefined);
		const body = await response.json().catch(() => ({})) as { message?: string };
		if (!response.ok) throw new ExpectedIpcError(body.message || `Orchestrator could not save the computer (${response.status}).`);
		return body;
	}));
	const updatableHost = async (url: string) => {
		const entry = (await readRemotes(file)).find((saved) => saved.url === url);
		if (!entry?.hostId) throw new ExpectedIpcError("Host is not saved.");
		const localHostId = await requireLocalIdentity();
		refuseSelf(entry.hostId, localHostId);
		let actual: string | undefined;
		try { actual = await identity(entry); }
		catch (error) {
			if (!(error instanceof IncompatibleRemoteVersionError)) return null;
			actual = error.hostId;
		}
		if (actual !== entry.hostId) throw new ExpectedIpcError(`remote host identity changed for ${entry.url}; connection refused`);
		await checkConnectionContext(localHostId);
		return entry;
	};
	ipcMain.handle("remotes:hostUpdate", async (_event, url: string) => {
		const entry = await updatableHost(url);
		return entry ? hostUpdate.read(entry) : null;
	});
	ipcMain.handle("remotes:checkHostUpdate", async (_event, url: string) => {
		const entry = await updatableHost(url);
		if (!entry) throw new ExpectedIpcError(`host ${url} is offline`);
		try { return await hostUpdate.check(entry); }
		catch (error) { throw new ExpectedIpcError(error instanceof Error ? error.message : String(error)); }
	});
	ipcMain.handle("remotes:startHostUpdate", async (_event, url: string, version?: string) => {
		const entry = await updatableHost(url);
		if (!entry) throw new ExpectedIpcError(`host ${url} is offline`);
		try { return await hostUpdate.start(entry, typeof version === "string" && version ? version : undefined); }
		catch (error) { throw new ExpectedIpcError(error instanceof Error ? error.message : String(error)); }
	});
	ipcMain.handle("remotes:disconnect", async (_event, url: string) => ordered(() => disconnect(url)));
	ipcMain.handle("remotes:computerName", () => computerName());
	ipcMain.handle("remotes:previewUrl", async (_event, hostId: string, sessionId: string, sourceUrl: string) => {
		refuseSelf(hostId, await localIdentity());
		return registry.previewUrl(hostId, sessionId, sourceUrl);
	});
	ipcMain.handle("remotes:agentBrowserUrl", async (_event, hostId: string, sessionId: string) => {
		return registry.agentBrowserUrl(hostId, sessionId);
	});
	ipcMain.handle("remotes:resolvePreviewUrl", async (_event, hostId: string, sessionId: string, viewedUrl: string) => {
		refuseSelf(hostId, await localIdentity());
		return registry.resolvePreviewUrl(hostId, sessionId, viewedUrl);
	});
	ipcMain.handle("remotes:externalUrl", async (_event, hostId: string, url: string) => {
		refuseSelf(hostId, await localIdentity());
		return registry.externalUrl(hostId, url);
	});
	ipcMain.handle("remotes:loopbackReach", async (_event, hostId: string) => {
		return registry.loopbackReach(hostId);
	});

	return {
		syncComputerUseTarget: () => ordered(syncComputerUseTarget),
	};
}
