package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// FullAutoStore is the subset of sqlite store.Store methods required by FullAutoManager.
type FullAutoStore interface {
	ReviewStore
	GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	ListApprovedHarnessGrantsForProject(ctx context.Context, projectID domain.ProjectID) ([]store.HarnessGrant, error)
	AutoApproveProjectGrantsForFullAuto(ctx context.Context, projectID domain.ProjectID, selected map[domain.SessionID]struct{}) error
	AutoApproveGrantForFullAuto(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, bool, error)
	CreateHarnessFullAutoRun(ctx context.Context, in store.CreateHarnessFullAutoRunInput) (store.HarnessFullAutoSnapshot, error)
	PopulateWaitingHarnessFullAutoRun(ctx context.Context, batchID string, items []store.CreateHarnessFullAutoItemInput) (store.HarnessFullAutoSnapshot, error)
	EnqueueHarnessFullAutoItems(ctx context.Context, batchID string, items []store.CreateHarnessFullAutoItemInput) (store.HarnessFullAutoSnapshot, int, error)
	GetLatestHarnessFullAutoSnapshot(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error)
	GetLatestFullAutoSnapshotForIntegration(ctx context.Context, projectID domain.ProjectID, integrationID domain.SessionID) (store.HarnessFullAutoSnapshot, error)
	ListActiveHarnessFullAutoSnapshots(ctx context.Context) ([]store.HarnessFullAutoSnapshot, error)
	RequestStopHarnessFullAutoRun(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error)
	MarkFullAutoItemRunning(ctx context.Context, batchID string, sessionID domain.SessionID) (store.HarnessFullAutoSnapshot, error)
	PauseFullAutoItem(ctx context.Context, batchID string, sessionID domain.SessionID, pausedStage string) (store.HarnessFullAutoSnapshot, error)
	CompleteFullAutoItem(ctx context.Context, batchID string, sessionID domain.SessionID, itemStatus, blockReason string) (store.HarnessFullAutoSnapshot, error)
	FinalizeHarnessFullAutoRun(ctx context.Context, batchID, finalStatus string) (store.HarnessFullAutoSnapshot, error)
	MarkHarnessCheckpointRevision(ctx context.Context, sessionID domain.SessionID, revision string) error
	SetFullAutoItemHandoffRevision(ctx context.Context, batchID string, sessionID domain.SessionID, handoffRevision string) error
	IsWorktreeOwnedBySibling(ctx context.Context, worktreePath string, excludeSessionID domain.SessionID, currentWorktreeRev string) (bool, error)
}

// StartFullAutoInput supplies parameters to start a project-level Full Auto batch.
type StartFullAutoInput struct {
	ProjectID            domain.ProjectID
	Mode                 string
	DurationHours        float64
	SessionIDs           []domain.SessionID
	IntegrationSessionID domain.SessionID
	QuarantineOnStuck    bool
}

// FullAutoManager coordinates project-wide parallel Full Auto runs across distinct worktrees
// while serializing tasks sharing a worktree and honoring deadline/stop turn boundaries.
type FullAutoManager struct {
	Store                 FullAutoStore
	Coordinator           *Coordinator
	NowFn                 func() time.Time
	MergeBranchesFn       func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, req InitialExecRequest) error
	QuarantineOnStuck     bool
	RollbackNodeChangesFn func(ctx context.Context, req NodeRollbackRequest) error

	handoffHooks *handoffTestHooks

	mu          sync.Mutex
	activeStops map[string]chan struct{}
	wg          sync.WaitGroup
}

type handoffTestHooks struct {
	beforeCommitTree func(ctx context.Context, worktreePath string) error
	beforeUpdateRef  func(ctx context.Context, worktreePath, newCommit string) error
	afterUpdateRef   func(ctx context.Context, worktreePath, newCommit string) error
}

var errHandoffHeadMoved = errors.New("worktree HEAD moved concurrently before handoff ref update")

func (m *FullAutoManager) now() time.Time {
	if m != nil && m.NowFn != nil {
		return m.NowFn().UTC()
	}
	return time.Now().UTC()
}

// Start validates role configs, snapshots eligible Grant-approved tasks for the project,
// creates the SQLite batch record, and launches background worktree workers.
func (m *FullAutoManager) Start(ctx context.Context, in StartFullAutoInput) (store.HarnessFullAutoSnapshot, error) {
	if m == nil || m.Store == nil || m.Coordinator == nil {
		return store.HarnessFullAutoSnapshot{}, errors.New("full auto store and coordinator are required")
	}
	pid := domain.ProjectID(strings.TrimSpace(string(in.ProjectID)))
	if pid == "" {
		return store.HarnessFullAutoSnapshot{}, errors.New("projectId is required")
	}
	if _, found, err := m.Store.GetProject(ctx, string(pid)); err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	} else if !found {
		return store.HarnessFullAutoSnapshot{}, store.ErrFullAutoNotFound
	}

	mode := strings.TrimSpace(in.Mode)
	if mode == "" {
		mode = store.FullAutoModeUntilDone
	}
	if mode != store.FullAutoModeUntilDone && mode != store.FullAutoModeTimed {
		return store.HarnessFullAutoSnapshot{}, fmt.Errorf("invalid full auto mode %q", in.Mode)
	}

	dur := in.DurationHours
	var deadlineAt *time.Time
	if mode == store.FullAutoModeTimed {
		if dur <= 0 {
			dur = store.FullAutoDefaultDurationHours
		}
		d := m.now().Add(time.Duration(dur * float64(time.Hour)))
		deadlineAt = &d
	}

	roleSummary := m.resolveRoleSummary(ctx, string(pid))
	if qaCfg, ok := roleSummary["QA"]; ok && m.Coordinator.ReadOnlyChecker != nil && qaCfg.Provider != "" {
		if roErr := m.Coordinator.ReadOnlyChecker.CheckReadOnly(domain.ReviewerHarness(qaCfg.Provider)); roErr != nil {
			return store.HarnessFullAutoSnapshot{}, fmt.Errorf("QA adapter %q must support read-only mode: %w", qaCfg.Provider, roErr)
		}
	}

	integrationID := domain.SessionID(strings.TrimSpace(string(in.IntegrationSessionID)))
	if in.SessionIDs != nil && len(in.SessionIDs) == 0 {
		return store.HarnessFullAutoSnapshot{}, fmt.Errorf("%w: select at least one source task", store.ErrFullAutoNoEligibleTasks)
	}
	selected := make(map[domain.SessionID]struct{}, len(in.SessionIDs))
	for _, id := range in.SessionIDs {
		sid := domain.SessionID(strings.TrimSpace(string(id)))
		if sid == "" || sid == integrationID {
			return store.HarnessFullAutoSnapshot{}, fmt.Errorf("%w: select valid source tasks distinct from the integration task", store.ErrFullAutoNoEligibleTasks)
		}
		selected[sid] = struct{}{}
	}
	items, err := m.selectBatchItems(ctx, pid, integrationID, selected)
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}
	snap, err := m.Store.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
		ID:                   uuid.NewString(),
		ProjectID:            pid,
		Mode:                 mode,
		DurationHours:        dur,
		DeadlineAt:           deadlineAt,
		IntegrationSessionID: integrationID,
		RoleSummary:          roleSummary,
		Items:                items,
	})
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}
	m.launchBatchWithOptions(context.Background(), snap, len(in.SessionIDs) > 0, in.QuarantineOnStuck)
	return snap, nil
}

func (m *FullAutoManager) selectBatchItems(ctx context.Context, pid domain.ProjectID, integrationID domain.SessionID, selected map[domain.SessionID]struct{}) ([]store.CreateHarnessFullAutoItemInput, error) {
	if err := m.Store.AutoApproveProjectGrantsForFullAuto(ctx, pid, selected); err != nil {
		return nil, err
	}
	grants, err := m.Store.ListApprovedHarnessGrantsForProject(ctx, pid)
	if err != nil {
		return nil, err
	}
	var retrySources map[domain.SessionID]store.HarnessFullAutoItem
	if integrationID != "" {
		previous, err := m.Store.GetLatestFullAutoSnapshotForIntegration(ctx, pid, integrationID)
		if err != nil {
			return nil, err
		}
		if previous.Run != nil {
			if previous.Run.Status == store.FullAutoStatusRunning || previous.Run.Status == store.FullAutoStatusStopping {
				return nil, store.ErrFullAutoBusy
			}
			retrySources = make(map[domain.SessionID]store.HarnessFullAutoItem)
			for _, item := range previous.Items {
				if !item.IsIntegration {
					if _, included := selected[item.SessionID]; len(selected) > 0 && !included {
						return nil, fmt.Errorf("%w: integration retry requires its original source tasks", store.ErrFullAutoNoEligibleTasks)
					}
					retrySources[item.SessionID] = item
				}
			}
		}
	}

	var regularItems []store.CreateHarnessFullAutoItemInput
	var integrationItem *store.CreateHarnessFullAutoItemInput
	queued := make(map[domain.SessionID]struct{}, len(selected))
	_, diffOpts := m.projectDiffScopeOptions(ctx, pid)

	for _, g := range grants {
		if _, included := selected[g.SessionID]; len(selected) > 0 && !included && g.SessionID != integrationID {
			continue
		}
		prior, isRetrySource := retrySources[g.SessionID]
		if retrySources != nil && !isRetrySource && g.SessionID != integrationID {
			continue
		}
		if err := g.ValidateApprovedForRun(); err != nil {
			continue
		}
		sess, found, sErr := m.Store.GetSession(ctx, g.SessionID)
		if sErr != nil || !found || sess.ProjectID != pid || sess.IsTerminated {
			continue
		}
		wt := filepath.Clean(strings.TrimSpace(sess.Metadata.WorkspacePath))
		if wt == "" || wt == "." {
			continue
		}
		revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, g.SessionID)
		if rErr != nil {
			return nil, rErr
		}
		if revSnap.State.EscalationLocked && (integrationID == "" || g.SessionID == integrationID) {
			canCTOArbitrate := false
			if m.Coordinator != nil && m.Coordinator.DefaultAutoCTOFn != nil {
				if cnt, cntErr := m.Coordinator.Store.CountCTORetriesSinceLastPass(ctx, g.SessionID); cntErr == nil && cnt < store.HarnessMaxCTORetries {
					canCTOArbitrate = true
				}
			}
			if !canCTOArbitrate {
				continue
			}
		}
		passed := revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass
		reuseReady := passed && integrationID != "" && g.SessionID != integrationID && !IsReadOnlyAuditScope(g.Scope)
		if passed && !isRetrySource && !reuseReady {
			continue
		}
		item := store.CreateHarnessFullAutoItemInput{
			SessionID:    g.SessionID,
			WorktreePath: wt,
		}
		if g.SessionID == integrationID {
			item.IsIntegration = true
			integrationItem = &item
			continue
		}
		if isRetrySource {
			if passed && revSnap.State.ActiveRunID == "" && prior.Status == store.FullAutoItemDone &&
				prior.HandoffRevision != "" &&
				prior.HandoffRevision == revSnap.State.CurrentRevision &&
				worktreeQueueKey(prior.WorktreePath) == worktreeQueueKey(wt) {
				if _, err := EnforceTreeDiffScopeWithOptions(ctx, wt, g.BaseRevision, prior.HandoffRevision, g.Scope, diffOpts); err != nil {
					return nil, fmt.Errorf("%w: cannot reuse approved source %s: %v", store.ErrFullAutoNoEligibleTasks, g.SessionID, err)
				}
				item.HandoffRevision = prior.HandoffRevision
			}
			delete(retrySources, g.SessionID)
		} else if reuseReady && revSnap.State.ActiveRunID == "" {
			revision := revSnap.State.CurrentRevision
			if revision != "" && !strings.HasPrefix(revision, "snap:") {
				if _, err := EnforceTreeDiffScopeWithOptions(ctx, wt, g.BaseRevision, revision, g.Scope, diffOpts); err != nil {
					return nil, fmt.Errorf("%w: cannot reuse approved source %s: %v", store.ErrFullAutoNoEligibleTasks, g.SessionID, err)
				}
				item.HandoffRevision = revision
			}
		}
		regularItems = append(regularItems, item)
		queued[g.SessionID] = struct{}{}
	}
	if len(selected) > 0 && len(queued) != len(selected) {
		missing := make([]string, 0, len(selected)-len(queued))
		for sid := range selected {
			if _, included := queued[sid]; !included {
				missing = append(missing, string(sid))
			}
		}
		sort.Strings(missing)
		return nil, fmt.Errorf("%w: selected tasks unavailable, already Ready, locked, or missing an approved Grant: %s", store.ErrFullAutoNoEligibleTasks, strings.Join(missing, ", "))
	}

	if integrationID != "" {
		if integrationItem == nil {
			return nil, fmt.Errorf("%w: integration task %s is not eligible", store.ErrFullAutoNoEligibleTasks, integrationID)
		}
		if len(retrySources) != 0 {
			missing := make([]string, 0, len(retrySources))
			for sid := range retrySources {
				missing = append(missing, string(sid))
			}
			sort.Strings(missing)
			return nil, fmt.Errorf("%w: retry sources unavailable or missing an approved Grant: %s", store.ErrFullAutoNoEligibleTasks, strings.Join(missing, ", "))
		}
		if len(regularItems) == 0 {
			return nil, fmt.Errorf("%w: integration requires at least one source task", store.ErrFullAutoNoEligibleTasks)
		}
	}

	sort.Slice(regularItems, func(i, j int) bool {
		left, right := worktreeQueueKey(regularItems[i].WorktreePath), worktreeQueueKey(regularItems[j].WorktreePath)
		if left != right {
			return left < right
		}
		return regularItems[i].SessionID < regularItems[j].SessionID
	})
	pendingByWorktree := make(map[string]bool)
	for i, item := range regularItems {
		wtKey := worktreeQueueKey(item.WorktreePath)
		if item.HandoffRevision == "" {
			pendingByWorktree[wtKey] = true
		} else if pendingByWorktree[wtKey] {
			return nil, fmt.Errorf("%w: earlier task on shared worktree must be reconciled before reusing handoff for %s", store.ErrFullAutoNoEligibleTasks, item.SessionID)
		}
		regularItems[i].SeqOrder = i + 1
	}
	if integrationItem != nil {
		integrationItem.SeqOrder = len(regularItems) + 1
		regularItems = append(regularItems, *integrationItem)
	}

	return regularItems, nil
}

// Stop marks the project's active Full Auto batch as STOPPING and signals workers to stop
// at the next clean turn boundary without killing in-flight agent turns.
func (m *FullAutoManager) Stop(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error) {
	if m == nil || m.Store == nil {
		return store.HarnessFullAutoSnapshot{}, errors.New("full auto store is required")
	}
	snap, err := m.Store.RequestStopHarnessFullAutoRun(ctx, projectID)
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}
	if snap.Run != nil {
		m.signalStop(snap.Run.ID)
	}
	return snap, nil
}

// GetLatest returns the most recent Full Auto batch snapshot for a project.
func (m *FullAutoManager) GetLatest(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error) {
	if m == nil || m.Store == nil {
		return store.HarnessFullAutoSnapshot{}, errors.New("full auto store is required")
	}
	return m.Store.GetLatestHarnessFullAutoSnapshot(ctx, projectID)
}

// Wait blocks until all currently running background Full Auto batches finish (primarily for tests).
func (m *FullAutoManager) Wait() {
	if m != nil {
		m.wg.Wait()
	}
}

// RecoverOnStartup resumes any active Full Auto batches persisted in SQLite after daemon restart.
// Must be invoked after Coordinator.ReconcileCapturedRuns confirms interrupted processes stopped.
func (m *FullAutoManager) RecoverOnStartup(ctx context.Context) error {
	if m == nil || m.Store == nil || m.Coordinator == nil {
		return nil
	}
	batches, err := m.Store.ListActiveHarnessFullAutoSnapshots(ctx)
	if err != nil {
		return err
	}
	for _, snap := range batches {
		if snap.Run == nil {
			continue
		}
		m.mu.Lock()
		alreadyRunning := m.activeStops[snap.Run.ID] != nil
		m.mu.Unlock()
		if alreadyRunning {
			continue
		}
		if snap.Run.Status == store.FullAutoStatusStopping {
			if _, fErr := m.Store.FinalizeHarnessFullAutoRun(ctx, snap.Run.ID, store.FullAutoStatusStopped); fErr != nil {
				return fErr
			}
			continue
		}
		if snap.Run.Mode == store.FullAutoModeTimed && snap.Run.DeadlineAt != nil && !m.now().Before(*snap.Run.DeadlineAt) {
			if _, fErr := m.Store.FinalizeHarnessFullAutoRun(ctx, snap.Run.ID, store.FullAutoStatusTimedOut); fErr != nil {
				return fErr
			}
			continue
		}

		// Older versions could persist an integration batch with no source tasks.
		if len(snap.Items) == 1 && snap.Items[0].IsIntegration {
			sid := snap.Items[0].SessionID
			reason := FormatStructuredBlocker(BlockerStepMerge, "integration requires at least one source task", "Select at least one source task and restart Full Auto", BlockerActorOwner)
			if _, err := m.Store.MarkNeedsYou(ctx, sid, reason, nil); err != nil {
				return err
			}
			if _, err := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, sid, store.FullAutoItemBlocked, reason); err != nil {
				return err
			}
			if _, err := m.Store.FinalizeHarnessFullAutoRun(ctx, snap.Run.ID, store.FullAutoStatusCompleted); err != nil {
				return err
			}
			continue
		}

		// Sync RUNNING and DONE items against reconciled review state and worktree revisions before resuming.
		for i, item := range snap.Items {
			if item.Status != store.FullAutoItemRunning {
				continue
			}
			revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, item.SessionID)
			if rErr != nil {
				continue
			}
			switch {
			case revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass:
				approvedRev := firstNonEmpty(revSnap.State.CurrentRevision, item.HandoffRevision)
				curRev, hErr := m.verifyAndCheckpointHandoffWithOptions(ctx, snap.Run.ID, item.WorktreePath, item.SessionID, approvedRev, item.HandoffRevision == "")
				if hErr != nil {
					if _, cErr := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, item.SessionID, store.FullAutoItemBlocked, hErr.Error()); cErr == nil {
						snap.Items[i].Status = store.FullAutoItemBlocked
						snap.Items[i].BlockReason = hErr.Error()
					}
					continue
				}
				snap.Items[i].HandoffRevision = curRev
				if _, cErr := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, item.SessionID, store.FullAutoItemDone, ""); cErr == nil {
					snap.Items[i].Status = store.FullAutoItemDone
				}
			case isBlockedReviewStatus(revSnap.State.ReviewStatus):
				reason := firstNonEmpty(revSnap.State.NeedsYouReason, revSnap.State.StaleReason, revSnap.State.ReviewStatus)
				if _, cErr := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, item.SessionID, store.FullAutoItemBlocked, reason); cErr == nil {
					snap.Items[i].Status = store.FullAutoItemBlocked
					snap.Items[i].BlockReason = reason
				}
			}
		}

		_, startupDiffOpts := m.projectDiffScopeOptions(ctx, snap.Run.ProjectID)
		for i, item := range snap.Items {
			if item.IsIntegration || item.Status != store.FullAutoItemDone {
				continue
			}
			revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, item.SessionID)
			if rErr != nil {
				continue
			}
			if isBlockedReviewStatus(revSnap.State.ReviewStatus) {
				reason := firstNonEmpty(revSnap.State.StaleReason, revSnap.State.NeedsYouReason, revSnap.State.ReviewStatus)
				if _, cErr := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, item.SessionID, store.FullAutoItemBlocked, reason); cErr == nil {
					snap.Items[i].Status = store.FullAutoItemBlocked
					snap.Items[i].BlockReason = reason
				}
				continue
			}
			if revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass && item.HandoffRevision != "" && !m.laterItemTouchedWorktree(ctx, snap.Items[i+1:], item.WorktreePath) {
				actualRev, drifted, revErr := VerifyWorktreeRevisionWithOptions(ctx, item.WorktreePath, item.HandoffRevision, startupDiffOpts.IgnoreGlobs)
				if revErr != nil {
					reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Cannot verify worktree on startup recovery: %v", revErr), "Restore valid git worktree and re-run QA", BlockerActorOwner)
					_, _ = m.Store.MarkNeedsYou(ctx, item.SessionID, reason, nil)
					if _, cErr := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, item.SessionID, store.FullAutoItemBlocked, reason); cErr == nil {
						snap.Items[i].Status = store.FullAutoItemBlocked
						snap.Items[i].BlockReason = reason
					}
					continue
				}
				if drifted {
					reason := "worktree modified after QA_PASS before startup recovery"
					_, _ = m.Store.MarkStale(ctx, item.SessionID, actualRev, reason)
					if _, cErr := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, item.SessionID, store.FullAutoItemBlocked, reason); cErr == nil {
						snap.Items[i].Status = store.FullAutoItemBlocked
						snap.Items[i].BlockReason = reason
					}
				}
			}
		}

		m.launchBatch(context.Background(), snap, false)
	}
	return nil
}

// SyncRunningProject auto-approves any new active non-orchestrator sessions in projectID
// and enqueues them into the project's currently RUNNING Full Auto batch (if unscoped).
func (m *FullAutoManager) SyncRunningProject(ctx context.Context, projectID domain.ProjectID) (bool, error) {
	if m == nil || m.Store == nil {
		return false, nil
	}
	latest, err := m.Store.GetLatestHarnessFullAutoSnapshot(ctx, projectID)
	if err != nil || latest.Run == nil || latest.Run.Status != store.FullAutoStatusRunning || latest.Run.IntegrationSessionID != "" {
		return false, err
	}
	_, added, err := m.enqueueNewProjectItems(ctx, latest.Run.ID, projectID)
	return added, err
}

func (m *FullAutoManager) enqueueNewProjectItems(ctx context.Context, batchID string, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, bool, error) {
	items, err := m.selectBatchItems(ctx, projectID, "", nil)
	if err != nil || len(items) == 0 {
		return store.HarnessFullAutoSnapshot{}, false, err
	}
	updated, addedCount, err := m.Store.EnqueueHarnessFullAutoItems(ctx, batchID, items)
	return updated, addedCount > 0, err
}

func (m *FullAutoManager) launchBatch(ctx context.Context, snap store.HarnessFullAutoSnapshot, scoped bool) {
	m.launchBatchWithOptions(ctx, snap, scoped, false)
}

func (m *FullAutoManager) projectDiffScopeOptions(ctx context.Context, projectID domain.ProjectID) (store.HarnessProjectPolicy, DiffScopeOptions) {
	pol := store.DefaultHarnessProjectPolicy(projectID)
	if m != nil && m.Store != nil && strings.TrimSpace(string(projectID)) != "" {
		if studioSt, ok := m.Store.(StudioReviewStore); ok {
			if loaded, err := studioSt.GetHarnessProjectPolicy(ctx, projectID); err == nil {
				pol = loaded
			}
		}
	}
	ignoreGlobs := ensureInPlaceLeaseIgnoreGlobs(pol.WorkspaceMode, pol.IgnoreGlobs)
	return pol, DiffScopeOptions{
		IgnoreGlobs:         ignoreGlobs,
		AutoPairSidecarExts: pol.AutoPairSidecarExts,
	}
}

func (m *FullAutoManager) sessionDiffScopeOptions(ctx context.Context, sessionID domain.SessionID) (store.HarnessProjectPolicy, DiffScopeOptions) {
	var pid domain.ProjectID
	if m != nil && m.Store != nil && strings.TrimSpace(string(sessionID)) != "" {
		if sess, found, err := m.Store.GetSession(ctx, sessionID); err == nil && found {
			pid = sess.ProjectID
		}
	}
	return m.projectDiffScopeOptions(ctx, pid)
}

func nonSnapRevision(rev string) string {
	trimmed := strings.TrimSpace(rev)
	if trimmed == "" || strings.HasPrefix(trimmed, "snap:") {
		return ""
	}
	return trimmed
}

func (m *FullAutoManager) isQuarantineEnabledForProject(ctx context.Context, projectID domain.ProjectID, explicit bool) (bool, store.HarnessProjectPolicy) {
	pol, _ := m.projectDiffScopeOptions(ctx, projectID)
	if explicit || m.QuarantineOnStuck || strings.EqualFold(strings.TrimSpace(pol.AutonomyMode), store.HarnessAutonomyZeroTouchDevLease) {
		return true, pol
	}
	return false, pol
}

func isQuarantinedFullAutoItemReason(reason string) bool {
	trimmed := strings.TrimSpace(reason)
	return strings.HasPrefix(trimmed, "[QUARANTINED]") || isUpstreamQuarantineBlockReason(trimmed)
}

func (m *FullAutoManager) quarantineStuckFullAutoItem(
	ctx context.Context,
	batchID string,
	projectID domain.ProjectID,
	item store.HarnessFullAutoItem,
	handoffRev string,
	preTaskTreeSHA string,
	policy store.HarnessProjectPolicy,
	resSnap store.HarnessReviewSnapshot,
	runErr error,
) (bool, string) {
	cleanCtx := context.WithoutCancel(ctx)
	rawReason := buildQuarantineBlockReason(resSnap, runErr, classifyBlockReason(resSnap, runErr))

	var grant store.HarnessGrant
	if g, gErr := m.Store.GetHarnessGrant(cleanCtx, item.SessionID); gErr == nil {
		grant = g
	}
	var dagNode store.HarnessProductionDAGNode
	var hasDAGNode bool
	if studioSt, ok := m.Store.(StudioReviewStore); ok {
		if n, nErr := studioSt.GetHarnessProductionDAGNodeBySession(cleanCtx, item.SessionID); nErr == nil && n.ID != "" {
			dagNode = n
			hasDAGNode = true
		}
	}

	isInPlace := strings.EqualFold(strings.TrimSpace(policy.WorkspaceMode), store.HarnessWorkspaceModeInPlaceBranchLease)
	effectiveIgnoreGlobs := ensureInPlaceLeaseIgnoreGlobs(policy.WorkspaceMode, policy.IgnoreGlobs)

	realBaseTreeSHA := strings.TrimSpace(preTaskTreeSHA)
	if realBaseTreeSHA == "" && isInPlace {
		if leaseSt, ok := m.Store.(interface {
			ListHarnessResourceLeases(ctx context.Context, projectID domain.ProjectID) ([]store.HarnessResourceLease, error)
		}); ok {
			if leases, lErr := leaseSt.ListHarnessResourceLeases(cleanCtx, projectID); lErr == nil {
				for _, l := range leases {
					if l.HolderSessionID == item.SessionID && strings.TrimSpace(l.PreLeaseTreeSHA) != "" {
						realBaseTreeSHA = strings.TrimSpace(l.PreLeaseTreeSHA)
						break
					}
				}
			}
		}
	}

	allowedScope := firstNonEmpty(grant.Scope, dagNode.AllowedFilesScope)
	var baseRev string
	if isInPlace {
		baseRev = firstNonEmpty(realBaseTreeSHA, nonSnapRevision(dagNode.CheckpointRevision), nonSnapRevision(handoffRev), nonSnapRevision(grant.BaseRevision), "HEAD")
	} else {
		baseRev = firstNonEmpty(nonSnapRevision(handoffRev), nonSnapRevision(grant.BaseRevision), realBaseTreeSHA, "HEAD")
	}
	guildID := firstNonEmpty(dagNode.GuildID, grant.GuildID)

	rbReq := NodeRollbackRequest{
		ProjectID:           projectID,
		BatchID:             firstNonEmpty(dagNode.BatchID, batchID),
		NodeID:              dagNode.ID,
		SessionID:           item.SessionID,
		GuildID:             guildID,
		WorkspaceRoot:       item.WorktreePath,
		AllowedFilesScope:   allowedScope,
		BaseRevision:        baseRev,
		ProtectedBranches:   policy.ProtectedBranches,
		IgnoreGlobs:         effectiveIgnoreGlobs,
		AutoPairSidecarExts: policy.AutoPairSidecarExts,
		Reason:              rawReason,
	}
	if m.RollbackNodeChangesFn != nil {
		if rbErr := m.RollbackNodeChangesFn(cleanCtx, rbReq); rbErr != nil {
			return false, fmt.Sprintf("scoped rollback failed (%v): %s", rbErr, rawReason)
		}
	} else {
		if _, rbErr := RollbackScopedNodeChanges(cleanCtx, rbReq); rbErr != nil {
			return false, fmt.Sprintf("scoped rollback failed (%v): %s", rbErr, rawReason)
		}
	}

	if isInPlace && baseRev != "" && baseRev != "HEAD" && grant.SessionID != "" {
		if strings.TrimSpace(grant.BaseRevision) == "" || strings.HasPrefix(strings.TrimSpace(grant.BaseRevision), "snap:") {
			_ = m.Store.UpdateHarnessGrantBaseRevision(cleanCtx, item.SessionID, baseRev)
		}
	}

	markSessionReviewQuarantined(cleanCtx, m.Store, item.SessionID, item.WorktreePath, guildID, rawReason, effectiveIgnoreGlobs)

	if hasDAGNode {
		if studioSt, ok := m.Store.(StudioReviewStore); ok {
			emptyHandoff := ""
			updIn := store.UpdateHarnessProductionDAGNodeStateInput{
				NodeID:          dagNode.ID,
				Status:          StudioDAGNodeStatusQuarantined,
				HandoffRevision: &emptyHandoff,
				BlockReason:     &rawReason,
			}
			if isInPlace && baseRev != "" && baseRev != "HEAD" {
				persistedBase := baseRev
				updIn.CheckpointRevision = &persistedBase
				payload := make(map[string]any, len(dagNode.HandoffPayload)+1)
				for k, v := range dagNode.HandoffPayload {
					payload[k] = v
				}
				payload["baseTreeSha"] = persistedBase
				updIn.HandoffPayload = payload
			}
			_, _ = studioSt.UpdateHarnessProductionDAGNodeState(cleanCtx, updIn)
		}
		if dagSt, ok := m.Store.(StudioDAGStore); ok {
			_, _ = PropagateQuarantineToDownstreamDAGNodes(cleanCtx, dagSt, projectID, dagNode.BatchID, dagNode.ID)
		}
	}

	itemReason := "[QUARANTINED] " + rawReason
	_, _ = m.Store.CompleteFullAutoItem(cleanCtx, batchID, item.SessionID, store.FullAutoItemBlocked, itemReason)
	return true, itemReason
}

func (m *FullAutoManager) launchBatchWithOptions(ctx context.Context, snap store.HarnessFullAutoSnapshot, scoped bool, explicitQuarantine bool) {
	if snap.Run == nil {
		return
	}
	run := *snap.Run
	stopCh := m.registerStop(run.ID)
	if stopCh == nil {
		return
	}

	shouldStop := func() bool {
		select {
		case <-stopCh:
			return true
		default:
		}
		if run.Mode == store.FullAutoModeTimed && run.DeadlineAt != nil && !m.now().Before(*run.DeadlineAt) {
			return true
		}
		return false
	}

	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		defer m.unregisterStop(run.ID)
		defer func() {
			finalStatus := store.FullAutoStatusCompleted
			select {
			case <-stopCh:
				finalStatus = store.FullAutoStatusStopped
			default:
				if shouldStop() {
					finalStatus = store.FullAutoStatusTimedOut
				}
			}
			_, _ = m.Store.FinalizeHarnessFullAutoRun(ctx, run.ID, finalStatus)
		}()
		if latest, err := m.Store.GetLatestHarnessFullAutoSnapshot(ctx, run.ProjectID); err == nil && latest.Run != nil && latest.Run.ID == run.ID && latest.Run.Status == store.FullAutoStatusStopping {
			m.signalStop(run.ID)
		}
		if len(snap.Items) == 0 {
			ticker := time.NewTicker(5 * time.Second)
			defer ticker.Stop()
			for !shouldStop() {
				items, err := m.selectBatchItems(ctx, run.ProjectID, "", nil)
				if err == nil && len(items) > 0 {
					populated, err := m.Store.PopulateWaitingHarnessFullAutoRun(ctx, run.ID, items)
					if err == nil && populated.Run != nil {
						if populated.Run.Status != store.FullAutoStatusRunning {
							m.signalStop(run.ID)
							return
						}
						snap = populated
						break
					}
				}
				select {
				case <-stopCh:
					return
				case <-ticker.C:
				}
			}
		}
		if shouldStop() {
			return
		}

		readyWTSet := map[string]bool{}
		var readyWorktree []string
		var readyWTMu sync.Mutex
		var anyRegularBlocked atomic.Bool
		var integrationItem *store.HarnessFullAutoItem

		quarantineEnabled, projectPolicy := m.isQuarantineEnabledForProject(ctx, run.ProjectID, explicitQuarantine)
		_, projectDiffOpts := m.projectDiffScopeOptions(ctx, run.ProjectID)

		for !shouldStop() {
			byWorktree := map[string][]store.HarnessFullAutoItem{}
			lastHandoffByWT := map[string]string{}
			lastDoneSessionByWT := map[string]domain.SessionID{}
			blockedWT := map[string]bool{}
			var worktrees []string
			var wtWG sync.WaitGroup
			integrationItem = nil

			for _, item := range snap.Items {
				if item.IsIntegration {
					if item.Status != store.FullAutoItemDone && item.Status != store.FullAutoItemBlocked && item.Status != store.FullAutoItemSkipped {
						copyItem := item
						integrationItem = &copyItem
					}
					continue
				}
				wtKey := worktreeQueueKey(item.WorktreePath)
				switch item.Status {
				case store.FullAutoItemDone:
					if item.HandoffRevision != "" {
						lastHandoffByWT[wtKey] = item.HandoffRevision
					}
					lastDoneSessionByWT[wtKey] = item.SessionID
					readyWTMu.Lock()
					if !readyWTSet[wtKey] {
						readyWTSet[wtKey] = true
						readyWorktree = append(readyWorktree, item.WorktreePath)
					}
					readyWTMu.Unlock()
					continue
				case store.FullAutoItemBlocked:
					if quarantineEnabled && isQuarantinedFullAutoItemReason(item.BlockReason) {
						continue
					}
					anyRegularBlocked.Store(true)
					blockedWT[wtKey] = true
					continue
				case store.FullAutoItemSkipped:
					anyRegularBlocked.Store(true)
					continue
				}
				if _, exists := byWorktree[wtKey]; !exists {
					worktrees = append(worktrees, wtKey)
				}
				byWorktree[wtKey] = append(byWorktree[wtKey], item)
			}

			for _, wtKey := range worktrees {
				if blockedWT[wtKey] {
					continue
				}
				items := byWorktree[wtKey]
				if len(items) == 0 {
					continue
				}
				initialHandoff := lastHandoffByWT[wtKey]
				initialPrevSession := lastDoneSessionByWT[wtKey]
				wtWG.Add(1)
				go func(queueKey, startHandoff string, startPrevSession domain.SessionID, queue []store.HarnessFullAutoItem) {
					defer wtWG.Done()
					handoffRev := startHandoff
					prevSessionID := startPrevSession
					for _, item := range queue {
						if shouldStop() {
							return
						}
						if quarantineEnabled {
							if studioSt, ok := m.Store.(StudioReviewStore); ok {
								if dagNode, nErr := studioSt.GetHarnessProductionDAGNodeBySession(ctx, item.SessionID); nErr == nil &&
									strings.EqualFold(dagNode.Status, store.HarnessDAGNodeBlocked) &&
									isUpstreamQuarantineBlockReason(dagNode.BlockReason) {
									_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemBlocked, dagNode.BlockReason)
									continue
								}
							}
						}
						if prevSessionID != "" || handoffRev != "" {
							if !m.verifyPredecessorBeforeNextTask(ctx, run.ID, item.WorktreePath, item.SessionID, prevSessionID, handoffRev) {
								anyRegularBlocked.Store(true)
								return
							}
						}
						if handoffRev != "" {
							if err := m.Store.UpdateHarnessGrantBaseRevision(ctx, item.SessionID, handoffRev); err != nil {
								anyRegularBlocked.Store(true)
								_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemBlocked, fmt.Sprintf("update grant base revision failed: %v", err))
								return
							}
						}
						var preTaskTreeSHA string
						if strings.TrimSpace(item.WorktreePath) != "" {
							if preSnap, snapErr := captureWorktreeSnapshotWithOptions(ctx, item.WorktreePath, projectDiffOpts.IgnoreGlobs); snapErr == nil && preSnap.TreeSHA != "" {
								preTaskTreeSHA = preSnap.TreeSHA
							}
						}
						resSnap, err := m.runScheduledReview(ctx, run.ID, stopCh, false, TriggerReviewInput{
							SessionID:          item.SessionID,
							WorktreePath:       item.WorktreePath,
							RequireInitialExec: true,
							ShouldStopFn:       shouldStop,
						})
						if errors.Is(err, ErrCutoffReached) {
							// Turn finished cleanly at cutoff; return item to PENDING with paused step so batch never leaves it RUNNING.
							_, _ = m.Store.PauseFullAutoItem(ctx, run.ID, item.SessionID, resSnap.State.ActiveStage)
							return
						}
						if err == nil && resSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
							curRev, hErr := m.verifyAndCheckpointHandoff(ctx, run.ID, item.WorktreePath, item.SessionID, resSnap.State.CurrentRevision)
							if hErr != nil {
								anyRegularBlocked.Store(true)
								_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemBlocked, hErr.Error())
								return
							}
							handoffRev = curRev
							prevSessionID = item.SessionID
							_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemDone, "")
							readyWTMu.Lock()
							if !readyWTSet[queueKey] {
								readyWTSet[queueKey] = true
								readyWorktree = append(readyWorktree, item.WorktreePath)
							}
							readyWTMu.Unlock()
							continue
						}
						if quarantineEnabled && isQuarantinableNodeFailure(ctx, err) {
							if quarantined, _ := m.quarantineStuckFullAutoItem(ctx, run.ID, run.ProjectID, item, handoffRev, preTaskTreeSHA, projectPolicy, resSnap, err); quarantined {
								continue
							}
						}
						anyRegularBlocked.Store(true)
						reason := classifyBlockReason(resSnap, err)
						_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemBlocked, reason)
						// Shared worktree rule: if A is blocked, B on the SAME worktree MUST wait until A is resolved.
						return
					}
				}(wtKey, initialHandoff, initialPrevSession, items)
			}
			wtWG.Wait()

			if shouldStop() || integrationItem != nil || scoped {
				break
			}
			_, _, _ = m.enqueueNewProjectItems(ctx, run.ID, run.ProjectID)
			latestSnap, lErr := m.Store.GetLatestHarnessFullAutoSnapshot(ctx, run.ProjectID)
			if lErr != nil || latestSnap.Run == nil || latestSnap.Run.ID != run.ID || latestSnap.Run.Status != store.FullAutoStatusRunning {
				break
			}
			hasMore := false
			for _, it := range latestSnap.Items {
				if !it.IsIntegration && (it.Status == store.FullAutoItemPending || it.Status == store.FullAutoItemRunning) && !blockedWT[worktreeQueueKey(it.WorktreePath)] {
					hasMore = true
					break
				}
			}
			if !hasMore {
				break
			}
			snap = latestSnap
		}

		if integrationItem != nil && !shouldStop() {
			verifiedReadyWorktrees, readyOK := m.verifyReadyItemsBeforeIntegration(ctx, run.ID, run.ProjectID, snap.Items, &anyRegularBlocked)
			if anyRegularBlocked.Load() || !readyOK {
				_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemBlocked, FormatStructuredBlocker(BlockerStepMerge, "prerequisite regular tasks are blocked or stale; skipping final integration", "Unblock or re-verify prerequisite tasks before running integration", BlockerActorOwner))
			} else {
				if len(verifiedReadyWorktrees) > 0 {
					readyWorktree = verifiedReadyWorktrees
				}
				var prepareIntegration func(context.Context, InitialExecRequest) error
				if m.MergeBranchesFn != nil {
					prepareIntegration = func(ctx context.Context, req InitialExecRequest) error {
						return m.MergeBranchesFn(ctx, run.ProjectID, readyWorktree, req)
					}
				}
				resSnap, err := m.runScheduledReview(ctx, run.ID, stopCh, true, TriggerReviewInput{
					SessionID:            integrationItem.SessionID,
					WorktreePath:         integrationItem.WorktreePath,
					RequireInitialExec:   true,
					ShouldStopFn:         shouldStop,
					PrepareIntegrationFn: prepareIntegration,
				})
				if errors.Is(err, ErrCutoffReached) {
					_, _ = m.Store.PauseFullAutoItem(ctx, run.ID, integrationItem.SessionID, resSnap.State.ActiveStage)
				} else if err == nil && resSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
					expectedRev := strings.TrimSpace(resSnap.State.CurrentRevision)
					actualRev, drifted, revErr := VerifyWorktreeRevisionWithOptions(ctx, integrationItem.WorktreePath, expectedRev, projectDiffOpts.IgnoreGlobs)
					switch {
					case expectedRev == "":
						reason := FormatStructuredBlocker(BlockerStepMerge, "integration QA_PASS missing verified currentRevision", "Re-run integration QA on a valid worktree revision", BlockerActorOwner)
						_, _ = m.Store.MarkNeedsYou(ctx, integrationItem.SessionID, reason, nil)
						_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemBlocked, reason)
					case revErr != nil:
						reason := FormatStructuredBlocker(BlockerStepMerge, fmt.Sprintf("cannot verify integration worktree after QA_PASS: %v", revErr), "Restore integration worktree and re-run QA", BlockerActorOwner)
						_, _ = m.Store.MarkNeedsYou(ctx, integrationItem.SessionID, reason, nil)
						_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemBlocked, reason)
					case drifted:
						reason := "worktree modified after QA_PASS before integration completion"
						_, _ = m.Store.MarkStale(ctx, integrationItem.SessionID, actualRev, reason)
						_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemBlocked, reason)
					default:
						_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemDone, "")
					}
				} else {
					_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemBlocked, classifyBlockReason(resSnap, err))
				}
			}
		}

	}()
}

func (m *FullAutoManager) runScheduledReview(ctx context.Context, batchID string, stop <-chan struct{}, integration bool, in TriggerReviewInput) (store.HarnessReviewSnapshot, error) {
	retry := time.NewTicker(time.Second)
	defer retry.Stop()
	for {
		snap, err := m.Coordinator.WaitForWorkerTurn(ctx, in.SessionID, stop, in.ShouldStopFn)
		if err != nil || (!integration && snap.State.ReviewStatus == store.HarnessReviewStatusQAPass) {
			return snap, err
		}
		if _, err := m.Store.MarkFullAutoItemRunning(ctx, batchID, in.SessionID); err != nil {
			return snap, err
		}
		snap, err = m.Coordinator.TriggerReview(ctx, in)
		if !errors.Is(err, store.ErrWorktreeBusy) && !errors.Is(err, store.ErrHarnessRunBusy) {
			return snap, err
		}
		if _, err := m.Store.PauseFullAutoItem(ctx, batchID, in.SessionID, "waiting for worktree"); err != nil {
			return snap, err
		}
		select {
		case <-stop:
			return snap, ErrCutoffReached
		case <-ctx.Done():
			return snap, ctx.Err()
		case <-retry.C:
		}
	}
}

func (m *FullAutoManager) resolveRoleSummary(ctx context.Context, projectID string) map[string]store.HarnessRoleConfig {
	roles := []string{"ORCHESTRATOR", "EXECUTOR", "QA", "CTO"}
	out := make(map[string]store.HarnessRoleConfig, len(roles))
	for _, role := range roles {
		lookup := role
		if role == "QA" {
			lookup = "TESTER"
		}
		if cfg, err := m.Store.ResolveRoleConfig(ctx, projectID, "", lookup); err == nil {
			out[role] = cfg
		}
	}
	return out
}

func (m *FullAutoManager) registerStop(batchID string) chan struct{} {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.activeStops == nil {
		m.activeStops = map[string]chan struct{}{}
	}
	if m.activeStops[batchID] != nil {
		return nil
	}
	ch := make(chan struct{})
	m.activeStops[batchID] = ch
	return ch
}

func (m *FullAutoManager) signalStop(batchID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	ch := m.activeStops[batchID]
	if ch != nil {
		select {
		case <-ch:
		default:
			close(ch)
		}
	}
}

func (m *FullAutoManager) unregisterStop(batchID string) {
	m.mu.Lock()
	delete(m.activeStops, batchID)
	m.mu.Unlock()
}

func classifyBlockReason(snap store.HarnessReviewSnapshot, err error) string {
	if err != nil {
		actor := BlockerActorOwner
		nextCond := "Resolve blocker and resume Full Auto"
		step := BlockerStepInit
		if errors.Is(err, ErrEscalationLocked) {
			step = BlockerStepQA
			nextCond = "CTO/Owner arbitration required before resuming"
		} else if !isOwnerConfigOrPermissionError(err) && IsTransientHarnessError(err) {
			actor = BlockerActorExecutor
			nextCond = "Retry after transient runtime/CLI failure clears"
		}
		return FormatStructuredBlocker(step, err.Error(), nextCond, actor)
	}
	if strings.TrimSpace(snap.State.NeedsYouReason) != "" {
		return FormatStructuredBlocker(BlockerStepInit, snap.State.NeedsYouReason, "Resolve blocker and resume", BlockerActorOwner)
	}
	if strings.TrimSpace(snap.State.StaleReason) != "" {
		return FormatStructuredBlocker(BlockerStepQA, snap.State.StaleReason, "Re-run lint/QA on updated worktree revision", BlockerActorExecutor)
	}
	return FormatStructuredBlocker(BlockerStepInit, firstNonEmpty(snap.State.ReviewStatus, "blocked"), "Inspect review state and resume", BlockerActorOwner)
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func worktreeQueueKey(worktreePath string) string {
	cleaned := filepath.Clean(strings.TrimSpace(worktreePath))
	if runtime.GOOS == "windows" {
		return strings.ToLower(cleaned)
	}
	return cleaned
}

func isBlockedReviewStatus(status string) bool {
	switch status {
	case store.HarnessReviewStatusNeedsYou,
		store.HarnessReviewStatusCTOArbitration,
		store.HarnessReviewStatusStale,
		store.HarnessReviewStatusQAFail,
		store.HarnessRoundStatusLintFail:
		return true
	default:
		return false
	}
}

func (m *FullAutoManager) laterItemTouchedWorktree(ctx context.Context, rest []store.HarnessFullAutoItem, worktreePath string) bool {
	targetKey := worktreeQueueKey(worktreePath)
	for _, it := range rest {
		if it.IsIntegration || worktreeQueueKey(it.WorktreePath) != targetKey {
			continue
		}
		if it.Status == store.FullAutoItemDone || it.Status == store.FullAutoItemRunning {
			return true
		}
		if snap, err := m.Store.GetHarnessReviewSnapshot(ctx, it.SessionID); err == nil {
			if snap.State.InitialExecDone || snap.State.ReviewStatus != "" || len(snap.Rounds) > 0 {
				return true
			}
		}
	}
	return false
}

func (m *FullAutoManager) verifyAndCheckpointHandoff(ctx context.Context, batchID, worktreePath string, sessionID domain.SessionID, approvedRev string) (string, error) {
	return m.verifyAndCheckpointHandoffWithOptions(ctx, batchID, worktreePath, sessionID, approvedRev, true)
}

func (m *FullAutoManager) verifyAndCheckpointHandoffWithOptions(ctx context.Context, batchID, worktreePath string, sessionID domain.SessionID, approvedRev string, allowCommittedSnapRecovery bool) (string, error) {
	revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, sessionID)
	if rErr != nil {
		return "", fmt.Errorf("read review state before handoff: %w", rErr)
	}
	if revSnap.State.ReviewStatus != store.HarnessReviewStatusQAPass {
		reason := firstNonEmpty(revSnap.State.StaleReason, revSnap.State.NeedsYouReason, revSnap.State.ReviewStatus, "session is not QA_PASS")
		return "", errors.New(reason)
	}
	expectedRev := firstNonEmpty(revSnap.State.CurrentRevision, approvedRev)
	if expectedRev == "" {
		reason := FormatStructuredBlocker(BlockerStepQA, "QA_PASS missing verified currentRevision before handoff", "Re-run QA on a valid worktree revision", BlockerActorOwner)
		_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}

	trimmedPath := strings.TrimSpace(worktreePath)
	if trimmedPath == "" {
		reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify worktree before handoff: %v: worktree path is required", ErrWorktreeMissing), "Restore session worktree path and re-run", BlockerActorOwner)
		_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}
	info, statErr := os.Stat(trimmedPath)
	if statErr != nil || !info.IsDir() {
		rawReason := fmt.Sprintf("cannot verify worktree before handoff: %v", ErrWorktreeMissing)
		if statErr != nil {
			rawReason = fmt.Sprintf("cannot verify worktree before handoff: %v: %v", ErrWorktreeMissing, statErr)
		}
		reason := FormatStructuredBlocker(BlockerStepQA, rawReason, "Restore session worktree directory and re-run", BlockerActorOwner)
		_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}

	_, diffOpts := m.sessionDiffScopeOptions(ctx, sessionID)

	wtSnap, snapErr := captureWorktreeSnapshotWithOptions(ctx, trimmedPath, diffOpts.IgnoreGlobs)
	if snapErr != nil {
		reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify worktree before handoff: %v", snapErr), "Restore valid git worktree and re-run", BlockerActorOwner)
		_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}

	recoveredCommit := false
	if wtSnap.Revision != expectedRev {
		if allowCommittedSnapRecovery && !wtSnap.Dirty && strings.HasPrefix(expectedRev, "snap:") {
			matched, recErr := isCommittedHandoffForSnap(ctx, trimmedPath, sessionID, expectedRev, wtSnap)
			if recErr != nil {
				reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify committed handoff before recovery: %v", recErr), "Verify git worktree commit history and re-run", BlockerActorOwner)
				_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, nil)
				return "", errors.New(reason)
			}
			if matched {
				recoveredCommit = true
			}
		}
		if !recoveredCommit {
			reason := "worktree modified after QA_PASS before handoff"
			_, _ = m.Store.MarkStale(ctx, sessionID, wtSnap.Revision, reason)
			return "", errors.New(reason)
		}
	}

	if grant, gErr := m.Store.GetHarnessGrant(ctx, sessionID); gErr == nil && strings.TrimSpace(grant.Scope) != "" {
		diffRes, diffErr := EnforceTreeDiffScopeWithOptions(ctx, trimmedPath, grant.BaseRevision, wtSnap.TreeSHA, grant.Scope, diffOpts)
		if errors.Is(diffErr, ErrScopeViolation) {
			reason := FormatStructuredBlocker(BlockerStepGrant, diffErr.Error(), "Revert out-of-scope files or expand Grant AllowedFiles scope and resume", BlockerActorOwner)
			_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, diffRes.ViolatingFiles)
			return "", fmt.Errorf("[%s] %w; Revert out-of-scope files or expand Grant AllowedFiles scope and resume · Xử lý: %s", BlockerStepGrant, diffErr, BlockerActorOwner)
		}
		if diffErr != nil {
			reason := FormatStructuredBlocker(BlockerStepGrant, fmt.Sprintf("cannot verify grant scope before handoff: %v", diffErr), "Verify Grant base revision and git worktree, then resume", BlockerActorOwner)
			_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, nil)
			return "", errors.New(reason)
		}
	}

	curRev := wtSnap.HeadSHA
	if wtSnap.Dirty {
		committedRev, hErr := commitVerifiedSnapshotTree(ctx, trimmedPath, sessionID, wtSnap, m.handoffHooks)
		if hErr != nil {
			if errors.Is(hErr, errHandoffHeadMoved) {
				actualRev, _, revErr := ComputeWorktreeRevisionWithOptions(ctx, trimmedPath, diffOpts.IgnoreGlobs)
				if revErr != nil {
					actualRev = wtSnap.Revision
				}
				reason := "worktree HEAD moved after QA_PASS before handoff"
				_, _ = m.Store.MarkStale(ctx, sessionID, actualRev, reason)
				return "", errors.New(reason)
			}
			return "", fmt.Errorf("checkpoint worktree handoff failed: %w", hErr)
		}
		curRev = committedRev
	} else if recoveredCommit {
		if _, resetErr := runGitCommand(ctx, trimmedPath, "reset", "--mixed", "--quiet", curRev); resetErr != nil {
			reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("sync git index after handoff recovery: %v", resetErr), "Inspect git index in worktree and resume", BlockerActorOwner)
			_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, nil)
			return "", errors.New(reason)
		}
	}
	if curRev == "" {
		return "", errors.New("checkpoint worktree handoff produced empty commit revision")
	}

	postRev, dirty, postErr := ComputeWorktreeRevisionWithOptions(ctx, trimmedPath, diffOpts.IgnoreGlobs)
	if postErr != nil {
		reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify worktree after handoff commit: %v", postErr), "Restore valid git worktree and resume", BlockerActorOwner)
		_, _ = m.Store.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}
	if dirty || postRev != curRev {
		reason := "worktree modified during checkpoint handoff"
		_, _ = m.Store.MarkStale(ctx, sessionID, postRev, reason)
		return "", errors.New(reason)
	}

	if cpErr := m.Store.MarkHarnessCheckpointRevision(ctx, sessionID, curRev); cpErr != nil {
		return "", fmt.Errorf("record checkpoint revision failed: %w", cpErr)
	}
	if hrErr := m.Store.SetFullAutoItemHandoffRevision(ctx, batchID, sessionID, curRev); hrErr != nil {
		return "", fmt.Errorf("persist handoff revision failed: %w", hrErr)
	}

	afterSnap, aErr := m.Store.GetHarnessReviewSnapshot(ctx, sessionID)
	if aErr == nil && afterSnap.State.ReviewStatus != store.HarnessReviewStatusQAPass {
		return "", errors.New(firstNonEmpty(afterSnap.State.StaleReason, afterSnap.State.NeedsYouReason, afterSnap.State.ReviewStatus))
	}
	postRev2, dirty2, postErr2 := ComputeWorktreeRevisionWithOptions(ctx, trimmedPath, diffOpts.IgnoreGlobs)
	if postErr2 != nil || dirty2 || postRev2 != curRev {
		reason := "worktree modified after checkpoint handoff"
		_, _ = m.Store.MarkStale(ctx, sessionID, postRev2, reason)
		return "", errors.New(reason)
	}
	return curRev, nil
}

func isCommittedHandoffForSnap(ctx context.Context, worktreePath string, sessionID domain.SessionID, expectedRev string, wtSnap worktreeSnapshot) (bool, error) {
	if wtSnap.Dirty || !strings.HasPrefix(expectedRev, "snap:") {
		return false, nil
	}
	msgOut, err := runGitCommand(ctx, worktreePath, "log", "-1", "--format=%B", wtSnap.HeadSHA)
	if err != nil {
		return false, fmt.Errorf("read HEAD commit message: %w", err)
	}
	if strings.TrimSpace(string(msgOut)) != "harness: handoff "+string(sessionID) {
		return false, nil
	}
	parentsOut, err := runGitCommand(ctx, worktreePath, "rev-list", "--parents", "-n", "1", wtSnap.HeadSHA)
	if err != nil {
		return false, fmt.Errorf("read HEAD parents: %w", err)
	}
	fields := strings.Fields(string(parentsOut))
	if len(fields) != 2 || fields[0] != wtSnap.HeadSHA {
		return false, nil
	}
	return computeCanonicalSnapRevision(fields[1], wtSnap.TreeSHA) == expectedRev, nil
}

func (m *FullAutoManager) verifyPredecessorBeforeNextTask(ctx context.Context, batchID, worktreePath string, nextSessionID, prevSessionID domain.SessionID, handoffRev string) bool {
	if prevSessionID != "" {
		prevSnap, err := m.Store.GetHarnessReviewSnapshot(ctx, prevSessionID)
		if err == nil && isBlockedReviewStatus(prevSnap.State.ReviewStatus) {
			reason := firstNonEmpty(prevSnap.State.StaleReason, prevSnap.State.NeedsYouReason, prevSnap.State.ReviewStatus)
			_, _ = m.Store.CompleteFullAutoItem(ctx, batchID, prevSessionID, store.FullAutoItemBlocked, reason)
			return false
		}
	}
	if handoffRev == "" {
		return true
	}
	// Only enforce handoffRev match if the next task has not started modifying this worktree yet (e.g. fresh queue or pre-start recovery).
	nextSnap, nErr := m.Store.GetHarnessReviewSnapshot(ctx, nextSessionID)
	if nErr == nil && (nextSnap.State.InitialExecDone || nextSnap.State.ReviewStatus != "" || len(nextSnap.Rounds) > 0) {
		return true
	}
	_, diffOpts := m.sessionDiffScopeOptions(ctx, nextSessionID)
	actualRev, drifted, revErr := VerifyWorktreeRevisionWithOptions(ctx, worktreePath, handoffRev, diffOpts.IgnoreGlobs)
	if revErr != nil {
		reason := fmt.Sprintf("cannot verify predecessor worktree before next task: %v", revErr)
		if prevSessionID != "" {
			_, _ = m.Store.MarkNeedsYou(ctx, prevSessionID, reason, nil)
			_, _ = m.Store.CompleteFullAutoItem(ctx, batchID, prevSessionID, store.FullAutoItemBlocked, reason)
		}
		return false
	}
	if drifted {
		reason := "worktree modified after QA_PASS before next shared-worktree task"
		if prevSessionID != "" {
			_, _ = m.Store.MarkStale(ctx, prevSessionID, actualRev, reason)
			_, _ = m.Store.CompleteFullAutoItem(ctx, batchID, prevSessionID, store.FullAutoItemBlocked, reason)
		}
		return false
	}
	return true
}

func (m *FullAutoManager) verifyReadyItemsBeforeIntegration(ctx context.Context, batchID string, projectID domain.ProjectID, fallbackItems []store.HarnessFullAutoItem, anyRegularBlocked *atomic.Bool) ([]string, bool) {
	items := fallbackItems
	if latestSnap, err := m.Store.GetLatestHarnessFullAutoSnapshot(ctx, projectID); err == nil && latestSnap.Run != nil && latestSnap.Run.ID == batchID {
		items = latestSnap.Items
	}
	lastDoneByWT := map[string]store.HarnessFullAutoItem{}
	var wtOrder []string

	quarantineEnabled, _ := m.isQuarantineEnabledForProject(ctx, projectID, false)
	_, diffOpts := m.projectDiffScopeOptions(ctx, projectID)
	for _, it := range items {
		if it.IsIntegration {
			continue
		}
		if it.Status != store.FullAutoItemDone {
			if quarantineEnabled && it.Status == store.FullAutoItemBlocked && isQuarantinedFullAutoItemReason(it.BlockReason) {
				continue
			}
			anyRegularBlocked.Store(true)
			return nil, false
		}
		revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, it.SessionID)
		if rErr == nil {
			if revSnap.State.ReviewStatus != "" && revSnap.State.ReviewStatus != store.HarnessReviewStatusQAPass {
				reason := firstNonEmpty(revSnap.State.StaleReason, revSnap.State.NeedsYouReason, revSnap.State.ReviewStatus, "task is no longer QA_PASS")
				_, _ = m.Store.CompleteFullAutoItem(ctx, batchID, it.SessionID, store.FullAutoItemBlocked, reason)
				anyRegularBlocked.Store(true)
				return nil, false
			}
			if revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass && it.HandoffRevision != "" && revSnap.State.CurrentRevision != "" && revSnap.State.CurrentRevision != it.HandoffRevision {
				reason := "handoff revision drifted from QA-approved revision"
				_, _ = m.Store.MarkStale(ctx, it.SessionID, revSnap.State.CurrentRevision, reason)
				_, _ = m.Store.CompleteFullAutoItem(ctx, batchID, it.SessionID, store.FullAutoItemBlocked, reason)
				anyRegularBlocked.Store(true)
				return nil, false
			}
		}
		wtKey := worktreeQueueKey(it.WorktreePath)
		if _, seen := lastDoneByWT[wtKey]; !seen {
			wtOrder = append(wtOrder, wtKey)
		}
		lastDoneByWT[wtKey] = it
	}

	if len(wtOrder) == 0 {
		anyRegularBlocked.Store(true)
		return nil, false
	}
	readyWorktrees := make([]string, 0, len(wtOrder))
	for _, wtKey := range wtOrder {
		lastIt := lastDoneByWT[wtKey]
		if lastIt.HandoffRevision == "" {
			if m.MergeBranchesFn != nil {
				_, _ = m.Store.CompleteFullAutoItem(ctx, batchID, lastIt.SessionID, store.FullAutoItemBlocked, FormatStructuredBlocker(BlockerStepMerge, "missing verified handoff revision before integration", "Re-run task checkpoint handoff before integration", BlockerActorOwner))
				anyRegularBlocked.Store(true)
				return nil, false
			}
			readyWorktrees = append(readyWorktrees, lastIt.WorktreePath)
			continue
		}
		actualRev, drifted, revErr := VerifyWorktreeRevisionWithOptions(ctx, lastIt.WorktreePath, lastIt.HandoffRevision, diffOpts.IgnoreGlobs)
		if revErr != nil {
			reason := FormatStructuredBlocker(BlockerStepMerge, fmt.Sprintf("cannot verify worktree before integration: %v", revErr), "Restore source worktree and re-run integration", BlockerActorOwner)
			_, _ = m.Store.MarkNeedsYou(ctx, lastIt.SessionID, reason, nil)
			_, _ = m.Store.CompleteFullAutoItem(ctx, batchID, lastIt.SessionID, store.FullAutoItemBlocked, reason)
			anyRegularBlocked.Store(true)
			return nil, false
		}
		if drifted {
			reason := "worktree modified after QA_PASS before integration"
			_, _ = m.Store.MarkStale(ctx, lastIt.SessionID, actualRev, reason)
			_, _ = m.Store.CompleteFullAutoItem(ctx, batchID, lastIt.SessionID, store.FullAutoItemBlocked, reason)
			anyRegularBlocked.Store(true)
			return nil, false
		}
		readyWorktrees = append(readyWorktrees, lastIt.WorktreePath)
	}
	return readyWorktrees, true
}

func checkpointWorktreeHandoff(ctx context.Context, worktreePath string, sessionID domain.SessionID) (string, error) {
	wtSnap, err := captureWorktreeSnapshot(ctx, worktreePath)
	if err != nil {
		return "", err
	}
	return commitVerifiedSnapshotTree(ctx, worktreePath, sessionID, wtSnap, nil)
}

func commitVerifiedSnapshotTree(ctx context.Context, worktreePath string, sessionID domain.SessionID, wtSnap worktreeSnapshot, hooks *handoffTestHooks) (string, error) {
	if !wtSnap.Dirty {
		return wtSnap.HeadSHA, nil
	}
	if hooks != nil && hooks.beforeCommitTree != nil {
		if err := hooks.beforeCommitTree(ctx, worktreePath); err != nil {
			return "", err
		}
	}
	commitOut, err := runGitCommand(ctx, worktreePath, "commit-tree", wtSnap.TreeSHA, "-p", wtSnap.HeadSHA, "-m", "harness: handoff "+string(sessionID))
	if err != nil {
		return "", fmt.Errorf("git commit-tree %s: %w", wtSnap.TreeSHA, err)
	}
	newCommit := strings.TrimSpace(string(commitOut))
	if newCommit == "" {
		return "", errors.New("git commit-tree returned empty commit SHA")
	}
	if hooks != nil && hooks.beforeUpdateRef != nil {
		if err := hooks.beforeUpdateRef(ctx, worktreePath, newCommit); err != nil {
			return "", err
		}
	}
	targetRef := "HEAD"
	if symOut, symErr := runGitCommand(ctx, worktreePath, "symbolic-ref", "-q", "HEAD"); symErr == nil {
		if ref := strings.TrimSpace(string(symOut)); ref != "" {
			targetRef = ref
		}
	}
	if _, err := runGitCommand(ctx, worktreePath, "update-ref", targetRef, newCommit, wtSnap.HeadSHA); err != nil {
		return "", fmt.Errorf("%w: %v", errHandoffHeadMoved, err)
	}
	if hooks != nil && hooks.afterUpdateRef != nil {
		if err := hooks.afterUpdateRef(ctx, worktreePath, newCommit); err != nil {
			return "", err
		}
	}
	if _, err := runGitCommand(ctx, worktreePath, "reset", "--mixed", "--quiet", newCommit); err != nil {
		return "", fmt.Errorf("git reset --mixed %s: %w", newCommit, err)
	}
	return newCommit, nil
}
