package harnessloop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

var (
	// ErrEscalationLocked is returned when a session has hit the QA escalation cap and requires CTO arbitration.
	ErrEscalationLocked = errors.New("harness review is locked for CTO arbitration")
	// ErrSessionNotFound is returned when the target session does not exist.
	ErrSessionNotFound = errors.New("session not found")
	// ErrWorktreeMissing is returned when the session has no recorded workspace path.
	ErrWorktreeMissing = errors.New("session workspace path is empty")
)

// ReviewStore is the subset of sqlite store.Store methods required by Coordinator.
type ReviewStore interface {
	GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	ListHarnessGrants(ctx context.Context) ([]store.HarnessGrant, error)
	UpsertRoleConfig(ctx context.Context, in store.UpsertRoleConfigInput) (store.HarnessRoleConfig, error)
	ListRoleConfigs(ctx context.Context, scopeType, scopeID string) ([]store.HarnessRoleConfig, error)
	ResolveRoleConfig(ctx context.Context, projectID, sessionID, role string) (store.HarnessRoleConfig, error)
	AcquireHarnessRun(ctx context.Context, in store.AcquireHarnessRunInput) (store.HarnessReviewRound, error)
	CompleteHarnessRun(ctx context.Context, in store.CompleteHarnessRunInput) (store.HarnessReviewState, error)
	ReconcileInterruptedHarnessRuns(ctx context.Context, confirmStopped func(pid int) bool) ([]domain.SessionID, error)
	GetHarnessReviewSnapshot(ctx context.Context, sessionID domain.SessionID) (store.HarnessReviewSnapshot, error)
}

// EventPublisher publishes live CDC events (satisfied by *cdc.Broadcaster).
type EventPublisher interface {
	Publish(e cdc.Event)
}

// FixRequest describes a lint or QA failure passed to an automated Executor fix hook.
type FixRequest struct {
	SessionID    domain.SessionID
	WorktreePath string
	Stage        string
	Revision     string
	Output       string
	Digest       string
	Summary      string
	Findings     []store.HarnessReviewFinding
}

// QARequest describes a clean, lint-verified worktree revision ready for independent QA review.
type QARequest struct {
	SessionID        domain.SessionID
	RunID            string
	Revision         string
	WorktreePath     string
	ExecutorProvider string
	ExecutorModel    string
	ReviewerProvider string
	ReviewerModel    string
}

// QAResult is the verdict returned by an automated QA hook.
type QAResult struct {
	Status   string
	Summary  string
	Findings []store.HarnessReviewFinding
}

// TriggerReviewInput configures a single TriggerReview invocation.
type TriggerReviewInput struct {
	SessionID        domain.SessionID
	WorktreePath     string
	LintCmd          string
	TestCmd          string
	Timeout          time.Duration
	ExecutorProvider string
	ExecutorModel    string
	ReviewerProvider string
	ReviewerModel    string
	AutoFixFn        func(ctx context.Context, req FixRequest) error
	AutoQAFn         func(ctx context.Context, req QARequest) (QAResult, error)
}

// SubmitQAInput records an independent QA verdict against an active QA run.
type SubmitQAInput struct {
	SessionID        domain.SessionID
	RunID            string
	ExpectedRevision string
	Status           string
	Summary          string
	Findings         []store.HarnessReviewFinding
}

// Coordinator orchestrates M2 review loops, role independence, worktree revision fencing,
// process-tree lint/test execution, startup reconciliation, and CDC SSE emission.
type Coordinator struct {
	Store       ReviewStore
	Broadcaster EventPublisher
	CDCSource   cdc.Source
	RunLintFn   func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error)
	seqCounter  atomic.Int64
}

// ReconcileOnStartup inspects interrupted review runs and clears locks only when the old PID is confirmed dead.
func (c *Coordinator) ReconcileOnStartup(ctx context.Context) ([]domain.SessionID, error) {
	if c == nil || c.Store == nil {
		return nil, errors.New("review store is required")
	}
	reconciled, err := c.Store.ReconcileInterruptedHarnessRuns(ctx, func(pid int) bool {
		return !IsProcessAlive(pid)
	})
	if err != nil {
		return nil, err
	}
	for _, sid := range reconciled {
		c.publishEvent(ctx, "", string(sid), "harness.review_updated", map[string]any{
			"sessionId": string(sid),
			"stage":     "INTERRUPTED",
		})
	}
	return reconciled, nil
}

// TriggerReview runs the fenced lint/test -> QA review loop on the session's worktree.
func (c *Coordinator) TriggerReview(ctx context.Context, in TriggerReviewInput) (store.HarnessReviewSnapshot, error) {
	if c == nil || c.Store == nil {
		return store.HarnessReviewSnapshot{}, errors.New("review store is required")
	}
	sid := domain.SessionID(strings.TrimSpace(string(in.SessionID)))
	if sid == "" {
		return store.HarnessReviewSnapshot{}, errors.New("sessionId is required")
	}

	var projectID string
	worktreePath := strings.TrimSpace(in.WorktreePath)
	sess, found, err := c.Store.GetSession(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, fmt.Errorf("get session %s: %w", sid, err)
	}
	if found {
		projectID = string(sess.ProjectID)
		if worktreePath == "" {
			worktreePath = strings.TrimSpace(sess.Metadata.WorkspacePath)
		}
	} else if worktreePath == "" {
		return store.HarnessReviewSnapshot{}, ErrSessionNotFound
	}
	if worktreePath == "" {
		return store.HarnessReviewSnapshot{}, ErrWorktreeMissing
	}

	execProvider, execModel := strings.TrimSpace(in.ExecutorProvider), strings.TrimSpace(in.ExecutorModel)
	if execProvider == "" || execModel == "" {
		if cfg, cfgErr := c.Store.ResolveRoleConfig(ctx, projectID, string(sid), "EXECUTOR"); cfgErr == nil {
			if execProvider == "" {
				execProvider = cfg.Provider
			}
			if execModel == "" {
				execModel = cfg.Model
			}
		}
	}

	revProvider, revModel := strings.TrimSpace(in.ReviewerProvider), strings.TrimSpace(in.ReviewerModel)
	if revProvider == "" || revModel == "" {
		if cfg, cfgErr := c.Store.ResolveRoleConfig(ctx, projectID, string(sid), "TESTER"); cfgErr == nil {
			if revProvider == "" {
				revProvider = cfg.Provider
			}
			if revModel == "" {
				revModel = cfg.Model
			}
		}
	}

	if err := store.CheckRoleIndependence(execProvider, execModel, revProvider, revModel); err != nil {
		return store.HarnessReviewSnapshot{}, err
	}

	snap, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, err
	}
	if snap.State.EscalationLocked {
		return snap, ErrEscalationLocked
	}

	lintCmd := strings.TrimSpace(in.LintCmd)
	if lintCmd == "" {
		lintCmd = snap.State.LintCmd
	}
	testCmd := strings.TrimSpace(in.TestCmd)
	if testCmd == "" {
		testCmd = snap.State.TestCmd
	}
	timeout := in.Timeout
	if timeout <= 0 {
		timeout = 5 * time.Minute
	}

	runLint := c.RunLintFn
	if runLint == nil {
		runLint = RunLintTest
	}

	for {
		snap, err = c.Store.GetHarnessReviewSnapshot(ctx, sid)
		if err != nil {
			return store.HarnessReviewSnapshot{}, err
		}
		if snap.State.EscalationLocked {
			return snap, ErrEscalationLocked
		}

		// Phase 1: Lint & Test (bounded to HarnessMaxLintAttempts across commits/restarts).
		for {
			snap, err = c.Store.GetHarnessReviewSnapshot(ctx, sid)
			if err != nil {
				return store.HarnessReviewSnapshot{}, err
			}
			if snap.State.LintAttempts >= store.HarnessMaxLintAttempts && (lintCmd != "" || testCmd != "") {
				return snap, nil
			}

			rev, _, revErr := ComputeWorktreeRevision(ctx, worktreePath)
			if revErr != nil {
				return store.HarnessReviewSnapshot{}, revErr
			}

			lintRunID := uuid.NewString()
			_, acqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
				SessionID:        sid,
				RunID:            lintRunID,
				Stage:            store.HarnessStageLint,
				Revision:         rev,
				LintCmd:          lintCmd,
				TestCmd:          testCmd,
				ExecutorProvider: execProvider,
				ExecutorModel:    execModel,
				ReviewerProvider: revProvider,
				ReviewerModel:    revModel,
			})
			if acqErr != nil {
				return store.HarnessReviewSnapshot{}, acqErr
			}

			c.publishEvent(ctx, projectID, string(sid), "harness.review_updated", map[string]any{
				"sessionId": string(sid),
				"runId":     lintRunID,
				"stage":     "LINT_TEST",
				"revision":  rev,
			})

			lintRes, runErr := runLint(ctx, worktreePath, lintCmd, testCmd, timeout, nil)
			if runErr != nil {
				_, _ = c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
					SessionID:        sid,
					RunID:            lintRunID,
					ExpectedRevision: rev,
					Status:           store.HarnessRoundStatusLintFail,
					Summary:          runErr.Error(),
				})
				c.publishEvent(ctx, projectID, string(sid), "harness.review_updated", map[string]any{
					"sessionId": string(sid),
					"runId":     lintRunID,
					"stage":     "LINT_FAIL",
					"revision":  rev,
				})
				return store.HarnessReviewSnapshot{}, runErr
			}

			if lintRes.Passed {
				_, compErr := c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
					SessionID:        sid,
					RunID:            lintRunID,
					ExpectedRevision: rev,
					Status:           store.HarnessRoundStatusPass,
					Summary:          "lint and test passed",
					LintOutput:       lintRes.Output,
				})
				if compErr != nil {
					return store.HarnessReviewSnapshot{}, compErr
				}
				c.publishEvent(ctx, projectID, string(sid), "harness.lint_completed", map[string]any{
					"sessionId": string(sid),
					"runId":     lintRunID,
					"passed":    true,
					"revision":  rev,
				})
				break
			}

			unchangedDigest := lintRes.Digest != "" && snap.State.LastLintDigest == lintRes.Digest
			summary := "lint/test failed"
			if lintRes.TimedOut {
				summary = "lint/test timed out and process tree was killed"
			} else if unchangedDigest {
				summary = "lint/test failed with unchanged digest (early stop)"
			}

			updatedState, compErr := c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
				SessionID:        sid,
				RunID:            lintRunID,
				ExpectedRevision: rev,
				Status:           store.HarnessRoundStatusLintFail,
				Summary:          summary,
				LintOutput:       lintRes.Output,
				LintDigest:       lintRes.Digest,
			})
			if compErr != nil {
				return store.HarnessReviewSnapshot{}, compErr
			}
			c.publishEvent(ctx, projectID, string(sid), "harness.lint_completed", map[string]any{
				"sessionId": string(sid),
				"runId":     lintRunID,
				"passed":    false,
				"digest":    lintRes.Digest,
				"revision":  rev,
			})

			if unchangedDigest || updatedState.LintAttempts >= store.HarnessMaxLintAttempts || in.AutoFixFn == nil {
				return c.Store.GetHarnessReviewSnapshot(ctx, sid)
			}

			if fixErr := in.AutoFixFn(ctx, FixRequest{
				SessionID:    sid,
				WorktreePath: worktreePath,
				Stage:        store.HarnessStageLint,
				Revision:     rev,
				Output:       lintRes.Output,
				Digest:       lintRes.Digest,
				Summary:      summary,
			}); fixErr != nil {
				return c.Store.GetHarnessReviewSnapshot(ctx, sid)
			}
		}

		// Phase 2: Independent QA review on verified revision.
		rev, _, revErr := ComputeWorktreeRevision(ctx, worktreePath)
		if revErr != nil {
			return store.HarnessReviewSnapshot{}, revErr
		}

		qaRunID := uuid.NewString()
		_, acqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
			SessionID:        sid,
			RunID:            qaRunID,
			Stage:            store.HarnessStageQA,
			Revision:         rev,
			LintCmd:          lintCmd,
			TestCmd:          testCmd,
			ExecutorProvider: execProvider,
			ExecutorModel:    execModel,
			ReviewerProvider: revProvider,
			ReviewerModel:    revModel,
		})
		if acqErr != nil {
			return store.HarnessReviewSnapshot{}, acqErr
		}

		c.publishEvent(ctx, projectID, string(sid), "harness.review_updated", map[string]any{
			"sessionId": string(sid),
			"runId":     qaRunID,
			"stage":     "QA_REVIEW",
			"revision":  rev,
		})

		if in.AutoQAFn == nil {
			return c.Store.GetHarnessReviewSnapshot(ctx, sid)
		}

		qaRes, qaErr := in.AutoQAFn(ctx, QARequest{
			SessionID:        sid,
			RunID:            qaRunID,
			Revision:         rev,
			WorktreePath:     worktreePath,
			ExecutorProvider: execProvider,
			ExecutorModel:    execModel,
			ReviewerProvider: revProvider,
			ReviewerModel:    revModel,
		})
		if qaErr != nil {
			_, _ = c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
				SessionID:        sid,
				RunID:            qaRunID,
				ExpectedRevision: rev,
				Status:           store.HarnessRoundStatusFail,
				Summary:          qaErr.Error(),
			})
			c.publishEvent(ctx, projectID, string(sid), "harness.review_updated", map[string]any{
				"sessionId": string(sid),
				"runId":     qaRunID,
				"stage":     "QA_FAIL",
				"revision":  rev,
			})
			return store.HarnessReviewSnapshot{}, qaErr
		}

		postSnap, subErr := c.SubmitQA(ctx, SubmitQAInput{
			SessionID:        sid,
			RunID:            qaRunID,
			ExpectedRevision: rev,
			Status:           qaRes.Status,
			Summary:          qaRes.Summary,
			Findings:         qaRes.Findings,
		})
		if subErr != nil {
			return store.HarnessReviewSnapshot{}, subErr
		}

		normStatus := normalizeQAStatus(qaRes.Status)
		if normStatus == store.HarnessRoundStatusPass || postSnap.State.EscalationLocked || in.AutoFixFn == nil {
			return postSnap, nil
		}

		if fixErr := in.AutoFixFn(ctx, FixRequest{
			SessionID:    sid,
			WorktreePath: worktreePath,
			Stage:        store.HarnessStageQA,
			Revision:     rev,
			Summary:      qaRes.Summary,
			Findings:     qaRes.Findings,
		}); fixErr != nil {
			return postSnap, nil
		}
	}
}

// SubmitQA records a QA verdict fenced by runID and expectedRevision.
func (c *Coordinator) SubmitQA(ctx context.Context, in SubmitQAInput) (store.HarnessReviewSnapshot, error) {
	if c == nil || c.Store == nil {
		return store.HarnessReviewSnapshot{}, errors.New("review store is required")
	}
	sid := domain.SessionID(strings.TrimSpace(string(in.SessionID)))
	if sid == "" {
		return store.HarnessReviewSnapshot{}, errors.New("sessionId is required")
	}

	snapBefore, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, err
	}

	runID := strings.TrimSpace(in.RunID)
	if runID == "" {
		runID = snapBefore.State.ActiveRunID
	}
	expectedRev := strings.TrimSpace(in.ExpectedRevision)
	if expectedRev == "" {
		expectedRev = snapBefore.State.CurrentRevision
	}

	status := normalizeQAStatus(in.Status)
	state, err := c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            runID,
		ExpectedRevision: expectedRev,
		Status:           status,
		Summary:          in.Summary,
		Findings:         in.Findings,
	})
	if err != nil {
		return store.HarnessReviewSnapshot{}, err
	}

	eventType := "harness.qa_submitted"
	if state.EscalationLocked {
		eventType = "harness.cto_arbitration"
	}
	c.publishEvent(ctx, "", string(sid), eventType, map[string]any{
		"sessionId":        string(sid),
		"runId":            runID,
		"status":           status,
		"revision":         expectedRev,
		"escalationLocked": state.EscalationLocked,
	})

	return c.Store.GetHarnessReviewSnapshot(ctx, sid)
}

func (c *Coordinator) publishEvent(ctx context.Context, projectID, sessionID, eventType string, payload any) {
	if c == nil || c.Broadcaster == nil {
		return
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		raw = []byte("{}")
	}
	var seq int64
	if c.CDCSource != nil {
		if latest, err := c.CDCSource.LatestSeq(ctx); err == nil && latest > 0 {
			seq = latest
		}
	}
	for {
		cur := c.seqCounter.Load()
		next := cur + 1
		if seq >= next {
			next = seq + 1
		}
		if c.seqCounter.CompareAndSwap(cur, next) {
			seq = next
			break
		}
	}

	c.Broadcaster.Publish(cdc.Event{
		Seq:       seq,
		ProjectID: projectID,
		SessionID: sessionID,
		Type:      cdc.EventType(eventType),
		Payload:   raw,
		CreatedAt: time.Now().UTC(),
	})
}

func normalizeQAStatus(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "QA_PASS", "PASS":
		return store.HarnessRoundStatusPass
	case "QA_FAIL", "FAIL", "CTO_ARBITRATION":
		return store.HarnessRoundStatusQAFail
	default:
		return strings.ToUpper(strings.TrimSpace(raw))
	}
}
