import { describe, expect, it } from "vitest";
import {
	automationPromptLengthBucket,
	buildTelemetryContext,
	claimUpdateFailure,
	clearCheckUpdateFailures,
	clearUpdateFailures,
	isDeniedEvent,
	postHogEventName,
	releaseChannelFrom,
	reserveCapture,
	reserveDailyActiveCapture,
	reserveRouteViewCapture,
	routeSurface,
	sanitizePostHogEvent,
	sanitizeRendererExceptionProperties,
	sanitizeRendererProperties,
	sanitizeReplayRequestName,
	setDisabledEventsForTest,
	startDailyActiveHeartbeat,
	versionChannelFrom,
	withTelemetryContext,
} from "./telemetry";

function memoryStorage(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => {
			values.set(key, value);
		},
	};
}

describe("telemetry pure helpers", () => {
	it("maps route surfaces and prompt size buckets", () => {
		expect(routeSurface("/")).toBe("home");
		expect(routeSurface("/settings")).toBe("global_settings");
		expect(routeSurface("/projects/p1")).toBe("project_board");
		expect(routeSurface("/projects/p1/settings")).toBe("project_settings");
		expect(routeSurface("/projects/p1/sessions/s1")).toBe("session_detail");
		expect(routeSurface("/sessions/s1")).toBe("session_detail");
		expect(routeSurface("/automations")).toBe("automations");
		expect(routeSurface("/artifacts")).toBe("artifacts");
		expect(routeSurface("/unknown")).toBe("other");

		expect(automationPromptLengthBucket("short")).toBe("xs");
		expect(automationPromptLengthBucket("a".repeat(120))).toBe("s");
		expect(automationPromptLengthBucket("a".repeat(400))).toBe("m");
		expect(automationPromptLengthBucket("a".repeat(1200))).toBe("l");
		expect(automationPromptLengthBucket("a".repeat(2500))).toBe("xl");
	});

	it("resolves release and version channels and context", () => {
		expect(releaseChannelFrom({ channel: "latest" })).toBe("stable");
		expect(releaseChannelFrom({ channel: "nightly" })).toBe("nightly");
		expect(releaseChannelFrom({ feature: "pr-1" })).toBe("feature");
		expect(releaseChannelFrom(null)).toBe("unknown");

		expect(versionChannelFrom("1.2.3")).toBe("stable");
		expect(versionChannelFrom("1.2.3-nightly.20260101")).toBe("nightly");
		expect(versionChannelFrom("1.2.3-rc.1")).toBe("rc");
		expect(versionChannelFrom("")).toBe("unknown");

		const ctx = buildTelemetryContext("1.2.3", "win32", "stable");
		expect(ctx).toMatchObject({ client: "desktop", app_version: "1.2.3", platform: "win32", release_channel: "stable" });
		expect(withTelemetryContext({ custom: 1 })).toMatchObject({ custom: 1, $process_person_profile: false });
	});

	it("sanitizes renderer properties, exceptions, and sensitive paths", async () => {
		expect(postHogEventName("ao.requests.failed")).toBe("ao.requests.failed");
		expect(postHogEventName("ao.renderer.session_management_summary")).toBe("ao.v2.renderer.session_management_summary");
		expect(sanitizeReplayRequestName("http://127.0.0.1:3001/api/v1/sessions?token=secret")).not.toContain("secret");
		expect(sanitizePostHogEvent({ msg: "http://127.0.0.1:3001/test" }).msg).not.toContain("127.0.0.1");

		const safe = await sanitizeRendererProperties("ao.projects.add_failed", {
			error_code: "PATH_ALREADY_REGISTERED",
			path: "/Users/alice/private",
		});
		expect(safe).toEqual({ error_code: "PATH_ALREADY_REGISTERED" });

		const exc = await sanitizeRendererExceptionProperties(new TypeError("boom"), { source: "window-error", unhandled: true });
		expect(exc).toMatchObject({ error_name: "TypeError", source: "window-error", unhandled: true });
	});

	it("supports denylist matching, rate limits, and storage reservations", () => {
		setDisabledEventsForTest(["ao.app.*"]);
		expect(isDeniedEvent("ao.app.loaded")).toBe(true);
		expect(isDeniedEvent("ao.tasks.created")).toBe(false);
		setDisabledEventsForTest([]);

		expect(reserveCapture("test.event.unique", 1_000)).toBe(true);

		const storage = memoryStorage();
		const now = new Date("2026-10-20T00:00:00.000Z");
		expect(reserveDailyActiveCapture(storage, now)).toBe(true);
		expect(reserveDailyActiveCapture(storage, now)).toBe(false);
		expect(reserveRouteViewCapture(storage, "home", now)).toBe(true);
		expect(reserveRouteViewCapture(storage, "home", now)).toBe(false);

		const day = Date.parse("2026-10-20T00:00:00.000Z");
		const failure = { phase: "download", error_category: "network", to_version: "2.0.0" };
		expect(claimUpdateFailure(storage, failure, day).emit).toBe(true);
		expect(claimUpdateFailure(storage, failure, day + 60_000).emit).toBe(false);
		clearUpdateFailures(storage, "2.0.0");
		expect(claimUpdateFailure(storage, failure, day + 120_000).emit).toBe(true);
		clearCheckUpdateFailures(storage);

		const listeners = new Map<string, Set<EventListener>>();
		const target = {
			addEventListener: (type: string, fn: EventListener) => {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type)!.add(fn);
			},
			removeEventListener: (type: string, fn: EventListener) => {
				listeners.get(type)?.delete(fn);
			},
		};
		let calls = 0;
		const stop = startDailyActiveHeartbeat({
			storage: memoryStorage(),
			now: () => now,
			capture: () => { calls += 1; return true; },
			window: target,
			document: { ...target, visibilityState: "visible" },
		});
		expect(calls).toBe(1);
		stop();
	});
});
