package daemon

import (
	"cmp"
	"context"
	"fmt"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ownerReviewStarts is the review loop as everybody outside a run starts it: the Owner in the app, the orchestrator's tool,
// the "ao" command, and the daemon after a Grant was approved. When the Owner starts a review, the check commands run again
// with what is set now, whatever failed before. A start by an AI or from another device does not lift that limit.
type ownerReviewStarts struct {
	*harnessloop.Coordinator
	store *sqlite.Store
	// tasks knows which sessions have an undone or a restored task.
	// WARNING: without it a review start checks whatever lies in the folder, also the untouched base of an undone task.
	tasks *harnessStudioDAGService
}

// TriggerReview starts the review for the Owner in the app, for the orchestrator's tool, and for the "ao" command. Only a
// start by the Owner on this computer makes the daemon forget which check commands have failed before.
//
// WARNING: a worker that could not be stopped is tried once more before anything is forgotten. A start that is refused because
// of it must leave everything as it was.
func (s ownerReviewStarts) TriggerReview(ctx context.Context, in harnessloop.TriggerReviewInput) (sqlitestore.HarnessReviewSnapshot, error) {
	if s.tasks != nil {
		if freeError := s.tasks.defaults.batchRunner.FreeKeptFolder(ctx, in.SessionID, askingSession(ctx)); freeError != nil {
			return sqlitestore.HarnessReviewSnapshot{}, freeError
		}
	}
	if !requestscope.IsLAN(ctx) && access.CallerFrom(ctx).Kind == access.CallerUser {
		if err := s.store.ForgetHarnessCheckFailures(ctx, in.SessionID); err != nil {
			return sqlitestore.HarnessReviewSnapshot{}, err
		}
	}
	return s.start(ctx, in)
}

// start gives an undone task to its worker first and a restored one to the checks; every other review begins as always.
//
// WARNING: a rejected review gives the task back to its worker, who then writes. So a review works under the one lock of the
// folder, like a run and like the first turn of a new task. Started beside that lock, it would mix two tasks in one folder.
func (s ownerReviewStarts) start(ctx context.Context, in harnessloop.TriggerReviewInput) (sqlitestore.HarnessReviewSnapshot, error) {
	askedBy := askingSession(ctx)
	if snap, handled, err := s.tasks.startReview(ctx, in, askedBy); handled {
		return snap, err
	}
	if s.tasks == nil || s.tasks.defaults.batchRunner == nil {
		in.WorkerWaits = askedBy == in.SessionID
		return s.Coordinator.TriggerReview(ctx, in)
	}
	var reviewed sqlitestore.HarnessReviewSnapshot
	workerMayBeAsking := askedBy == "" || askedBy == in.SessionID
	reviewError := s.tasks.defaults.batchRunner.ReviewInFolderTurn(ctx, in.SessionID, workerMayBeAsking, func(joinedOwnTurn bool) error {
		in.WorkerWaits = askedBy == in.SessionID || joinedOwnTurn
		var triggerError error
		reviewed, triggerError = s.Coordinator.TriggerReview(ctx, in)
		return triggerError
	})
	return reviewed, reviewError
}

// ConcernedByUndo reports whether earlier check results of the session say nothing about its folder any more, because an
// undo or a Restore came after them.
func (s ownerReviewStarts) ConcernedByUndo(ctx context.Context, sessionID domain.SessionID) (bool, error) {
	if s.tasks == nil || s.tasks.defaults.batchRunner == nil {
		return false, nil
	}
	return s.tasks.defaults.batchRunner.ConcernedByUndo(ctx, sessionID)
}

// waitBeforeApprovedReview is how long an approved Grant's review waits for the worker to end its current turn.
const waitBeforeApprovedReview = 2 * time.Minute

// afterGrantApproval is the one automatic review of a Grant that the Owner has just approved. An old pass ends it at once,
// unless the files it was given for have been taken back since.
func (s ownerReviewStarts) afterGrantApproval(ctx context.Context, sessionID domain.SessionID) error {
	waitCtx, cancel := context.WithTimeout(ctx, waitBeforeApprovedReview)
	defer cancel()
	snap, err := s.WaitForWorkerTurn(waitCtx, sessionID, nil, nil)
	if err != nil {
		return fmt.Errorf("chờ Executor dừng lượt trước khi mở QA: %w", err)
	}
	concerned, err := s.ConcernedByUndo(ctx, sessionID)
	if err != nil {
		return err
	}
	if snap.State.ReviewStatus == sqlitestore.HarnessReviewStatusQAPass && !concerned {
		return nil
	}
	_, err = s.start(ctx, harnessloop.TriggerReviewInput{SessionID: sessionID, CoalesceDuplicate: true})
	return err
}

// askingSession is the session whose agent sent the request; empty for the Owner, for the daemon itself, and for a request
// that gives no name.
func askingSession(ctx context.Context) domain.SessionID {
	if who := access.CallerFrom(ctx); who.Kind == access.CallerSession {
		return domain.SessionID(cmp.Or(who.ID, caller.From(ctx)))
	}
	return domain.SessionID(caller.From(ctx))
}

// startReview hands a review start to the engine when an undo or a Restore concerns the session's task. The task then runs
// with the settings that a replay of its run would use today.
func (s *harnessStudioDAGService) startReview(ctx context.Context, in harnessloop.TriggerReviewInput, askedBy domain.SessionID) (sqlitestore.HarnessReviewSnapshot, bool, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return sqlitestore.HarnessReviewSnapshot{}, false, nil
	}
	return s.defaults.batchRunner.StartReview(ctx, harnessloop.ReviewStart{
		Review: in, AskedBy: askedBy,
		BuildRun: func(ctx context.Context, run harnessloop.UnifiedRunState) (harnessloop.UnifiedRunRequest, error) {
			return s.rebuildUnifiedRunRequest(ctx, run, run.RunMode)
		},
	})
}

// ListTaskUndos lists the undone, restored and half-finished tasks of a project or of one of its runs, with names of files
// only.
func (s *harnessStudioDAGService) ListTaskUndos(ctx context.Context, projectID domain.ProjectID, batchID string) ([]harnessloop.TaskUndoStatus, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return nil, errors.New("unified runner is unavailable")
	}
	return s.defaults.batchRunner.ListTaskUndos(ctx, projectID, batchID)
}
