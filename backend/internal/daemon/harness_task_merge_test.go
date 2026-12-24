package daemon

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// Only the integration session's own copy gets the accepted work. The other folders keep it uncommitted, on the branch,
// the commit and the staging area they had. A rejected integration is undone and can be started again.
func TestHarnessQuickIntegration_MergesAcceptedWorkWithoutACommitInTheSources(t *testing.T) {
	ctx := context.Background()
	quiet := slog.New(slog.DiscardHandler)
	st, err := openStore(config.Config{DataDir: t.TempDir()}, quiet)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	repo, _ := initTestGitWorktree(t)
	write := func(dir, name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(repo, "a.txt", "base\n")
	write(repo, "e2e.txt", "base\n")
	runGitMergeTest(t, repo, "add", "a.txt", "e2e.txt")
	runGitMergeTest(t, repo, "commit", "-m", "base files")
	base := runGitMergeTest(t, repo, "rev-parse", "HEAD")
	wtA, wtB, wtInt := filepath.Join(t.TempDir(), "a"), filepath.Join(t.TempDir(), "b"), filepath.Join(t.TempDir(), "int")
	runGitMergeTest(t, repo, "worktree", "add", "-b", "work-a", wtA, base)
	runGitMergeTest(t, repo, "worktree", "add", "-b", "int", wtInt, base)
	runGitMergeTest(t, repo, "clone", "-q", repo, wtB) // a repository of its own: its objects have to be fetched

	const pid = domain.ProjectID("proj-merge-objects")
	now := time.Now().UTC().Truncate(time.Second)
	if err := st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: repo, RegisteredAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetProjectHarnessCommands(ctx, pid, "", "echo test"); err != nil {
		t.Fatal(err)
	}
	session := func(folder, scope string) domain.SessionID {
		t.Helper()
		created, err := st.CreateSession(ctx, domain.SessionRecord{
			ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
			CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{WorkspacePath: folder},
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
			SessionID: created.ID, Scope: scope, Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-MERGE", Phase: sqlitestore.HarnessPhase2,
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := st.ApproveHarnessGrantWithBaseRevision(ctx, created.ID, "approved", base); err != nil {
			t.Fatal(err)
		}
		return created.ID
	}
	a1, a2, b := session(wtA, "a.txt"), session(wtA, "a2.txt"), session(wtB, "b.txt")
	integration := session(wtInt, "a.txt,a2.txt,b.txt,e2e.txt")

	var accept atomic.Bool
	var intTurns atomic.Int32
	coord := &harnessloop.Coordinator{
		Store: st, RetryBackoff: time.Millisecond,
		DefaultInitialExecFn: func(_ context.Context, req harnessloop.InitialExecRequest) error {
			switch req.SessionID {
			case a1:
				write(wtA, "a.txt", "by a1\n")
			case a2:
				write(wtA, "a2.txt", "by a2\n")
			case b:
				write(wtB, "b.txt", "by b\n")
			case integration:
				intTurns.Add(1)
				write(wtInt, "e2e.txt", "by the integration\n")
			}
			return nil
		},
		RunLintFn: func(_ context.Context, folder, _, _ string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
			if filepath.Clean(folder) == filepath.Clean(wtInt) && !accept.Load() {
				return harnessloop.LintTestResult{Passed: false, Output: "integration check failed", Digest: "same"}, nil
			}
			return harnessloop.LintTestResult{Passed: true, Digest: "ok"}, nil
		},
		RunAntimockFn: func(context.Context, harnessloop.AntimockInput) (harnessloop.AntimockResult, error) {
			return harnessloop.AntimockResult{Passed: true}, nil
		},
		DefaultAutoFixFn: func(context.Context, harnessloop.FixRequest) error { return nil },
		DefaultAutoQAFn: func(context.Context, harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}
	orch, err := coord.NewStudioDAGOrchestrator()
	if err != nil {
		t.Fatal(err)
	}
	facts := func(dir string) string {
		return strings.Join([]string{
			runGitMergeTest(t, dir, "rev-parse", "HEAD"), runGitMergeTest(t, dir, "symbolic-ref", "HEAD"),
			runGitMergeTest(t, dir, "for-each-ref"), runGitMergeTest(t, dir, "ls-files", "-s", "-v"),
		}, "\n")
	}
	refsWithoutInt := func() string {
		return runGitMergeTest(t, repo, "for-each-ref", "--exclude=refs/heads/int", "--format=%(refname) %(objectname)")
	}
	beforeA, beforeB, beforeRefs := runGitMergeTest(t, wtA, "ls-files", "-s", "-v"), facts(wtB), refsWithoutInt()

	run := func(batch string) harnessloop.UnifiedRunState {
		t.Helper()
		if _, err := orch.StartUnifiedRun(ctx, harnessloop.UnifiedRunRequest{
			ProjectID: pid, BatchID: batch, Preset: sqlitestore.HarnessUnifiedPresetQuick, RunMode: sqlitestore.HarnessUnifiedRunModeUnattended,
			WorkspaceRoot: repo, IntegrationSessionID: integration, QuarantineOnStuck: true,
			RollbackNodeChangesFn: buildHarnessScopedRollbackFn(st, quiet),
			MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, ready []string, req harnessloop.InitialExecRequest) error {
				return buildHarnessMergeBranchesFn(st, quiet, harnessMergeResolution{request: req})(ctx, projectID, ready)
			},
		}); err != nil {
			t.Fatal(err)
		}
		waitCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		state, err := orch.WaitUnifiedRun(waitCtx, batch)
		if err != nil {
			t.Fatal(err)
		}
		return state
	}
	sourcesUntouched := func(when string) {
		t.Helper()
		if got := runGitMergeTest(t, wtA, "ls-files", "-s", "-v"); got != beforeA {
			t.Fatalf("%s: staging area of a changed:\n%s", when, got)
		}
		if got := facts(wtB); got != beforeB {
			t.Fatalf("%s: Git of b changed:\n%s\nwas\n%s", when, got, beforeB)
		}
		if got := refsWithoutInt(); got != beforeRefs {
			t.Fatalf("%s: a branch moved or is new:\n%s\nwas\n%s", when, got, beforeRefs)
		}
		if got := runGitMergeTest(t, wtA, "status", "--porcelain"); got != "M a.txt\n?? a2.txt" { // the helper trims the first blank
			t.Fatalf("%s: the accepted work of a must be there and uncommitted, status %q", when, got)
		}
	}

	state := run("batch-1")
	if len(state.DoneNodes) != 3 || len(state.QuarantinedNodes) != 1 {
		t.Fatalf("done=%v quarantined=%v blocked=%v err=%s", state.DoneNodes, state.QuarantinedNodes, state.BlockedNodes, state.ErrorMessage)
	}
	sourcesUntouched("after the rejected integration")
	for name, want := range map[string]string{"a.txt": "base", "e2e.txt": "base"} {
		if got, err := os.ReadFile(filepath.Join(wtInt, name)); err != nil || strings.TrimSpace(string(got)) != want {
			t.Fatalf("undo of the integration: %s = %q, %v", name, got, err)
		}
	}
	for _, name := range []string{"a2.txt", "b.txt"} {
		if _, err := os.Stat(filepath.Join(wtInt, name)); !os.IsNotExist(err) {
			t.Fatalf("undo of the integration left %s", name)
		}
	}

	accept.Store(true)
	state = run("batch-2")
	if len(state.DoneNodes) != 4 {
		t.Fatalf("second start: done=%v quarantined=%v blocked=%v err=%s", state.DoneNodes, state.QuarantinedNodes, state.BlockedNodes, state.ErrorMessage)
	}
	sourcesUntouched("after the accepted integration")
	if got := intTurns.Load(); got != 2 {
		t.Fatalf("the undone integration must go to the worker again, turns=%d", got)
	}
	for name, want := range map[string]string{"a.txt": "by a1", "a2.txt": "by a2", "b.txt": "by b"} {
		if got := runGitMergeTest(t, wtInt, "show", "HEAD:"+name); got != want {
			t.Fatalf("merged %s = %q, want %q", name, got, want)
		}
	}
	if got := runGitMergeTest(t, wtInt, "status", "--porcelain"); got != "M e2e.txt" {
		t.Fatalf("the integration's own work must be uncommitted, status %q", got)
	}
	if got := runGitMergeTest(t, wtInt, "rev-list", "--count", "--merges", base+"..HEAD"); got != "1" {
		t.Fatalf("one fast-forward and one merge, not those of the rejected attempt again: merges=%s", got)
	}
}
