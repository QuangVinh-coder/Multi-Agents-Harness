import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
	const HOST_ID = "h_6f1c2b9e-0d4a-4c1e-9b7a-3f2d1e0c9b8a";
	const TUNNEL = "quiet-river.trycloudflare.com";
	const TAILNET = "mac.tail1234.ts.net";
	const daemon = {
		enabled: false,
		password: "",
		noPublicTunnel: false,
		useTailscale: false,
		connector: true,
		tunnelHost: "",
		tunnelError: "",
		readsUntilTunnel: 0,
		passwordsIssued: 0,
		downloadReads: 0,
	};
	const log: string[] = [];
	const snapshot = () => {
		const ready = daemon.enabled && daemon.tunnelHost !== "";
		return {
			enabled: daemon.enabled,
			loopbackOnly: false,
			noPublicTunnel: daemon.noPublicTunnel,
			useTailscale: daemon.useTailscale,
			endpoints: daemon.enabled
				? [
					{ kind: "lan", host: "192.168.1.20", port: 3011, secure: false },
					...(ready ? [{ kind: "tunnel", host: daemon.tunnelHost, port: 443, secure: true }] : []),
				]
				: [],
			hostId: HOST_ID,
			tunnel: {
				supported: daemon.connector,
				installing: !daemon.connector && daemon.downloadReads > 0,
				running: daemon.enabled && daemon.connector && !daemon.noPublicTunnel,
				ready,
				hostname: ready ? daemon.tunnelHost : "",
				location: "",
				lastError: daemon.tunnelError,
			},
			host: "192.168.1.20",
			tailscaleHost: "",
			port: daemon.enabled ? 3011 : 0,
			password: daemon.enabled ? daemon.password : "",
			warning: "Traffic on this connection is not encrypted. Only use it on a network you trust.",
			securePairing: { enabled: daemon.useTailscale, available: daemon.useTailscale, active: daemon.enabled && daemon.useTailscale, host: daemon.useTailscale ? TAILNET : "", port: daemon.enabled && daemon.useTailscale ? 443 : 0, reason: "" },
			keepAwake: { supported: true, enabled: false, active: false, hasBattery: false },
		};
	};
	const readStatus = () => {
		if (daemon.downloadReads > 0 && --daemon.downloadReads === 0) daemon.connector = true;
		if (daemon.enabled && daemon.connector && !daemon.noPublicTunnel && !daemon.tunnelError && !daemon.tunnelHost) {
			if (daemon.readsUntilTunnel > 0) daemon.readsUntilTunnel--;
			else daemon.tunnelHost = TUNNEL;
		}
		return snapshot();
	};
	const post = (path: string, init?: { headers?: Record<string, string>; body?: { enabled?: boolean } }) => {
		log.push(path);
		switch (path) {
			case "/api/v1/mobile/enable":
				daemon.enabled = true;
				daemon.password = `pw-${++daemon.passwordsIssued}`;
				daemon.noPublicTunnel = daemon.useTailscale;
				return { data: snapshot() };
			case "/api/v1/mobile/remote-access":
				if (daemon.enabled) daemon.noPublicTunnel = false;
				return { data: snapshot() };
			case "/api/v1/mobile/enable-lan-only":
				daemon.tunnelHost = "";
				if (!daemon.enabled) {
					daemon.enabled = true;
					daemon.password = `pw-${++daemon.passwordsIssued}`;
				}
				daemon.noPublicTunnel = true;
				return { data: snapshot() };
			case "/api/v1/mobile/tailscale":
				daemon.useTailscale = init?.body?.enabled === true;
				daemon.noPublicTunnel = daemon.useTailscale;
				if (daemon.useTailscale) daemon.tunnelHost = "";
				return { data: snapshot() };
			case "/api/v1/mobile/disable":
				daemon.enabled = false;
				daemon.tunnelHost = "";
				return { data: undefined };
			default:
				return { error: { error: { code: "not_found", message: `unexpected POST ${path}` } } };
		}
	};
	return { HOST_ID, TUNNEL, TAILNET, daemon, log, readStatus, post };
});

vi.mock("../../lib/api-client", () => ({
	apiClient: {
		GET: vi.fn(async (path: string) => {
			if (path === "/api/v1/mobile/status") return { data: fake.readStatus() };
			if (path === "/api/v1/system/install/{target}") return { data: { target: "cloudflared", status: fake.daemon.downloadReads > 0 ? "running" : "idle" } };
			return { error: { error: { message: `unexpected GET ${path}` } } };
		}),
		POST: vi.fn(async (path: string, init?: { headers?: Record<string, string>; body?: { enabled?: boolean } }) => fake.post(path, init)),
	},
	apiErrorMessage: (error: unknown) => (error as { error?: { message?: string } } | undefined)?.error?.message ?? "Request failed",
}));

import { TooltipProvider } from "../ui/tooltip";
import { ThisComputerAccess } from "./ThisComputerAccess";

const SWITCH = { name: "Allow access from your devices" };

const renderAccess = () =>
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<TooltipProvider>
				<ThisComputerAccess />
			</TooltipProvider>
		</QueryClientProvider>,
	);

async function readySwitch() {
	const toggle = await screen.findByRole("switch", SWITCH);
	await waitFor(() => expect(toggle).toBeEnabled());
	return toggle;
}

afterEach(() => {
	vi.useRealTimers();
	Object.assign(fake.daemon, { enabled: false, password: "", noPublicTunnel: false, useTailscale: false, connector: true, tunnelHost: "", tunnelError: "", readsUntilTunnel: 0, passwordsIssued: 0, downloadReads: 0 });
	fake.log.length = 0;
});

it("shows Use Tailscale switch, and turning it on keeps access on", async () => {
	Object.assign(fake.daemon, { enabled: true, password: "pw-1" });
	renderAccess();
	const access = await readySwitch();
	await waitFor(() => expect(access).toHaveAttribute("aria-checked", "true"));
	const tailscale = await screen.findByRole("switch", { name: "Use Tailscale" });
	expect(tailscale).toHaveAttribute("aria-checked", "false");

	fireEvent.click(tailscale);

	await waitFor(() => expect(tailscale).toHaveAttribute("aria-checked", "true"));
	expect(access).toHaveAttribute("aria-checked", "true");
	expect(fake.log).toContain("/api/v1/mobile/tailscale");
});

it("turns on remote access via Tailscale without starting a public tunnel", async () => {
	Object.assign(fake.daemon, { useTailscale: true, noPublicTunnel: true });
	renderAccess();
	const toggle = await readySwitch();

	fireEvent.click(toggle);

	await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
	expect(fake.log).not.toContain("/api/v1/mobile/remote-access");
	expect(fake.daemon.tunnelHost).toBe("");
});

it("enables remote access and starts its tunnel", async () => {
	renderAccess();
	const toggle = await readySwitch();
	expect(toggle).toHaveAttribute("aria-checked", "false");

	fireEvent.click(toggle);

	await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
	expect(fake.daemon.tunnelHost).toBe(fake.TUNNEL);
	expect(fake.log).toEqual(["/api/v1/mobile/enable", "/api/v1/mobile/remote-access"]);
});

it("keeps a paired phone's password by starting remote access instead of re-enabling", async () => {
	Object.assign(fake.daemon, { enabled: true, password: "pw-phone", noPublicTunnel: true });
	renderAccess();
	fireEvent.click(await readySwitch());

	await waitFor(() => expect(fake.daemon.tunnelHost).toBe(fake.TUNNEL));
	expect(fake.log).not.toContain("/api/v1/mobile/enable");
	expect(fake.daemon.password).toBe("pw-phone");
});

it("gives up with an error when the tunnel never gets an address", async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	fake.daemon.readsUntilTunnel = Number.POSITIVE_INFINITY;
	renderAccess();
	const toggle = await readySwitch();
	fireEvent.click(toggle);
	expect(await screen.findByText("Starting remote access…")).toBeVisible();

	await act(async () => {
		await vi.advanceTimersByTimeAsync(120_000);
	});

	expect(await screen.findByRole("alert")).toBeVisible();
	expect(toggle).toHaveAttribute("aria-checked", "false");
	expect(fake.daemon.enabled).toBe(false);
});

it("turns off by disabling remote access", async () => {
	Object.assign(fake.daemon, { enabled: true, password: "pw-1", tunnelHost: fake.TUNNEL });
	renderAccess();
	const toggle = await readySwitch();
	await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));

	fireEvent.click(toggle);

	await waitFor(() => expect(fake.daemon.enabled).toBe(false));
	await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
});

it("offers to install cloudflared when there is no connector", async () => {
	fake.daemon.connector = false;
	renderAccess();
	const toggle = await readySwitch();
	fireEvent.click(toggle);

	expect(await screen.findByRole("button", { name: "Install cloudflared" })).toBeVisible();
	await waitFor(() => expect(fake.daemon.enabled).toBe(false));
	await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
});
