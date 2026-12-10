package session

import (
	"context"
	"errors"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apierr"
)

// When another worktree holds the orchestrator branch, the spawn moves to
// <branch>-N. Replacement must accept that branch instead of failing a
// running orchestrator with a 500.
func TestVerifyOrchestratorReplacementBranch(t *testing.T) {
	s := &Service{dataDir: t.TempDir()}
	project := domain.ProjectRecord{ID: "repro"}
	session := func(branch string) domain.Session {
		var sess domain.Session
		sess.ID = "repro-4"
		sess.Kind = domain.KindOrchestrator
		sess.Metadata.Branch = branch
		return sess
	}

	// New sessions get orchestrator/; ao/ from before the rename is still accepted.
	for _, branch := range []string{"", "orchestrator/repro-orchestrator", "orchestrator/repro-orchestrator-2", "orchestrator/repro-orchestrator-13", "ao/repro-orchestrator", "ao/repro-orchestrator-2", "ao/repro-orchestrator-13"} {
		if err := s.verifyOrchestratorReplacement(context.Background(), project, session(branch)); err != nil {
			t.Errorf("branch %q: unexpected error: %v", branch, err)
		}
	}

	for _, branch := range []string{"ao/repro-orchestrator-", "ao/repro-orchestrator-x", "ao/repro-orchestrator2", "ao/other-orchestrator", "orchestrator/repro-orchestrator-", "orchestrator/other-orchestrator", "other/repro-orchestrator", "main"} {
		err := s.verifyOrchestratorReplacement(context.Background(), project, session(branch))
		var apiErr *apierr.Error
		if !errors.As(err, &apiErr) || apiErr.Code != "ORCHESTRATOR_REPLACEMENT_UNVERIFIED" {
			t.Errorf("branch %q: got %v, want ORCHESTRATOR_REPLACEMENT_UNVERIFIED", branch, err)
		}
	}
}

func TestVerifyOrchestratorReplacementPrefersRoleConfigHarness(t *testing.T) {
	s := &Service{
		dataDir: t.TempDir(),
		harnessRoleResolver: func(_ context.Context, projectID, _ string, role string) (string, string, string, bool) {
			if projectID == "repro" && role == "ORCHESTRATOR" {
				return "agy", "gemini-4-neon-medium", "", true
			}
			return "", "", "", false
		},
	}
	project := domain.ProjectRecord{
		ID: "repro",
		Config: domain.ProjectConfig{
			Orchestrator: domain.RoleOverride{Harness: domain.HarnessCodex},
		},
	}
	var agySess domain.Session
	agySess.ID = "repro-1"
	agySess.Kind = domain.KindOrchestrator
	agySess.Harness = domain.HarnessAgy
	if err := s.verifyOrchestratorReplacement(context.Background(), project, agySess); err != nil {
		t.Fatalf("expected role config harness agy to be accepted, got %v", err)
	}

	var codexSess domain.Session
	codexSess.ID = "repro-2"
	codexSess.Kind = domain.KindOrchestrator
	codexSess.Harness = domain.HarnessCodex
	err := s.verifyOrchestratorReplacement(context.Background(), project, codexSess)
	var apiErr *apierr.Error
	if !errors.As(err, &apiErr) || apiErr.Code != "ORCHESTRATOR_REPLACEMENT_UNVERIFIED" {
		t.Fatalf("expected legacy codex harness to be rejected when role config overrides to agy, got %v", err)
	}
}
