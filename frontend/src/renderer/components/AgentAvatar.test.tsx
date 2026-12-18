import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import agyLogo from "../assets/agents/agy.svg";
import claudeCodeLogo from "../assets/agents/claude-code.svg";
import claudeLogo from "../assets/agents/claude.svg";
import codexLogo from "../assets/agents/codex.svg";
import { AgentAvatar } from "./AgentAvatar";

describe("AgentAvatar", () => {
	it("renders the bundled marks for the 3 core harnesses and claude account alias", () => {
		const cases = [
			["claude-code", claudeCodeLogo],
			["codex", codexLogo],
			["agy", agyLogo],
			["claude", claudeLogo],
		] as const;

		render(
			<>
				{cases.map(([provider]) => (
					<AgentAvatar key={provider} provider={provider} />
				))}
			</>,
		);

		for (const [provider, logo] of cases) {
			expect(screen.getByRole("img", { name: provider })).toHaveAttribute("src", logo);
		}
	});

	it("falls back to a lettered initial for unknown providers", () => {
		render(<AgentAvatar provider="custom-agent" />);
		const fallback = screen.getByRole("img", { name: "custom-agent" });
		expect(fallback.tagName).not.toBe("IMG");
		expect(fallback).toHaveTextContent("C");
	});
});
