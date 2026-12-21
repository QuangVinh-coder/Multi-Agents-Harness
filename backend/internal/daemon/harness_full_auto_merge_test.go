package daemon

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func runGitMergeTest(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git -C %s %v: %v\n%s", dir, args, err, string(out))
	}
	return strings.TrimSpace(string(out))
}

func TestResolveHarnessMergeConflict(t *testing.T) {
	for _, tc := range []struct {
		name, scope, wantError                            string
		write, outside, stop, stopAfterAttempt, abortSafe bool
		wantAttempts                                      int
	}{
		{name: "preserves both Git parents", scope: "shared.txt", write: true, abortSafe: true, wantAttempts: 1},
		{name: "stops after two attempts", scope: "shared.txt", wantError: "resolution limit", abortSafe: true, wantAttempts: 2},
		{name: "blocks out-of-scope conflict before spawning", scope: "other.txt", wantError: "outside integration Grant", abortSafe: true},
		{name: "preserves unrelated edit", scope: "shared.txt,other.txt", write: true, outside: true, wantError: "unexpected edit outside conflict files", wantAttempts: 1},
		{name: "respects Stop before spawning", scope: "shared.txt", stop: true, abortSafe: true},
		{name: "respects Stop after an unresolved turn", scope: "shared.txt", stopAfterAttempt: true, abortSafe: true, wantAttempts: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, _ := initTestGitWorktree(t)
			write := func(file, value string) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(repo, file), []byte(value), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			write("shared.txt", "base\n")
			write("other.txt", "keep\n")
			runGitMergeTest(t, repo, "add", "shared.txt", "other.txt")
			runGitMergeTest(t, repo, "commit", "-m", "base shared text")
			runGitMergeTest(t, repo, "branch", "source")
			write("shared.txt", "alpha\n")
			runGitMergeTest(t, repo, "commit", "-am", "alpha")
			targetSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")
			runGitMergeTest(t, repo, "switch", "source")
			write("shared.txt", "beta\n")
			runGitMergeTest(t, repo, "commit", "-am", "beta")
			sourceSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")
			runGitMergeTest(t, repo, "switch", "-")
			if out, err := exec.Command("git", "-C", repo, "merge", "--no-edit", sourceSHA).CombinedOutput(); err == nil || !strings.Contains(string(out), "CONFLICT") {
				t.Fatalf("expected conflict: %v (%s)", err, out)
			}
			remaining := 2
			safe, err := resolveHarnessMergeConflict(context.Background(), harnessMergeResolution{
				request: harnessloop.InitialExecRequest{WorktreePath: repo, Scope: tc.scope, ShouldStop: func() bool {
					return tc.stop || (tc.stopAfterAttempt && remaining < 2)
				}},
				runExecutor: func(_ context.Context, req harnessloop.InitialExecRequest) error {
					if strings.Join(req.MergeConflictFiles, ",") != "shared.txt" {
						t.Fatalf("unexpected conflicted files: %v", req.MergeConflictFiles)
					}
					if tc.write {
						write("shared.txt", "alpha\nbeta\n")
					}
					if tc.outside {
						write("other.txt", "unrelated edit\n")
					}
					return nil
				},
			}, sourceSHA, &remaining)
			if safe != tc.abortSafe || 2-remaining != tc.wantAttempts {
				t.Fatalf("unexpected resolution: attempts %d, safe to abort %t, error %v", 2-remaining, safe, err)
			}
			switch {
			case tc.stop || tc.stopAfterAttempt:
				if !errors.Is(err, harnessloop.ErrCutoffReached) {
					t.Fatal(err)
				}
			case tc.wantError != "":
				if err == nil || !strings.Contains(err.Error(), tc.wantError) {
					t.Fatalf("expected %q, got %v", tc.wantError, err)
				}
			default:
				if err != nil {
					t.Fatal(err)
				}
				if got := runGitMergeTest(t, repo, "show", "-s", "--format=%P", "HEAD"); got != targetSHA+" "+sourceSHA {
					t.Fatal(got)
				}
				if got := runGitMergeTest(t, repo, "show", "HEAD:shared.txt"); got != "alpha\nbeta" {
					t.Fatal(got)
				}
				if got := runGitMergeTest(t, repo, "status", "--porcelain"); got != "" {
					t.Fatal(got)
				}
			}
		})
	}
}

func TestBuildHarnessMergeBranchesFn_ConflictResetsToPreMergeHeadMarksNeedsYouAndAllowsRetry(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	// Owner's main repo with uncommitted edits — must NEVER be mutated by mergeFn.
	ownerRepo, _ := initTestGitWorktree(t)
	if err := os.WriteFile(filepath.Join(ownerRepo, "shared.txt"), []byte("base\n"), 0o644); err != nil {
		t.Fatalf("write shared.txt: %v", err)
	}
	runGitMergeTest(t, ownerRepo, "add", "shared.txt")
	runGitMergeTest(t, ownerRepo, "commit", "-m", "add shared.txt base")
	baseSHA := runGitMergeTest(t, ownerRepo, "rev-parse", "HEAD")

	wtInt := filepath.Join(t.TempDir(), "wt-int")
	wtA := filepath.Join(t.TempDir(), "wt-a")
	wtB := filepath.Join(t.TempDir(), "wt-b")

	runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-int", wtInt, baseSHA)
	runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-a", wtA, baseSHA)
	runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-b", wtB, baseSHA)
	t.Cleanup(func() {
		_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtInt).Run()
		_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtA).Run()
		_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtB).Run()
	})

	// Leave dirty Owner edits on ownerRepo to prove proj.Path is never touched.
	ownerDirtyPath := filepath.Join(ownerRepo, "owner_wip.txt")
	if err := os.WriteFile(ownerDirtyPath, []byte("owner uncommitted work\n"), 0o644); err != nil {
		t.Fatalf("write owner_wip.txt: %v", err)
	}

	// Integration worktree advances shared.txt -> preMergeHEAD.
	if err := os.WriteFile(filepath.Join(wtInt, "shared.txt"), []byte("integration line\n"), 0o644); err != nil {
		t.Fatalf("write wtInt shared.txt: %v", err)
	}
	runGitMergeTest(t, wtInt, "add", "shared.txt")
	runGitMergeTest(t, wtInt, "commit", "-m", "integration shared.txt")
	preMergeHEAD := runGitMergeTest(t, wtInt, "rev-parse", "HEAD")

	// Branch 1 (feat-a): clean non-conflicting file a.txt.
	if err := os.WriteFile(filepath.Join(wtA, "a.txt"), []byte("feature A\n"), 0o644); err != nil {
		t.Fatalf("write a.txt: %v", err)
	}
	runGitMergeTest(t, wtA, "add", "a.txt")
	runGitMergeTest(t, wtA, "commit", "-m", "feat-a commit")
	shaA := runGitMergeTest(t, wtA, "rev-parse", "HEAD")

	// Branch 2 (feat-b): conflicting modification to shared.txt.
	if err := os.WriteFile(filepath.Join(wtB, "shared.txt"), []byte("branch B conflict line\n"), 0o644); err != nil {
		t.Fatalf("write wtB shared.txt: %v", err)
	}
	runGitMergeTest(t, wtB, "add", "shared.txt")
	runGitMergeTest(t, wtB, "commit", "-m", "feat-b conflicting commit")
	shaB := runGitMergeTest(t, wtB, "rev-parse", "HEAD")

	const pid = domain.ProjectID("proj-merge-conflict")
	now := time.Now().UTC().Truncate(time.Second)
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         ownerRepo,
		RegisteredAt: now,
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}

	createSess := func(branch, wt string) domain.SessionID {
		created, cErr := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID: pid,
			Kind:      domain.KindWorker,
			Harness:   domain.HarnessCodex,
			CreatedAt: now,
			UpdatedAt: now,
			Metadata:  domain.SessionMetadata{Branch: branch, WorkspacePath: wt},
		})
		if cErr != nil {
			t.Fatalf("create session (%s): %v", branch, cErr)
		}
		return created.ID
	}
	sessA := createSess("feat-a", wtA)
	sessB := createSess("feat-b", wtB)
	sessInt := createSess("feat-int", wtInt)

	batch, err := store.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
		ID:                   "batch-conflict-1",
		ProjectID:            pid,
		Mode:                 sqlitestore.FullAutoModeUntilDone,
		IntegrationSessionID: sessInt,
		Items: []sqlitestore.CreateHarnessFullAutoItemInput{
			{SessionID: sessA, WorktreePath: wtA, SeqOrder: 1},
			{SessionID: sessB, WorktreePath: wtB, SeqOrder: 2},
			{SessionID: sessInt, WorktreePath: wtInt, SeqOrder: 3, IsIntegration: true},
		},
	})
	if err != nil {
		t.Fatalf("CreateHarnessFullAutoRun: %v", err)
	}
	if err := store.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, sessA, shaA); err != nil {
		t.Fatalf("SetFullAutoItemHandoffRevision sessA: %v", err)
	}
	if _, err := store.CompleteFullAutoItem(ctx, batch.Run.ID, sessA, sqlitestore.FullAutoItemDone, ""); err != nil {
		t.Fatalf("CompleteFullAutoItem sessA: %v", err)
	}
	if err := store.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, sessB, shaB); err != nil {
		t.Fatalf("SetFullAutoItemHandoffRevision sessB: %v", err)
	}
	if _, err := store.CompleteFullAutoItem(ctx, batch.Run.ID, sessB, sqlitestore.FullAutoItemDone, ""); err != nil {
		t.Fatalf("CompleteFullAutoItem sessB: %v", err)
	}

	mergeFn := buildHarnessMergeBranchesFn(store, slog.New(slog.DiscardHandler))
	mErr := mergeFn(ctx, pid, []string{wtA, wtB})
	if mErr == nil {
		t.Fatalf("expected merge conflict error, got nil")
	}
	for _, want := range []string{"feat-b", string(sessB), shaB, "shared.txt"} {
		if !strings.Contains(mErr.Error(), want) {
			t.Fatalf("expected merge error to contain %q, got %q", want, mErr.Error())
		}
	}

	// Dedicated targetWT must be reset cleanly back to exact preMergeHEAD (Branch 1's merge undone).
	if gotHead := runGitMergeTest(t, wtInt, "rev-parse", "HEAD"); gotHead != preMergeHEAD {
		t.Fatalf("expected wtInt HEAD reset to %s, got %s", preMergeHEAD, gotHead)
	}
	if gotStatus := runGitMergeTest(t, wtInt, "status", "--porcelain"); gotStatus != "" {
		t.Fatalf("expected wtInt clean after conflict rollback, got %q", gotStatus)
	}
	if _, statErr := os.Stat(filepath.Join(wtInt, "a.txt")); !os.IsNotExist(statErr) {
		t.Fatalf("expected a.txt from branch 1 to be rolled back from wtInt, statErr=%v", statErr)
	}

	// Source branches/worktrees and Owner repo must remain completely untouched.
	if gotHeadA := runGitMergeTest(t, wtA, "rev-parse", "HEAD"); gotHeadA != shaA {
		t.Fatalf("expected wtA HEAD unchanged (%s), got %s", shaA, gotHeadA)
	}
	if gotHeadB := runGitMergeTest(t, wtB, "rev-parse", "HEAD"); gotHeadB != shaB {
		t.Fatalf("expected wtB HEAD unchanged (%s), got %s", shaB, gotHeadB)
	}
	if gotBranchA := runGitMergeTest(t, wtA, "rev-parse", "--abbrev-ref", "HEAD"); gotBranchA != "feat-a" {
		t.Fatalf("expected wtA branch feat-a, got %s", gotBranchA)
	}
	if gotBranchB := runGitMergeTest(t, wtB, "rev-parse", "--abbrev-ref", "HEAD"); gotBranchB != "feat-b" {
		t.Fatalf("expected wtB branch feat-b, got %s", gotBranchB)
	}
	if gotOwnerHead := runGitMergeTest(t, ownerRepo, "rev-parse", "HEAD"); gotOwnerHead != baseSHA {
		t.Fatalf("expected ownerRepo HEAD unchanged (%s), got %s", baseSHA, gotOwnerHead)
	}
	if ownerBytes, rErr := os.ReadFile(ownerDirtyPath); rErr != nil || string(ownerBytes) != "owner uncommitted work\n" {
		t.Fatalf("expected ownerRepo uncommitted file preserved, got %q err=%v", string(ownerBytes), rErr)
	}

	// Integration session must be marked NEEDS_YOU with branch, commit, and conflicting file(s).
	intRev, err := store.GetHarnessReviewSnapshot(ctx, sessInt)
	if err != nil {
		t.Fatalf("GetHarnessReviewSnapshot sessInt: %v", err)
	}
	if intRev.State.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou {
		t.Fatalf("expected sessInt ReviewStatus NEEDS_YOU, got %q", intRev.State.ReviewStatus)
	}
	for _, want := range []string{"feat-b", string(sessB), shaB, "shared.txt"} {
		if !strings.Contains(intRev.State.NeedsYouReason, want) {
			t.Fatalf("expected NeedsYouReason to contain %q, got %q", want, intRev.State.NeedsYouReason)
		}
	}
	if len(intRev.State.ViolatingFiles) != 1 || intRev.State.ViolatingFiles[0] != "shared.txt" {
		t.Fatalf("expected ViolatingFiles=[shared.txt], got %v", intRev.State.ViolatingFiles)
	}

	// Simulate resolving conflict on feat-b from preMergeHEAD and retrying mergeFn.
	runGitMergeTest(t, wtB, "fetch", wtInt, preMergeHEAD)
	if mergeCmd := exec.Command("git", "-C", wtB, "merge", "--no-edit", preMergeHEAD); mergeCmd.Run() == nil {
		t.Fatalf("expected conflict when merging preMergeHEAD into wtB before resolution")
	}
	if err := os.WriteFile(filepath.Join(wtB, "shared.txt"), []byte("integration line\nbranch B resolved\n"), 0o644); err != nil {
		t.Fatalf("write resolved shared.txt: %v", err)
	}
	runGitMergeTest(t, wtB, "add", "shared.txt")
	runGitMergeTest(t, wtB, "commit", "--no-edit")
	shaBResolved := runGitMergeTest(t, wtB, "rev-parse", "HEAD")

	if err := store.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, sessB, shaBResolved); err != nil {
		t.Fatalf("SetFullAutoItemHandoffRevision resolved sessB: %v", err)
	}

	if err := mergeFn(ctx, pid, []string{wtA, wtB}); err != nil {
		t.Fatalf("expected clean retry merge from preMergeHEAD, got %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(wtInt, "a.txt")); statErr != nil {
		t.Fatalf("expected a.txt in wtInt after clean retry: %v", statErr)
	}
	resolvedBytes, rErr := os.ReadFile(filepath.Join(wtInt, "shared.txt"))
	normalizedResolved := strings.ReplaceAll(string(resolvedBytes), "\r\n", "\n")
	if rErr != nil || normalizedResolved != "integration line\nbranch B resolved\n" {
		t.Fatalf("expected resolved shared.txt in wtInt, got %q err=%v", string(resolvedBytes), rErr)
	}
	if err := exec.Command("git", "-C", wtInt, "merge-base", "--is-ancestor", shaA, "HEAD").Run(); err != nil {
		t.Fatalf("expected shaA to be ancestor of wtInt HEAD: %v", err)
	}
	if err := exec.Command("git", "-C", wtInt, "merge-base", "--is-ancestor", shaBResolved, "HEAD").Run(); err != nil {
		t.Fatalf("expected shaBResolved to be ancestor of wtInt HEAD: %v", err)
	}
}

func TestBuildHarnessMergeBranchesFn_RequiresCleanDedicatedIntegrationWorktree(t *testing.T) {
	t.Run("missing_integration_item_does_not_mutate_project_path", func(t *testing.T) {
		ctx := context.Background()
		store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
		if err != nil {
			t.Fatalf("openStore: %v", err)
		}
		defer func() { _ = store.Close() }()

		ownerRepo, ownerHead := initTestGitWorktree(t)
		wtA := filepath.Join(t.TempDir(), "wt-a")
		runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-a", wtA, ownerHead)
		t.Cleanup(func() {
			_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtA).Run()
		})
		if err := os.WriteFile(filepath.Join(wtA, "a.txt"), []byte("feature A\n"), 0o644); err != nil {
			t.Fatalf("write a.txt: %v", err)
		}
		runGitMergeTest(t, wtA, "add", "a.txt")
		runGitMergeTest(t, wtA, "commit", "-m", "feat-a")
		shaA := runGitMergeTest(t, wtA, "rev-parse", "HEAD")

		const pid = domain.ProjectID("proj-no-int")
		now := time.Now().UTC().Truncate(time.Second)
		if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: ownerRepo, RegisteredAt: now}); err != nil {
			t.Fatalf("UpsertProject: %v", err)
		}
		sessA, err := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
			CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{Branch: "feat-a", WorkspacePath: wtA},
		})
		if err != nil {
			t.Fatalf("CreateSession: %v", err)
		}
		batch, err := store.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
			ID:        "batch-no-int",
			ProjectID: pid,
			Mode:      sqlitestore.FullAutoModeUntilDone,
			Items:     []sqlitestore.CreateHarnessFullAutoItemInput{{SessionID: sessA.ID, WorktreePath: wtA, SeqOrder: 1}},
		})
		if err != nil {
			t.Fatalf("CreateHarnessFullAutoRun: %v", err)
		}
		if err := store.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, sessA.ID, shaA); err != nil {
			t.Fatalf("SetFullAutoItemHandoffRevision: %v", err)
		}
		if _, err := store.CompleteFullAutoItem(ctx, batch.Run.ID, sessA.ID, sqlitestore.FullAutoItemDone, ""); err != nil {
			t.Fatalf("CompleteFullAutoItem: %v", err)
		}

		mergeFn := buildHarnessMergeBranchesFn(store, slog.New(slog.DiscardHandler))
		mErr := mergeFn(ctx, pid, []string{wtA})
		if mErr == nil || !strings.Contains(mErr.Error(), "integration target worktree not found") {
			t.Fatalf("expected missing integration worktree error, got %v", mErr)
		}
		if gotHead := runGitMergeTest(t, ownerRepo, "rev-parse", "HEAD"); gotHead != ownerHead {
			t.Fatalf("expected ownerRepo HEAD untouched (%s), got %s", ownerHead, gotHead)
		}
		if _, statErr := os.Stat(filepath.Join(ownerRepo, "a.txt")); !os.IsNotExist(statErr) {
			t.Fatalf("expected a.txt NOT merged into ownerRepo, statErr=%v", statErr)
		}
	})

	t.Run("dirty_integration_worktree_marks_needs_you_and_blocks", func(t *testing.T) {
		ctx := context.Background()
		store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
		if err != nil {
			t.Fatalf("openStore: %v", err)
		}
		defer func() { _ = store.Close() }()

		ownerRepo, baseSHA := initTestGitWorktree(t)
		wtInt := filepath.Join(t.TempDir(), "wt-int")
		wtA := filepath.Join(t.TempDir(), "wt-a")
		runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-int", wtInt, baseSHA)
		runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-a", wtA, baseSHA)
		t.Cleanup(func() {
			_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtInt).Run()
			_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtA).Run()
		})
		if err := os.WriteFile(filepath.Join(wtInt, "dirty.txt"), []byte("uncommitted\n"), 0o644); err != nil {
			t.Fatalf("write dirty.txt: %v", err)
		}
		if err := os.WriteFile(filepath.Join(wtA, "a.txt"), []byte("feature A\n"), 0o644); err != nil {
			t.Fatalf("write a.txt: %v", err)
		}
		runGitMergeTest(t, wtA, "add", "a.txt")
		runGitMergeTest(t, wtA, "commit", "-m", "feat-a")
		shaA := runGitMergeTest(t, wtA, "rev-parse", "HEAD")

		const pid = domain.ProjectID("proj-dirty-int")
		now := time.Now().UTC().Truncate(time.Second)
		if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: ownerRepo, RegisteredAt: now}); err != nil {
			t.Fatalf("UpsertProject: %v", err)
		}
		sessARec, err := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
			CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{Branch: "feat-a", WorkspacePath: wtA},
		})
		if err != nil {
			t.Fatalf("CreateSession sessA: %v", err)
		}
		sessIntRec, err := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
			CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{Branch: "feat-int", WorkspacePath: wtInt},
		})
		if err != nil {
			t.Fatalf("CreateSession sessInt: %v", err)
		}
		batch, err := store.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
			ID:                   "batch-dirty-int",
			ProjectID:            pid,
			Mode:                 sqlitestore.FullAutoModeUntilDone,
			IntegrationSessionID: sessIntRec.ID,
			Items: []sqlitestore.CreateHarnessFullAutoItemInput{
				{SessionID: sessARec.ID, WorktreePath: wtA, SeqOrder: 1},
				{SessionID: sessIntRec.ID, WorktreePath: wtInt, SeqOrder: 2, IsIntegration: true},
			},
		})
		if err != nil {
			t.Fatalf("CreateHarnessFullAutoRun: %v", err)
		}
		if err := store.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, sessARec.ID, shaA); err != nil {
			t.Fatalf("SetFullAutoItemHandoffRevision: %v", err)
		}
		if _, err := store.CompleteFullAutoItem(ctx, batch.Run.ID, sessARec.ID, sqlitestore.FullAutoItemDone, ""); err != nil {
			t.Fatalf("CompleteFullAutoItem: %v", err)
		}

		mergeFn := buildHarnessMergeBranchesFn(store, slog.New(slog.DiscardHandler))
		mErr := mergeFn(ctx, pid, []string{wtA})
		if mErr == nil || !strings.Contains(mErr.Error(), "uncommitted changes") {
			t.Fatalf("expected uncommitted changes error, got %v", mErr)
		}
		revSnap, err := store.GetHarnessReviewSnapshot(ctx, sessIntRec.ID)
		if err != nil {
			t.Fatalf("GetHarnessReviewSnapshot: %v", err)
		}
		if revSnap.State.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou {
			t.Fatalf("expected NEEDS_YOU, got %q", revSnap.State.ReviewStatus)
		}
		if _, statErr := os.Stat(filepath.Join(wtInt, "dirty.txt")); statErr != nil {
			t.Fatalf("expected dirty.txt preserved in wtInt, got %v", statErr)
		}
	})
}

func TestBuildHarnessMergeBranchesFn_FullAutoBlocksIntegrationOnConflict(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	ownerRepo, _ := initTestGitWorktree(t)
	if err := os.WriteFile(filepath.Join(ownerRepo, "shared.txt"), []byte("base\n"), 0o644); err != nil {
		t.Fatalf("write shared.txt: %v", err)
	}
	runGitMergeTest(t, ownerRepo, "add", "shared.txt")
	runGitMergeTest(t, ownerRepo, "commit", "-m", "base shared.txt")
	baseSHA := runGitMergeTest(t, ownerRepo, "rev-parse", "HEAD")

	wtInt := filepath.Join(t.TempDir(), "wt-int")
	wtA := filepath.Join(t.TempDir(), "wt-a")
	wtB := filepath.Join(t.TempDir(), "wt-b")
	runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-int", wtInt, baseSHA)
	runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-a", wtA, baseSHA)
	runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-b", wtB, baseSHA)
	t.Cleanup(func() {
		_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtInt).Run()
		_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtA).Run()
		_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtB).Run()
	})

	if err := os.WriteFile(filepath.Join(wtInt, "shared.txt"), []byte("int change\n"), 0o644); err != nil {
		t.Fatalf("write wtInt shared.txt: %v", err)
	}
	runGitMergeTest(t, wtInt, "add", "shared.txt")
	runGitMergeTest(t, wtInt, "commit", "-m", "int change")
	preMergeHEAD := runGitMergeTest(t, wtInt, "rev-parse", "HEAD")

	if err := os.WriteFile(filepath.Join(wtA, "a.txt"), []byte("ok\n"), 0o644); err != nil {
		t.Fatalf("write a.txt: %v", err)
	}
	runGitMergeTest(t, wtA, "add", "a.txt")
	runGitMergeTest(t, wtA, "commit", "-m", "feat-a")
	shaA := runGitMergeTest(t, wtA, "rev-parse", "HEAD")

	if err := os.WriteFile(filepath.Join(wtB, "shared.txt"), []byte("branch B conflict\n"), 0o644); err != nil {
		t.Fatalf("write wtB shared.txt: %v", err)
	}
	runGitMergeTest(t, wtB, "add", "shared.txt")
	runGitMergeTest(t, wtB, "commit", "-m", "feat-b")
	shaB := runGitMergeTest(t, wtB, "rev-parse", "HEAD")

	const pid = domain.ProjectID("proj-fa-conflict")
	now := time.Now().UTC().Truncate(time.Second)
	if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: ownerRepo, RegisteredAt: now}); err != nil {
		t.Fatalf("UpsertProject: %v", err)
	}
	if err := store.SetProjectHarnessCommands(ctx, pid, "echo lint", "echo test"); err != nil {
		t.Fatalf("SetProjectHarnessCommands: %v", err)
	}
	var sessA, sessB, sessInt domain.SessionID
	for _, s := range []struct {
		target     *domain.SessionID
		branch, wt string
		scope, rev string
	}{
		{target: &sessA, branch: "feat-a", wt: wtA, scope: "a.txt", rev: shaA},
		{target: &sessB, branch: "feat-b", wt: wtB, scope: "shared.txt", rev: shaB},
		{target: &sessInt, branch: "feat-int", wt: wtInt, scope: "a.txt,shared.txt", rev: preMergeHEAD},
	} {
		created, cErr := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
			CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{Branch: s.branch, WorkspacePath: s.wt},
		})
		if cErr != nil {
			t.Fatalf("CreateSession (%s): %v", s.branch, cErr)
		}
		*s.target = created.ID
		if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
			SessionID: created.ID, Scope: s.scope, Role: "EXECUTOR", Model: "gpt-6.2-sol",
			OwnerOLID: "OL-MERGE-TEST", Phase: sqlitestore.HarnessPhase2,
		}); err != nil {
			t.Fatalf("UpsertHarnessGrant %s: %v", created.ID, err)
		}
		if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, created.ID, "approved", baseSHA); err != nil {
			t.Fatalf("ApproveHarnessGrant %s: %v", created.ID, err)
		}
	}

	coord := &harnessloop.Coordinator{
		Store: store,
		DefaultInitialExecFn: func(context.Context, harnessloop.InitialExecRequest) error {
			return nil
		},
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(pid int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true, Digest: "ok"}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok " + req.Revision}, nil
		},
	}
	mgr := &harnessloop.UnifiedFullAutoCompat{
		Store:       store,
		Coordinator: coord,
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, ready []string, req harnessloop.InitialExecRequest) error {
			return buildHarnessMergeBranchesFn(store, slog.New(slog.DiscardHandler), harnessMergeResolution{request: req})(ctx, projectID, ready)
		},
	}

	if _, err := mgr.Start(ctx, harnessloop.StartFullAutoInput{
		ProjectID:            pid,
		Mode:                 sqlitestore.FullAutoModeUntilDone,
		IntegrationSessionID: sessInt,
	}); err != nil {
		t.Fatalf("UnifiedFullAutoCompat.Start: %v", err)
	}
	mgr.Wait()

	snap, err := mgr.GetLatest(ctx, pid)
	if err != nil {
		t.Fatalf("GetLatest: %v", err)
	}
	var intItem *sqlitestore.HarnessFullAutoItem
	for i := range snap.Items {
		if snap.Items[i].SessionID == sessInt {
			intItem = &snap.Items[i]
			break
		}
	}
	if intItem == nil {
		t.Fatalf("missing sessInt item in snapshot")
	}
	if intItem.Status != sqlitestore.FullAutoItemBlocked {
		t.Fatalf("expected sessInt item BLOCKED, got %q (reason=%q)", intItem.Status, intItem.BlockReason)
	}
	for _, want := range []string{"feat-b", string(sessB), "shared.txt"} {
		if !strings.Contains(intItem.BlockReason, want) {
			t.Fatalf("expected BlockReason to contain %q, got %q", want, intItem.BlockReason)
		}
	}
	if gotHead := runGitMergeTest(t, wtInt, "rev-parse", "HEAD"); gotHead != preMergeHEAD {
		t.Fatalf("expected wtInt reset to %s, got %s", preMergeHEAD, gotHead)
	}

	retry := func() sqlitestore.HarnessFullAutoSnapshot {
		t.Helper()
		_, err := mgr.Start(ctx, harnessloop.StartFullAutoInput{ProjectID: pid, IntegrationSessionID: sessInt})
		if err != nil {
			t.Fatalf("retry Full Auto: %v", err)
		}
		mgr.Wait()
		snap, err := mgr.GetLatest(ctx, pid)
		if err != nil {
			t.Fatalf("read retry batch: %v", err)
		}
		return snap
	}
	sourceRevisions := func(batch sqlitestore.HarnessFullAutoSnapshot) map[domain.SessionID]string {
		out := make(map[domain.SessionID]string)
		for _, item := range batch.Items {
			if !item.IsIntegration {
				out[item.SessionID] = item.HandoffRevision
			}
		}
		return out
	}

	unchanged := retry()
	if revisions := sourceRevisions(unchanged); revisions[sessA] != shaA || revisions[sessB] != shaB || unchanged.Run.BlockedCount != 1 {
		t.Fatalf("unchanged conflict must retry both original SHAs and remain blocked: %+v", unchanged)
	}
	if gotHead := runGitMergeTest(t, wtInt, "rev-parse", "HEAD"); gotHead != preMergeHEAD {
		t.Fatalf("retry left a partial merge: HEAD=%s, want %s", gotHead, preMergeHEAD)
	}

	if err := os.WriteFile(filepath.Join(wtB, "shared.txt"), []byte("int change\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitMergeTest(t, wtB, "commit", "-am", "resolve source conflict")
	resolvedSHA := runGitMergeTest(t, wtB, "rev-parse", "HEAD")
	if _, err := store.MarkStale(ctx, sessB, resolvedSHA, "source changed"); err != nil {
		t.Fatal(err)
	}
	resolved := retry()
	if revisions := sourceRevisions(resolved); revisions[sessA] != shaA || revisions[sessB] != resolvedSHA || resolved.Run.DoneCount != 3 {
		t.Fatalf("resolved retry must keep A, re-review B, and finish integration: %+v", resolved)
	}
	for _, sha := range []string{shaA, resolvedSHA} {
		runGitMergeTest(t, wtInt, "merge-base", "--is-ancestor", sha, "HEAD")
	}
}

func TestBuildHarnessMergeBranchesFn_PostMergeFailureRecovery(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	ownerRepo, _ := initTestGitWorktree(t)
	if err := os.WriteFile(filepath.Join(ownerRepo, "a.txt"), []byte("base\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ownerRepo, "e2e.txt"), []byte("base\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitMergeTest(t, ownerRepo, "add", "a.txt", "e2e.txt")
	runGitMergeTest(t, ownerRepo, "commit", "-m", "base files")
	baseSHA := runGitMergeTest(t, ownerRepo, "rev-parse", "HEAD")

	wtA := filepath.Join(t.TempDir(), "wt-pm-a")
	wtInt := filepath.Join(t.TempDir(), "wt-pm-int")
	runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "feat-postmerge-a", wtA, baseSHA)
	runGitMergeTest(t, ownerRepo, "worktree", "add", "-b", "int-postmerge", wtInt, baseSHA)
	t.Cleanup(func() {
		_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtA).Run()
		_ = exec.Command("git", "-C", ownerRepo, "worktree", "remove", "--force", wtInt).Run()
	})

	if err := os.WriteFile(filepath.Join(wtA, "a.txt"), []byte("feat-a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitMergeTest(t, wtA, "add", "a.txt")
	runGitMergeTest(t, wtA, "commit", "-m", "feat-a change")
	shaA := runGitMergeTest(t, wtA, "rev-parse", "HEAD")

	const pid = domain.ProjectID("proj-postmerge-recovery")
	now := time.Now().UTC().Truncate(time.Second)
	if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: ownerRepo, RegisteredAt: now}); err != nil {
		t.Fatalf("UpsertProject: %v", err)
	}
	if err := store.SetProjectHarnessCommands(ctx, pid, "", "go test ./..."); err != nil {
		t.Fatalf("SetProjectHarnessCommands: %v", err)
	}

	var sessA, sessInt domain.SessionID
	for _, s := range []struct {
		target     *domain.SessionID
		wt, branch string
		scope      string
	}{
		{&sessA, wtA, "feat-postmerge-a", "a.txt"},
		{&sessInt, wtInt, "int-postmerge", "e2e.txt,a.txt"},
	} {
		created, err := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
			CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{Branch: s.branch, WorkspacePath: s.wt},
		})
		if err != nil {
			t.Fatalf("CreateSession %s: %v", s.branch, err)
		}
		*s.target = created.ID
		if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
			SessionID: created.ID, Scope: s.scope, Role: "EXECUTOR", Model: "gpt-6.2-sol",
			OwnerOLID: "OL-POSTMERGE", Phase: sqlitestore.HarnessPhase2,
		}); err != nil {
			t.Fatalf("UpsertHarnessGrant %s: %v", created.ID, err)
		}
		if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, created.ID, "approved", baseSHA); err != nil {
			t.Fatalf("ApproveHarnessGrant %s: %v", created.ID, err)
		}
	}

	var intLintCalls, intFixCalls int
	coord := &harnessloop.Coordinator{
		Store:        store,
		RetryBackoff: time.Millisecond,
		DefaultInitialExecFn: func(context.Context, harnessloop.InitialExecRequest) error {
			return nil
		},
		RunLintFn: func(_ context.Context, wt, _, _ string, _ time.Duration, _ func(pid int)) (harnessloop.LintTestResult, error) {
			if filepath.Clean(wt) == filepath.Clean(wtInt) {
				intLintCalls++
				if intLintCalls == 1 {
					return harnessloop.LintTestResult{Passed: false, Output: "post-merge integration test failed", Digest: "pm-fail"}, nil
				}
			}
			return harnessloop.LintTestResult{Passed: true, Digest: "ok"}, nil
		},
		DefaultAutoFixFn: func(_ context.Context, req harnessloop.FixRequest) error {
			if req.SessionID == sessInt {
				intFixCalls++
				return os.WriteFile(filepath.Join(req.WorktreePath, "e2e.txt"), []byte("post-merge-fixed\n"), 0o644)
			}
			return nil
		},
		DefaultAutoQAFn: func(_ context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok " + req.Revision}, nil
		},
	}
	mgr := &harnessloop.UnifiedFullAutoCompat{
		Store:       store,
		Coordinator: coord,
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, ready []string, req harnessloop.InitialExecRequest) error {
			return buildHarnessMergeBranchesFn(store, slog.New(slog.DiscardHandler), harnessMergeResolution{request: req})(ctx, projectID, ready)
		},
	}

	if _, err := mgr.Start(ctx, harnessloop.StartFullAutoInput{
		ProjectID:            pid,
		Mode:                 sqlitestore.FullAutoModeUntilDone,
		IntegrationSessionID: sessInt,
	}); err != nil {
		t.Fatalf("UnifiedFullAutoCompat.Start: %v", err)
	}
	mgr.Wait()

	snap, err := mgr.GetLatest(ctx, pid)
	if err != nil {
		t.Fatalf("GetLatest: %v", err)
	}
	if snap.Run.DoneCount != 2 || snap.Run.BlockedCount != 0 {
		t.Fatalf("expected post-merge failure recovery to finish DONE=2 BLOCKED=0, got %+v", snap.Run)
	}
	if intFixCalls != 1 || intLintCalls != 2 {
		t.Fatalf("expected 1 post-merge auto-fix and 2 lint runs, got fix=%d lint=%d", intFixCalls, intLintCalls)
	}
	runGitMergeTest(t, wtInt, "merge-base", "--is-ancestor", shaA, "HEAD")
}

func TestHarnessMergeResolution_StudioConflictsFix11(t *testing.T) {
	t.Run("AA_add_add_text_conflict_and_companion_meta_sidecar", func(t *testing.T) {
		repo, _ := initTestGitWorktree(t)
		write := func(rel, val string) {
			t.Helper()
			full := filepath.Join(repo, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(full, []byte(val), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		write("README.md", "studio base\n")
		runGitMergeTest(t, repo, "add", "README.md")
		runGitMergeTest(t, repo, "commit", "-m", "base")
		runGitMergeTest(t, repo, "branch", "feat-b")

		// Branch A adds Assets/Scripts/Combat.cs + Combat.cs.meta
		write("Assets/Scripts/Combat.cs", "public class Combat { public int DamageA = 10; }\n")
		write("Assets/Scripts/Combat.cs.meta", "fileFormatVersion: 2\nguid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n")
		runGitMergeTest(t, repo, "add", "Assets/Scripts/Combat.cs", "Assets/Scripts/Combat.cs.meta")
		runGitMergeTest(t, repo, "commit", "-m", "add Combat A")
		targetSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")

		// Branch B independently adds Assets/Scripts/Combat.cs + Combat.cs.meta -> AA conflict!
		runGitMergeTest(t, repo, "switch", "feat-b")
		write("Assets/Scripts/Combat.cs", "public class Combat { public int DamageB = 20; }\n")
		write("Assets/Scripts/Combat.cs.meta", "fileFormatVersion: 2\nguid: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n")
		runGitMergeTest(t, repo, "add", "Assets/Scripts/Combat.cs", "Assets/Scripts/Combat.cs.meta")
		runGitMergeTest(t, repo, "commit", "-m", "add Combat B")
		sourceSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")

		runGitMergeTest(t, repo, "switch", "-")
		if out, err := exec.Command("git", "-C", repo, "merge", "--no-edit", sourceSHA).CombinedOutput(); err == nil || !strings.Contains(string(out), "CONFLICT (add/add)") {
			t.Fatalf("expected AA conflict, got err=%v out=%s", err, string(out))
		}

		// Notice Grant Scope names only Assets/Scripts/Combat.cs; companion .meta must be auto-accepted!
		remaining := 2
		safe, err := resolveHarnessMergeConflict(context.Background(), harnessMergeResolution{
			request: harnessloop.InitialExecRequest{
				WorktreePath: repo,
				Scope:        "Assets/Scripts/Combat.cs",
			},
			runExecutor: func(_ context.Context, req harnessloop.InitialExecRequest) error {
				write("Assets/Scripts/Combat.cs", "public class Combat { public int DamageA = 10; public int DamageB = 20; }\n")
				write("Assets/Scripts/Combat.cs.meta", "fileFormatVersion: 2\nguid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n")
				return nil
			},
		}, sourceSHA, &remaining)
		if err != nil || !safe || remaining != 1 {
			t.Fatalf("expected AA + companion .meta resolution to succeed in 1 attempt: safe=%v remaining=%d err=%v", safe, remaining, err)
		}
		if got := runGitMergeTest(t, repo, "show", "-s", "--format=%P", "HEAD"); got != targetSHA+" "+sourceSHA {
			t.Fatalf("expected merge parents %s %s, got %s", targetSHA, sourceSHA, got)
		}
		if got := runGitMergeTest(t, repo, "status", "--porcelain"); got != "" {
			t.Fatalf("expected clean worktree after AA commit, got %q", got)
		}
	})

	t.Run("tracked_companion_meta_updated_alongside_conflicted_asset", func(t *testing.T) {
		repo, _ := initTestGitWorktree(t)
		write := func(rel, val string) {
			t.Helper()
			full := filepath.Join(repo, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(full, []byte(val), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		write("Assets/Scripts/Hero.cs", "class Hero { int v = 0; }\n")
		write("Assets/Scripts/Hero.cs.meta", "fileFormatVersion: 2\nguid: 11111111111111111111111111111111\n")
		runGitMergeTest(t, repo, "add", ".")
		runGitMergeTest(t, repo, "commit", "-m", "base hero")
		runGitMergeTest(t, repo, "branch", "feat-b")

		write("Assets/Scripts/Hero.cs", "class Hero { int v = 1; }\n")
		runGitMergeTest(t, repo, "commit", "-am", "hero v1")

		runGitMergeTest(t, repo, "switch", "feat-b")
		write("Assets/Scripts/Hero.cs", "class Hero { int v = 2; }\n")
		runGitMergeTest(t, repo, "commit", "-am", "hero v2")
		sourceSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")

		runGitMergeTest(t, repo, "switch", "-")
		if out, err := exec.Command("git", "-C", repo, "merge", "--no-edit", sourceSHA).CombinedOutput(); err == nil || !strings.Contains(string(out), "CONFLICT") {
			t.Fatalf("expected UU conflict, got err=%v out=%s", err, string(out))
		}

		// Hero.cs is UU conflicted, Hero.cs.meta is tracked & NOT conflicted, but Executor updates Hero.cs.meta too.
		remaining := 2
		safe, err := resolveHarnessMergeConflict(context.Background(), harnessMergeResolution{
			request: harnessloop.InitialExecRequest{
				WorktreePath: repo,
				Scope:        "Assets/Scripts/Hero.cs",
			},
			runExecutor: func(_ context.Context, _ harnessloop.InitialExecRequest) error {
				write("Assets/Scripts/Hero.cs", "class Hero { int v = 12; }\n")
				write("Assets/Scripts/Hero.cs.meta", "fileFormatVersion: 2\nguid: 11111111111111111111111111111111\nexecutionOrder: 5\n")
				return nil
			},
		}, sourceSHA, &remaining)
		if err != nil || !safe {
			t.Fatalf("expected companion .meta update to succeed: safe=%v err=%v", safe, err)
		}
		if got := runGitMergeTest(t, repo, "show", "HEAD:Assets/Scripts/Hero.cs.meta"); !strings.Contains(got, "executionOrder: 5") {
			t.Fatalf("expected updated companion .meta committed, got %q", got)
		}
	})

	t.Run("UnityYAMLMerge_premerges_prefab_and_scene_without_executor_turn", func(t *testing.T) {
		toolDir := t.TempDir()
		fakeSrc := filepath.Join(toolDir, "fake_unity_yaml_merge.go")
		fakeBin := filepath.Join(toolDir, "UnityYAMLMerge.exe")
		src := `package main
import (
	"os"
	"strings"
)
func main() {
	if len(os.Args) != 7 || os.Args[1] != "merge" || os.Args[2] != "-p" {
		os.Exit(2)
	}
	theirs, err1 := os.ReadFile(os.Args[4])
	ours, err2 := os.ReadFile(os.Args[5])
	if err1 != nil || err2 != nil {
		os.Exit(3)
	}
	merged := "%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n" + strings.TrimSpace(string(ours)) + "\n" + strings.TrimSpace(string(theirs)) + "\n"
	if err := os.WriteFile(os.Args[6], []byte(merged), 0o644); err != nil {
		os.Exit(4)
	}
}
`
		if err := os.WriteFile(fakeSrc, []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("go", "build", "-o", fakeBin, fakeSrc).CombinedOutput(); err != nil {
			t.Fatalf("build fake UnityYAMLMerge: %v\n%s", err, string(out))
		}

		repo, _ := initTestGitWorktree(t)
		write := func(rel, val string) {
			t.Helper()
			full := filepath.Join(repo, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(full, []byte(val), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		write("Assets/Prefabs/Boss.prefab", "%YAML 1.1\nm_Health: 100\n")
		runGitMergeTest(t, repo, "add", ".")
		runGitMergeTest(t, repo, "commit", "-m", "base prefab")
		runGitMergeTest(t, repo, "branch", "feat-b")

		write("Assets/Prefabs/Boss.prefab", "%YAML 1.1\nm_Health: 250\n")
		runGitMergeTest(t, repo, "commit", "-am", "ours health")
		targetSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")

		runGitMergeTest(t, repo, "switch", "feat-b")
		write("Assets/Prefabs/Boss.prefab", "%YAML 1.1\nm_Speed: 12\n")
		runGitMergeTest(t, repo, "commit", "-am", "theirs speed")
		sourceSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")

		runGitMergeTest(t, repo, "switch", "-")
		if out, err := exec.Command("git", "-C", repo, "merge", "--no-edit", sourceSHA).CombinedOutput(); err == nil || !strings.Contains(string(out), "CONFLICT") {
			t.Fatalf("expected prefab conflict, got err=%v out=%s", err, string(out))
		}

		executorCalls := 0
		remaining := 2
		safe, err := resolveHarnessMergeConflict(context.Background(), harnessMergeResolution{
			request: harnessloop.InitialExecRequest{
				WorktreePath: repo,
				Scope:        "Assets/Prefabs/**",
			},
			unityYAMLMergePath: fakeBin,
			runExecutor: func(_ context.Context, _ harnessloop.InitialExecRequest) error {
				executorCalls++
				return nil
			},
		}, sourceSHA, &remaining)
		if err != nil || !safe {
			t.Fatalf("expected UnityYAMLMerge resolution to succeed: safe=%v err=%v", safe, err)
		}
		if executorCalls != 0 || remaining != 2 {
			t.Fatalf("expected 0 Executor calls when UnityYAMLMerge resolves cleanly, got calls=%d remaining=%d", executorCalls, remaining)
		}
		if got := runGitMergeTest(t, repo, "show", "-s", "--format=%P", "HEAD"); got != targetSHA+" "+sourceSHA {
			t.Fatalf("expected merge parents %s %s, got %s", targetSHA, sourceSHA, got)
		}
		mergedContent := runGitMergeTest(t, repo, "show", "HEAD:Assets/Prefabs/Boss.prefab")
		if !strings.Contains(mergedContent, "m_Health: 250") || !strings.Contains(mergedContent, "m_Speed: 12") {
			t.Fatalf("expected merged prefab properties, got %q", mergedContent)
		}
	})

	t.Run("binary_blend_and_fbx_fail_closed_preserving_data", func(t *testing.T) {
		for _, asset := range []string{"ArtSource/Hero.blend", "Assets/Art/Hero.fbx"} {
			repo, _ := initTestGitWorktree(t)
			writeBytes := func(rel string, val []byte) {
				t.Helper()
				full := filepath.Join(repo, filepath.FromSlash(rel))
				if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(full, val, 0o644); err != nil {
					t.Fatal(err)
				}
			}
			writeBytes(asset, []byte("BLENDER-v502\x00base-mesh"))
			runGitMergeTest(t, repo, "add", ".")
			runGitMergeTest(t, repo, "commit", "-m", "base binary")
			runGitMergeTest(t, repo, "branch", "feat-b")

			oursPayload := []byte("BLENDER-v502\x00ours-sculpt-v1")
			writeBytes(asset, oursPayload)
			runGitMergeTest(t, repo, "commit", "-am", "ours binary")
			preMergeSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")

			runGitMergeTest(t, repo, "switch", "feat-b")
			theirsPayload := []byte("BLENDER-v502\x00theirs-rig-v2")
			writeBytes(asset, theirsPayload)
			runGitMergeTest(t, repo, "commit", "-am", "theirs binary")
			sourceSHA := runGitMergeTest(t, repo, "rev-parse", "HEAD")

			runGitMergeTest(t, repo, "switch", "-")
			_ = exec.Command("git", "-C", repo, "merge", "--no-edit", sourceSHA).Run()

			executorCalled := false
			remaining := 2
			safe, err := resolveHarnessMergeConflict(context.Background(), harnessMergeResolution{
				request: harnessloop.InitialExecRequest{
					WorktreePath: repo,
					Scope:        "**",
				},
				runExecutor: func(_ context.Context, _ harnessloop.InitialExecRequest) error {
					executorCalled = true
					return nil
				},
			}, sourceSHA, &remaining)
			if err == nil || !strings.Contains(err.Error(), "binary asset conflict") || !safe || executorCalled || remaining != 2 {
				t.Fatalf("%s: expected fail-closed abortSafe=true 0 executor calls, got safe=%v executorCalled=%v remaining=%d err=%v", asset, safe, executorCalled, remaining, err)
			}
			// Verify abort leaves ours intact and feat-b commit intact (zero data loss).
			runGitMergeTest(t, repo, "merge", "--abort")
			if gotHEAD := runGitMergeTest(t, repo, "rev-parse", "HEAD"); gotHEAD != preMergeSHA {
				t.Fatalf("%s: expected HEAD=%s after abort, got %s", asset, preMergeSHA, gotHEAD)
			}
			gotOurs, rErr := os.ReadFile(filepath.Join(repo, filepath.FromSlash(asset)))
			if rErr != nil || string(gotOurs) != string(oursPayload) {
				t.Fatalf("%s: ours binary data corrupted: err=%v", asset, rErr)
			}
		}
	})
}
