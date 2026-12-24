package daemon

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// quietAfterRestart is how long a test watches a restarted daemon that has nothing to do.
	quietAfterRestart = 5 * time.Second
	// startsAfterRestart is how long a test waits for a review that a restarted daemon has to open.
	startsAfterRestart = 30 * time.Second
)

// underZeroTouch lets the run approve the Grant of its task itself, and gives a Standard run its roles and contract.
func (f *reviewStartFixture) underZeroTouch(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err := f.store.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID: reviewStartProject, PackID: "generic",
		WorkspaceMode: sqlitestore.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: sqlitestore.HarnessAutonomyZeroTouchDevLease,
	})
	must(err)
	for role, model := range map[string][2]string{
		"ORCHESTRATOR": {"claude-code", "claude-opus-5-6"}, "EXECUTOR": {"codex", "gpt-6.2-sol"}, "TESTER": {"claude-code", "claude-opus-5-6"},
		"RED_TEAM": {"codex", "gpt-6.2-astra"}, "CTO": {"agy", "gemini-4-carbon-high"},
	} {
		_, err := f.store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{ScopeType: "PROJECT", ScopeID: string(reviewStartProject), Role: role, Provider: model[0], Model: model[1]})
		must(err)
	}
	// Saving the form of an approved Grant that has not run yet takes the approval back.
	grant, err := f.store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: f.worker, Scope: "README.md,new.js", Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-UNDO", Phase: sqlitestore.HarnessPhase2,
	})
	must(err)
	if grant.ApprovalStatus != sqlitestore.HarnessGrantPending {
		t.Fatalf("the Grant is %s, the run has nothing to approve", grant.ApprovalStatus)
	}
	f.service.defaults.specQAFn = func(_ context.Context, in harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
		return harnessloop.SpecQAOutput{ContractID: "qc-restart", NormalizedBrief: in.Brief, AcceptanceCriteria: []sqlitestore.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "ok"}}}, nil
	}
}

// withoutItsOrchestrator ends the session that the daemon tells about an approved Grant. The daemon then opens the review
// itself.
func (f *reviewStartFixture) withoutItsOrchestrator(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	sess, _, err := f.store.GetSession(ctx, f.orchestrator)
	if err != nil {
		t.Fatal(err)
	}
	sess.IsTerminated = true
	if err := f.store.UpdateSession(ctx, sess); err != nil {
		t.Fatal(err)
	}
}

// undoneStandardTask is undoneTask with a Standard run, which begins the task before it approves its Grant.
func (f *reviewStartFixture) undoneStandardTask(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	f.setPass(false)
	f.batch, f.node = "batch-standard", "batch-standard-n1"
	if _, err := f.store.UpsertHarnessProductionDAGNode(ctx, sqlitestore.UpsertHarnessProductionDAGNodeInput{
		ID: f.node, ProjectID: reviewStartProject, BatchID: f.batch, SessionID: f.worker, PhaseNo: 3,
		GuildID: "guild.pipeline_tooling", Title: "Change the readme", TaskPrompt: "change it", AllowedFilesScope: "README.md,new.js",
	}); err != nil {
		t.Fatal(err)
	}
	undo := true
	if _, err := f.service.StartUnifiedRun(ctx, controllers.StartUnifiedRunInput{
		ProjectID: reviewStartProject, BatchID: f.batch, Preset: sqlitestore.HarnessUnifiedPresetStandard,
		RunMode: sqlitestore.HarnessUnifiedRunModeUnattended, QuarantineOnStuck: &undo, Brief: "change the readme",
	}); err != nil {
		t.Fatal(err)
	}
	ended, err := f.service.WaitUnifiedRun(ctx, f.batch)
	if err != nil {
		t.Fatal(err)
	}
	node, err := f.store.GetHarnessProductionDAGNode(ctx, f.node)
	if err != nil {
		t.Fatal(err)
	}
	if node.Status != harnessloop.StudioDAGNodeStatusQuarantined {
		t.Fatalf("the rejected task is %s (%s), run %s %s", node.Status, node.BlockReason, ended.Status, ended.ErrorMessage)
	}
	f.setPass(true)
	f.take()
}

// nextDaemonStart runs the steps of a starting daemon that decide about interrupted runs and waiting reviews.
func (f *reviewStartFixture) nextDaemonStart(t *testing.T) {
	t.Helper()
	ctx, log := context.Background(), slog.New(slog.DiscardHandler)
	captured, err := f.starts.CaptureStartupRuns(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.starts.ReconcileCapturedRuns(ctx, captured); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.RecoverUnifiedRunsOnStartup(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.RecoverOnStartup(ctx); err != nil {
		t.Fatal(err)
	}
	recoverPendingGrantQAs(ctx, f.store, f.chat, "the next daemon", f.starts.afterGrantApproval, log)
}

// taskFiles is what the Owner finds of the task in the folder.
func (f *reviewStartFixture) taskFiles(t *testing.T) map[string]string {
	t.Helper()
	files := map[string]string{}
	for _, name := range []string{"README.md", "new.js"} {
		body, err := os.ReadFile(filepath.Join(f.repo, name))
		if err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		files[name] = string(body)
	}
	return files
}

// After the Owner closed and reopened the app, an undone task waits as before and a restored one keeps its files. Nobody
// is told to start anything, although it was the run itself that had approved the task's Grant.
func TestRestart_StartsNothingOnATaskWhoseGrantTheRunApproved(t *testing.T) {
	ctx := context.Background()
	for preset, reject := range map[string]func(*reviewStartFixture, *testing.T){
		"quick": (*reviewStartFixture).undoneTask, "standard": (*reviewStartFixture).undoneStandardTask,
	} {
		for _, restored := range []bool{false, true} {
			for _, withOrchestrator := range []bool{false, true} {
				name := preset + map[bool]string{false: "/undone", true: "/restored"}[restored] + map[bool]string{false: "/no orchestrator", true: "/orchestrator"}[withOrchestrator]
				t.Run(name, func(t *testing.T) {
					t.Parallel()
					f := newReviewStartFixture(t)
					f.underZeroTouch(t)
					if !withOrchestrator {
						f.withoutItsOrchestrator(t)
					}
					reject(f, t)
					if restored {
						if _, err := f.service.RestoreTask(ctx, reviewStartProject, f.batch, f.node); err != nil {
							t.Fatal(err)
						}
					}
					card, err := f.service.ListTaskUndos(ctx, reviewStartProject, f.batch)
					if err != nil || len(card) != 1 {
						t.Fatalf("card %v, err %v", card, err)
					}
					files, sent := f.taskFiles(t), len(f.messages())

					f.nextDaemonStart(t)
					time.Sleep(quietAfterRestart)
					if got := f.take(); len(got) != 0 {
						t.Errorf("started by itself after the restart: %v", got)
					}
					if after := f.messages(); len(after) != sent {
						t.Errorf("told somebody after the restart: %q", after[sent:])
					}
					if after, err := f.service.ListTaskUndos(ctx, reviewStartProject, f.batch); err != nil || !reflect.DeepEqual(after, card) {
						t.Errorf("another card after the restart, err %v:\n%+v\nbefore:\n%+v", err, after, card)
					}
					if after := f.taskFiles(t); !reflect.DeepEqual(after, files) {
						t.Errorf("other files after the restart: %q, before %q", after, files)
					}
				})
			}
		}
	}
}

// The counter-sample: a Grant that the Owner approved outside a run gets its one automatic review after a restart as well.
func TestRestart_StillOpensTheReviewOfAGrantApprovedOutsideARun(t *testing.T) {
	waitFor := func(t *testing.T, what string, happened func() bool) {
		t.Helper()
		for end := time.Now().Add(startsAfterRestart); !happened(); time.Sleep(20 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("%s did not happen", what)
			}
		}
	}
	t.Run("the daemon reviews by itself", func(t *testing.T) {
		f := newReviewStartFixture(t)
		f.withoutItsOrchestrator(t)
		f.setPass(true)
		f.nextDaemonStart(t)
		waitFor(t, "the review", func() bool { return f.status(t) == sqlitestore.HarnessReviewStatusQAPass })
		if got, want := f.take(), []string{"check", "reviewer"}; !reflect.DeepEqual(got, want) {
			t.Fatalf("happened %v, want %v", got, want)
		}
	})
	t.Run("the orchestrator is told", func(t *testing.T) {
		f := newReviewStartFixture(t)
		f.nextDaemonStart(t)
		waitFor(t, "the message", func() bool { return len(f.messages()) == 1 })
		if sent := f.messages()[0]; !strings.HasPrefix(sent, "Harness Grant approved for "+string(f.worker)) {
			t.Fatalf("message %q", sent)
		}
	})
}
