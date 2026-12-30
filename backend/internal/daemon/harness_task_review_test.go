package daemon

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// A task's folder holds older files that were never added to Git. The reviewer must see what the task did and nothing
// else; above all, an older file that is still there must not look deleted.
func TestHarnessReviewerDiff_ShowsOnlyWhatTheTaskChanged(t *testing.T) {
	ctx := context.Background()
	repo, _ := initTestGitWorktree(t)
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(repo, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("tracked.js", "one\n")
	runGitMergeTest(t, repo, "add", "tracked.js")
	runGitMergeTest(t, repo, "commit", "-m", "base")
	write("tracked.js", "one\nolder change\n")
	write("older.md", "older note\n")
	write("shared.js", "older line\n")
	_, start, err := harnessloop.CaptureWorktreeTreeSHAWithOptions(ctx, repo, nil)
	if err != nil {
		t.Fatal(err)
	}

	if summary, files := buildHarnessStructuredDiffForPrompt(ctx, repo, start, nil); len(files) != 0 || !strings.Contains(summary, "CLEAN") {
		t.Fatalf("nothing changed yet, but the reviewer sees %d files:\n%s", len(files), summary)
	}

	write("shared.js", "older line\nline of the task\n")
	write("new.js", "new file of the task\n")
	summary, files := buildHarnessStructuredDiffForPrompt(ctx, repo, start, nil)
	patches := map[string]string{}
	for _, f := range files {
		patches[f.Path] = f.PatchExcerpt
		if f.AddedLines != 1 || f.DeletedLines != 0 {
			t.Errorf("%s: +%d -%d, want +1 -0", f.Path, f.AddedLines, f.DeletedLines)
		}
	}
	if len(patches) != 2 || !strings.Contains(patches["shared.js"], "+line of the task") || !strings.Contains(patches["new.js"], "+new file of the task") {
		t.Fatalf("want exactly shared.js and new.js with their new lines, got %v", patches)
	}
	for _, wrong := range []string{"older.md", "tracked.js", "deleted file"} {
		if strings.Contains(summary, wrong) {
			t.Errorf("the reviewer is told about %q, which the task did not touch:\n%s", wrong, summary)
		}
	}

	head := runGitMergeTest(t, repo, "rev-parse", "HEAD")
	if _, files := buildHarnessStructuredDiffForPrompt(ctx, repo, head, nil); len(files) != 4 {
		t.Fatalf("against a commit the diff stays as it was, got %d files, want 4", len(files))
	}
}

// C1: a start by the Owner on the board runs the check commands again, whatever failed before. A start by an AI does not
// lift that limit.
func TestOwnerReviewStart_RunsTheChecksAgainAndAnAgentsDoesNot(t *testing.T) {
	st, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	ctx := context.Background()
	repo, base := initTestGitWorktree(t)
	const pid = domain.ProjectID("proj-owner-start")
	now := time.Now().UTC().Truncate(time.Second)
	if err := st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: repo, RegisteredAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetProjectHarnessCommands(ctx, pid, "", "echo test"); err != nil {
		t.Fatal(err)
	}
	sess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{WorkspacePath: repo},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sess.ID, Scope: "**", Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-START", Phase: sqlitestore.HarnessPhase2,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ApproveHarnessGrantWithBaseRevision(ctx, sess.ID, "approved", base); err != nil {
		t.Fatal(err)
	}

	checks, pass := 0, false
	starts := ownerReviewStarts{store: st, Coordinator: &harnessloop.Coordinator{
		Store: st, RetryBackoff: time.Millisecond,
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
			checks++
			return harnessloop.LintTestResult{Passed: pass, Output: "scripted", Digest: "same"}, nil
		},
		RunAntimockFn: func(context.Context, harnessloop.AntimockInput) (harnessloop.AntimockResult, error) {
			return harnessloop.AntimockResult{Passed: true}, nil
		},
		DefaultInitialExecFn: func(context.Context, harnessloop.InitialExecRequest) error { return nil },
		DefaultAutoFixFn:     func(context.Context, harnessloop.FixRequest) error { return nil },
		DefaultAutoQAFn: func(context.Context, harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}}
	start := func(ctx context.Context) string {
		t.Helper()
		checks = 0
		if _, err := starts.TriggerReview(ctx, harnessloop.TriggerReviewInput{SessionID: sess.ID}); err != nil {
			t.Logf("start: %v", err)
		}
		snap, err := st.GetHarnessReviewSnapshot(ctx, sess.ID)
		if err != nil {
			t.Fatal(err)
		}
		return snap.State.ReviewStatus
	}
	start(ctx)
	if checks == 0 || checks > sqlitestore.HarnessMaxLintAttempts {
		t.Fatalf("first start ran the checks %d times, want 1 to %d", checks, sqlitestore.HarnessMaxLintAttempts)
	}

	pass = true
	for who, agent := range map[string]context.Context{
		"agent token":     access.WithCaller(ctx, access.Caller{Kind: access.CallerToken}),
		"agent's session": access.WithCaller(ctx, access.Caller{Kind: access.CallerSession, ID: "s"}),
		"other device":    requestscope.WithLAN(ctx),
	} {
		if status := start(agent); checks != 0 || status == sqlitestore.HarnessReviewStatusQAPass {
			t.Fatalf("a start by %s lifted the limit: %d checks, status %s", who, checks, status)
		}
	}
	if status := start(ctx); checks == 0 || status != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("the Owner's start ran the checks %d times and ended %s, want a pass", checks, status)
	}
}
