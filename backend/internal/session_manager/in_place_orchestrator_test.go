package sessionmanager

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/workspace/gitworktree"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/lifecycle"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func newInPlaceOrchestratorTestEnv(t *testing.T) (*Manager, *store.Store, string) {
	t.Helper()
	ctx := context.Background()
	repo := newManagerGitRepo(t)
	runManagerGit(t, repo, "checkout", "-b", "Vinh_dev")

	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)
	if err := st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           "mer",
		Path:         repo,
		RegisteredAt: now,
		Config: domain.ProjectConfig{
			DefaultBranch: "main",
			// Both scripts intentionally fail if mistakenly invoked on the primary workspace.
			PostCreate: []string{"exit 43"},
			PreRemove:  []string{"exit 42"},
			Orchestrator: domain.RoleOverride{
				Harness: domain.HarnessCodex,
			},
		},
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}

	ws, err := gitworktree.New(gitworktree.Options{
		ManagedRoot:  t.TempDir(),
		RepoResolver: gitworktree.StaticRepoResolver{"mer": repo},
	})
	if err != nil {
		t.Fatalf("gitworktree.New: %v", err)
	}
	lcm := lifecycle.New(st, nil)
	m := New(Deps{
		Runtime:   &fakeRuntime{},
		Agents:    fakeAgents{},
		Workspace: ws,
		Store:     st,
		Lifecycle: lcm,
		Messenger: &fakeMessenger{},
		Chat:      &recordingLauncher{},
		DataDir:   t.TempDir(),
		Clock:     func() time.Time { return time.Now().UTC() },
	})
	m.lookPath = func(bin string) (string, error) { return "/usr/bin/" + bin, nil }
	m.executable = func() (string, error) { return "/usr/bin/ao", nil }
	m.runBackground = func(work func()) { work() }
	return m, st, repo
}

func assertOwnerPrimaryRepoIntact(t *testing.T, repo, wantBranch, markerFile, wantContent string) {
	t.Helper()
	if _, err := os.Stat(repo); err != nil {
		t.Fatalf("primary repo %s missing or damaged: %v", repo, err)
	}
	if wantBranch != "" {
		gotBranch := strings.TrimSpace(runManagerGit(t, repo, "rev-parse", "--abbrev-ref", "HEAD"))
		if gotBranch != wantBranch {
			t.Fatalf("primary repo HEAD branch = %q, want %q", gotBranch, wantBranch)
		}
	}
	raw, err := os.ReadFile(filepath.Join(repo, markerFile))
	if err != nil {
		t.Fatalf("uncommitted owner file %s lost: %v", markerFile, err)
	}
	if string(raw) != wantContent {
		t.Fatalf("uncommitted owner file %s = %q, want %q", markerFile, string(raw), wantContent)
	}
}

func TestInPlaceOrchestrator_LifecycleOperationsPreservePrimaryRepoAndBranch(t *testing.T) {
	ctx := context.Background()
	m, st, repo := newInPlaceOrchestratorTestEnv(t)

	const ownerFile = "owner-uncommitted.txt"
	const ownerBody = "keep-this-work-intact\n"
	if err := os.WriteFile(filepath.Join(repo, ownerFile), []byte(ownerBody), 0o644); err != nil {
		t.Fatalf("write owner file: %v", err)
	}

	spawnInPlaceOrch := func(async bool) domain.SessionRecord {
		t.Helper()
		rec, _, _, err := m.Spawn(ctx, ports.SpawnConfig{
			ProjectID:        "mer",
			Kind:             domain.KindOrchestrator,
			Harness:          domain.HarnessCodex,
			RequestedMode:    domain.SessionModeChat,
			Async:            async,
			InPlaceWorkspace: true,
		})
		if err != nil {
			t.Fatalf("Spawn in-place orchestrator (async=%v): %v", async, err)
		}
		got, ok, err := st.GetSession(ctx, rec.ID)
		if err != nil || !ok {
			t.Fatalf("GetSession(%s): ok=%v err=%v", rec.ID, ok, err)
		}
		if !sameCanonicalPath(got.Metadata.WorkspacePath, repo) {
			t.Fatalf("WorkspacePath = %q, want %q", got.Metadata.WorkspacePath, repo)
		}
		if got.Metadata.Branch != "Vinh_dev" {
			t.Fatalf("Branch = %q, want Vinh_dev", got.Metadata.Branch)
		}
		return got
	}

	// 1. Spawn async Chat Orchestrator In-Place + StageAttachments writes to primary .git/info/exclude.
	orch1 := spawnInPlaceOrch(true)
	refs, err := m.StageAttachments(ctx, orch1.ID, []ports.SpawnAttachment{
		{Ext: ".txt", Data: []byte("attached-note")},
	})
	if err != nil {
		t.Fatalf("StageAttachments on in-place orchestrator failed: %v", err)
	}
	if len(refs) != 1 || !strings.HasPrefix(refs[0], attachmentsDir+"/") {
		t.Fatalf("unexpected attachment refs: %v", refs)
	}
	excludeBytes, err := os.ReadFile(filepath.Join(repo, ".git", "info", "exclude"))
	if err != nil {
		t.Fatalf("read primary .git/info/exclude: %v", err)
	}
	if !strings.Contains(string(excludeBytes), "/"+attachmentsDir+"/") {
		t.Fatalf("primary .git/info/exclude missing attachments entry:\n%s", string(excludeBytes))
	}
	assertOwnerPrimaryRepoIntact(t, repo, "Vinh_dev", ownerFile, ownerBody)

	// 2. RetireForReplacement (used by Restart Orchestrator) must NOT stash, run PreRemove, or ForceDestroy.
	if err := m.RetireForReplacement(ctx, orch1.ID); err != nil {
		t.Fatalf("RetireForReplacement on in-place orchestrator failed: %v", err)
	}
	retired, _, err := st.GetSession(ctx, orch1.ID)
	if err != nil || !retired.IsTerminated {
		t.Fatalf("expected orch1 terminated after RetireForReplacement: terminated=%v err=%v", retired.IsTerminated, err)
	}
	assertOwnerPrimaryRepoIntact(t, repo, "Vinh_dev", ownerFile, ownerBody)

	// 3. RequestKill & Kill (with failing PreRemove configured!) must bypass PreRemove/backgroundCleanup/Destroy.
	orch2 := spawnInPlaceOrch(true)
	killRes, err := m.RequestKill(ctx, orch2.ID)
	if err != nil {
		t.Fatalf("RequestKill on in-place orchestrator failed: %v", err)
	}
	if killRes.CleanupPending || killRes.Freed {
		t.Fatalf("RequestKill result = %+v, want CleanupPending=false Freed=false", killRes)
	}
	assertOwnerPrimaryRepoIntact(t, repo, "Vinh_dev", ownerFile, ownerBody)

	// 4. Cleanup + DeleteSession(cleanup=true) must settle without touching project.Path.
	orch3 := spawnInPlaceOrch(false)
	if _, err := m.Kill(ctx, orch3.ID); err != nil {
		t.Fatalf("Kill on in-place orchestrator failed: %v", err)
	}
	// Reset cleanup facts to force Cleanup and DeleteSession(cleanup=true) through cleanupOne.
	if err := st.UpsertSessionCleanupFacts(ctx, domain.SessionCleanupRecord{
		SessionID:            orch3.ID,
		SessionGeneration:    orch3.CleanupGeneration,
		WorkspaceDisposition: domain.DispositionPending,
	}); err != nil {
		t.Fatalf("seed pending cleanup facts: %v", err)
	}
	cleanRes, err := m.Cleanup(ctx, "mer")
	if err != nil {
		t.Fatalf("Cleanup failed: %v", err)
	}
	if len(cleanRes.Skipped) != 0 {
		t.Fatalf("Cleanup unexpectedly skipped in-place sessions: %+v", cleanRes.Skipped)
	}
	if err := m.DeleteSession(ctx, orch3.ID, true); err != nil {
		t.Fatalf("DeleteSession(cleanup=true) failed: %v", err)
	}
	assertOwnerPrimaryRepoIntact(t, repo, "Vinh_dev", ownerFile, ownerBody)

	// 5. SaveAndTeardownAll must terminate cleanly without stashing, writing removed markers, or ForceDestroy.
	orch4 := spawnInPlaceOrch(true)
	if err := m.SaveAndTeardownAll(ctx); err != nil {
		t.Fatalf("SaveAndTeardownAll failed: %v", err)
	}
	saved4, _, err := st.GetSession(ctx, orch4.ID)
	if err != nil || !saved4.IsTerminated {
		t.Fatalf("expected orch4 terminated after SaveAndTeardownAll: terminated=%v err=%v", saved4.IsTerminated, err)
	}
	wtRows, err := st.ListSessionWorktrees(ctx, orch4.ID)
	if err != nil {
		t.Fatalf("ListSessionWorktrees: %v", err)
	}
	if len(wtRows) != 0 {
		t.Fatalf("SaveAndTeardownAll must not write removed worktree markers for primary repo, got %+v", wtRows)
	}
	assertOwnerPrimaryRepoIntact(t, repo, "Vinh_dev", ownerFile, ownerBody)

	// 6. RestoreWithSettings must restore directly on project.Path without calling gitworktree.Restore or PostCreate.
	restored, err := m.RestoreWithSettings(ctx, orch4.ID, RestoreSettings{})
	if err != nil {
		t.Fatalf("RestoreWithSettings on in-place orchestrator failed: %v", err)
	}
	if restored.Session.IsTerminated {
		t.Fatalf("expected restored orch4 to be live")
	}
	if !sameCanonicalPath(restored.Session.Metadata.WorkspacePath, repo) {
		t.Fatalf("restored WorkspacePath = %q, want %q", restored.Session.Metadata.WorkspacePath, repo)
	}
	if restored.Session.Metadata.Branch != "Vinh_dev" {
		t.Fatalf("restored Branch = %q, want Vinh_dev", restored.Session.Metadata.Branch)
	}
	assertOwnerPrimaryRepoIntact(t, repo, "Vinh_dev", ownerFile, ownerBody)
}

func TestInPlaceOrchestrator_DetachedHeadUsesHEADNotSyntheticBranch(t *testing.T) {
	ctx := context.Background()
	m, st, repo := newInPlaceOrchestratorTestEnv(t)
	runManagerGit(t, repo, "checkout", "--detach", "HEAD")

	rec, _, _, err := m.Spawn(ctx, ports.SpawnConfig{
		ProjectID:        "mer",
		Kind:             domain.KindOrchestrator,
		Harness:          domain.HarnessCodex,
		RequestedMode:    domain.SessionModeChat,
		Async:            true,
		InPlaceWorkspace: true,
	})
	if err != nil {
		t.Fatalf("Spawn in-place orchestrator on detached HEAD: %v", err)
	}
	got, ok, err := st.GetSession(ctx, rec.ID)
	if err != nil || !ok {
		t.Fatalf("GetSession(%s): ok=%v err=%v", rec.ID, ok, err)
	}
	if !sameCanonicalPath(got.Metadata.WorkspacePath, repo) {
		t.Fatalf("WorkspacePath = %q, want %q", got.Metadata.WorkspacePath, repo)
	}
	if got.Metadata.Branch != "HEAD" {
		t.Fatalf("detached HEAD Branch = %q, want HEAD (must not fall back to orchestrator/*)", got.Metadata.Branch)
	}
}
