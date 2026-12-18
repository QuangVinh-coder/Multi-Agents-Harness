// @vitest-environment node
import { AGENT_OPTIONS, agentLabel } from "./agent-options";

describe("AGENT_OPTIONS", () => {
	it("contains only the 3 core harnesses with no duplicates", () => {
		expect(AGENT_OPTIONS).toEqual(["claude-code", "codex", "agy"]);
		expect(new Set(AGENT_OPTIONS).size).toBe(AGENT_OPTIONS.length);
	});

	it("returns display labels for the 3 core harnesses", () => {
		expect(agentLabel("claude-code")).toBe("Claude Code");
		expect(agentLabel("codex")).toBe("Codex");
		expect(agentLabel("agy")).toBe("AGY");
	});
});
