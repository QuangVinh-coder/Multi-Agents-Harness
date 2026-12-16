package daemon

import (
	"context"
	"errors"
	"log/slog"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type fakeReadOnlyChecker struct {
	blocked map[domain.ReviewerHarness]error
}

func (f fakeReadOnlyChecker) CheckReadOnly(h domain.ReviewerHarness) error {
	if err, ok := f.blocked[h]; ok {
		return err
	}
	return nil
}

func TestHarnessBuildQACandidates_PreservesReadOnlyAndIndependence(t *testing.T) {
	req := harnessloop.QARequest{
		ExecutorProvider: "claude-code",
		ExecutorModel:    "claude-sonnet-4-5",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	}
	grant := sqlitestore.HarnessGrant{
		LockedRoleConfigs: map[string]sqlitestore.LockedHarnessRoleConfig{
			"TESTER": {
				Provider: "codex",
				Model:    "gpt-6-luna",
				Effort:   "high",
				Fallbacks: []string{
					"nonro/blocked-model",
					"claude-code/claude-sonnet-4-5",
					"agy/gemini-4-neon-medium:medium",
					"codex/gpt-6-luna:high",
					"agy/gemini-4-neon-high",
				},
			},
		},
	}
	ro := fakeReadOnlyChecker{
		blocked: map[domain.ReviewerHarness]error{
			"nonro": errors.New("provider is not read-only"),
		},
	}

	got, err := buildHarnessQACandidates(req, grant, ro)
	if err != nil {
		t.Fatalf("buildHarnessQACandidates: %v", err)
	}
	want := []harnessQACandidate{
		{harness: "codex", model: "gpt-6-luna", effort: "high"},
		{harness: "agy", model: "gemini-4-neon-medium", effort: "medium"},
		{harness: "agy", model: "gemini-4-neon-high", effort: ""},
	}
	if len(got) != len(want) {
		t.Fatalf("candidates len = %d (%+v), want %d (%+v)", len(got), got, len(want), want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("candidate[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestHarnessAutoQA_FallsBackOnPrimaryFailure(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	now := time.Now().UTC().Truncate(time.Second)
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           "proj-fallback",
		Path:         worktree,
		RegisteredAt: now,
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}
	sess, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID:        "proj-fallback",
		Kind:             domain.KindWorker,
		Harness:          domain.HarnessClaudeCode,
		Activity:         domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:         domain.SessionMetadata{Branch: "feat/fallback", WorkspacePath: worktree},
		AutoInjectReview: true,
		AutoInjectCI:     true,
		CreatedAt:        now,
		UpdatedAt:        now,
	})
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	sessionID := sess.ID

	if _, err := store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeSession,
		ScopeID:   string(sessionID),
		Role:      "EXECUTOR",
		Provider:  "claude-code",
		Model:     "exec-model",
	}); err != nil {
		t.Fatalf("upsert EXECUTOR role config: %v", err)
	}
	if _, err := store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeSession,
		ScopeID:   string(sessionID),
		Role:      "TESTER",
		Provider:  "codex",
		Model:     "gpt-6-luna",
		Effort:    "high",
		Fallbacks: []string{
			"nonro/blocked-model",
			"claude-code/exec-model",
			"agy/gemini-4-neon-medium:medium",
		},
	}); err != nil {
		t.Fatalf("upsert TESTER role config: %v", err)
	}
	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sessionID,
		Scope:     "backend/internal/daemon",
		Role:      "EXECUTOR",
		Model:     "exec-model",
		OwnerOLID: "OL-TEST-FALLBACK",
		Phase:     sqlitestore.HarnessPhase2,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}
	if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sessionID, "approved with fallbacks", baseRev); err != nil {
		t.Fatalf("approve grant: %v", err)
	}

	const runID = "run-autoqa-fallback-1"
	if _, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     runID,
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); err != nil {
		t.Fatalf("acquire run lock: %v", err)
	}
	if _, err := store.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:        sessionID,
		RunID:            runID,
		NextStage:        sqlitestore.HarnessStageQA,
		ExpectedRevision: "rev-1",
	}); err != nil {
		t.Fatalf("transition to QA: %v", err)
	}

	launcher := newFakeHarnessRestartLauncher()
	ro := fakeReadOnlyChecker{
		blocked: map[domain.ReviewerHarness]error{
			"nonro": errors.New("provider is not read-only"),
		},
	}
	autoQA := buildHarnessAutoQAFn(store, launcher, ro, nil)

	type qaOutcome struct {
		res harnessloop.QAResult
		err error
	}
	done := make(chan qaOutcome, 1)
	go func() {
		res, qErr := autoQA(ctx, harnessloop.QARequest{
			SessionID:        sessionID,
			RunID:            runID,
			Revision:         "rev-1",
			WorktreePath:     worktree,
			ExecutorProvider: "claude-code",
			ExecutorModel:    "exec-model",
			ReviewerProvider: "codex",
			ReviewerModel:    "gpt-6-luna",
		})
		done <- qaOutcome{res: res, err: qErr}
	}()

	var firstSpec reviewcore.LaunchSpec
	select {
	case firstSpec = <-launcher.spawned:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for primary Spawn")
	}
	if firstSpec.Harness != "codex" || firstSpec.AgentConfig.Model != "gpt-6-luna" {
		t.Fatalf("primary spec = (%s, %s), want (codex, gpt-6-luna)", firstSpec.Harness, firstSpec.AgentConfig.Model)
	}

	// Simulate primary QA process exiting without submitting a verdict (e.g. quota exhaustion).
	firstHandle := "review-chat:" + firstSpec.ReviewSessionID
	launcher.mu.Lock()
	launcher.aliveHandles[firstHandle+"|"+firstSpec.LaunchID] = false
	launcher.mu.Unlock()

	var fallbackSpec reviewcore.LaunchSpec
	select {
	case fallbackSpec = <-launcher.spawned:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for fallback Spawn")
	}
	if fallbackSpec.Harness != "agy" || fallbackSpec.AgentConfig.Model != "gemini-4-neon-medium" || fallbackSpec.AgentConfig.Effort != "medium" {
		t.Fatalf("fallback spec = (%s, %s, %s), want (agy, gemini-4-neon-medium, medium)",
			fallbackSpec.Harness, fallbackSpec.AgentConfig.Model, fallbackSpec.AgentConfig.Effort)
	}
	if fallbackSpec.ReviewSessionID == firstSpec.ReviewSessionID || fallbackSpec.LaunchID == firstSpec.LaunchID {
		t.Fatalf("fallback reused primary ids: primary=(%s,%s) fallback=(%s,%s)",
			firstSpec.ReviewSessionID, firstSpec.LaunchID, fallbackSpec.ReviewSessionID, fallbackSpec.LaunchID)
	}

	if _, err := store.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            runID,
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "passed on fallback",
	}); err != nil {
		t.Fatalf("complete harness run: %v", err)
	}

	select {
	case out := <-done:
		if out.err != nil {
			t.Fatalf("autoQA returned error: %v", out.err)
		}
		if out.res.Status != sqlitestore.HarnessRoundStatusPass {
			t.Fatalf("expected PASS, got %+v", out.res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for autoQA to return")
	}
}
