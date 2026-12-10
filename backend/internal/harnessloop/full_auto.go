package harnessloop

import (
	"context"
	"errors"
	"fmt"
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
	ListHarnessGrants(ctx context.Context) ([]store.HarnessGrant, error)
	CreateHarnessFullAutoRun(ctx context.Context, in store.CreateHarnessFullAutoRunInput) (store.HarnessFullAutoSnapshot, error)
	GetLatestHarnessFullAutoSnapshot(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error)
	ListActiveHarnessFullAutoSnapshots(ctx context.Context) ([]store.HarnessFullAutoSnapshot, error)
	RequestStopHarnessFullAutoRun(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error)
	MarkFullAutoItemRunning(ctx context.Context, batchID string, sessionID domain.SessionID) (store.HarnessFullAutoSnapshot, error)
	PauseFullAutoItem(ctx context.Context, batchID string, sessionID domain.SessionID, pausedStage string) (store.HarnessFullAutoSnapshot, error)
	CompleteFullAutoItem(ctx context.Context, batchID string, sessionID domain.SessionID, itemStatus, blockReason string) (store.HarnessFullAutoSnapshot, error)
	FinalizeHarnessFullAutoRun(ctx context.Context, batchID, finalStatus string) (store.HarnessFullAutoSnapshot, error)
	MarkHarnessCheckpointRevision(ctx context.Context, sessionID domain.SessionID, revision string) error
	SetFullAutoItemHandoffRevision(ctx context.Context, batchID string, sessionID domain.SessionID, handoffRevision string) error
}

// StartFullAutoInput supplies parameters to start a project-level Full Auto batch.
type StartFullAutoInput struct {
	ProjectID            domain.ProjectID
	Mode                 string
	DurationHours        float64
	IntegrationSessionID domain.SessionID
}

// FullAutoManager coordinates project-wide parallel Full Auto runs across distinct worktrees
// while serializing tasks sharing a worktree and honoring deadline/stop turn boundaries.
type FullAutoManager struct {
	Store           FullAutoStore
	Coordinator     *Coordinator
	NowFn           func() time.Time
	MergeBranchesFn func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string) error

	mu          sync.Mutex
	activeStops map[string]chan struct{}
	wg          sync.WaitGroup
}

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

	grants, err := m.Store.ListHarnessGrants(ctx)
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}

	roleSummary := m.resolveRoleSummary(ctx, string(pid))
	if qaCfg, ok := roleSummary["QA"]; ok && m.Coordinator.ReadOnlyChecker != nil && qaCfg.Provider != "" {
		if roErr := m.Coordinator.ReadOnlyChecker.CheckReadOnly(domain.ReviewerHarness(qaCfg.Provider)); roErr != nil {
			return store.HarnessFullAutoSnapshot{}, fmt.Errorf("QA adapter %q must support read-only mode: %w", qaCfg.Provider, roErr)
		}
	}

	var regularItems []store.CreateHarnessFullAutoItemInput
	var integrationItem *store.CreateHarnessFullAutoItemInput

	for _, g := range grants {
		if err := g.ValidateApprovedForRun(); err != nil {
			continue
		}
		sess, found, sErr := m.Store.GetSession(ctx, g.SessionID)
		if sErr != nil || !found || sess.ProjectID != pid {
			continue
		}
		wt := strings.TrimSpace(sess.Metadata.WorkspacePath)
		if wt == "" {
			continue
		}
		revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, g.SessionID)
		if rErr == nil && revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
			continue
		}
		item := store.CreateHarnessFullAutoItemInput{
			SessionID:    g.SessionID,
			WorktreePath: wt,
		}
		if in.IntegrationSessionID != "" && g.SessionID == in.IntegrationSessionID {
			item.IsIntegration = true
			integrationItem = &item
			continue
		}
		regularItems = append(regularItems, item)
	}

	sort.Slice(regularItems, func(i, j int) bool {
		if regularItems[i].WorktreePath != regularItems[j].WorktreePath {
			return regularItems[i].WorktreePath < regularItems[j].WorktreePath
		}
		return regularItems[i].SessionID < regularItems[j].SessionID
	})
	for i := range regularItems {
		regularItems[i].SeqOrder = i + 1
	}
	if integrationItem != nil {
		integrationItem.SeqOrder = len(regularItems) + 1
		regularItems = append(regularItems, *integrationItem)
	}

	if len(regularItems) == 0 {
		return store.HarnessFullAutoSnapshot{}, store.ErrFullAutoNoEligibleTasks
	}

	snap, err := m.Store.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
		ID:                   uuid.NewString(),
		ProjectID:            pid,
		Mode:                 mode,
		DurationHours:        dur,
		DeadlineAt:           deadlineAt,
		IntegrationSessionID: in.IntegrationSessionID,
		RoleSummary:          roleSummary,
		Items:                regularItems,
	})
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}

	m.launchBatch(context.Background(), snap)
	return snap, nil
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

		// Sync any RUNNING items against the reconciled review state before resuming.
		for i, item := range snap.Items {
			if item.Status != store.FullAutoItemRunning {
				continue
			}
			revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, item.SessionID)
			if rErr != nil {
				continue
			}
			switch revSnap.State.ReviewStatus {
			case store.HarnessReviewStatusQAPass:
				if item.HandoffRevision == "" && revSnap.State.CurrentRevision != "" {
					if hErr := m.Store.SetFullAutoItemHandoffRevision(ctx, snap.Run.ID, item.SessionID, revSnap.State.CurrentRevision); hErr == nil {
						snap.Items[i].HandoffRevision = revSnap.State.CurrentRevision
					}
				}
				if _, cErr := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, item.SessionID, store.FullAutoItemDone, ""); cErr == nil {
					snap.Items[i].Status = store.FullAutoItemDone
				}
			case store.HarnessReviewStatusNeedsYou, store.HarnessReviewStatusCTOArbitration, store.HarnessReviewStatusStale:
				reason := firstNonEmpty(revSnap.State.NeedsYouReason, revSnap.State.StaleReason, revSnap.State.ReviewStatus)
				if _, cErr := m.Store.CompleteFullAutoItem(ctx, snap.Run.ID, item.SessionID, store.FullAutoItemBlocked, reason); cErr == nil {
					snap.Items[i].Status = store.FullAutoItemBlocked
				}
			}
		}

		m.launchBatch(context.Background(), snap)
	}
	return nil
}

func (m *FullAutoManager) launchBatch(ctx context.Context, snap store.HarnessFullAutoSnapshot) {
	if snap.Run == nil {
		return
	}
	run := *snap.Run
	stopCh := m.registerStop(run.ID)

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

		byWorktree := map[string][]store.HarnessFullAutoItem{}
		lastHandoffByWT := map[string]string{}
		blockedWT := map[string]bool{}
		readyWTSet := map[string]bool{}
		var worktrees []string
		var integrationItem *store.HarnessFullAutoItem
		var (
			wtWG              sync.WaitGroup
			readyWTMu         sync.Mutex
			readyWorktree     []string
			anyRegularBlocked atomic.Bool
		)

		for _, item := range snap.Items {
			if item.IsIntegration {
				if item.Status != store.FullAutoItemDone && item.Status != store.FullAutoItemBlocked && item.Status != store.FullAutoItemSkipped {
					copyItem := item
					integrationItem = &copyItem
				}
				continue
			}
			switch item.Status {
			case store.FullAutoItemDone:
				if item.HandoffRevision != "" {
					lastHandoffByWT[item.WorktreePath] = item.HandoffRevision
				}
				if !readyWTSet[item.WorktreePath] {
					readyWTSet[item.WorktreePath] = true
					readyWorktree = append(readyWorktree, item.WorktreePath)
				}
				continue
			case store.FullAutoItemBlocked:
				anyRegularBlocked.Store(true)
				blockedWT[item.WorktreePath] = true
				continue
			case store.FullAutoItemSkipped:
				anyRegularBlocked.Store(true)
				continue
			}
			if blockedWT[item.WorktreePath] {
				continue
			}
			if _, exists := byWorktree[item.WorktreePath]; !exists {
				worktrees = append(worktrees, item.WorktreePath)
			}
			byWorktree[item.WorktreePath] = append(byWorktree[item.WorktreePath], item)
		}

		for _, wt := range worktrees {
			items := byWorktree[wt]
			initialHandoff := lastHandoffByWT[wt]
			wtWG.Add(1)
			go func(worktreePath, startHandoff string, queue []store.HarnessFullAutoItem) {
				defer wtWG.Done()
				handoffRev := startHandoff
				for _, item := range queue {
					if shouldStop() {
						return
					}
					if handoffRev != "" {
						_ = m.Store.UpdateHarnessGrantBaseRevision(ctx, item.SessionID, handoffRev)
					}
					if _, err := m.Store.MarkFullAutoItemRunning(ctx, run.ID, item.SessionID); err != nil {
						return
					}
					resSnap, err := m.Coordinator.TriggerReview(ctx, TriggerReviewInput{
						SessionID:          item.SessionID,
						WorktreePath:       worktreePath,
						RequireInitialExec: true,
						ShouldStopFn:       shouldStop,
					})
					if errors.Is(err, ErrCutoffReached) {
						// Turn finished cleanly at cutoff; return item to PENDING with paused step so batch never leaves it RUNNING.
						_, _ = m.Store.PauseFullAutoItem(ctx, run.ID, item.SessionID, resSnap.State.ActiveStage)
						return
					}
					if err == nil && resSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
						curRev, rErr := checkpointWorktreeHandoff(ctx, worktreePath, item.SessionID)
						if rErr != nil {
							anyRegularBlocked.Store(true)
							_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemBlocked, fmt.Sprintf("checkpoint worktree handoff failed: %v", rErr))
							return
						}
						if curRev != "" {
							if cpErr := m.Store.MarkHarnessCheckpointRevision(ctx, item.SessionID, curRev); cpErr != nil {
								anyRegularBlocked.Store(true)
								_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemBlocked, fmt.Sprintf("record checkpoint revision failed: %v", cpErr))
								return
							}
							if hrErr := m.Store.SetFullAutoItemHandoffRevision(ctx, run.ID, item.SessionID, curRev); hrErr != nil {
								anyRegularBlocked.Store(true)
								_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemBlocked, fmt.Sprintf("persist handoff revision failed: %v", hrErr))
								return
							}
							handoffRev = curRev
						}
						_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemDone, "")
						readyWTMu.Lock()
						if !readyWTSet[worktreePath] {
							readyWTSet[worktreePath] = true
							readyWorktree = append(readyWorktree, worktreePath)
						}
						readyWTMu.Unlock()
						continue
					}
					anyRegularBlocked.Store(true)
					reason := classifyBlockReason(resSnap, err)
					_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, item.SessionID, store.FullAutoItemBlocked, reason)
					// Shared worktree rule: if A is blocked, B on the SAME worktree MUST wait until A is resolved.
					return
				}
			}(wt, initialHandoff, items)
		}
		wtWG.Wait()

		if integrationItem != nil && !shouldStop() {
			if anyRegularBlocked.Load() {
				_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemBlocked, "prerequisite regular tasks are blocked; skipping final integration")
			} else {
				mergeFailed := false
				if m.MergeBranchesFn != nil {
					if mErr := m.MergeBranchesFn(ctx, run.ProjectID, readyWorktree); mErr != nil {
						_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemBlocked, fmt.Sprintf("auto-merge before integration test failed: %v", mErr))
						mergeFailed = true
					}
				}
				if !mergeFailed {
					if _, err := m.Store.MarkFullAutoItemRunning(ctx, run.ID, integrationItem.SessionID); err == nil {
						resSnap, err := m.Coordinator.TriggerReview(ctx, TriggerReviewInput{
							SessionID:          integrationItem.SessionID,
							WorktreePath:       integrationItem.WorktreePath,
							RequireInitialExec: true,
							ShouldStopFn:       shouldStop,
						})
						if errors.Is(err, ErrCutoffReached) {
							_, _ = m.Store.PauseFullAutoItem(ctx, run.ID, integrationItem.SessionID, resSnap.State.ActiveStage)
						} else if err == nil && resSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
							_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemDone, "")
						} else {
							_, _ = m.Store.CompleteFullAutoItem(ctx, run.ID, integrationItem.SessionID, store.FullAutoItemBlocked, classifyBlockReason(resSnap, err))
						}
					}
				}
			}
		}

		finalStatus := store.FullAutoStatusCompleted
		select {
		case <-stopCh:
			finalStatus = store.FullAutoStatusStopped
		default:
			if run.Mode == store.FullAutoModeTimed && run.DeadlineAt != nil && !m.now().Before(*run.DeadlineAt) {
				finalStatus = store.FullAutoStatusTimedOut
			}
		}
		_, _ = m.Store.FinalizeHarnessFullAutoRun(ctx, run.ID, finalStatus)
	}()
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
	ch := make(chan struct{})
	m.activeStops[batchID] = ch
	return ch
}

func (m *FullAutoManager) signalStop(batchID string) {
	m.mu.Lock()
	ch := m.activeStops[batchID]
	m.mu.Unlock()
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
		return err.Error()
	}
	return firstNonEmpty(snap.State.NeedsYouReason, snap.State.StaleReason, snap.State.ReviewStatus, "blocked")
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}


func checkpointWorktreeHandoff(ctx context.Context, worktreePath string, sessionID domain.SessionID) (string, error) {
	statusOut, err := runGitCommand(ctx, worktreePath, "status", "--porcelain")
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(string(statusOut)) != "" {
		if _, err := runGitCommand(ctx, worktreePath, "add", "-A"); err != nil {
			return "", err
		}
		if _, err := runGitCommand(ctx, worktreePath, "commit", "-m", "harness: handoff "+string(sessionID)); err != nil {
			return "", err
		}
	}
	headOut, err := runGitCommand(ctx, worktreePath, "rev-parse", "HEAD")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(headOut)), nil
}
