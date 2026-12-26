package daemon

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestCoordinator_CTORetryFix_NoSelfDeadlockAndUpdatesLockedProvider(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	if out, cErr := exec.Command("git", "-C", worktree, "checkout", "-b", "dev-cto-c6-c7").CombinedOutput(); cErr != nil {
		t.Fatalf("git checkout -b dev-cto-c6-c7: %v\n%s", cErr, string(out))
	}

	now := time.Now().UTC().Truncate(time.Second)
	const pid = domain.ProjectID("proj-cto-c6-c7")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         worktree,
		RegisteredAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.SetProjectHarnessCommands(ctx, pid, "go version", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: sqlitestore.HarnessVerificationProfileGeneric,
	}); err != nil {
		t.Fatal(err)
	}

	// Configure 4-polar independent roles with an independent cross-provider fallback for EXECUTOR.
	for _, rc := range []sqlitestore.UpsertRoleConfigInput{
		{
			ScopeType: sqlitestore.HarnessRoleScopeProject,
			ScopeID:   string(pid),
			Role:      "EXECUTOR",
			Provider:  "codex",
			Model:     "gpt-6.2-sol",
			Effort:    "high",
			Fallbacks: []string{"claude-code/claude-opus-4-6:high"},
		},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "RED_TEAM", Provider: "claude-code", Model: "claude-sonnet-4-6"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "CTO", Provider: "agy", Model: "gemini-4-neon-high"},
	} {
		if _, err := store.UpsertRoleConfig(ctx, rc); err != nil {
			t.Fatal(err)
		}
	}

	sessRec, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID:   pid,
		DisplayName: "C6+C7 Worker",
		Kind:        domain.KindWorker,
		Harness:     domain.HarnessCodex,
		Activity:    domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata: domain.SessionMetadata{
			Branch:        "dev-cto-c6-c7",
			WorkspacePath: worktree,
			Model:         "gpt-6.2-sol",
			Effort:        "high",
		},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:     sessRec.ID,
		Scope:         "README.md",
		Role:          "EXECUTOR",
		Model:         "gpt-6.2-sol",
		OwnerOLID:     "OL-C6-C7",
		Phase:         sqlitestore.HarnessPhase2,
		WorkspaceMode: sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sessRec.ID, "approved", baseRev); err != nil {
		t.Fatal(err)
	}

	sessionSvc := &fakeGrantConfigSessionService{
		sess: domain.Session{SessionRecord: sessRec},
	}
	chatDriver := &fakeFreshSessionChatDriver{
		onSend: func(_ context.Context) {
			// Simulate the switched claude-code/claude-opus-4-6 executor writing the root-cause fix.
			_ = os.WriteFile(filepath.Join(worktree, "README.md"), []byte("fixed-by-claude-opus\n"), 0o644)
		},
	}
	liveCatalog := fakeCTOAgentCatalog{
		installed: []string{"codex", "agy", "claude-code"},
		catalogs: map[string]ports.AgentModelCatalog{
			"claude-code": {
				AgentID: "claude-code",
				Models: []ports.AgentModelInfo{
					{ID: "claude-sonnet-4-6", IsDefault: true}, // RED_TEAM -> excluded
					{ID: "claude-opus-4-6", DefaultEffort: "high"},
				},
			},
		},
	}

	// Wire REAL buildHarnessAutoFixFreshSessionFn into REAL Coordinator + REAL WorkspaceLeaseManager!
	realFreshFn := buildHarnessAutoFixFreshSessionFn(t.TempDir(), store, sessionSvc, chatDriver, liveCatalog, slog.New(slog.DiscardHandler))
	if realFreshFn == nil {
		t.Fatal("expected non-nil buildHarnessAutoFixFreshSessionFn")
	}

	var qaCalls atomic.Int32
	var ctoCalls atomic.Int32
	coord := &harnessloop.Coordinator{
		Store:                 store,
		LeaseManager:          &harnessloop.WorkspaceLeaseManager{Store: store},
		AutoFixFreshSessionFn: realFreshFn,
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true, Output: "lint ok"}, nil
		},
		DefaultAutoFixFn: func(_ context.Context, req harnessloop.FixRequest) error {
			return os.WriteFile(filepath.Join(worktree, "README.md"), []byte("attempt-"+req.Revision+"\n"), 0o644)
		},
		DefaultAutoQAFn: func(_ context.Context, _ harnessloop.QARequest) (harnessloop.QAResult, error) {
			if qaCalls.Add(1) <= 2 {
				return harnessloop.QAResult{
					Status:  sqlitestore.HarnessRoundStatusQAFail,
					Summary: "same defect repeated",
					Findings: []sqlitestore.HarnessReviewFinding{
						{ID: "AC-1", File: "README.md", Title: "Missing root-cause fix"},
					},
				}, nil
			}
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "verified after CTO cross-provider switch"}, nil
		},
		DefaultAutoCTOFn: func(_ context.Context, _ harnessloop.CTORequest) (harnessloop.CTOResult, error) {
			ctoCalls.Add(1)
			return harnessloop.CTOResult{
				Decision: harnessloop.CTODecisionRetryFix,
				Reason:   "switch to independent fallback provider on clean session",
				Guidance: "rewrite README.md with root-cause fix",
				Provider: "agy",
				Model:    "gemini-4-neon-high",
			}, nil
		},
	}

	runCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	snap, err := coord.TriggerReview(runCtx, harnessloop.TriggerReviewInput{
		SessionID:        sessRec.ID,
		WorktreePath:     worktree,
		Timeout:          10 * time.Second, // Tight lease wait catches any C6 self-deadlock immediately!
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "agy",
		ReviewerModel:    "gemini-4-carbon-high",
	})
	if err != nil {
		t.Fatalf("Coordinator.TriggerReview failed (C6/C7): %v", err)
	}
	if snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("expected QA_PASS after CTO RETRY_FIX, got status=%q needsYou=%q", snap.State.ReviewStatus, snap.State.NeedsYouReason)
	}
	if ctoCalls.Load() != 1 || qaCalls.Load() != 3 {
		t.Fatalf("expected 1 CTO call and 3 QA calls, got cto=%d qa=%d", ctoCalls.Load(), qaCalls.Load())
	}
	if len(chatDriver.switchSend) != 1 || chatDriver.switchSend[0].req.TargetHarness != domain.HarnessClaudeCode || chatDriver.switchSend[0].req.Model != "claude-opus-4-6" {
		t.Fatalf("expected cross-provider SwitchProviderAndSend to claude-code/claude-opus-4-6, got %+v", chatDriver.switchSend)
	}

	// C7 proof: Grant LockedRoleConfigs["EXECUTOR"] MUST be updated in SQLite!
	updatedGrant, err := store.GetHarnessGrant(ctx, sessRec.ID)
	if err != nil {
		t.Fatalf("GetHarnessGrant: %v", err)
	}
	lockedExec, ok := updatedGrant.LockedRoleConfig("EXECUTOR")
	if !ok || lockedExec.Provider != "claude-code" || lockedExec.Model != "claude-opus-4-6" {
		t.Fatalf("C7 regression: Grant LockedRoleConfigs[EXECUTOR] not updated in SQLite: ok=%v got=%+v", ok, lockedExec)
	}
}
