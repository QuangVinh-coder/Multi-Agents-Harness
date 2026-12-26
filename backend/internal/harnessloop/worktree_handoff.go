package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HandoffStore is the minimal store surface needed to verify that a QA_PASS folder is still the one that was checked.
type HandoffStore interface {
	GetHarnessReviewSnapshot(ctx context.Context, sessionID domain.SessionID) (store.HarnessReviewSnapshot, error)
	MarkNeedsYou(ctx context.Context, sessionID domain.SessionID, reason string, violatingFiles []string) (store.HarnessReviewState, error)
	MarkStale(ctx context.Context, sessionID domain.SessionID, currentRevision, reason string) (store.HarnessReviewState, error)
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
		store.HarnessRoundStatusLintFail,
		ReviewStatusBlockedWithEvidence:
		return true
	default:
		return false
	}
}

// VerifyWorktreeHandoff makes sure that the folder of an accepted task still is exactly what the checks saw, and returns that
// revision. The files stay uncommitted: the next task in the folder starts from them as they are.
func VerifyWorktreeHandoff(ctx context.Context, st HandoffStore, worktreePath string, sessionID domain.SessionID, ignoreGlobs []string) (string, error) {
	if st == nil {
		return "", errors.New("handoff store is required")
	}
	review, err := st.GetHarnessReviewSnapshot(ctx, sessionID)
	if err != nil {
		return "", fmt.Errorf("read review state before handoff: %w", err)
	}
	if review.State.ReviewStatus != store.HarnessReviewStatusQAPass {
		return "", errors.New(firstNonEmpty(review.State.StaleReason, review.State.NeedsYouReason, review.State.ReviewStatus, "session is not QA_PASS"))
	}
	checked := strings.TrimSpace(review.State.CurrentRevision)
	now, _, err := VerifyWorktreeRevisionWithOptions(ctx, worktreePath, checked, ignoreGlobs)
	if err == nil && checked == "" {
		err = errors.New("QA_PASS has no checked revision")
	}
	if err != nil {
		reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify worktree before handoff: %v", err), "Restore a valid git worktree and re-run", BlockerActorOwner)
		_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}
	if now != checked {
		reason := "worktree modified after QA_PASS before handoff"
		_, _ = st.MarkStale(ctx, sessionID, now, reason)
		return "", errors.New(reason)
	}
	return checked, nil
}
