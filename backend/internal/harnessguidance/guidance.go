// Package harnessguidance resolves repository-local .agents/rules and .agents/skills
// files for a specific Harness role and formats explicit prompt instructions so
// adapters that do not auto-load .agents/ (such as Codex and Claude Code) always
// read the exact standing rules and operational skills required for their role.
package harnessguidance

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// Role identifies the Harness role receiving prompt guidance.
type Role string

const (
	RoleOrchestrator  Role = "ORCHESTRATOR"
	RoleExecutor      Role = "EXECUTOR"
	RoleSpecQA        Role = "SPEC_QA"
	RoleQAVerifier    Role = "QA_VERIFIER"
	RoleIntegratedUAT Role = "INTEGRATED_UAT"
	RoleCTO           Role = "CTO"
	RoleRedTeam       Role = "RED_TEAM"
)

// ReadMode tailors file-reading instructions to the adapter's sandbox constraints.
type ReadMode string

const (
	ReadModeStandard        ReadMode = "standard"
	ReadModeBuiltinReadOnly ReadMode = "builtin_read_only"
	ReadModeCodexReadOnly   ReadMode = "codex_read_only"
)

const (
	maxCustomRuleFiles   = 16
	maxCustomSkillFiles  = 12
	skillHeaderReadLimit = 32 << 10
)

// ConditionalSkill describes a task-triggered skill present in the workspace.
type ConditionalSkill struct {
	Path        string
	TriggerHint string
}

// Guidance holds the resolved workspace-relative rule and skill files for a role.
type Guidance struct {
	Role              Role
	MandatoryRules    []string
	MandatorySkills   []string
	ConditionalSkills []ConditionalSkill
}

// IsEmpty reports whether any guidance files were resolved for the workspace/role.
func (g Guidance) IsEmpty() bool {
	return len(g.MandatoryRules) == 0 && len(g.MandatorySkills) == 0 && len(g.ConditionalSkills) == 0
}

var canonicalHarnessRuleFiles = map[string]struct{}{
	"harness-company-workflow.md":   {},
	"harness-execution-contract.md": {},
	"harness-review-scorecard.md":   {},
}

var canonicalHarnessSkillDirs = map[string]struct{}{
	"agent-orchestrate":      {},
	"agent-plan-executor":    {},
	"agent-qa-tester":        {},
	"agent-review-scorecard": {},
	"ao-desktop-dev":         {},
	"bug-triage":             {},
}

// Resolve inspects workspaceRoot and returns the exact repository-relative
// .agents/rules and .agents/skills files that role must read.
//
// Phase 5 RED_TEAM always receives an empty Guidance to preserve strict
// black-box SurfaceManifest-only isolation.
func Resolve(workspaceRoot string, role Role) Guidance {
	normRole := normalizeRole(role)
	if normRole == "" || normRole == RoleRedTeam {
		return Guidance{}
	}
	root := strings.TrimSpace(workspaceRoot)
	if root == "" {
		return Guidance{}
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return Guidance{}
	}
	info, err := os.Stat(absRoot)
	if err != nil || !info.IsDir() {
		return Guidance{}
	}
	realRoot := absRoot
	if resolved, rErr := filepath.EvalSymlinks(absRoot); rErr == nil {
		realRoot = resolved
	}

	g := Guidance{Role: normRole}

	var roleRules, roleSkills []string
	var conditional []ConditionalSkill
	discoverCustomSkills := false

	switch normRole {
	case RoleOrchestrator:
		roleRules = []string{
			".agents/rules/harness-company-workflow.md",
			".agents/rules/harness-review-scorecard.md",
		}
		roleSkills = []string{
			".agents/skills/agent-orchestrate/SKILL.md",
		}
		discoverCustomSkills = true
	case RoleExecutor:
		roleRules = []string{
			".agents/rules/harness-execution-contract.md",
		}
		roleSkills = []string{
			".agents/skills/agent-plan-executor/SKILL.md",
		}
		conditional = []ConditionalSkill{
			{
				Path:        ".agents/skills/ao-desktop-dev/SKILL.md",
				TriggerHint: "when launching, restarting, troubleshooting, or visually verifying Electron/preload/IPC/desktop UI changes",
			},
			{
				Path:        ".agents/skills/bug-triage/SKILL.md",
				TriggerHint: "when clarifying human bug reports, checking duplicates, or gathering read-only diagnostics",
			},
		}
		discoverCustomSkills = true
	case RoleSpecQA, RoleQAVerifier, RoleIntegratedUAT:
		roleRules = []string{
			".agents/rules/harness-review-scorecard.md",
			".agents/rules/harness-execution-contract.md",
		}
		roleSkills = []string{
			".agents/skills/agent-qa-tester/SKILL.md",
		}
	case RoleCTO:
		roleRules = []string{
			".agents/rules/harness-review-scorecard.md",
			".agents/rules/harness-company-workflow.md",
		}
		roleSkills = []string{
			".agents/skills/agent-review-scorecard/SKILL.md",
		}
	default:
		return Guidance{}
	}

	for _, rel := range roleRules {
		if isConfinedRegularFile(realRoot, rel) {
			g.MandatoryRules = append(g.MandatoryRules, rel)
		}
	}
	// Discover any project-specific custom rules under .agents/rules/*.md
	// (excluding canonical harness-*.md reserved for role-specific routing).
	for _, rel := range discoverCustomRules(realRoot) {
		g.MandatoryRules = append(g.MandatoryRules, rel)
	}

	for _, rel := range roleSkills {
		if isConfinedRegularFile(realRoot, rel) {
			g.MandatorySkills = append(g.MandatorySkills, rel)
		}
	}
	for _, cs := range conditional {
		if isConfinedRegularFile(realRoot, cs.Path) {
			g.ConditionalSkills = append(g.ConditionalSkills, cs)
		}
	}
	if discoverCustomSkills {
		g.ConditionalSkills = append(g.ConditionalSkills, discoverProjectCustomSkills(realRoot)...)
	}

	return g
}

// FormatPromptSection resolves role guidance for workspaceRoot and renders a
// concise, explicit prompt section instructing the agent to read those exact files.
func FormatPromptSection(workspaceRoot string, role Role, mode ReadMode) string {
	g := Resolve(workspaceRoot, role)
	if g.IsEmpty() {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, "## Mandatory Role Rules & Skills (%s)\n\n", g.Role)
	switch mode {
	case ReadModeCodexReadOnly:
		b.WriteString("Adapters such as `codex` and `claude-code` do NOT auto-load `.agents/rules/` or repository `.agents/skills/`. Before inspecting diffs or issuing a verdict, read every mandatory file below completely (`L1..EOF`) using read-only inspection commands (`Get-Content` / `cat`) — never modify files or run compilers/test runners:\n")
	case ReadModeBuiltinReadOnly:
		b.WriteString("Adapters such as `codex` and `claude-code` do NOT auto-load `.agents/rules/` or repository `.agents/skills/`. Before inspecting diffs or issuing a verdict, read every mandatory file below completely (`L1..EOF`) using built-in file read tools (`read_file`) ONLY — do NOT invoke shell commands:\n")
	default:
		b.WriteString("Adapters such as `codex` and `claude-code` do NOT auto-load `.agents/rules/` or repository `.agents/skills/`. Before taking action, read every mandatory file below completely (`L1..EOF`, no arbitrary line slicing):\n")
	}

	if len(g.MandatoryRules) > 0 {
		b.WriteString("- **Mandatory Rules (read `L1..EOF`):** ")
		b.WriteString(formatBacktickList(g.MandatoryRules))
		b.WriteByte('\n')
	}
	if len(g.MandatorySkills) > 0 {
		b.WriteString("- **Mandatory Role Skill (read `L1..EOF`):** ")
		b.WriteString(formatBacktickList(g.MandatorySkills))
		b.WriteByte('\n')
	}
	if len(g.ConditionalSkills) > 0 {
		b.WriteString("- **Task-Triggered Skills (read `L1..EOF` whenever matching the task):**\n")
		for _, cs := range g.ConditionalSkills {
			if strings.TrimSpace(cs.TriggerHint) != "" {
				fmt.Fprintf(&b, "  - `%s` — %s\n", cs.Path, strings.TrimSpace(cs.TriggerHint))
			} else {
				fmt.Fprintf(&b, "  - `%s`\n", cs.Path)
			}
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

func normalizeRole(role Role) Role {
	switch strings.ToUpper(strings.TrimSpace(string(role))) {
	case string(RoleOrchestrator):
		return RoleOrchestrator
	case string(RoleExecutor), "WORKER", "SPECIALIST":
		return RoleExecutor
	case string(RoleSpecQA):
		return RoleSpecQA
	case string(RoleQAVerifier), "QA", "TESTER":
		return RoleQAVerifier
	case string(RoleIntegratedUAT):
		return RoleIntegratedUAT
	case string(RoleCTO):
		return RoleCTO
	case string(RoleRedTeam):
		return RoleRedTeam
	default:
		return ""
	}
}

func isConfinedRegularFile(realRoot, relSlash string) bool {
	full := filepath.Join(realRoot, filepath.FromSlash(relSlash))
	resolved, err := filepath.EvalSymlinks(full)
	if err != nil {
		return false
	}
	if !isWithinRoot(realRoot, resolved) {
		return false
	}
	info, err := os.Stat(resolved)
	return err == nil && info.Mode().IsRegular()
}

func isWithinRoot(realRoot, candidate string) bool {
	rel, err := filepath.Rel(realRoot, candidate)
	if err != nil {
		return false
	}
	if rel == "." || rel == ".." {
		return false
	}
	return !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func discoverCustomRules(realRoot string) []string {
	rulesDir := filepath.Join(realRoot, ".agents", "rules")
	resolvedDir, err := filepath.EvalSymlinks(rulesDir)
	if err != nil || !isWithinRoot(realRoot, resolvedDir) {
		return nil
	}
	entries, err := os.ReadDir(resolvedDir)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || strings.HasPrefix(name, ".") || !strings.HasSuffix(strings.ToLower(name), ".md") {
			continue
		}
		if _, reserved := canonicalHarnessRuleFiles[strings.ToLower(name)]; reserved {
			continue
		}
		rel := ".agents/rules/" + name
		if isConfinedRegularFile(realRoot, rel) {
			names = append(names, rel)
		}
	}
	sort.Strings(names)
	if len(names) > maxCustomRuleFiles {
		names = names[:maxCustomRuleFiles]
	}
	return names
}

func discoverProjectCustomSkills(realRoot string) []ConditionalSkill {
	skillsDir := filepath.Join(realRoot, ".agents", "skills")
	resolvedDir, err := filepath.EvalSymlinks(skillsDir)
	if err != nil || !isWithinRoot(realRoot, resolvedDir) {
		return nil
	}
	entries, err := os.ReadDir(resolvedDir)
	if err != nil {
		return nil
	}
	var dirNames []string
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		if _, reserved := canonicalHarnessSkillDirs[strings.ToLower(name)]; reserved {
			continue
		}
		rel := ".agents/skills/" + name + "/SKILL.md"
		if isConfinedRegularFile(realRoot, rel) {
			dirNames = append(dirNames, name)
		}
	}
	sort.Strings(dirNames)
	if len(dirNames) > maxCustomSkillFiles {
		dirNames = dirNames[:maxCustomSkillFiles]
	}
	out := make([]ConditionalSkill, 0, len(dirNames))
	for _, name := range dirNames {
		rel := ".agents/skills/" + name + "/SKILL.md"
		desc := readSkillDescription(filepath.Join(realRoot, filepath.FromSlash(rel)))
		if desc == "" {
			desc = fmt.Sprintf("project-local skill %q", name)
		}
		out = append(out, ConditionalSkill{Path: rel, TriggerHint: desc})
	}
	return out
}

func readSkillDescription(absPath string) string {
	f, err := os.Open(absPath) //nolint:gosec // path is confined inside workspace root
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, skillHeaderReadLimit))
	if err != nil {
		return ""
	}
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	data = bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n"))
	rest, ok := bytes.CutPrefix(data, []byte("---\n"))
	if !ok {
		return ""
	}
	front, _, ok := bytes.Cut(rest, []byte("\n---"))
	if !ok {
		return ""
	}
	var meta struct {
		Description string `yaml:"description"`
	}
	if yaml.Unmarshal(front, &meta) != nil {
		return ""
	}
	desc := strings.Join(strings.Fields(strings.TrimSpace(meta.Description)), " ")
	if len(desc) > 160 {
		desc = desc[:157] + "..."
	}
	return desc
}

func formatBacktickList(items []string) string {
	parts := make([]string, 0, len(items))
	for _, item := range items {
		parts = append(parts, "`"+item+"`")
	}
	return strings.Join(parts, ", ")
}
