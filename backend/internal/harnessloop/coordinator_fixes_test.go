package harnessloop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestCoordinator_CTORetryFix_InPlaceLeaseDoesNotSelfDeadlock(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := t.TempDir()

	runGit(t, dir, "init", "-b", "dev-cto-c6")
	runGit(t, dir, "config", "user.email", "c6@example.com")
	runGit(t, dir, "config", "user.name", "C6 Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "app.txt"), []byte("v1\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "init")

	pid := domain.ProjectID("proj-c6-lease")
	now := time.Now().UTC().Truncate(time.Second)
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "go version", ""))
	_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileGeneric,
	})
	require.NoError(t, err)

	sess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID:   pid,
		DisplayName: "C6 Worker",
		Kind:        domain.KindWorker,
		Harness:     domain.HarnessCodex,
		Activity:    domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:    domain.SessionMetadata{Branch: "dev-cto-c6", WorkspacePath: dir, Model: "gpt-6.2-sol"},
		CreatedAt:   now,
		UpdatedAt:   now,
	})
	require.NoError(t, err)
	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID:     sess.ID,
		Scope:         "app.txt",
		Role:          "EXECUTOR",
		Model:         "gpt-6.2-sol",
		OwnerOLID:     "OL-C6-TEST",
		Phase:         store.HarnessPhase2,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
	})
	require.NoError(t, err)
	baseRev, _, err := ComputeWorktreeRevision(ctx, dir)
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrantWithBaseRevision(ctx, sess.ID, "ok", baseRev)
	require.NoError(t, err)

	var qaCalls atomic.Int32
	var ctoCalls atomic.Int32
	var sawLeaseEnvInFix atomic.Bool
	coord := &Coordinator{
		Store:        st,
		LeaseManager: &WorkspaceLeaseManager{Store: st},
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
		DefaultAutoFixFn: func(_ context.Context, req FixRequest) error {
			if len(req.LeaseEnvVars) > 0 {
				sawLeaseEnvInFix.Store(true)
			}
			return os.WriteFile(filepath.Join(dir, "app.txt"), []byte("fixed-"+req.Revision+"\n"), 0o644)
		},
		DefaultAutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
			n := qaCalls.Add(1)
			if n <= 2 {
				return QAResult{Status: store.HarnessRoundStatusQAFail, Summary: "fail before CTO"}, nil
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "passed after CTO retry"}, nil
		},
		DefaultAutoCTOFn: func(_ context.Context, _ CTORequest) (CTOResult, error) {
			ctoCalls.Add(1)
			return CTOResult{
				Decision: CTODecisionRetryFix,
				Reason:   "targeted fix needed",
				Guidance: "rewrite app.txt",
				Provider: "claude-code",
				Model:    "claude-opus-4-6",
			}, nil
		},
	}

	// Bounded lease wait (10s) ensures any self-deadlock fails fast with a lease timeout instead of hanging 5 minutes,
	// while giving Windows git subprocesses headroom under parallel package test load.
	runCtx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	snap, err := coord.TriggerReview(runCtx, TriggerReviewInput{
		SessionID:        sess.ID,
		WorktreePath:     dir,
		Timeout:          10 * time.Second,
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "agy",
		ReviewerModel:    "gemini-4-carbon-high",
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	require.Equal(t, int32(1), ctoCalls.Load())
	require.Equal(t, int32(3), qaCalls.Load())
	require.True(t, sawLeaseEnvInFix.Load(), "expected active workspace lease env vars in Executor fix turn")
}

func TestCoordinator_H2_BaseTreeSHAIsolatesPriorGuildAndM3CarriesForwardUntouched3DEvidence(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := t.TempDir()

	runGit(t, dir, "init", "-b", "dev-h2-m3")
	runGit(t, dir, "config", "user.email", "h2m3@example.com")
	runGit(t, dir, "config", "user.name", "H2M3 Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("base\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "init")

	// Simulate Guild 1 leaving an uncommitted file in its own directory on the shared dev branch.
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Audio"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Audio", "guild1.wav"), []byte("guild1-audio"), 0o644))

	// Capture Guild 2's pre-node snapshot (BaseRevision is "snap:...", BaseTreeSHA is a real git tree SHA).
	baseRev, baseTreeSHA, err := CaptureWorktreeTreeSHAWithOptions(ctx, dir, nil)
	require.NoError(t, err)
	require.True(t, len(baseTreeSHA) == 40)

	pid := domain.ProjectID("proj-h2-m3")
	now := time.Now().UTC().Truncate(time.Second)
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "go version", ""))
	_, err = st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
	})
	require.NoError(t, err)

	sess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID:   pid,
		DisplayName: "Guild 2 TechArt",
		Kind:        domain.KindWorker,
		Harness:     domain.HarnessCodex,
		Activity:    domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:    domain.SessionMetadata{Branch: "dev-h2-m3", WorkspacePath: dir, Model: "gpt-6.2-sol"},
		CreatedAt:   now,
		UpdatedAt:   now,
	})
	require.NoError(t, err)
	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID:     sess.ID,
		Scope:         "Assets/Scripts/**, Assets/Models/**",
		Role:          "EXECUTOR",
		Model:         "gpt-6.2-sol",
		OwnerOLID:     "OL-H2-M3",
		Phase:         store.HarnessPhase2,
		BaseRevision:  baseRev,
		GuildID:       store.HarnessGuild3DTechArt,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrantWithBaseRevision(ctx, sess.ID, "ok", baseRev)
	require.NoError(t, err)

	// Guild 2 creates a 3D asset + script and registers valid on-disk contact_sheet_6view evidence on rev1.
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Models"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Scripts"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "QA_Artifacts"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Models", "goblin.fbx"), []byte("fbx-v1"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Goblin.cs"), []byte("class Goblin {}\n"), 0o644))
	evBytes := []byte("\x89PNG\r\n\x1a\n6view-goblin")
	evSum := sha256.Sum256(evBytes)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "QA_Artifacts", "goblin_6view.png"), evBytes, 0o644))

	pol, err := st.GetHarnessProjectPolicy(ctx, pid)
	require.NoError(t, err)
	rev1, _, err := ComputeWorktreeRevisionWithOptions(ctx, dir, pol.IgnoreGlobs)
	require.NoError(t, err)
	_, err = st.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
		ProjectID:        pid,
		SessionID:        sess.ID,
		RunID:            "initial",
		ACID:             "AC-1",
		GuildID:          store.HarnessGuild3DTechArt,
		Kind:             store.HarnessEvidenceContactSheet6View,
		FilePath:         "QA_Artifacts/goblin_6view.png",
		SHA256:           hex.EncodeToString(evSum[:]),
		MimeType:         "image/png",
		VerifiedRevision: rev1,
	})
	require.NoError(t, err)

	// QA round 1 fails asking for a small C# comment fix; Executor updates Goblin.cs ONLY (not goblin.fbx!).
	// H2 must NOT blame Guild 2 for Guild 1's Assets/Audio/guild1.wav!
	// M3 must carry forward goblin_6view.png cleanly on rev2 because no 3D/texture/material files changed!
	var qaCalls atomic.Int32
	coord := &Coordinator{
		Store:        st,
		LeaseManager: &WorkspaceLeaseManager{Store: st},
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
		DefaultAutoFixFn: func(_ context.Context, _ FixRequest) error {
			return os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Goblin.cs"), []byte("// fixed\nclass Goblin {}\n"), 0o644)
		},
		DefaultAutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
			if qaCalls.Add(1) == 1 {
				return QAResult{Status: store.HarnessRoundStatusQAFail, Summary: "add doc comment in Goblin.cs"}, nil
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "all good"}, nil
		},
	}

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:             sess.ID,
		WorktreePath:          dir,
		BaseTreeSHA:           baseTreeSHA,
		GuildID:               store.HarnessGuild3DTechArt,
		VerificationProfile:   store.HarnessVerificationProfileUnity3DStudio,
		RequiredEvidenceKinds: []string{store.HarnessEvidenceContactSheet6View},
		ExecutorProvider:      "codex",
		ExecutorModel:         "gpt-6.2-sol",
		ReviewerProvider:      "agy",
		ReviewerModel:         "gemini-4-carbon-high",
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus, "needsYou=%q", snap.State.NeedsYouReason)
	require.Equal(t, int32(2), qaCalls.Load())
}
