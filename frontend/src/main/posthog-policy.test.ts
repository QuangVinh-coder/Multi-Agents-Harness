// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DEFAULT_POSTHOG_HOST, DEFAULT_POSTHOG_PROJECT_KEY } from "../shared/posthog-config";
import { desktopPostHogEnabled } from "./posthog-policy";

describe("desktop PostHog export policy", () => {
	const missing = () => false;
	it("permanently disables PostHog export and clears default host/key", () => {
		expect(DEFAULT_POSTHOG_PROJECT_KEY).toBe("");
		expect(DEFAULT_POSTHOG_HOST).toBe("");
		expect(desktopPostHogEnabled({}, true, DEFAULT_POSTHOG_PROJECT_KEY, missing)).toBe(false);
		expect(desktopPostHogEnabled({}, false, "phc_test", missing)).toBe(false);
		expect(desktopPostHogEnabled({}, true, "phc_test", missing)).toBe(false);
		expect(desktopPostHogEnabled({ AO_TELEMETRY_REMOTE: "posthog" }, true, "phc_test", missing)).toBe(false);
		expect(desktopPostHogEnabled({ CI: "true", AO_TELEMETRY_REMOTE: "posthog" }, true, "phc_test", missing)).toBe(false);
		expect(desktopPostHogEnabled({ AO_TELEMETRY_RENDERER: "off", AO_TELEMETRY_REMOTE: "posthog" }, true, "phc_test", missing)).toBe(false);
	});
});
