package session

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apierr"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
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

func TestSpawnOrchestrator_InPlaceBranchLeasePolicyAndReplacementVerification(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)
	repoDir := newWorkspaceRepo(t) // checked out on main

	const pid = domain.ProjectID("in-place-orch-proj")
	if err := st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         repoDir,
		RegisteredAt: now,
		Config: domain.ProjectConfig{
			Orchestrator: domain.RoleOverride{Harness: domain.HarnessCodex},
		},
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}

	// 1. The stored setting still says WORKTREE by default, and the Orchestrator works in the project folder all the same.
	var captured ports.SpawnConfig
	cmd := &fakeCommander{}
	cmd.spawnFunc = func(cfg ports.SpawnConfig) domain.SessionRecord {
		captured = cfg
		harness := cfg.Harness
		if harness == "" {
			harness = domain.HarnessCodex
		}
		branch := "orchestrator/in-place-orc-orchestrator"
		wsPath := filepath.Join(t.TempDir(), "wt-1")
		if cfg.InPlaceWorkspace {
			branch = "main"
			wsPath = repoDir
		}
		rec, err := st.CreateSession(ctx, domain.SessionRecord{
			ProjectID: cfg.ProjectID,
			Kind:      cfg.Kind,
			Harness:   harness,
			Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
			Metadata:  domain.SessionMetadata{Branch: branch, WorkspacePath: wsPath},
			CreatedAt: now,
			UpdatedAt: now,
		})
		if err != nil {
			t.Fatalf("CreateSession: %v", err)
		}
		return rec
	}
	svc := NewWithDeps(Deps{Manager: cmd, Store: st, DataDir: t.TempDir()})
	if _, err := svc.SpawnOrchestrator(ctx, pid, false, domain.SessionModeChat, ""); err != nil {
		t.Fatalf("SpawnOrchestrator without a stored setting: %v", err)
	}
	if !captured.InPlaceWorkspace {
		t.Fatalf("the Orchestrator got a copy of the project")
	}

	// 2. Enable IN_PLACE_BRANCH_LEASE policy: SpawnOrchestrator(clean=true) enables InPlaceWorkspace=true,
	// does NOT block on protected branch main, and passes verifyOrchestratorReplacement!
	if _, err := st.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:     pid,
		WorkspaceMode: sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
	}); err != nil {
		t.Fatalf("UpsertHarnessProjectPolicy: %v", err)
	}
	sess, err := svc.SpawnOrchestrator(ctx, pid, true, domain.SessionModeChat, "")
	if err != nil {
		t.Fatalf("IN_PLACE_BRANCH_LEASE SpawnOrchestrator(clean=true) failed: %v", err)
	}
	if !captured.InPlaceWorkspace {
		t.Fatalf("expected IN_PLACE_BRANCH_LEASE policy to set cfg.InPlaceWorkspace=true for Orchestrator")
	}
	if sess.Metadata.Branch != "main" || !sameWorkspacePath(sess.Metadata.WorkspacePath, repoDir) {
		t.Fatalf("in-place orchestrator metadata = %+v, want branch=main path=%s", sess.Metadata, repoDir)
	}

	// 3. verifyOrchestratorReplacement accepts Vinh_dev, HEAD, and unpublished empty WorkspacePath under IN_PLACE,
	// while rejecting an unrelated worktree path.
	project, _, _ := st.GetProject(ctx, string(pid))
	for _, tc := range []struct {
		name   string
		branch string
		wsPath string
		wantOK bool
	}{
		{name: "dev branch on project path", branch: "Vinh_dev", wsPath: repoDir, wantOK: true},
		{name: "detached HEAD on project path", branch: "HEAD", wsPath: repoDir, wantOK: true},
		{name: "async spawn before workspace publish", branch: "", wsPath: "", wantOK: true},
		{name: "wrong worktree path rejected", branch: "Vinh_dev", wsPath: t.TempDir(), wantOK: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var s domain.Session
			s.ID = "in-place-orch-proj-99"
			s.Kind = domain.KindOrchestrator
			s.Harness = domain.HarnessCodex
			s.Metadata.Branch = tc.branch
			s.Metadata.WorkspacePath = tc.wsPath
			err := svc.verifyOrchestratorReplacement(ctx, project, s)
			if tc.wantOK && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if !tc.wantOK {
				var apiErr *apierr.Error
				if !errors.As(err, &apiErr) || apiErr.Code != "ORCHESTRATOR_REPLACEMENT_UNVERIFIED" {
					t.Fatalf("got %v, want ORCHESTRATOR_REPLACEMENT_UNVERIFIED", err)
				}
			}
		})
	}

	// 4. A worker works in the project folder too; one that names its own branch gets a copy for it.
	captured = ports.SpawnConfig{}
	if _, _, _, err := svc.Spawn(ctx, ports.SpawnConfig{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Prompt:    "Manual worker task",
	}); err != nil {
		t.Fatalf("manual worker Spawn: %v", err)
	}
	if !captured.InPlaceWorkspace {
		t.Fatalf("the worker got a copy of the project")
	}
	captured = ports.SpawnConfig{}
	if _, _, _, err := svc.Spawn(ctx, ports.SpawnConfig{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Prompt:    "Manual worker task",
		Branch:    "feature/own-branch",
	}); err != nil {
		t.Fatalf("worker Spawn with its own branch: %v", err)
	}
	if captured.InPlaceWorkspace {
		t.Fatalf("a worker with its own branch must not work in the project folder")
	}
}
