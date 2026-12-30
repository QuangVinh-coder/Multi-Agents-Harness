package harnessguidance

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func seedFullHarnessAgentsDir(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	files := map[string]string{
		".agents/rules/harness-company-workflow.md":         "# Workflow\n",
		".agents/rules/harness-execution-contract.md":       "# Contract\n",
		".agents/rules/harness-review-scorecard.md":         "# Scorecard\n",
		".agents/rules/project-custom-rules.md":             "# Custom Project Rules\n",
		".agents/skills/agent-orchestrate/SKILL.md":         "---\nname: agent-orchestrate\ndescription: Orchestrator playbook\n---\n",
		".agents/skills/agent-plan-executor/SKILL.md":       "---\nname: agent-plan-executor\ndescription: Executor playbook\n---\n",
		".agents/skills/agent-qa-tester/SKILL.md":           "---\nname: agent-qa-tester\ndescription: QA playbook\n---\n",
		".agents/skills/agent-review-scorecard/SKILL.md":    "---\nname: agent-review-scorecard\ndescription: CTO playbook\n---\n",
		".agents/skills/ao-desktop-dev/SKILL.md":            "---\nname: ao-desktop-dev\ndescription: Desktop dev\n---\n",
		".agents/skills/bug-triage/SKILL.md":                "---\nname: bug-triage\ndescription: Bug triage\n---\n",
		".agents/skills/unity-asset-pipeline/SKILL.md":      "---\nname: unity-asset-pipeline\ndescription: Validate Unity 6 FBX and URP shaders\n---\n",
	}
	for rel, body := range files {
		full := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", rel, err)
		}
		if err := os.WriteFile(full, []byte(body), 0o600); err != nil {
			t.Fatalf("write %s: %v", rel, err)
		}
	}
	return root
}

func TestResolveRoleSpecificGuidanceAndIsolation(t *testing.T) {
	root := seedFullHarnessAgentsDir(t)

	// 1. Orchestrator gets workflow + scorecard + custom rule + agent-orchestrate + custom skill, NOT executor/qa/cto skills.
	orch := FormatPromptSection(root, RoleOrchestrator, ReadModeStandard)
	for _, want := range []string{
		"## Mandatory Role Rules & Skills (ORCHESTRATOR)",
		".agents/rules/harness-company-workflow.md",
		".agents/rules/harness-review-scorecard.md",
		".agents/rules/project-custom-rules.md",
		".agents/skills/agent-orchestrate/SKILL.md",
		".agents/skills/unity-asset-pipeline/SKILL.md",
		"Validate Unity 6 FBX and URP shaders",
	} {
		if !strings.Contains(orch, want) {
			t.Fatalf("orchestrator prompt missing %q:\n%s", want, orch)
		}
	}
	for _, forbid := range []string{
		"harness-execution-contract.md",
		"agent-plan-executor",
		"agent-qa-tester",
		"agent-review-scorecard",
	} {
		if strings.Contains(orch, forbid) {
			t.Fatalf("orchestrator prompt must not leak unrelated role file %q:\n%s", forbid, orch)
		}
	}

	// 2. Executor gets execution contract + custom rule + agent-plan-executor + conditional ao-desktop-dev/bug-triage/custom skill.
	exec := FormatPromptSection(root, RoleExecutor, ReadModeStandard)
	for _, want := range []string{
		"## Mandatory Role Rules & Skills (EXECUTOR)",
		".agents/rules/harness-execution-contract.md",
		".agents/rules/project-custom-rules.md",
		".agents/skills/agent-plan-executor/SKILL.md",
		".agents/skills/ao-desktop-dev/SKILL.md",
		".agents/skills/bug-triage/SKILL.md",
		".agents/skills/unity-asset-pipeline/SKILL.md",
	} {
		if !strings.Contains(exec, want) {
			t.Fatalf("executor prompt missing %q:\n%s", want, exec)
		}
	}
	for _, forbid := range []string{"harness-company-workflow.md", "harness-review-scorecard.md", "agent-orchestrate", "agent-qa-tester", "agent-review-scorecard"} {
		if strings.Contains(exec, forbid) {
			t.Fatalf("executor prompt must not leak %q:\n%s", forbid, exec)
		}
	}

	// 3. QA / SPEC_QA / INTEGRATED_UAT get scorecard + contract + custom rule + agent-qa-tester, with adapter-specific read-only wording.
	qaCodex := FormatPromptSection(root, RoleQAVerifier, ReadModeCodexReadOnly)
	for _, want := range []string{
		".agents/rules/harness-review-scorecard.md",
		".agents/rules/harness-execution-contract.md",
		".agents/rules/project-custom-rules.md",
		".agents/skills/agent-qa-tester/SKILL.md",
		"Get-Content",
	} {
		if !strings.Contains(qaCodex, want) {
			t.Fatalf("codex QA prompt missing %q:\n%s", want, qaCodex)
		}
	}
	qaBuiltin := FormatPromptSection(root, RoleSpecQA, ReadModeBuiltinReadOnly)
	if !strings.Contains(qaBuiltin, "do NOT invoke shell commands") || !strings.Contains(qaBuiltin, ".agents/skills/agent-qa-tester/SKILL.md") {
		t.Fatalf("builtin read-only SPEC_QA prompt missing read-only guidance:\n%s", qaBuiltin)
	}

	// 4. CTO gets scorecard + workflow + custom rule + agent-review-scorecard.
	cto := FormatPromptSection(root, RoleCTO, ReadModeCodexReadOnly)
	for _, want := range []string{
		".agents/rules/harness-review-scorecard.md",
		".agents/rules/harness-company-workflow.md",
		".agents/rules/project-custom-rules.md",
		".agents/skills/agent-review-scorecard/SKILL.md",
	} {
		if !strings.Contains(cto, want) {
			t.Fatalf("CTO prompt missing %q:\n%s", want, cto)
		}
	}

	// 5. Negative Proof: RED_TEAM MUST ALWAYS get empty guidance (strict black-box isolation).
	if rt := FormatPromptSection(root, RoleRedTeam, ReadModeCodexReadOnly); rt != "" {
		t.Fatalf("RED_TEAM must NEVER receive .agents guidance, got:\n%s", rt)
	}
}

func TestResolveEmptyOnWorkspaceWithoutAgentsDir(t *testing.T) {
	emptyRoot := t.TempDir()
	if got := FormatPromptSection(emptyRoot, RoleExecutor, ReadModeStandard); got != "" {
		t.Fatalf("expected empty guidance for workspace without .agents, got:\n%s", got)
	}
	if got := FormatPromptSection("", RoleOrchestrator, ReadModeStandard); got != "" {
		t.Fatalf("expected empty guidance for empty workspace root, got:\n%s", got)
	}
}

func TestResolveRejectsPathEscapeAndSymlinkOutsideWorkspace(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	secretFile := filepath.Join(outside, "secret.md")
	if err := os.WriteFile(secretFile, []byte("# Secret"), 0o600); err != nil {
		t.Fatalf("write secret: %v", err)
	}
	if isWithinRoot(root, secretFile) {
		t.Fatalf("expected outside file %q to fail confinement check against %q", secretFile, root)
	}
	if isWithinRoot(root, root) {
		t.Fatalf("expected workspace root itself to fail regular-child confinement check")
	}
	rulesDir := filepath.Join(root, ".agents", "rules")
	if err := os.MkdirAll(rulesDir, 0o755); err != nil {
		t.Fatalf("mkdir rules: %v", err)
	}
	escapeLink := filepath.Join(rulesDir, "escape.md")
	if err := os.Symlink(secretFile, escapeLink); err == nil {
		if got := FormatPromptSection(root, RoleExecutor, ReadModeStandard); strings.Contains(got, "escape.md") {
			t.Fatalf("symlink escaping workspace root must be rejected, got:\n%s", got)
		}
	}
}
