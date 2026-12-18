import type { AgentId } from "./agent-options";

const AGENT_HUES: Record<AgentId, number | null> = {
	"claude-code": 40,
	codex: 299,
	agy: 260,
};

export function agentTone(harness: string): string {
	const hue = AGENT_HUES[harness as AgentId] ?? null;
	return hue === null
		? "oklch(var(--agent-tone-lightness) 0 0)"
		: `oklch(var(--agent-tone-lightness) var(--agent-tone-chroma) ${hue})`;
}
