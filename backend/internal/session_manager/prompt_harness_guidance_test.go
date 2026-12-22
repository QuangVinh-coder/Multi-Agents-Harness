package sessionmanager

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBuildSystemPromptTextInjectsRoleSpecificAgentsGuidance(t *testing.T) {
	ws := t.TempDir()
	files := map[string]string{
		".agents/rules/harness-company-workflow.md":      "# Workflow\n",
		".agents/rules/harness-execution-contract.md":    "# Contract\n",
		".agents/rules/harness-review-scorecard.md":      "# Scorecard\n",
		".agents/skills/agent-orchestrate/SKILL.md":      "---\nname: agent-orchestrate\ndescription: Orch\n---\n",
		".agents/skills/agent-plan-executor/SKILL.md":    "---\nname: agent-plan-executor\ndescription: Exec\n---\n",
		".agents/skills/ao-desktop-dev/SKILL.md":         "---\nname: ao-desktop-dev\ndescription: Desktop\n---\n",
		".agents/skills/bug-triage/SKILL.md":             "---\nname: bug-triage\ndescription: Triage\n---\n",
	}
	for rel, body := range files {
		full := filepath.Join(ws, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", rel, err)
		}
		if err := os.WriteFile(full, []byte(body), 0o600); err != nil {
			t.Fatalf("write %s: %v", rel, err)
		}
	}

	orch := buildSystemPromptText(systemPromptConfig{
		Role:    sessionPromptRoleOrchestrator,
		Project: promptProject{ID: "mah", Name: "Multi-Agents-Harness", Path: ws},
	})
	for _, want := range []string{
		"## Mandatory Role Rules & Skills (ORCHESTRATOR)",
		".agents/rules/harness-company-workflow.md",
		".agents/rules/harness-review-scorecard.md",
		".agents/skills/agent-orchestrate/SKILL.md",
	} {
		if !strings.Contains(orch, want) {
			t.Fatalf("orchestrator system prompt missing %q", want)
		}
	}
	if strings.Contains(orch, "agent-plan-executor") {
		t.Fatalf("orchestrator system prompt must not inject executor skill")
	}

	worker := buildSystemPromptText(systemPromptConfig{
		Role:    sessionPromptRoleWorker,
		Project: promptProject{ID: "mah", Name: "Multi-Agents-Harness", Path: ws},
	})
	for _, want := range []string{
		"## Mandatory Role Rules & Skills (EXECUTOR)",
		".agents/rules/harness-execution-contract.md",
		".agents/skills/agent-plan-executor/SKILL.md",
		".agents/skills/ao-desktop-dev/SKILL.md",
		".agents/skills/bug-triage/SKILL.md",
	} {
		if !strings.Contains(worker, want) {
			t.Fatalf("worker system prompt missing %q", want)
		}
	}
	if strings.Contains(worker, "agent-orchestrate") {
		t.Fatalf("worker system prompt must not inject orchestrator skill")
	}

	emptyWS := t.TempDir()
	workerEmpty := buildSystemPromptText(systemPromptConfig{
		Role:    sessionPromptRoleWorker,
		Project: promptProject{ID: "empty", Name: "Empty", Path: emptyWS},
	})
	if strings.Contains(workerEmpty, "Mandatory Role Rules & Skills") {
		t.Fatalf("workspace without .agents/ must not inject nonexistent guidance paths")
	}
}
