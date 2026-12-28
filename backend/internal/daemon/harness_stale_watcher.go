package daemon

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// staleWatcherPause is the rest between two rounds of the watcher.
	staleWatcherPause = 1 * time.Second
	// onlyOthersChanged marks a revision of the folder that only other tasks have made since a task was accepted, so that the
	// watcher does not compare the same files again every second.
	onlyOthersChanged = "only-others-changed:"
)

// startHarnessStaleWatcher keeps an approval honest after the review is over: when somebody changes the folder of an accepted
// task, and no other task did it, the task goes back to STALE and needs a new review.
func startHarnessStaleWatcher(requestContext context.Context, store *sqlite.Store, logger *slog.Logger) {
	if store == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(staleWatcherPause)
		defer ticker.Stop()
		pendingRevisions := make(map[domain.SessionID]string)

		for {
			select {
			case <-requestContext.Done():
				return
			case <-ticker.C:
				runHarnessStaleWatcherTick(requestContext, store, logger, pendingRevisions)
			}
		}
	}()
}

// acceptedTask is a task whose work was approved and whose folder is watched since then.
type acceptedTask struct {
	session domain.SessionRecord
	review  sqlitestore.HarnessReviewSnapshot
}

// runHarnessStaleWatcherTick is one round of the watcher. An approval falls only when two rounds find the same new revision,
// so that a file in the middle of being saved does not count. pendingRevisions remembers between the rounds what each task's
// folder looked like when it was found changed.
func runHarnessStaleWatcherTick(requestContext context.Context, store *sqlite.Store, logger *slog.Logger, pendingRevisions map[domain.SessionID]string) {
	grants, listError := store.ListHarnessGrants(requestContext)
	if listError != nil {
		return
	}
	snapshots, openError := harnessloop.TaskSnapshotsForStore(requestContext, store)
	if openError != nil {
		return
	}
	runningFolders, foldersError := store.ActiveHarnessRunFolders(requestContext)
	if foldersError != nil {
		return
	}
	tick := snapshots.BeginWatcherTick(runningFolders)
	defer tick.End()
	var accepted []acceptedTask
	for _, grant := range grants {
		review, reviewError := store.GetHarnessReviewSnapshot(requestContext, grant.SessionID)
		if reviewError != nil {
			continue
		}
		if review.State.ActiveRunID != "" || review.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass || review.State.CurrentRevision == "" {
			delete(pendingRevisions, grant.SessionID)
			continue
		}
		session, found, sessionError := store.GetSession(requestContext, grant.SessionID)
		if sessionError != nil || !found || strings.TrimSpace(session.Metadata.WorkspacePath) == "" {
			continue
		}
		if addError := tick.AddAcceptedTask(session, watcherIgnoreGlobs(requestContext, store, snapshots, session.ProjectID)); addError != nil {
			continue
		}
		accepted = append(accepted, acceptedTask{session: session, review: review})
	}
	for _, task := range accepted {
		judgeAcceptedTask(requestContext, store, logger, tick, task, pendingRevisions)
	}
}

// judgeAcceptedTask takes the approval of one task back when its folder has the same new revision for the second time, unless
// other tasks made the change.
func judgeAcceptedTask(requestContext context.Context, store *sqlite.Store, logger *slog.Logger, tick *harnessloop.WatcherTick, task acceptedTask, pendingRevisions map[domain.SessionID]string) {
	sessionID, state := task.session.ID, task.review.State
	// WARNING: when nothing is known about the folder, leave what the last round has found as it is. Forgetting it would let a
	// change by hand slip through while another task writes, and confirming it could take an approval back for a file that is
	// already as it was.
	seen, isKnown := tick.Look(requestContext, sessionID)
	if !isKnown {
		return
	}
	if seen.Revision == state.CurrentRevision {
		delete(pendingRevisions, sessionID)
		return
	}
	if pendingRevisions[sessionID] == onlyOthersChanged+seen.Revision {
		return
	}
	if tick.OnlyOtherTasksChanged(requestContext, sessionID) {
		pendingRevisions[sessionID] = onlyOthersChanged + seen.Revision
		return
	}
	isOwnedBySibling, ownerError := store.IsWorktreeOwnedBySibling(requestContext, task.session.Metadata.WorkspacePath, sessionID, seen.Revision)
	if ownerError != nil || isOwnedBySibling {
		delete(pendingRevisions, sessionID)
		return
	}
	if pendingRevisions[sessionID] != seen.Revision {
		pendingRevisions[sessionID] = seen.Revision
		return
	}
	delete(pendingRevisions, sessionID)
	_, markError := store.MarkStaleIfMatches(requestContext, sqlitestore.MarkStaleIfMatchesInput{
		SessionID:         sessionID,
		ExpectedQARoundID: latestFinishedQARoundID(task.review.Rounds),
		ExpectedRevision:  state.CurrentRevision,
		CurrentRevision:   seen.Revision,
		Reason:            "worktree modified after QA_PASS",
	})
	if markError != nil && !errors.Is(markError, sqlitestore.ErrHarnessStaleRun) && logger != nil {
		logger.Warn("mark stale after QA_PASS failed", "sessionId", sessionID, "err", markError)
	}
}

// watcherIgnoreGlobs returns the ignore list with which the task was checked. It gives the same list as resolveProjectStudioPolicy
// and effectiveStudioIgnoreGlobs, without starting Git for every accepted task in every round.
//
// WARNING: change these three together. A review reads the folder with their list. If the list here is another one, the watcher
// finds another revision for the same files, and accepted tasks lose their approval although nobody changed anything.
func watcherIgnoreGlobs(requestContext context.Context, store *sqlite.Store, snapshots *harnessloop.TaskSnapshots, projectID domain.ProjectID) []string {
	policy, policyError := store.GetHarnessProjectPolicy(requestContext, projectID)
	if policyError != nil {
		policy = sqlitestore.DefaultHarnessProjectPolicy(projectID)
	}
	project, found, projectError := store.GetProject(requestContext, string(projectID))
	if policyError == nil && projectError == nil && found && project.Kind.WithDefault() == domain.ProjectKindSingleRepo {
		policy.WorkspaceMode = snapshots.LeaseModeForWatcher(requestContext, project, policy)
	}
	return effectiveStudioIgnoreGlobs(policy)
}
