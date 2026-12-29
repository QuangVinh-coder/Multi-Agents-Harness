package review

import (
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
)

// PackGuildPromptSpec is the pack's public description of a potential criterion owner.
type PackGuildPromptSpec = packs.PackGuildPromptSpec

// PlannedTaskSpec identifies one scheduled specialist and the exact work the architect must cover.
type PlannedTaskSpec struct {
	NodeID            string `json:"nodeId"`
	GuildID           string `json:"guildId"`
	Title             string `json:"title"`
	AllowedFilesScope string `json:"allowedFilesScope"`
	TaskPrompt        string `json:"taskPrompt"`
}

// PackPromptContext carries pack rules for review. Only the contract author sees the guild catalog.
type PackPromptContext struct {
	Guilds                 []PackGuildPromptSpec `json:"guilds,omitempty"`
	PackID                 string                `json:"packId,omitempty"`
	PackDisplayName        string                `json:"packDisplayName,omitempty"`
	GuildID                string                `json:"guildId,omitempty"`
	GuildDisplayName       string                `json:"guildDisplayName,omitempty"`
	RequiredEvidenceKinds  []string              `json:"requiredEvidenceKinds,omitempty"`
	VisualEvidenceKinds    []string              `json:"visualEvidenceKinds,omitempty"`
	AntiMockRules          []string              `json:"antiMockRules,omitempty"`
	AllowedMCPServers      []string              `json:"allowedMcpServers,omitempty"`
	RedTeamMode            string                `json:"redTeamMode,omitempty"`
	AllowCodexLoopbackHTTP bool                  `json:"allowCodexLoopbackHttp,omitempty"`
	RedTeamPromptRules     []string              `json:"redTeamPromptRules,omitempty"`
}

func resolvePackPromptContext(primary, fallback *PackPromptContext) *PackPromptContext {
	if primary != nil {
		return primary
	}
	return fallback
}

func cleanPromptList(items []string) []string {
	if len(items) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, raw := range items {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		key := strings.ToLower(trimmed)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func formatBacktickList(items []string) string {
	clean := cleanPromptList(items)
	if len(clean) == 0 {
		return ""
	}
	parts := make([]string, 0, len(clean))
	for _, item := range clean {
		parts = append(parts, "`"+item+"`")
	}
	return strings.Join(parts, ", ")
}

// EffectivePackLabel returns a compact display label for the active Domain Pack.
func (p *PackPromptContext) EffectivePackLabel() string {
	if p == nil {
		return ""
	}
	name, id := strings.TrimSpace(p.PackDisplayName), strings.TrimSpace(p.PackID)
	switch {
	case name != "" && id != "" && !strings.EqualFold(name, id):
		return fmt.Sprintf("%s (`%s`)", name, id)
	case name != "":
		return name
	default:
		return id
	}
}

// EffectiveGuildLabel returns a compact display label for the active single Guild.
func (p *PackPromptContext) EffectiveGuildLabel() string {
	if p == nil {
		return ""
	}
	name, id := strings.TrimSpace(p.GuildDisplayName), strings.TrimSpace(p.GuildID)
	switch {
	case name != "" && id != "" && !strings.EqualFold(name, id):
		return fmt.Sprintf("%s (`%s`)", name, id)
	case id != "":
		return "`" + id + "`"
	default:
		return name
	}
}

// IsVisualKind reports whether kind is declared as a visual evidence artifact in this pack.
func (p *PackPromptContext) IsVisualKind(kind string) bool {
	if p == nil || strings.TrimSpace(kind) == "" {
		return false
	}
	for _, vk := range p.VisualEvidenceKinds {
		if strings.EqualFold(strings.TrimSpace(vk), strings.TrimSpace(kind)) {
			return true
		}
	}
	return false
}

// HasVisualEvidence reports whether the active Pack + Guild declares any visual evidence kinds.
func (p *PackPromptContext) HasVisualEvidence() bool {
	return p != nil && len(cleanPromptList(p.VisualEvidenceKinds)) > 0
}

// IsUnityRedTeamMode reports whether this pack enforces Unity MCP-only Red-Team probing.
func (p *PackPromptContext) IsUnityRedTeamMode() bool {
	return p != nil && strings.EqualFold(strings.TrimSpace(p.RedTeamMode), "unity_mcp_only")
}

// FormatPackMetadataLines renders compact active Pack + Guild metadata bullets for QA/SpecQA prompts.
func (p *PackPromptContext) FormatPackMetadataLines() string {
	if p == nil {
		return ""
	}
	var b strings.Builder
	if label := p.EffectivePackLabel(); label != "" {
		fmt.Fprintf(&b, "- Active Domain Pack: %s\n", label)
	}
	if label := p.EffectiveGuildLabel(); label != "" {
		fmt.Fprintf(&b, "- Active Guild: %s\n", label)
	}
	if mcp := formatBacktickList(p.AllowedMCPServers); mcp != "" {
		fmt.Fprintf(&b, "- Allowed Verification MCP Servers: %s\n", mcp)
	}
	if reqEv := formatBacktickList(p.RequiredEvidenceKinds); reqEv != "" {
		fmt.Fprintf(&b, "- Guild Required Evidence Kinds: %s\n", reqEv)
	}
	if visEv := formatBacktickList(p.VisualEvidenceKinds); visEv != "" {
		fmt.Fprintf(&b, "- Visual Evidence Kinds: %s\n", visEv)
	}
	if rules := formatBacktickList(p.AntiMockRules); rules != "" {
		fmt.Fprintf(&b, "- Guild Anti-Mock Rules: %s\n", rules)
	}
	return b.String()
}
