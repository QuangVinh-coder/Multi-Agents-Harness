import { beforeEach, describe, expect, it, vi } from "vitest";

describe("exit feedback telemetry no-op", () => {
	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
	});

	it("stays disabled and never sends exit feedback events", async () => {
		const telemetry = await import("./telemetry");
		expect(await telemetry.initTelemetry()).toBe(false);
		expect(await telemetry.exitFeedbackAllowed()).toBe(false);
		expect(await telemetry.captureRendererEvent("ao.exit_feedback.shown", { version: "no_project" })).toBe(false);
		expect(await telemetry.captureRendererEvent("ao.exit_feedback.answered", { version: "no_project", answer: "not_a_fit" })).toBe(false);
	});
});

describe("sanitizeExitFeedbackProperties", () => {
	beforeEach(() => vi.resetModules());

	it("keeps only the fixed vocabulary and caps text at 500 characters", async () => {
		const { sanitizeExitFeedbackProperties } = await import("./telemetry");
		expect(sanitizeExitFeedbackProperties("ao.exit_feedback.shown", { version: "other" })).toEqual({});
		expect(sanitizeExitFeedbackProperties("ao.exit_feedback.shown", { version: "project_no_work", answer: "x" })).toEqual({ version: "project_no_work" });
		// An answer from the other version is not accepted.
		expect(sanitizeExitFeedbackProperties("ao.exit_feedback.answered", { version: "project_no_work", answer: "just_looking", text: "kept out" }))
			.toEqual({ version: "project_no_work" });
		expect(sanitizeExitFeedbackProperties("ao.exit_feedback.answered", { version: "project_no_work", answer: "not_comfortable", text: "   " }))
			.toEqual({ version: "project_no_work", answer: "not_comfortable", has_text: false });
		expect(sanitizeExitFeedbackProperties("ao.exit_feedback.dismissed", { version: "no_project", how: "closed", seconds_open: -1 })).toEqual({ version: "no_project" });
		const long = sanitizeExitFeedbackProperties("ao.exit_feedback.answered", { version: "no_project", answer: "not_a_fit", text: "a".repeat(900) });
		expect((long.text as string).length).toBe(500);
		const windowsPath = sanitizeExitFeedbackProperties("ao.exit_feedback.answered", { version: "no_project", answer: "not_a_fit", text: "see C:\\Users\\me\\repo now" });
		expect(windowsPath.text).toBe("see [redacted-local-path] now");
		const forwardSlash = sanitizeExitFeedbackProperties("ao.exit_feedback.answered", { version: "no_project", answer: "not_a_fit", text: "Could not open C:/work/private-repo/file.txt" });
		expect(forwardSlash.text).toBe("Could not open [redacted-local-path]");
		const subdomain = sanitizeExitFeedbackProperties("ao.exit_feedback.answered", { version: "no_project", answer: "not_a_fit", text: "Cannot open http://workspace.localhost:3001/private-repo today" });
		expect(subdomain.text).toBe("Cannot open [redacted-local-url] today");
	});
});
