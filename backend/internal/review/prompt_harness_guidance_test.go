package review

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

func seedReviewAgentsWorkspace(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	files := map[string]string{
		".agents/rules/harness-company-workflow.md":      "# Workflow\n",
		".agents/rules/harness-execution-contract.md":    "# Contract\n",
		".agents/rules/harness-review-scorecard.md":      "# Scorecard\n",
		".agents/rules/repo-security.md":                 "# Repo Security\n",
		".agents/skills/agent-orchestrate/SKILL.md":      "---\nname: agent-orchestrate\ndescription: Orch\n---\n",
		".agents/skills/agent-plan-executor/SKILL.md":    "---\nname: agent-plan-executor\ndescription: Exec\n---\n",
		".agents/skills/agent-qa-tester/SKILL.md":        "---\nname: agent-qa-tester\ndescription: QA\n---\n",
		".agents/skills/agent-review-scorecard/SKILL.md": "---\nname: agent-review-scorecard\ndescription: CTO\n---\n",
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

func TestHarnessReviewerPromptsInjectRoleGuidanceAndIsolateRedTeam(t *testing.T) {
	ws := seedReviewAgentsWorkspace(t)

	// 1. SPEC_QA (Codex) gets QA skill + scorecard + contract + custom rule + Codex read-only instruction.
	specPrompt, _ := BuildHarnessSpecQAPrompt(LaunchSpec{
		WorkerID:      "sess-1",
		Harness:       domain.ReviewerCodex,
		WorkspacePath: ws,
		HarnessSpecQA: &HarnessSpecQASpec{SessionID: "sess-1", BatchID: "b-1", RunID: "r-1"},
	})
	for _, want := range []string{
		"## Mandatory Role Rules & Skills (SPEC_QA)",
		".agents/rules/harness-review-scorecard.md",
		".agents/rules/harness-execution-contract.md",
		".agents/rules/repo-security.md",
		".agents/skills/agent-qa-tester/SKILL.md",
		"Get-Content",
	} {
		if !strings.Contains(specPrompt, want) {
			t.Fatalf("SPEC_QA codex prompt missing %q:\n%s", want, specPrompt)
		}
	}

	// 2. Pack-aware QA_VERIFIER (Agy) gets built-in read-only instruction + QA skill + rules.
	qaPrompt, _ := BuildHarnessQAPrompt(LaunchSpec{
		WorkerID:      "sess-2",
		Harness:       domain.ReviewerAgy,
		WorkspacePath: ws,
		PackContext:   &PackPromptContext{PackID: "go-daemon", PackDisplayName: "Go Daemon"},
		HarnessQA:     &HarnessQASpec{SessionID: "sess-2", RunID: "r-2", ExpectedRevision: "abc123"},
	})
	for _, want := range []string{
		"## Mandatory Role Rules & Skills (QA_VERIFIER)",
		".agents/skills/agent-qa-tester/SKILL.md",
		".agents/rules/harness-review-scorecard.md",
		"do NOT invoke shell commands",
	} {
		if !strings.Contains(qaPrompt, want) {
			t.Fatalf("pack-aware QA agy prompt missing %q:\n%s", want, qaPrompt)
		}
	}

	// 3. CTO (Codex) gets scorecard + workflow + agent-review-scorecard skill.
	ctoPrompt, _ := BuildHarnessCTOPrompt(LaunchSpec{
		WorkerID:      "sess-3",
		Harness:       domain.ReviewerCodex,
		WorkspacePath: ws,
		HarnessCTO:    &HarnessCTOSpec{SessionID: "sess-3", Revision: "abc123"},
	})
	for _, want := range []string{
		"## Mandatory Role Rules & Skills (CTO)",
		".agents/rules/harness-review-scorecard.md",
		".agents/rules/harness-company-workflow.md",
		".agents/skills/agent-review-scorecard/SKILL.md",
	} {
		if !strings.Contains(ctoPrompt, want) {
			t.Fatalf("CTO codex prompt missing %q:\n%s", want, ctoPrompt)
		}
	}

	// 4. Negative Proof: RED_TEAM (both legacy and pack-aware) MUST NEVER receive .agents/rules or .agents/skills.
	rtLegacy, _ := BuildHarnessRedTeamPrompt(LaunchSpec{
		WorkerID:       "sess-4",
		Harness:        domain.ReviewerCodex,
		WorkspacePath:  ws,
		HarnessRedTeam: &HarnessRedTeamSpec{SessionID: "sess-4", RunID: "r-4", ExpectedRevision: "abc123"},
	})
	rtPack, _ := BuildHarnessRedTeamPrompt(LaunchSpec{
		WorkerID:       "sess-4",
		Harness:        domain.ReviewerCodex,
		WorkspacePath:  ws,
		PackContext:    &PackPromptContext{PackID: "go-daemon", RedTeamMode: "loopback_http"},
		HarnessRedTeam: &HarnessRedTeamSpec{SessionID: "sess-4", RunID: "r-4", ExpectedRevision: "abc123"},
	})
	for name, body := range map[string]string{"legacy": rtLegacy, "pack": rtPack} {
		for _, forbid := range []string{"Mandatory Role Rules & Skills", ".agents/rules/", ".agents/skills/"} {
			if strings.Contains(body, forbid) {
				t.Fatalf("RED_TEAM (%s) prompt must never expose %q:\n%s", name, forbid, body)
			}
		}
	}
}
