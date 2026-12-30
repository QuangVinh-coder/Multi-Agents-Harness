package harnessloop

import (
	"context"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// everyAsker is who may start a review outside a run: the Owner (or the daemon after a Grant), and another session,
// which is how the orchestrator's tool asks.
var everyAsker = map[string]domain.SessionID{"the Owner": "", "the orchestrator": "sess-orchestrator"}

// watchedShopRun runs one task that writes new.js and changes price.js, and logs who came when.
func watchedShopRun(t *testing.T, preset, dir string, passes func() bool) (undoShopRun, *eventLog) {
	t.Helper()
	log := &eventLog{}
	run := newUndoShopRun(t, dir, func() bool { log.add("check"); return passes() }, func(InitialExecRequest) error {
		log.add("worker")
		putFile(t, dir, "src/new.js", "new")
		putFile(t, dir, "src/price.js", "price by the AI")
		return nil
	})
	run.watchReviewers(log)
	run.state = run.start(t, preset, dir)
	return *run, log
}

// W1 and W3: after an undo a review start gives the task to the worker before any check, whoever asks. The next start goes
// straight to the checks.
func TestReviewStart_AfterAnUndoTheWorkerComesFirst(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range bothPresets {
		for who, askedBy := range everyAsker {
			t.Run(preset+"/"+who, func(t *testing.T) {
				t.Parallel()
				dir := newUndoShop(t, "false")
				var accept atomic.Bool
				run, log := watchedShopRun(t, preset, dir, accept.Load)
				require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status)
				require.NoFileExists(t, filepath.Join(dir, "src", "new.js"))
				log.take()

				accept.Store(true)
				snap, err := run.startReview(ctx, preset, dir, askedBy)
				require.NoError(t, err)
				events := log.take()
				require.NotEmpty(t, events)
				require.Equal(t, "worker", events[0], "somebody checked the untouched base before the worker: %v", events)
				require.Equal(t, 1, log.count(events, "worker"))
				require.Positive(t, log.count(events, "check"))
				require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus, snap.State.NeedsYouReason)
				require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
				require.FileExists(t, filepath.Join(dir, "src", "new.js"))

				putFile(t, dir, "src/new.js", "new, and a little more")
				_, err = run.startReview(ctx, preset, dir, askedBy)
				require.NoError(t, err)
				events = log.take()
				require.Zero(t, log.count(events, "worker"), "the worker had its turn: %v", events)
				require.Positive(t, log.count(events, "check"))
			})
		}
	}
}

// W2: the turn begins with a starting snapshot of its own. A rejection takes back what this turn did and nothing the Owner
// did since the first undo, and the rejected version can be restored.
func TestReviewStart_RejectedAgainIsUndoneAndCanBeRestored(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			run, log := watchedShopRun(t, preset, dir, func() bool { return false })
			log.take()
			putFile(t, dir, "src/price.js", "price by the Owner")
			putFile(t, dir, "docs/owner.md", "written by the Owner after the undo")
			before := readFolderFacts(t, dir)

			_, err := run.startReview(ctx, preset, dir, "sess-orchestrator")
			require.NoError(t, err)
			require.Equal(t, 1, log.count(log.take(), "worker"))
			require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			require.Equal(t, before, readFolderFacts(t, dir), "older files must be as they were when this turn began")

			_, err = run.restore()
			require.NoError(t, err)
			after := readFolderFacts(t, dir)
			require.Equal(t, "price by the AI", after.files["src/price.js"])
			require.Equal(t, "new", after.files["src/new.js"])
			require.Equal(t, "written by the Owner after the undo", after.files["docs/owner.md"])
		})
	}
}

// W3: after a Restore a review start goes straight to the checks. A pass settles the task, so nothing calls it unchecked
// any more; a rejection takes it back again.
func TestReviewStart_AfterARestoreGoesStraightToTheChecks(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range bothPresets {
		for _, accepted := range []bool{true, false} {
			name := preset + "/accepted"
			if !accepted {
				name = preset + "/rejected again"
			}
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				dir := newUndoShop(t, "false")
				before := readFolderFacts(t, dir)
				var accept atomic.Bool
				run, log := watchedShopRun(t, preset, dir, accept.Load)
				_, err := run.restore()
				require.NoError(t, err)
				require.Equal(t, TaskStateRestored, run.undos(t)[0].State)
				log.take()

				accept.Store(accepted)
				_, err = run.startReview(ctx, preset, dir, "sess-orchestrator")
				require.NoError(t, err)
				events := log.take()
				require.Zero(t, log.count(events, "worker"), "the worker must not be asked again: %v", events)
				require.Positive(t, log.count(events, "check"))
				if accepted {
					require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status)
					require.Empty(t, run.undos(t), "a passed task is neither undone nor unchecked")
					return
				}
				require.Equal(t, before, readFolderFacts(t, dir))
				require.Equal(t, TaskStateUndone, run.undos(t)[0].State)
			})
		}
	}
}

// W4: a session whose task was never undone gets no extra worker turn, although nobody has recorded a finished one.
func TestReviewStart_NeverUndoneBehavesAsBefore(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for who, askedBy := range everyAsker {
		t.Run(who, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			log := &eventLog{}
			run := newUndoShopRun(t, dir, func() bool { log.add("check"); return true }, func(InitialExecRequest) error { log.add("worker"); return nil })
			run.watchReviewers(log)
			putFile(t, dir, "src/new.js", "written in the worker's chat")
			before := readFolderFacts(t, dir)
			snap, err := run.startReview(ctx, store.HarnessUnifiedPresetQuick, dir, askedBy)
			require.NoError(t, err)
			require.False(t, snap.State.InitialExecDone, "the case is only real while no finished turn is recorded")
			events := log.take()
			require.Zero(t, log.count(events, "worker"), "%v", events)
			require.Equal(t, []string{"check", "reviewer"}, events)
			require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
			after := readFolderFacts(t, dir)
			gone, wrong, left := diffFiles(before.files, after.files)
			require.Empty(t, append(gone, wrong...))
			require.Empty(t, FilterIgnoredFiles(left, []string{"QA_Artifacts/**"}), "only the scripted check writes its report")
			records, err := run.snapshots(t).allRecords()
			require.NoError(t, err)
			require.Empty(t, records, "as before, such a review takes no snapshot and holds no folder")
		})
	}
}

// W4, the other way a task can stand open: it was blocked, not undone. Its next review start checks what lies there.
func TestReviewStart_BlockedButNotUndoneBehavesAsBefore(t *testing.T) {
	t.Parallel()
	dir := newUndoShop(t, "false")
	log := &eventLog{}
	run := newUndoShopRun(t, dir, func() bool { log.add("check"); return false }, func(InitialExecRequest) error {
		log.add("worker")
		putFile(t, dir, "src/new.js", "new")
		return nil
	})
	run.quarantine = false
	run.start(t, store.HarnessUnifiedPresetQuick, dir)
	require.Equal(t, store.HarnessDAGNodeBlocked, run.node(t).Status)
	log.take()
	_, _ = run.startReview(context.Background(), store.HarnessUnifiedPresetQuick, dir, "sess-orchestrator")
	require.Zero(t, log.count(log.take(), "worker"))
	require.FileExists(t, filepath.Join(dir, "src", "new.js"), "nobody chose to undo this task")
}

// waitUntilTheWorkerIsIdle stands for the wait for the worker's session to be idle: up to 30 minutes in the real daemon.
func (r *undoShopRun) waitUntilTheWorkerIsIdle(ctx context.Context) error {
	for {
		sess, _, err := r.st.GetSession(ctx, r.sessionID)
		if err != nil || sess.Activity.State != domain.ActivityActive {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(20 * time.Millisecond):
		}
	}
}

// W5: a worker whose own turn is open asks for the review of its own undone task. It gets a plain answer at once; nothing is
// checked and nothing passes.
func TestReviewStart_AWorkerNeverWaitsForItself(t *testing.T) {
	t.Parallel()
	const atOnce = 5 * time.Second
	for _, preset := range bothPresets {
		for _, nameless := range []bool{false, true} {
			name := preset + "/by its session"
			if nameless {
				name = preset + "/without a name" // a plain command from its shell looks like the Owner
			}
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				dir := newUndoShop(t, "false")
				var accept atomic.Bool
				run, log := watchedShopRun(t, preset, dir, accept.Load)
				accept.Store(true)
				log.take()
				run.orch.Coordinator.DefaultInitialExecFn = func(ctx context.Context, _ InitialExecRequest) error {
					return run.waitUntilTheWorkerIsIdle(ctx)
				}
				run.setActivity(t, domain.ActivityActive)
				before := readFolderFacts(t, dir)

				ctx, cancel := context.WithTimeout(context.Background(), 4*atOnce)
				defer cancel()
				askedBy := run.sessionID
				if nameless {
					askedBy = ""
				}
				began := time.Now()
				snap, err := run.startReview(ctx, preset, dir, askedBy)
				require.Less(t, time.Since(began), atOnce, "the worker waited for the end of its own turn")
				require.ErrorIs(t, err, ErrWorkerTurnFirst)
				require.NotEqual(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
				require.Empty(t, log.take(), "nothing may be checked")
				require.Equal(t, before, readFolderFacts(t, dir))

				folder, err := canonicalFolder(dir)
				require.NoError(t, err)
				unlock, free := run.snapshots(t).tryLockFolder(folder)
				require.True(t, free, "the refused start left the folder locked")
				unlock()
			})
		}
	}
}

// W5 inside the turn that a review start gave to the worker: the worker asks for its own review in the middle of it. The
// question is answered at once, the turn goes on, and the pass comes only after it.
func TestReviewStart_AskedByTheWorkerInTheMiddleOfItsTurn(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			var accept atomic.Bool
			run, log := watchedShopRun(t, preset, dir, accept.Load)
			accept.Store(true)
			log.take()
			run.orch.Coordinator.DefaultInitialExecFn = func(context.Context, InitialExecRequest) error {
				began := time.Now()
				snap, err := run.startReview(ctx, preset, dir, run.sessionID)
				if time.Since(began) > 5*time.Second {
					t.Errorf("the worker waited %s for itself", time.Since(began))
				}
				if err == nil && snap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
					t.Error("a pass before the worker's turn has ended")
				}
				log.add("worker")
				putFile(t, dir, "src/new.js", "new")
				return nil
			}
			snap, err := run.startReview(ctx, preset, dir, "sess-orchestrator")
			require.NoError(t, err)
			require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
			require.Equal(t, "worker", log.take()[0])
		})
	}
}

// W5 after a Restore: the checks start although the worker's turn is open, but nobody waits for it and nothing is taken
// away under its hands.
func TestReviewStart_AskedByTheWorkerAfterARestore(t *testing.T) {
	t.Parallel()
	dir := newUndoShop(t, "false")
	run, log := watchedShopRun(t, store.HarnessUnifiedPresetQuick, dir, func() bool { return false })
	_, err := run.restore()
	require.NoError(t, err)
	log.take()
	run.orch.Coordinator.DefaultAutoFixFn = func(ctx context.Context, _ FixRequest) error { return run.waitUntilTheWorkerIsIdle(ctx) }
	run.setActivity(t, domain.ActivityActive)
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	began := time.Now()
	snap, err := run.startReview(ctx, store.HarnessUnifiedPresetQuick, dir, run.sessionID)
	require.NoError(t, err)
	require.Less(t, time.Since(began), 20*time.Second)
	require.NotEqual(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	events := log.take()
	require.Zero(t, log.count(events, "worker"))
	require.Positive(t, log.count(events, "check"))
	require.FileExists(t, filepath.Join(dir, "src", "new.js"), "the worker is still at work in the folder")
	require.Equal(t, TaskStateRestored, run.undos(t)[0].State, "nothing has passed the checks")
}

// W1 while somebody else works in the folder: nothing is checked, nothing is started, and the answer says why.
func TestReviewStart_RefusesWhileARunIsActiveInTheFolder(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := newUndoShop(t, "false")
	run, log := watchedShopRun(t, store.HarnessUnifiedPresetQuick, dir, func() bool { return false })
	log.take()
	_, err := run.st.UpsertHarnessUnifiedRun(ctx, store.UpsertHarnessUnifiedRunInput{
		BatchID: "other", ProjectID: run.projectID, Preset: store.HarnessUnifiedPresetStandard, RunMode: store.HarnessUnifiedRunModeStep, Status: store.HarnessUnifiedStatusRunning,
	})
	require.NoError(t, err)
	_, err = run.startReview(ctx, store.HarnessUnifiedPresetQuick, dir, "sess-orchestrator")
	require.ErrorIs(t, err, ErrTaskFolderBusy)
	require.Empty(t, log.take())
}

// The turn of W1 holds the folder like a task of a run: a Restore pressed meanwhile is refused, and two starts at the same
// time give one worker turn.
func TestReviewStart_HoldsTheFolderWhileTheWorkerWorks(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	preset := store.HarnessUnifiedPresetQuick
	dir := newUndoShop(t, "false")
	var accept atomic.Bool
	run, log := watchedShopRun(t, preset, dir, accept.Load)
	accept.Store(true)
	log.take()
	atWork, goOn := make(chan struct{}), make(chan struct{})
	run.orch.Coordinator.DefaultInitialExecFn = func(context.Context, InitialExecRequest) error {
		log.add("worker")
		close(atWork)
		<-goOn
		putFile(t, dir, "src/new.js", "new")
		return nil
	}
	ended := make(chan error, 1)
	go func() { _, err := run.startReview(ctx, preset, dir, "sess-orchestrator"); ended <- err }()
	select {
	case <-atWork:
	case err := <-ended:
		t.Fatalf("the review ended without the worker: %v", err)
	}
	_, err := run.restore()
	require.ErrorIs(t, err, ErrTaskFolderBusy)
	require.Empty(t, run.undos(t), "a new start is at work, so the task is not undone any more")
	snap, err := run.startReview(ctx, preset, dir, "sess-orchestrator")
	require.NoError(t, err, "an AI that asks twice hears how it stands")
	require.NotEqual(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	_, err = run.startReview(ctx, preset, dir, "")
	require.ErrorIs(t, err, store.ErrHarnessRunBusy, "the Owner is told that a review is at work")
	close(goOn)
	require.NoError(t, <-ended)
	require.Equal(t, 1, log.count(log.take(), "worker"))
	require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status)
}

// W1 when two failed reviews had locked the session for the CTO: the lock stays, but nobody judges the untouched base. The
// worker comes first, then the CTO looks at the new work.
func TestReviewStart_TheCTOLockDoesNotComeBeforeTheWorker(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	preset := store.HarnessUnifiedPresetQuick
	dir := newUndoShop(t, "false")
	log := &eventLog{}
	run := newUndoShopRun(t, dir, func() bool { log.add("check"); return true }, func(InitialExecRequest) error {
		log.add("worker")
		putFile(t, dir, "src/new.js", "new")
		return nil
	})
	coord := run.orch.Coordinator
	var reviewerPasses atomic.Bool
	coord.DefaultAutoQAFn = func(context.Context, QARequest) (QAResult, error) {
		log.add("reviewer")
		if reviewerPasses.Load() {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		}
		return QAResult{Status: store.HarnessRoundStatusQAFail, Summary: "not good enough", Findings: []store.HarnessReviewFinding{{ID: "F1", Title: "wrong", Severity: "HIGH"}}}, nil
	}
	coord.DefaultAutoCTOFn = func(context.Context, CTORequest) (CTOResult, error) {
		log.add("reviewer")
		if reviewerPasses.Load() {
			return CTOResult{Decision: CTODecisionApprove, Reason: "the new work is right", Provider: "codex", Model: "gpt-6-luna"}, nil
		}
		return CTOResult{Decision: CTODecisionEscalateOwner, Reason: "no way out", Provider: "codex", Model: "gpt-6-luna"}, nil
	}
	run.start(t, preset, dir)
	require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
	snap, err := run.st.GetHarnessReviewSnapshot(ctx, run.sessionID)
	require.NoError(t, err)
	require.True(t, snap.State.EscalationLocked, "the case needs the lock")
	log.take()

	reviewerPasses.Store(true)
	snap, err = run.startReview(ctx, preset, dir, "sess-orchestrator")
	require.NoError(t, err)
	events := log.take()
	require.NotEmpty(t, events)
	require.Equal(t, "worker", events[0], "the CTO judged the untouched base: %v", events)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus, snap.State.NeedsYouReason)
	require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status)
}
