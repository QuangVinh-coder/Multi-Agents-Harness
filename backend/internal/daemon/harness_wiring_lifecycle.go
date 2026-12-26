package daemon

import (
	"context"
	stderrors "errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/observe/sentryobs"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

var (
	daemonBootIDOnce sync.Once
	daemonBootIDVal  string
)

func harnessGrantBootID(appRunID string) string {
	if trimmed := strings.TrimSpace(appRunID); trimmed != "" {
		return trimmed
	}
	daemonBootIDOnce.Do(func() {
		daemonBootIDVal = uuid.NewString()
	})
	return daemonBootIDVal
}

func recoverPendingGrantQAs(ctx context.Context, store *sqlite.Store, sessionSvc controllers.SessionService, bootID string, runQA func(context.Context, domain.SessionID) error, log *slog.Logger) {
	if store == nil || sessionSvc == nil || ctx.Err() != nil {
		return
	}
	pending, err := store.ListPendingGrantQADispatches(ctx)
	if err != nil {
		if log != nil {
			log.Warn("list pending grant qa dispatches failed", "err", err)
		}
		return
	}
	for _, g := range pending {
		if ctx.Err() != nil {
			return
		}
		sid := g.SessionID
		go func() {
			defer sentryobs.RecoverBackground()
			dispatchPendingGrantQA(ctx, store, sessionSvc, sid, bootID, runQA, log)
		}()
	}
}

func dispatchPendingGrantQA(ctx context.Context, store *sqlite.Store, sessionSvc controllers.SessionService, sid domain.SessionID, bootID string, runQA func(context.Context, domain.SessionID) error, log *slog.Logger) {
	if store == nil || sessionSvc == nil {
		return
	}
	sess, found, err := store.GetSession(ctx, sid)
	if err != nil || !found || sess.IsTerminated {
		return
	}
	if activeUnified, uErr := store.ListActiveHarnessUnifiedRuns(ctx, sess.ProjectID); uErr == nil && len(activeUnified) > 0 {
		return
	}
	if batch, err := store.GetLatestHarnessFullAutoSnapshot(ctx, sess.ProjectID); err != nil {
		return
	} else if batch.Run != nil && batch.Run.Status == sqlitestore.FullAutoStatusRunning {
		if len(batch.Items) == 0 {
			return // The waiting batch will collect the newly approved task.
		}
		for _, item := range batch.Items {
			if item.SessionID == sid && (item.Status == sqlitestore.FullAutoItemPending || item.Status == sqlitestore.FullAutoItemRunning) {
				return
			}
		}
	}
	grant, claimed, err := store.ClaimHarnessGrantQADispatch(ctx, sid, bootID)
	if err != nil {
		if log != nil {
			log.Warn("claim grant qa dispatch failed", "sessionId", sid, "err", err)
		}
		return
	}
	if !claimed {
		return
	}
	orchID := domain.SessionID(strings.TrimSpace(string(sess.ParentSessionID)))
	var wakeErr error
	if orchID != "" {
		orchSess, orchFound, orchErr := store.GetSession(ctx, orchID)
		if orchErr == nil && orchFound && !orchSess.IsTerminated {
			var currentRev string
			if snap, err := store.GetHarnessReviewSnapshot(ctx, sid); err == nil {
				currentRev = snap.State.CurrentRevision
			}
			wakeErr = wakeParentChatForApprovedGrant(ctx, sessionSvc, orchID, sid, grant.BaseRevision, currentRev, log)
			if wakeErr == nil {
				return
			}
		}
	}
	if ctx.Err() != nil {
		return
	}
	if runQA != nil {
		// A missing or stopped parent does not invalidate an approved worker.
		if err := runQA(ctx, sid); err != nil && ctx.Err() == nil {
			_, _ = store.MarkGrantQADispatchBlocked(ctx, sid, grant.QADispatchToken, fmt.Sprintf("Không thể mở QA tự động: %v", err))
		}
	} else if wakeErr != nil {
		if log != nil {
			log.Warn("notify orchestrator after grant approval failed", "sessionId", sid, "orchestratorId", orchID, "err", wakeErr)
		}
	}
}

func wakeParentChatForApprovedGrant(ctx context.Context, sessionSvc controllers.SessionService, orchID, sid domain.SessionID, baseRevision, currentRevision string, log *slog.Logger) error {
	baseRev := strings.TrimSpace(baseRevision)
	curRev := strings.TrimSpace(currentRevision)
	if baseRev == "" {
		baseRev = curRev
	}
	msg := fmt.Sprintf("Harness Grant approved for %s. Run `ao harness-review run %s` once to start independent read-only QA on the original card.", sid, sid)
	if baseRev != "" && curRev != "" && curRev != baseRev {
		msg = fmt.Sprintf("Harness Grant approved for %s (baseRevision: %s, revision: %s). Run `ao harness-review run %s` once to start independent read-only QA on the original card.", sid, baseRev, curRev, sid)
	} else if baseRev != "" {
		msg = fmt.Sprintf("Harness Grant approved for %s (baseRevision: %s). Run `ao harness-review run %s` once to start independent read-only QA on the original card.", sid, baseRev, sid)
	}
	liveOrch, getErr := sessionSvc.Get(ctx, orchID)
	if getErr == nil && liveOrch.Activity.State.NeedsInput() {
		return errors.New("chat giao task đang chờ người dùng duyệt thao tác")
	}
	if getErr == nil && liveOrch.Activity.State != domain.ActivityExited {
		err := sessionSvc.Send(ctx, orchID, msg, nil)
		if err == nil {
			return nil
		}
		if !isControllerNotRunningErr(err) {
			return err
		}
	}
	if log != nil {
		log.Info("resuming stopped parent chat after grant approval", "sessionId", sid, "parentSessionId", orchID)
	}
	if _, resErr := sessionSvc.ResumeAgent(ctx, orchID); resErr != nil {
		return fmt.Errorf("resume stopped session agent: %w", resErr)
	}
	if waitErr := waitForSessionIdle(ctx, sessionSvc, orchID, 2*time.Minute); waitErr != nil {
		return fmt.Errorf("wait for resumed session ready: %w", waitErr)
	}
	return sessionSvc.Send(ctx, orchID, msg, nil)
}

func isControllerNotRunningErr(err error) bool {
	if err == nil {
		return false
	}
	low := strings.ToLower(err.Error())
	return strings.Contains(low, "not running") ||
		strings.Contains(low, "exited") ||
		strings.Contains(low, "stopped") ||
		strings.Contains(low, "hibernated")
}

// onlyOthersChanged marks a revision of the folder that only other tasks have made since a task was accepted, so that the
// watcher does not compare the same files again every second.
const onlyOthersChanged = "only-others-changed:"

func startHarnessStaleWatcher(ctx context.Context, store *sqlite.Store, log *slog.Logger) {
	if store == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(1 * time.Second)
		defer ticker.Stop()
		pendingRevs := make(map[domain.SessionID]string)

		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runHarnessStaleWatcherTick(ctx, store, log, pendingRevs)
			}
		}
	}()
}

func runHarnessStaleWatcherTick(ctx context.Context, store *sqlite.Store, log *slog.Logger, pendingRevs map[domain.SessionID]string) {
	grants, err := store.ListHarnessGrants(ctx)
	if err != nil {
		return
	}
	for _, g := range grants {
		snap, snapErr := store.GetHarnessReviewSnapshot(ctx, g.SessionID)
		if snapErr != nil {
			continue
		}
		if snap.State.ActiveRunID != "" || snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass || snap.State.CurrentRevision == "" {
			delete(pendingRevs, g.SessionID)
			continue
		}
		latestQARoundID := latestFinishedQARoundID(snap.Rounds)
		sess, found, sessErr := store.GetSession(ctx, g.SessionID)
		if sessErr != nil || !found || strings.TrimSpace(sess.Metadata.WorkspacePath) == "" {
			continue
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		rev, _, revErr := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, sess.Metadata.WorkspacePath, effectiveStudioIgnoreGlobs(pol))
		if revErr != nil {
			continue
		}
		if rev == snap.State.CurrentRevision {
			delete(pendingRevs, g.SessionID)
			continue
		}
		if pendingRevs[g.SessionID] == onlyOthersChanged+rev {
			continue
		}
		if harnessloop.OnlyOtherTasksChangedFolder(ctx, store, sess, effectiveStudioIgnoreGlobs(pol)) {
			pendingRevs[g.SessionID] = onlyOthersChanged + rev
			continue
		}
		ownedBySibling, ownErr := store.IsWorktreeOwnedBySibling(ctx, sess.Metadata.WorkspacePath, g.SessionID, rev)
		if ownErr != nil || ownedBySibling {
			delete(pendingRevs, g.SessionID)
			continue
		}
		if prev, ok := pendingRevs[g.SessionID]; !ok || prev != rev {
			pendingRevs[g.SessionID] = rev
			continue
		}
		delete(pendingRevs, g.SessionID)
		if _, markErr := store.MarkStaleIfMatches(ctx, sqlitestore.MarkStaleIfMatchesInput{
			SessionID:         g.SessionID,
			ExpectedQARoundID: latestQARoundID,
			ExpectedRevision:  snap.State.CurrentRevision,
			CurrentRevision:   rev,
			Reason:            "worktree modified after QA_PASS",
		}); markErr != nil && !stderrors.Is(markErr, sqlitestore.ErrHarnessStaleRun) && log != nil {
			log.Warn("mark stale after QA_PASS failed", "sessionId", g.SessionID, "err", markErr)
		}
	}
}

func latestFinishedQARoundID(rounds []sqlitestore.HarnessReviewRound) string {
	var bestID string
	var bestFinishedAt time.Time
	for _, r := range rounds {
		if r.FinishedAt == nil {
			continue
		}
		if !strings.EqualFold(r.Stage, sqlitestore.HarnessStageQA) && !strings.EqualFold(r.Stage, sqlitestore.HarnessStageReview) {
			continue
		}
		if bestID == "" || !r.FinishedAt.Before(bestFinishedAt) {
			bestID = r.ID
			bestFinishedAt = *r.FinishedAt
		}
	}
	return bestID
}

func buildHarnessCleanupReviewerFn(store *sqlite.Store, dataDir string, launcher reviewcore.Launcher) func(ctx context.Context, req harnessloop.QARequest) error {
	return func(ctx context.Context, req harnessloop.QARequest) error {
		if store == nil {
			return nil
		}
		snap, err := store.GetHarnessReviewSnapshot(ctx, req.SessionID)
		if err != nil {
			return err
		}
		state := snap.State
		if req.RunID != "" && state.ActiveRunID != "" && state.ActiveRunID != req.RunID {
			return nil
		}
		cleanupCtx := ctx
		if _, hasDeadline := ctx.Deadline(); !hasDeadline {
			var cancel context.CancelFunc
			cleanupCtx, cancel = context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
		}
		if state.ActivePID > 0 && harnessloop.IsProcessAlive(state.ActivePID) {
			if state.ActivePIDStartedAt == nil || state.ActivePIDStartedAt.IsZero() || processalive.MatchesIdentity(state.ActivePID, *state.ActivePIDStartedAt) {
				_ = harnessloop.KillProcessTree(state.ActivePID)
			}
		}
		handles := make([]string, 0, 2)
		if h := strings.TrimSpace(state.ActiveReviewerHandle); h != "" {
			handles = append(handles, h)
		}
		if revSessID := strings.TrimSpace(state.ActiveReviewSessionID); revSessID != "" {
			chatHandle := "review-chat:" + revSessID
			if len(handles) == 0 || handles[0] != chatHandle {
				handles = append(handles, chatHandle)
			}
		}
		if launcher != nil {
			for _, h := range handles {
				_ = launcher.Destroy(cleanupCtx, h)
			}
		}
		ticker := time.NewTicker(25 * time.Millisecond)
		defer ticker.Stop()
		for {
			stillAlive := false
			if state.ActivePID > 0 && harnessloop.IsProcessAlive(state.ActivePID) {
				if state.ActivePIDStartedAt == nil || state.ActivePIDStartedAt.IsZero() || processalive.MatchesIdentity(state.ActivePID, *state.ActivePIDStartedAt) {
					stillAlive = true
				}
			}
			if !stillAlive && launcher != nil {
				for _, h := range handles {
					alive, aliveErr := launcher.Alive(cleanupCtx, h, state.ActiveLaunchID)
					if aliveErr != nil || alive {
						stillAlive = true
						break
					}
				}
			}
			if !stillAlive && dataDir != "" {
				for _, h := range handles {
					if reviewID, isChat := strings.CutPrefix(h, "review-chat:"); isChat && strings.TrimSpace(reviewID) != "" {
						if _, hostAlive := persistenthost.HostPID(dataDir, "review-"+strings.TrimSpace(reviewID)); hostAlive {
							stillAlive = true
							break
						}
					}
				}
			}
			if !stillAlive {
				return nil
			}
			select {
			case <-cleanupCtx.Done():
				return errors.Errorf("timed out waiting for QA reviewer to stop: %w", cleanupCtx.Err())
			case <-ticker.C:
			}
		}
	}
}
