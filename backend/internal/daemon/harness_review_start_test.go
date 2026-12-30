package daemon

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// reviewStartFixture is one worker with one task in a real folder, behind the daemon's own services. The message to the
// worker is the real one; what the worker then does, the checks, and the reviewer are scripted.
type reviewStartFixture struct {
	store        *sqlite.Store
	starts       ownerReviewStarts
	service      *harnessStudioDAGService
	chat         *fakeGrantConfigSessionService
	repo         string
	worker       domain.SessionID
	orchestrator domain.SessionID
	batch, node  string

	mu     sync.Mutex
	pass   bool
	events []string
}

const reviewStartProject = domain.ProjectID("proj-review-start")

func (f *reviewStartFixture) happened(event string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = append(f.events, event)
}

func (f *reviewStartFixture) take() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := f.events
	f.events = nil
	return out
}

func (f *reviewStartFixture) setPass(pass bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pass = pass
}

func (f *reviewStartFixture) messages() []string {
	f.chat.mu.Lock()
	defer f.chat.mu.Unlock()
	return append([]string(nil), f.chat.sentMessages...)
}

func newReviewStartFixture(t *testing.T) *reviewStartFixture {
	t.Helper()
	ctx, log := context.Background(), slog.New(slog.DiscardHandler)
	st := sqlitetest.MustOpen(t)
	repo, base := initTestGitWorktree(t)
	runGitMergeTest(t, repo, "checkout", "-b", "dev")
	f := &reviewStartFixture{store: st, repo: repo}
	now := time.Now().UTC().Truncate(time.Second)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(st.UpsertProject(ctx, domain.ProjectRecord{ID: string(reviewStartProject), Path: repo, RegisteredAt: now}))
	must(st.SetProjectHarnessCommands(ctx, reviewStartProject, "", "echo test"))
	_, err := st.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID: reviewStartProject, PackID: "generic", WorkspaceMode: sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
	})
	must(err)
	newSession := func(kind domain.SessionKind, parent domain.SessionID) domain.SessionRecord {
		sess, err := st.CreateSession(ctx, domain.SessionRecord{
			ProjectID: reviewStartProject, Kind: kind, ParentSessionID: parent, Harness: domain.HarnessCodex, CreatedAt: now, UpdatedAt: now,
			Activity: domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
			Metadata: domain.SessionMetadata{WorkspacePath: repo, Branch: "dev", Model: "gpt-6.2-sol"},
		})
		must(err)
		return sess
	}
	f.orchestrator = newSession(domain.KindOrchestrator, "").ID
	worker := newSession(domain.KindWorker, f.orchestrator)
	f.worker = worker.ID
	_, err = st.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: f.worker, Scope: "README.md,new.js", Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-UNDO", Phase: sqlitestore.HarnessPhase2,
	})
	must(err)
	_, err = st.ApproveHarnessGrantWithBaseRevision(ctx, f.worker, "approved", base)
	must(err)

	f.chat = &fakeGrantConfigSessionService{sess: domain.Session{SessionRecord: worker}}
	tellWorker := buildHarnessInitialExecFn("", st, f.chat, nil, log)
	coord := &harnessloop.Coordinator{
		Store: st, RetryBackoff: time.Millisecond,
		DefaultInitialExecFn: func(ctx context.Context, req harnessloop.InitialExecRequest) error {
			if err := tellWorker(ctx, req); err != nil {
				return err
			}
			f.happened("worker")
			return errors.Join(os.WriteFile(filepath.Join(repo, "README.md"), []byte("changed by the task\n"), 0o644),
				os.WriteFile(filepath.Join(repo, "new.js"), []byte("made by the task\n"), 0o644))
		},
		DefaultAutoFixFn: func(context.Context, harnessloop.FixRequest) error { f.happened("repair"); return nil },
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
			f.happened("check")
			f.mu.Lock()
			defer f.mu.Unlock()
			return harnessloop.LintTestResult{Passed: f.pass, Output: "scripted", Digest: "same"}, nil
		},
		RunAntimockFn: func(context.Context, harnessloop.AntimockInput) (harnessloop.AntimockResult, error) {
			return harnessloop.AntimockResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(context.Context, harnessloop.QARequest) (harnessloop.QAResult, error) {
			f.happened("reviewer")
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}
	defaults, err := buildHarnessStudioDAGDefaults(st, coord, nil, fakeReadOnlyChecker{}, nil, nil)
	must(err)
	f.service = buildHarnessStudioDAGRunner(ctx, st, coord, defaults, nil, nil, log)
	t.Cleanup(f.service.WaitAll)
	f.starts = ownerReviewStarts{Coordinator: coord, store: st, tasks: f.service}
	return f
}

// undoneTask runs the task once with checks that reject it, so that the Harness takes its files back.
func (f *reviewStartFixture) undoneTask(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	f.setPass(false)
	undo := true
	run, err := f.service.StartUnifiedRun(ctx, controllers.StartUnifiedRunInput{
		ProjectID: reviewStartProject, Preset: sqlitestore.HarnessUnifiedPresetQuick, RunMode: sqlitestore.HarnessUnifiedRunModeUnattended,
		SessionIDs: []domain.SessionID{f.worker}, QuarantineOnStuck: &undo,
	})
	if err != nil {
		t.Fatal(err)
	}
	ended, err := f.service.WaitUnifiedRun(ctx, run.BatchID)
	if err != nil {
		t.Fatal(err)
	}
	snap, err := f.store.GetHarnessProductionDAGSnapshot(ctx, reviewStartProject, run.BatchID)
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range snap.Nodes {
		if n.SessionID == f.worker {
			f.batch, f.node = run.BatchID, n.ID
		}
	}
	if body, _ := os.ReadFile(filepath.Join(f.repo, "README.md")); string(body) == "changed by the task\n" || f.node == "" {
		t.Fatalf("the rejected task was not undone, node %q, run %s %s", f.node, ended.Status, ended.ErrorMessage)
	}
	f.setPass(true)
	f.take()
}

func (f *reviewStartFixture) status(t *testing.T) string {
	t.Helper()
	snap, err := f.store.GetHarnessReviewSnapshot(context.Background(), f.worker)
	if err != nil {
		t.Fatal(err)
	}
	return snap.State.ReviewStatus
}

// everyWayToStart lists who can start a review outside a run, and how the daemon hears it.
func (f *reviewStartFixture) everyWayToStart() map[string]func() error {
	trigger := func(ctx context.Context) error {
		_, err := f.starts.TriggerReview(ctx, harnessloop.TriggerReviewInput{SessionID: f.worker, CoalesceDuplicate: caller.From(ctx) != ""})
		return err
	}
	ctx := context.Background()
	return map[string]func() error{
		"the Owner":        func() error { return trigger(ctx) },
		"the orchestrator": func() error { return trigger(caller.With(ctx, string(f.orchestrator))) },
		"the orchestrator's MCP": func() error {
			return trigger(access.WithCaller(ctx, access.Caller{Kind: access.CallerSession, ID: string(f.orchestrator)}))
		},
		"an approved Grant": func() error { return f.starts.afterGrantApproval(ctx, f.worker) },
	}
}

// Whoever starts the review of an undone task: the worker gets the task first, with the notice at the top of its message,
// and only then come the checks and the reviewer.
func TestReviewStart_EveryWayGivesAnUndoneTaskToItsWorkerFirst(t *testing.T) {
	for _, who := range []string{"the Owner", "the orchestrator", "the orchestrator's MCP", "an approved Grant"} {
		t.Run(who, func(t *testing.T) {
			f := newReviewStartFixture(t)
			f.undoneTask(t)
			before := len(f.messages())
			if err := f.everyWayToStart()[who](); err != nil {
				t.Fatal(err)
			}
			if got, want := f.take(), []string{"worker", "check", "reviewer"}; !reflect.DeepEqual(got, want) {
				t.Fatalf("happened %v, want %v", got, want)
			}
			sent := f.messages()[before:]
			if len(sent) != 1 {
				t.Fatalf("the worker got %d messages, want 1", len(sent))
			}
			if !strings.HasPrefix(sent[0], "NOTE: The Harness took your earlier attempt") ||
				!strings.Contains(sent[0], `- "new.js"`) || !strings.Contains(sent[0], `- "README.md"`) {
				t.Fatalf("the message does not open with what was taken back:\n%s", sent[0])
			}
			if status := f.status(t); status != sqlitestore.HarnessReviewStatusQAPass {
				t.Fatalf("status %s, want a pass", status)
			}
		})
	}
}

// After a Restore the rejected version lies in the folder again. It goes straight to the checks, whoever starts them.
func TestReviewStart_EveryWayChecksARestoredTaskAtOnce(t *testing.T) {
	for _, who := range []string{"the Owner", "the orchestrator", "the orchestrator's MCP", "an approved Grant"} {
		t.Run(who, func(t *testing.T) {
			f := newReviewStartFixture(t)
			f.undoneTask(t)
			if _, err := f.service.RestoreTask(context.Background(), reviewStartProject, f.batch, f.node); err != nil {
				t.Fatal(err)
			}
			before := len(f.messages())
			if err := f.everyWayToStart()[who](); err != nil {
				t.Fatal(err)
			}
			if got, want := f.take(), []string{"check", "reviewer"}; !reflect.DeepEqual(got, want) {
				t.Fatalf("happened %v, want %v", got, want)
			}
			if after := len(f.messages()); after != before {
				t.Fatalf("the worker got %d messages after a Restore, want none", after-before)
			}
		})
	}
}

// A task that was never undone is reviewed as before: a start goes straight to the checks and tells the worker nothing, and
// the review of an approved Grant ends at an old pass.
func TestReviewStart_ATaskNeverUndoneIsReviewedAsBefore(t *testing.T) {
	f := newReviewStartFixture(t)
	f.setPass(true)
	if err := f.everyWayToStart()["the Owner"](); err != nil {
		t.Fatal(err)
	}
	if got, want := f.take(), []string{"check", "reviewer"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("happened %v, want %v", got, want)
	}
	if sent := f.messages(); len(sent) != 0 {
		t.Fatalf("messages %q, want none", sent)
	}
	if err := f.starts.afterGrantApproval(context.Background(), f.worker); err != nil {
		t.Fatal(err)
	}
	if got := f.take(); len(got) != 0 {
		t.Fatalf("an old pass started %v", got)
	}
}

// A pass from before the undo is about files that are gone. It must not end the review of an approved Grant.
func TestReviewStart_AnOldPassDoesNotAnswerForAnUndoneTask(t *testing.T) {
	f := newReviewStartFixture(t)
	f.undoneTask(t)
	ctx := context.Background()
	const revision = "rev-of-the-undone-work"
	if _, err := f.store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: f.worker, RunID: "run-old", Stage: sqlitestore.HarnessStageQA, Revision: revision, TestCmd: "echo test",
		ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol", ReviewerProvider: "codex", ReviewerModel: "gpt-6-luna",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID: f.worker, RunID: "run-old", ExpectedRevision: revision, Status: sqlitestore.HarnessRoundStatusPass, Summary: "old",
	}); err != nil {
		t.Fatal(err)
	}
	if status := f.status(t); status != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("the old pass is not there: %s", status)
	}
	if err := f.starts.afterGrantApproval(ctx, f.worker); err != nil {
		t.Fatal(err)
	}
	if got, want := f.take(), []string{"worker", "check", "reviewer"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("happened %v, want %v", got, want)
	}
}

// A worker that asks for the review of its own undone task, in the middle of its turn, gets an answer at once. The message
// to it would wait for this very turn to end.
func TestReviewStart_AWorkerThatAsksItselfIsAnsweredAtOnce(t *testing.T) {
	f := newReviewStartFixture(t)
	f.undoneTask(t)
	ctx := context.Background()
	sess, _, err := f.store.GetSession(ctx, f.worker)
	if err != nil {
		t.Fatal(err)
	}
	sess.Activity = domain.Activity{State: domain.ActivityActive, LastActivityAt: time.Now().UTC()}
	if err := f.store.UpdateSession(ctx, sess); err != nil {
		t.Fatal(err)
	}
	f.chat.mu.Lock()
	f.chat.sess.Activity.State = domain.ActivityActive
	f.chat.mu.Unlock()

	for who, as := range map[string]context.Context{
		"its shell":        caller.With(ctx, string(f.worker)),
		"its tool":         access.WithCaller(ctx, access.Caller{Kind: access.CallerSession, ID: string(f.worker)}),
		"without its name": ctx,
	} {
		asked, cancel := context.WithTimeout(as, 20*time.Second)
		_, err := f.starts.TriggerReview(asked, harnessloop.TriggerReviewInput{SessionID: f.worker, CoalesceDuplicate: true})
		if !errors.Is(err, harnessloop.ErrWorkerTurnFirst) || asked.Err() != nil {
			t.Errorf("%s: answer %v (%v), want ErrWorkerTurnFirst at once", who, err, asked.Err())
		}
		cancel()
	}
	if got := f.take(); len(got) != 0 {
		t.Fatalf("happened %v, want nothing", got)
	}
	if status := f.status(t); status == sqlitestore.HarnessReviewStatusQAPass {
		t.Fatal("the untouched base passed")
	}
}
