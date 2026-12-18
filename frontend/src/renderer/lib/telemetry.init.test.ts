import { describe, expect, it, vi } from "vitest";
import {
	addRendererExceptionStep,
	applyAnalyticsOptOut,
	buildPostHogConfig,
	captureRendererEvent,
	captureRendererEventOnUnload,
	exitFeedbackAllowed,
	handOffExitFeedbackEvent,
	initTelemetry,
	isAnalyticsOptedOut,
	onboardingChatKillSwitchOff,
} from "./telemetry";

describe("PostHog removal no-op guarantees", () => {
	it("never initializes PostHog or sends network requests", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		expect(await initTelemetry()).toBe(false);
		expect(await captureRendererEvent("ao.app.loaded")).toBe(false);
		expect(captureRendererEventOnUnload("ao.onboarding.abandoned", { step: "tools" })).toBe(false);
		expect(await exitFeedbackAllowed()).toBe(false);
		expect(onboardingChatKillSwitchOff()).toBe(false);
		expect(handOffExitFeedbackEvent({ event: "ao.exit_feedback.shown" })).toBe(false);
		expect(buildPostHogConfig("ins_test")).toEqual({});
		await expect(addRendererExceptionStep("step")).resolves.toBeUndefined();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("tracks analytics opt-out state locally without initializing PostHog", async () => {
		await applyAnalyticsOptOut(true);
		expect(isAnalyticsOptedOut()).toBe(true);
		await applyAnalyticsOptOut(false);
		expect(isAnalyticsOptedOut()).toBe(false);
		expect(await initTelemetry()).toBe(false);
		await applyAnalyticsOptOut(true);
	});
});
