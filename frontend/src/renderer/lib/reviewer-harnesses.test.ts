// @vitest-environment node
import { describe, expect, it } from "vitest";
import { KNOWN_REVIEWER_HARNESS_IDS, toReviewerHarnessId } from "./reviewer-harnesses";

describe("reviewer harnesses", () => {
	it("exposes only the 3 core reviewer harnesses", () => {
		expect(Array.from(KNOWN_REVIEWER_HARNESS_IDS).sort()).toEqual(["agy", "claude-code", "codex"]);
		expect(toReviewerHarnessId("claude-code")).toBe("claude-code");
		expect(toReviewerHarnessId("codex")).toBe("codex");
		expect(toReviewerHarnessId("agy")).toBe("agy");
		expect(toReviewerHarnessId("opencode")).toBeUndefined();
	});
});
