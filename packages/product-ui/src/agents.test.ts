import { describe, expect, it } from "vitest";
import { AGENT_LABELS, AGENT_OPTIONS, agentLabel, getAgentIdentity } from "./agents";

describe("agent identities", () => {
	it("exposes only the 3 core AI harnesses", () => {
		expect(AGENT_OPTIONS).toEqual(["claude-code", "codex", "agy"]);
		expect(Object.keys(AGENT_LABELS)).toEqual(["claude-code", "codex", "agy"]);
		expect(agentLabel("claude-code")).toBe("Claude Code");
		expect(agentLabel("codex")).toBe("Codex");
		expect(agentLabel("agy")).toBe("AGY");
		expect(getAgentIdentity("agy")).toMatchObject({
			id: "agy",
			label: "AGY",
			logoKey: "agy",
			initial: "A",
		});
	});

	it("preserves the claude alias and falls back cleanly for unknown agents", () => {
		expect(getAgentIdentity("claude")).toMatchObject({
			id: "claude",
			label: "Claude",
			logoKey: "claude",
			initial: "C",
		});
		expect(agentLabel("legacy-agent")).toBe("legacy-agent");
		expect(getAgentIdentity("legacy-agent")).toEqual({
			id: "legacy-agent",
			label: "legacy-agent",
			initial: "L",
		});
	});
});
