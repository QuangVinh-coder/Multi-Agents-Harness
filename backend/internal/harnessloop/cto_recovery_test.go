package harnessloop

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestSelectNextFallbackExecutor_FourPolarIndependenceAndNeverRetriesFailedPair(t *testing.T) {
	t.Parallel()
	current := store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"}
	excluded := []store.HarnessRoleEndpoint{
		{Provider: "agy", Model: "gemini-4-carbon-high"},     // QA_VERIFIER
		{Provider: "claude-code", Model: "claude-sonnet-4-5"}, // BLACKBOX_HACKER
		{Provider: "codex", Model: "gpt-6-luna"},             // CTO
	}
	candidates := []store.HarnessRoleEndpoint{
		{Provider: "codex", Model: "gpt-6.2-sol"},             // same as current -> skip
		{Provider: "agy", Model: "gemini-4-carbon-high"},      // collides with QA_VERIFIER -> skip
		{Provider: "claude-code", Model: "claude-sonnet-4-5"}, // collides with RED_TEAM -> skip
		{Provider: "codex", Model: "gpt-6-luna"},              // collides with CTO -> skip
		{Provider: "claude-code", Model: "claude-opus-4-6"},   // eligible #1!
		{Provider: "agy", Model: "gemini-4-neon-high"},        // eligible #2!
	}

	first, ok := SelectNextFallbackExecutor(current, candidates, excluded, nil)
	require.True(t, ok)
	require.Equal(t, store.HarnessRoleEndpoint{
		Provider: "claude-code",
		Model:    "claude-opus-4-6",
	}, first)

	// Once first is added to tried, SelectNextFallbackExecutor must advance to eligible #2.
	tried := []store.HarnessRoleEndpoint{current, first}
	second, ok := SelectNextFallbackExecutor(first, candidates, excluded, tried)
	require.True(t, ok)
	require.Equal(t, store.HarnessRoleEndpoint{
		Provider: "agy",
		Model:    "gemini-4-neon-high",
	}, second)

	// Once both eligible fallbacks have been tried, SelectNextFallbackExecutor must report exhaustion.
	tried = append(tried, second)
	_, ok = SelectNextFallbackExecutor(second, candidates, excluded, tried)
	require.False(t, ok)

	// Provider-only or model-only exclusions must also be respected.
	_, ok = SelectNextFallbackExecutor(
		current,
		[]store.HarnessRoleEndpoint{{Provider: "agy", Model: "gemini-4-neon-high"}},
		[]store.HarnessRoleEndpoint{{Provider: "agy"}},
		nil,
	)
	require.False(t, ok)
}

func TestCoordinator_CTORecovery_RepeatedSameErrorSwitchesToFourPolarFreshSessionFallbackAndReachesQAPass(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	wt := t.TempDir()
	runGit(t, wt, "init", "-b", "dev")
	runGit(t, wt, "config", "core.autocrlf", "false")
	runGit(t, wt, "config", "user.email", "harness@example.com")
	runGit(t, wt, "config", "user.name", "Harness Test")
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "src"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "src", "service.go"), []byte("package src\n// v0\n"), 0o644))
	runGit(t, wt, "add", ".")
	runGit(t, wt, "commit", "-m", "initial dev commit")

	projectID := domain.ProjectID("proj-cto-fresh-fallback")
	require.NoError(t, s.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(projectID),
		Path:         wt,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	require.NoError(t, s.SetProjectHarnessCommands(ctx, projectID, "echo lint-ok", "echo test-ok"))

	// Configure 4-polar roles on the project, with fallbacks on EXECUTOR where the first 3 entries
	// deliberately collide with QA_VERIFIER, RED_TEAM, and CTO, leaving claude-code/claude-opus-4-6 as the
	// first 4-polar-independent fallback model.
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeProject,
		ScopeID:   string(projectID),
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-6.2-sol",
		Effort:    "high",
		Fallbacks: []string{
			"agy/gemini-4-carbon-high:high",      // collides with QA_VERIFIER
			"claude-code/claude-sonnet-4-5:high", // collides with RED_TEAM
			"codex/gpt-6-luna:high",              // collides with CTO
			"claude-code/claude-opus-4-6:high",   // 4-polar independent fallback!
		},
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeProject,
		ScopeID:   string(projectID),
		Role:      "TESTER",
		Provider:  "agy",
		Model:     "gemini-4-carbon-high",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeProject,
		ScopeID:   string(projectID),
		Role:      "RED_TEAM",
		Provider:  "claude-code",
		Model:     "claude-sonnet-4-5",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeProject,
		ScopeID:   string(projectID),
		Role:      "CTO",
		Provider:  "codex",
		Model:     "gpt-6-luna",
	})
	require.NoError(t, err)

	createdSess, err := s.CreateSession(ctx, domain.SessionRecord{
		ProjectID: projectID,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second),
		UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata:  domain.SessionMetadata{WorkspacePath: wt},
	})
	require.NoError(t, err)
	sid := createdSess.ID

	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: sid,
		Scope:     "src/**",
		Role:      "EXECUTOR",
		Model:     "gpt-6.2-sol",
		OwnerOLID: "OL-001",
		Phase:     "PHASE_2",
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved for CTO fallback test", baseRev)
	require.NoError(t, err)

	var (
		regularFixCalls int
		freshFixReqs    []FreshSessionFixRequest
		qaRequests      []QARequest
		ctoRequests     []CTORequest
	)

	coord := &Coordinator{
		Store:        s,
		RetryBackoff: time.Millisecond,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Digest: "lint-green"}, nil
		},
		AutoFixFreshSessionFn: func(ctx context.Context, req FreshSessionFixRequest) error {
			freshFixReqs = append(freshFixReqs, req)
			// Apply the real fix in a clean session with the switched fallback model!
			fixed := fmt.Sprintf("package src\n// fixed by %s/%s\n", req.SelectedFallback.Provider, req.SelectedFallback.Model)
			return os.WriteFile(filepath.Join(req.WorktreePath, "src", "service.go"), []byte(fixed), 0o644)
		},
	}

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:    sid,
		WorktreePath: wt,
		AutoFixFn: func(ctx context.Context, req FixRequest) error {
			regularFixCalls++
			// Primary model in polluted chat history keeps writing broken output repeating AC-1!
			return os.WriteFile(filepath.Join(wt, "src", "service.go"), []byte(fmt.Sprintf("package src\n// still broken %d\n", regularFixCalls)), 0o644)
		},
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			qaRequests = append(qaRequests, req)
			data, readErr := os.ReadFile(filepath.Join(wt, "src", "service.go"))
			require.NoError(t, readErr)
			if string(data) == "package src\n// fixed by claude-code/claude-opus-4-6\n" {
				return QAResult{
					Status:  store.HarnessRoundStatusPass,
					Summary: "Fallback clean-session fix verified",
				}, nil
			}
			return QAResult{
				Status:  store.HarnessRoundStatusQAFail,
				Summary: "AC-1 race condition in src/service.go remains unfixed",
				Findings: []store.HarnessReviewFinding{{
					ID:          "AC-1",
					File:        "src/service.go",
					Severity:    "HIGH",
					Title:       "Race condition in service handler",
					Description: "Concurrent writes mutate shared map without mutex",
				}},
			}, nil
		},
		AutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
			ctoRequests = append(ctoRequests, req)
			return CTOResult{
				Decision: CTODecisionRetryFix,
				Reason:   "Executor is repeating the identical race defect in polluted chat context",
				Guidance: "Spawn fresh session with fallback model and guard map access with sync.RWMutex",
				Provider: "codex",
				Model:    "gpt-6-luna",
			}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	require.False(t, snap.State.EscalationLocked)

	// 1. Regular AutoFixFn ran ONLY once (between QA fail #1 and QA fail #2); CTO arbitration preferred AutoFixFreshSessionFn!
	require.Equal(t, 1, regularFixCalls, "polluted-chat AutoFixFn must not be used when CTO detects RepeatedSameError and AutoFixFreshSessionFn is wired")
	require.Len(t, ctoRequests, 1)
	require.True(t, ctoRequests[0].RepeatedSameError)

	// 2. Verify FreshSessionFixRequest fields and 4-polar-independent fallback selection.
	require.Len(t, freshFixReqs, 1)
	fReq := freshFixReqs[0]
	require.Equal(t, sid, fReq.SessionID)
	require.Equal(t, projectID, fReq.ProjectID)
	require.Equal(t, "codex", fReq.CurrentProvider)
	require.Equal(t, "gpt-6.2-sol", fReq.CurrentModel)
	require.True(t, fReq.HasFallbackSwitch)
	require.Equal(t, store.HarnessRoleEndpoint{
		Provider: "claude-code",
		Model:    "claude-opus-4-6",
	}, fReq.SelectedFallback)
	require.True(t, fReq.StagnationStats.RepeatedSameError)
	require.Equal(t, 1, fReq.Attempt)
	require.Contains(t, fReq.CTODirective, "sync.RWMutex")
	require.Contains(t, fReq.RepeatedErrorSummary, "AC-1 race condition")

	// Confirm SelectNextFallbackExecutor on the request's slices produces the exact same 4-polar fallback.
	reselected, ok := SelectNextFallbackExecutor(
		store.HarnessRoleEndpoint{Provider: fReq.CurrentProvider, Model: fReq.CurrentModel},
		fReq.FallbackCandidates,
		fReq.ExcludedProvidersOrModels,
		fReq.TriedExecutors,
	)
	require.True(t, ok)
	require.Equal(t, fReq.SelectedFallback, reselected)

	// 3. Verify the post-CTO QA round recorded the switched fallback Executor while preserving 4-polar independence!
	require.Len(t, qaRequests, 3)
	require.Equal(t, "claude-code", qaRequests[2].ExecutorProvider)
	require.Equal(t, "claude-opus-4-6", qaRequests[2].ExecutorModel)
	require.Equal(t, "agy", qaRequests[2].ReviewerProvider)
	require.Equal(t, "gemini-4-carbon-high", qaRequests[2].ReviewerModel)
}

func TestRollbackScopedNodeChanges_ProtectsMainMasterAndPreservesSiblingFiles(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("refuses_protected_main_or_master_branch", func(t *testing.T) {
		for _, protectedBranch := range []string{"main", "master"} {
			dir := t.TempDir()
			runGit(t, dir, "init", "-b", protectedBranch)
			runGit(t, dir, "config", "user.email", "studio@example.com")
			runGit(t, dir, "config", "user.name", "Studio Test")
			target := filepath.Join(dir, "Assets", "Scripts", "UI", "Menu.cs")
			require.NoError(t, os.MkdirAll(filepath.Dir(target), 0o755))
			require.NoError(t, os.WriteFile(target, []byte("original\n"), 0o644))
			runGit(t, dir, "add", ".")
			runGit(t, dir, "commit", "-m", "init")

			require.NoError(t, os.WriteFile(target, []byte("modified-on-protected\n"), 0o644))

			_, err := UndoNodeChanges(ctx, nil, NodeRollbackRequest{
				WorkspaceRoot:     dir,
				AllowedFilesScope: "Assets/Scripts/UI/**",
			})
			require.ErrorIs(t, err, store.ErrHarnessProtectedBranchLease)

			// Verify protected branch file was NOT reverted!
			content, readErr := os.ReadFile(target)
			require.NoError(t, readErr)
			require.Equal(t, "modified-on-protected\n", string(content))
		}
	})

	t.Run("reverts_only_stuck_node_scope_and_preserves_completed_sibling_files", func(t *testing.T) {
		dir := t.TempDir()
		runGit(t, dir, "init", "-b", "dev")
		runGit(t, dir, "config", "core.autocrlf", "false")
		runGit(t, dir, "config", "user.email", "studio@example.com")
		runGit(t, dir, "config", "user.name", "Studio Test")

		uiHUD := filepath.Join(dir, "Assets", "Scripts", "UI", "HUD.cs")
		uiInv := filepath.Join(dir, "Assets", "Scripts", "UI", "Inventory.cs")
		siblingMesh := filepath.Join(dir, "Assets", "Art", "Models", "Hero.glb")
		require.NoError(t, os.MkdirAll(filepath.Dir(uiHUD), 0o755))
		require.NoError(t, os.MkdirAll(filepath.Dir(siblingMesh), 0o755))
		require.NoError(t, os.WriteFile(uiHUD, []byte("HUD-v1\n"), 0o644))
		require.NoError(t, os.WriteFile(uiInv, []byte("Inventory-v1\n"), 0o644))
		require.NoError(t, os.WriteFile(siblingMesh, []byte("Hero-v1\n"), 0o644))
		runGit(t, dir, "add", ".")
		runGit(t, dir, "commit", "-m", "baseline")

		// Sibling Node A (03 - 3D Modeling) completes uncommitted work in Assets/Art/Models/**.
		require.NoError(t, os.WriteFile(siblingMesh, []byte("Hero-v2-completed-by-sibling\n"), 0o644))
		siblingSword := filepath.Join(dir, "Assets", "Art", "Models", "Sword.glb")
		siblingSwordMeta := filepath.Join(dir, "Assets", "Art", "Models", "Sword.glb.meta")
		require.NoError(t, os.WriteFile(siblingSword, []byte("Sword-GLB-completed\n"), 0o644))
		require.NoError(t, os.WriteFile(siblingSwordMeta, []byte("guid: sword\n"), 0o644))

		task, err := OpenTaskSnapshots(t.TempDir()).enterFolder(ctx, dir, nil, 0)
		require.NoError(t, err)
		defer task.leave()
		require.NoError(t, task.begin(ctx, taskStart{batchID: "b", nodeID: "stuck", spec: folderSpec{Scope: []string{"Assets/Scripts/UI/**"}}}))

		// Stuck Node B (07 - UI) modifies HUD.cs, deletes Inventory.cs, and creates untracked BrokenPopup.cs + .meta.
		require.NoError(t, os.WriteFile(uiHUD, []byte("HUD-corrupted-by-stuck-node\n"), 0o644))
		require.NoError(t, os.Remove(uiInv))
		brokenPopup := filepath.Join(dir, "Assets", "Scripts", "UI", "Popup", "BrokenPopup.cs")
		brokenPopupMeta := filepath.Join(dir, "Assets", "Scripts", "UI", "Popup", "BrokenPopup.cs.meta")
		require.NoError(t, os.MkdirAll(filepath.Dir(brokenPopup), 0o755))
		require.NoError(t, os.WriteFile(brokenPopup, []byte("syntax error {{{\n"), 0o644))
		require.NoError(t, os.WriteFile(brokenPopupMeta, []byte("guid: broken-popup\n"), 0o644))

		rolled, err := UndoNodeChanges(ctx, nil, NodeRollbackRequest{
			WorkspaceRoot:       dir,
			AllowedFilesScope:   "Assets/Scripts/UI/**",
			task:                task,
			ProtectedBranches:   []string{"main", "master"},
			AutoPairSidecarExts: []string{".meta"},
		})
		require.NoError(t, err)
		require.ElementsMatch(t, []string{
			"Assets/Scripts/UI/HUD.cs",
			"Assets/Scripts/UI/Inventory.cs",
			"Assets/Scripts/UI/Popup/BrokenPopup.cs",
			"Assets/Scripts/UI/Popup/BrokenPopup.cs.meta",
		}, rolled.touched())

		// Stuck Node B's tracked edits/deletions are restored and untracked files removed:
		hudBytes, err := os.ReadFile(uiHUD)
		require.NoError(t, err)
		require.Equal(t, "HUD-v1\n", string(hudBytes))

		invBytes, err := os.ReadFile(uiInv)
		require.NoError(t, err)
		require.Equal(t, "Inventory-v1\n", string(invBytes))

		_, err = os.Stat(brokenPopup)
		require.ErrorIs(t, err, os.ErrNotExist)
		_, err = os.Stat(brokenPopupMeta)
		require.ErrorIs(t, err, os.ErrNotExist)

		// Completed Sibling Node A's modified + untracked files MUST remain 100% intact!
		heroBytes, err := os.ReadFile(siblingMesh)
		require.NoError(t, err)
		require.Equal(t, "Hero-v2-completed-by-sibling\n", string(heroBytes))

		swordBytes, err := os.ReadFile(siblingSword)
		require.NoError(t, err)
		require.Equal(t, "Sword-GLB-completed\n", string(swordBytes))
	})
}

func TestFullAutoManager_QuarantineOnStuck_RollsBackStuckItemAndCompletesHealthySiblingOnSharedWorktree(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	wt := t.TempDir()
	runGit(t, wt, "init", "-b", "dev")
	runGit(t, wt, "config", "core.autocrlf", "false")
	runGit(t, wt, "config", "user.email", "harness@example.com")
	runGit(t, wt, "config", "user.name", "Harness Test")
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "stuck"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "healthy"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "stuck", "mod.txt"), []byte("baseline\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "healthy", "ok.txt"), []byte("baseline\n"), 0o644))
	runGit(t, wt, "add", ".")
	runGit(t, wt, "commit", "-m", "initial")

	pid := domain.ProjectID("proj-fa-quarantine")
	require.NoError(t, s.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         wt,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	require.NoError(t, s.SetProjectHarnessCommands(ctx, pid, "echo lint-ok", "echo test-ok"))
	_, err := s.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileGeneric,
	})
	require.NoError(t, err)

	for _, rc := range []store.UpsertRoleConfigInput{
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(pid), Role: "EXECUTOR", Provider: "codex", Model: "gpt-6.2-sol"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(pid), Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(pid), Role: "CTO", Provider: "claude-code", Model: "claude-opus-4-6"},
	} {
		_, err := s.UpsertRoleConfig(ctx, rc)
		require.NoError(t, err)
	}

	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)

	// Create 2 sessions and sort their generated IDs so sid1 < sid2 (runs first in shared-worktree queue).
	c1, err := s.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second),
		UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata:  domain.SessionMetadata{WorkspacePath: wt},
	})
	require.NoError(t, err)
	c2, err := s.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second),
		UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata:  domain.SessionMetadata{WorkspacePath: wt},
	})
	require.NoError(t, err)
	sid1, sid2 := c1.ID, c2.ID
	if sid1 > sid2 {
		sid1, sid2 = sid2, sid1
	}
	for _, item := range []struct {
		sid   domain.SessionID
		scope string
	}{
		{sid1, "stuck/**"},
		{sid2, "healthy/**"},
	} {
		_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
			SessionID: item.sid,
			Scope:     item.scope,
			Role:      "EXECUTOR",
			Model:     "gpt-6.2-sol",
			OwnerOLID: "OL-001",
			Phase:     "PHASE_2",
		})
		require.NoError(t, err)
		_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, item.sid, "approved", baseRev)
		require.NoError(t, err)
	}

	var mu sync.Mutex
	coord := &Coordinator{
		Store:        s,
		RetryBackoff: time.Millisecond,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Digest: "ok"}, nil
		},
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			mu.Lock()
			defer mu.Unlock()
			if req.SessionID == sid1 {
				_ = os.WriteFile(filepath.Join(wt, "stuck", "mod.txt"), []byte("dirty-stuck-edit\n"), 0o644)
				return os.WriteFile(filepath.Join(wt, "stuck", "untracked_bad.txt"), []byte("bad\n"), 0o644)
			}
			return os.WriteFile(filepath.Join(wt, "healthy", "ok.txt"), []byte("healthy-feature-done\n"), 0o644)
		},
		DefaultAutoFixFn: func(ctx context.Context, req FixRequest) error {
			return nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			if req.SessionID == sid1 {
				return QAResult{
					Status:  store.HarnessRoundStatusQAFail,
					Summary: "Unrecoverable design defect in stuck/mod.txt",
					Findings: []store.HarnessReviewFinding{{
						ID:    "AC-STUCK",
						File:  "stuck/mod.txt",
						Title: "Invalid schema",
					}},
				}, nil
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "healthy sibling verified"}, nil
		},
		DefaultAutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
			return CTOResult{
				Decision: CTODecisionEscalateOwner,
				Reason:   "Requires external Owner schema decision; quarantine stuck task",
				Provider: "claude-code",
				Model:    "claude-opus-4-6",
			}, nil
		},
	}

	mgr := &UnifiedFullAutoCompat{
		Store:             s,
		Coordinator:       coord,
		QuarantineOnStuck: true,
	}

	_, err = mgr.Start(ctx, StartFullAutoInput{
		ProjectID:         pid,
		Mode:              store.FullAutoModeUntilDone,
		QuarantineOnStuck: true,
	})
	require.NoError(t, err)
	mgr.Wait()

	// Stuck task's files were cleanly rolled back:
	stuckMod, err := os.ReadFile(filepath.Join(wt, "stuck", "mod.txt"))
	require.NoError(t, err)
	require.Equal(t, "baseline\n", string(stuckMod))
	_, err = os.Stat(filepath.Join(wt, "stuck", "untracked_bad.txt"))
	require.ErrorIs(t, err, os.ErrNotExist)

	// Healthy sibling completed and committed handoff on the shared dev branch!
	healthyBytes, err := os.ReadFile(filepath.Join(wt, "healthy", "ok.txt"))
	require.NoError(t, err)
	require.Equal(t, "healthy-feature-done\n", string(healthyBytes))

	snap1, err := s.GetHarnessReviewSnapshot(ctx, sid1)
	require.NoError(t, err)
	require.Equal(t, StudioDAGNodeStatusQuarantined, snap1.State.ReviewStatus)

	snap2, err := s.GetHarnessReviewSnapshot(ctx, sid2)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap2.State.ReviewStatus)

	faSnap, err := mgr.GetLatest(ctx, pid)
	require.NoError(t, err)
	require.NotNil(t, faSnap.Run)
	require.Equal(t, store.FullAutoStatusCompleted, faSnap.Run.Status)
	require.Equal(t, 1, faSnap.Run.DoneCount)
	require.Equal(t, 1, faSnap.Run.BlockedCount)
}

func TestStudioDAG_CoordinatorPathA_CTOFallbackExhaustionQuarantinesAndSiblingsComplete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", "dev")
	runGit(t, dir, "config", "core.autocrlf", "false")
	runGit(t, dir, "config", "user.email", "studio@example.com")
	runGit(t, dir, "config", "user.name", "Studio Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("Studio Path A\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "init")

	pid := domain.ProjectID("proj-dag-coord-path-a")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         dir,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "echo lint-ok", "echo test-ok"))
	_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileGeneric,
	})
	require.NoError(t, err)

	for _, rc := range []store.UpsertRoleConfigInput{
		{
			ScopeType: store.HarnessRoleScopeProject,
			ScopeID:   string(pid),
			Role:      "EXECUTOR",
			Provider:  "codex",
			Model:     "gpt-6.2-sol",
			Fallbacks: []string{
				"agy/gemini-4-carbon-high",    // collides with TESTER
				"claude-code/claude-opus-4-6", // eligible 4-polar fallback
			},
		},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(pid), Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(pid), Role: "RED_TEAM", Provider: "claude-code", Model: "claude-sonnet-4-5"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(pid), Role: "CTO", Provider: "codex", Model: "gpt-6-luna"},
	} {
		_, err := st.UpsertRoleConfig(ctx, rc)
		require.NoError(t, err)
	}

	// Create 3 sessions sharing the same in-place dev workspace; ensure stuck session ID < sibling session ID!
	sA, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second), UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata: domain.SessionMetadata{WorkspacePath: dir},
	})
	require.NoError(t, err)
	sB, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second), UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata: domain.SessionMetadata{WorkspacePath: dir},
	})
	require.NoError(t, err)
	sDep, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second), UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata: domain.SessionMetadata{WorkspacePath: dir},
	})
	require.NoError(t, err)

	stuckSID, healthySID := sA.ID, sB.ID
	if stuckSID > healthySID {
		stuckSID, healthySID = healthySID, stuckSID
	}
	depSID := sDep.ID

	var freshAttempts int
	coord := &Coordinator{
		Store:        st,
		RetryBackoff: time.Millisecond,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Digest: "ok"}, nil
		},
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			if req.SessionID == stuckSID {
				p := filepath.Join(req.WorktreePath, "Tools", "broken_auth.go")
				if mkErr := os.MkdirAll(filepath.Dir(p), 0o755); mkErr != nil {
					return mkErr
				}
				return os.WriteFile(p, []byte("package tools\n// broken v1\n"), 0o644)
			}
			if req.SessionID == healthySID {
				p := filepath.Join(req.WorktreePath, "docs", "design", "combat_economy.json")
				if mkErr := os.MkdirAll(filepath.Dir(p), 0o755); mkErr != nil {
					return mkErr
				}
				return os.WriteFile(p, []byte(`{"staminaCost":15}`), 0o644)
			}
			t.Fatalf("blocked dependent session %s should never execute", req.SessionID)
			return nil
		},
		DefaultAutoFixFn: func(ctx context.Context, req FixRequest) error {
			return os.WriteFile(filepath.Join(req.WorktreePath, "Tools", "broken_auth.go"), []byte("package tools\n// broken v2\n"), 0o644)
		},
		AutoFixFreshSessionFn: func(ctx context.Context, req FreshSessionFixRequest) error {
			freshAttempts++
			require.Equal(t, store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"}, req.SelectedFallback)
			return os.WriteFile(filepath.Join(req.WorktreePath, "Tools", "broken_auth.go"), []byte("package tools\n// still broken on fallback\n"), 0o644)
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			if req.SessionID == stuckSID {
				return QAResult{
					Status:   store.HarnessRoundStatusQAFail,
					Summary:  "AC-AUTH-1 token signature bypass remains vulnerable",
					Findings: []store.HarnessReviewFinding{{ID: "AC-AUTH-1", File: "Tools/broken_auth.go", Title: "Token bypass"}},
				}, nil
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "Economy JSON verified"}, nil
		},
		DefaultAutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
			return CTOResult{
				Decision: CTODecisionRetryFix,
				Reason:   "Auth token bypass repeated across attempts",
				Guidance: "Verify HMAC key source",
				Provider: "codex",
				Model:    "gpt-6-luna",
			}, nil
		},
	}

	orch, err := coord.NewStudioDAGOrchestrator()
	require.NoError(t, err)

	res, err := orch.Execute(ctx, StudioDAGRunRequest{
		ProjectID:         pid,
		BatchID:           "batch-coord-path-a",
		WorkspaceRoot:     dir,
		Brief:             "Path A session-backed quarantine & sibling continuation",
		QuarantineOnStuck: true,
		InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{
			{
				ID:                "pa-stuck-netcode",
				SessionID:         stuckSID,
				GuildID:           "09",
				Title:             "Auth Token Verifier",
				TaskPrompt:        "Implement auth verifier",
				AllowedFilesScope: "Tools/**",
				SeqOrder:          1,
			},
			{
				ID:                "pa-dep-netcode",
				SessionID:         depSID,
				GuildID:           "09",
				Title:             "Session Store Wiring",
				TaskPrompt:        "Depends on pa-stuck-netcode",
				DependsOnNodeIDs:  []string{"pa-stuck-netcode"},
				AllowedFilesScope: "scripts/**",
				SeqOrder:          2,
			},
			{
				ID:                "pa-healthy-design",
				SessionID:         healthySID,
				GuildID:           "01",
				Title:             "Combat Economy Spec",
				TaskPrompt:        "Write combat_economy.json",
				AllowedFilesScope: "docs/design/**",
				SeqOrder:          3,
			},
		},
		SpecQAFn: func(ctx context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
			return SpecQAOutput{
				ContractID:         "qc-coord-path-a",
				NormalizedBrief:    inv.Brief,
				AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Clean studio delivery"}},
			}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessDAGPhaseNoReleaseDistill, res.CompletedPhase)
	require.Equal(t, StudioDAGBatchStatusCompletedWithQuarantine, res.Status)
	require.Equal(t, 1, freshAttempts, "must try the single 4-polar fallback once before exhausting and quarantining")

	// Stuck node's file was rolled back and deleted; sibling's file remains intact!
	_, err = os.Stat(filepath.Join(dir, "Tools", "broken_auth.go"))
	require.ErrorIs(t, err, os.ErrNotExist)
	econBytes, err := os.ReadFile(filepath.Join(dir, "docs", "design", "combat_economy.json"))
	require.NoError(t, err)
	require.Equal(t, `{"staminaCost":15}`, string(econBytes))

	nStuck, err := st.GetHarnessProductionDAGNode(ctx, "pa-stuck-netcode")
	require.NoError(t, err)
	require.Equal(t, StudioDAGNodeStatusQuarantined, nStuck.Status)
	require.Contains(t, nStuck.BlockReason, ErrCTOFallbackExhausted.Error())

	nDep, err := st.GetHarnessProductionDAGNode(ctx, "pa-dep-netcode")
	require.NoError(t, err)
	require.Equal(t, store.HarnessDAGNodeBlocked, nDep.Status)
	require.Equal(t, "upstream node pa-stuck-netcode quarantined", nDep.BlockReason)

	nHealthy, err := st.GetHarnessProductionDAGNode(ctx, "pa-healthy-design")
	require.NoError(t, err)
	require.Equal(t, store.HarnessDAGNodeDone, nHealthy.Status)
}
