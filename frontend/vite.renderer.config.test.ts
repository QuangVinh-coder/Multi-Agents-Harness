// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARTIFACT_SNAPSHOT_SCHEME } from "./src/shared/artifact-snapshot";
import { contentSecurityPolicy, inlineScriptHashes } from "./vite.renderer.config";

describe("packaged renderer CSP", () => {
	it.each(["build", "serve"] as const)("allows media from the app and loopback preview origins in %s", (mode) => {
		expect(contentSecurityPolicy(mode).split("; ").filter((directive) => directive.startsWith("media-src")))
			.toEqual(["media-src 'self' blob: http://127.0.0.1:* http://*.localhost:*"]);
	});

	// A just-sent attachment's tile draws from the composer's object URL. Without
	// blob: the packaged app blocked it and the tile showed only its alt text.
	it.each(["img-src", "media-src", "connect-src"])("lets just-sent attachments load from object URLs in %s", (name) => {
		const directive = contentSecurityPolicy("build")
			.split("; ")
			.find((candidate) => candidate.startsWith(`${name} `));
		expect(directive?.split(" ")).toContain("blob:");
	});

	it("keeps images to the app, data:, blob:, loopback, https and the cached-preview scheme", () => {
		expect(contentSecurityPolicy("build").split("; ").filter((directive) => directive.startsWith("img-src")))
			.toEqual(["img-src 'self' data: blob: http://127.0.0.1:* http://*.localhost:* https: ao-artifact-preview:"]);
	});

	it("lets gallery cards load cached artifact previews, in the build and in serve mode", () => {
		// The dev app has no CSP at all, so only this test notices the scheme being dropped.
		for (const mode of ["build", "serve"] as const) {
			const imgSrc = contentSecurityPolicy(mode).split("; ").find((directive) => directive.startsWith("img-src "));
			expect(imgSrc?.split(" ")).toContain(`${ARTIFACT_SNAPSHOT_SCHEME}:`);
		}
	});

	it("frames agent renders from the loopback daemon only", () => {
		const frameSrc = contentSecurityPolicy("build")
			.split("; ")
			.filter((directive) => directive.startsWith("frame-src"));
		expect(frameSrc).toEqual([
			"frame-src 'self' http://127.0.0.1:* http://*.localhost:*",
		]);
	});

	it("lets chat image copy and save fetch data: images", () => {
		const connectSrc = contentSecurityPolicy("build")
			.split("; ")
			.find((directive) => directive.startsWith("connect-src"));
		expect(connectSrc?.split(" ")).toContain("data:");
	});

	it("hashes only inline scripts and adds them to script-src without unsafe-inline", () => {
		const html = '<script type="module" src="/assets/main.js"></script><script>window.__boot=1;</script>';
		const hashes = inlineScriptHashes(html);
		expect(hashes).toHaveLength(1);
		expect(hashes[0]).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/);

		const scriptSrc = contentSecurityPolicy("build", hashes)
			.split("; ")
			.find((directive) => directive.startsWith("script-src "));
		expect(scriptSrc).toBe(`script-src 'self' 'wasm-unsafe-eval' ${hashes[0]}`);
		expect(scriptSrc).not.toContain("'unsafe-inline'");
	});

	it("hashes the inline startup theme script in index.html", () => {
		const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
		const hashes = inlineScriptHashes(html);
		expect(hashes).toHaveLength(1);
		expect(hashes[0]).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/);
	});
});

// dev:web and the e2e suite once proxied to the installed app's daemon on
// 127.0.0.1:3001 by default and read the user's real data (#9600).
describe("dev server daemon proxy", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetModules();
	});

	type ServerConfig = { server?: { proxy?: Record<string, { target?: string; ws?: boolean }> }; plugins?: unknown[] };
	// The static import above already evaluated the config; re-read it with this test's env.
	const loadConfig = async () => {
		vi.resetModules();
		return (await import("./vite.renderer.config")).default as ServerConfig;
	};
	const pluginNames = (config: ServerConfig) =>
		(config.plugins ?? []).flat(Infinity).map((plugin) => (plugin as { name?: string } | null)?.name);

	it("proxies nowhere without AO_DEV_API_TARGET", async () => {
		vi.stubEnv("AO_DEV_API_TARGET", undefined as unknown as string);
		const config = await loadConfig();
		expect(config.server?.proxy).toEqual({});
		expect(JSON.stringify(config.server)).not.toContain("3001");
		expect(pluginNames(config)).toContain("ao-dev-api-without-target");
	});

	it("proxies /api and /mux to AO_DEV_API_TARGET", async () => {
		vi.stubEnv("AO_DEV_API_TARGET", "http://127.0.0.1:3999");
		const config = await loadConfig();
		expect(config.server?.proxy?.["/api"]?.target).toBe("http://127.0.0.1:3999");
		expect(config.server?.proxy?.["/mux"]).toMatchObject({ target: "http://127.0.0.1:3999", ws: true });
		expect(pluginNames(config)).not.toContain("ao-dev-api-without-target");
	});
});
