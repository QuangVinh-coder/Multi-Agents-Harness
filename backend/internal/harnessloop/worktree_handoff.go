package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type handoffTestHooks struct {
	beforeCommitTree func(ctx context.Context, worktreePath string) error
	beforeUpdateRef  func(ctx context.Context, worktreePath, newCommit string) error
	afterUpdateRef   func(ctx context.Context, worktreePath, newCommit string) error
}

var errHandoffHeadMoved = errors.New("worktree HEAD moved concurrently before handoff ref update")

// HandoffCheckpointStore is the minimal store surface needed to verify a QA_PASS worktree
// and commit its verified snapshot tree for shared-worktree or integration handoff.
type HandoffCheckpointStore interface {
	GetHarnessReviewSnapshot(ctx context.Context, sessionID domain.SessionID) (store.HarnessReviewSnapshot, error)
	GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, error)
	MarkNeedsYou(ctx context.Context, sessionID domain.SessionID, reason string, violatingFiles []string) (store.HarnessReviewState, error)
	MarkStale(ctx context.Context, sessionID domain.SessionID, currentRevision, reason string) (store.HarnessReviewState, error)
	MarkHarnessCheckpointRevision(ctx context.Context, sessionID domain.SessionID, revision string) error
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func nonSnapRevision(rev string) string {
	trimmed := strings.TrimSpace(rev)
	if trimmed == "" || strings.HasPrefix(trimmed, "snap:") {
		return ""
	}
	return trimmed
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

// VerifyAndCheckpointWorktreeHandoff verifies that sessionID is still QA_PASS on approvedRev,
// re-checks Grant AllowedFiles scope against the exact tree SHA, commits a dirty snapshot tree
// atomically via git commit-tree + update-ref, and records the checkpoint commit SHA in SQLite.
func VerifyAndCheckpointWorktreeHandoff(
	ctx context.Context,
	st HandoffCheckpointStore,
	worktreePath string,
	sessionID domain.SessionID,
	approvedRev string,
	diffOpts DiffScopeOptions,
	allowCommittedSnapRecovery bool,
	hooks *handoffTestHooks,
) (string, error) {
	if st == nil {
		return "", errors.New("handoff checkpoint store is required")
	}
	revSnap, rErr := st.GetHarnessReviewSnapshot(ctx, sessionID)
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
		_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}

	trimmedPath := strings.TrimSpace(worktreePath)
	if trimmedPath == "" {
		reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify worktree before handoff: %v: worktree path is required", ErrWorktreeMissing), "Restore session worktree path and re-run", BlockerActorOwner)
		_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}
	info, statErr := os.Stat(trimmedPath)
	if statErr != nil || !info.IsDir() {
		rawReason := fmt.Sprintf("cannot verify worktree before handoff: %v", ErrWorktreeMissing)
		if statErr != nil {
			rawReason = fmt.Sprintf("cannot verify worktree before handoff: %v: %v", ErrWorktreeMissing, statErr)
		}
		reason := FormatStructuredBlocker(BlockerStepQA, rawReason, "Restore session worktree directory and re-run", BlockerActorOwner)
		_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}

	wtSnap, snapErr := captureWorktreeSnapshotWithOptions(ctx, trimmedPath, diffOpts.IgnoreGlobs)
	if snapErr != nil {
		reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify worktree before handoff: %v", snapErr), "Restore valid git worktree and re-run", BlockerActorOwner)
		_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}

	recoveredCommit := false
	if wtSnap.Revision != expectedRev {
		if allowCommittedSnapRecovery && !wtSnap.Dirty && strings.HasPrefix(expectedRev, "snap:") {
			matched, recErr := isCommittedHandoffForSnap(ctx, trimmedPath, sessionID, expectedRev, wtSnap)
			if recErr != nil {
				reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify committed handoff before recovery: %v", recErr), "Verify git worktree commit history and re-run", BlockerActorOwner)
				_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
				return "", errors.New(reason)
			}
			if matched {
				recoveredCommit = true
			}
		}
		if !recoveredCommit {
			reason := "worktree modified after QA_PASS before handoff"
			_, _ = st.MarkStale(ctx, sessionID, wtSnap.Revision, reason)
			return "", errors.New(reason)
		}
	}

	if grant, gErr := st.GetHarnessGrant(ctx, sessionID); gErr == nil && strings.TrimSpace(grant.Scope) != "" {
		diffRes, diffErr := EnforceTreeDiffScopeWithOptions(ctx, trimmedPath, grant.BaseRevision, wtSnap.TreeSHA, grant.Scope, diffOpts)
		if errors.Is(diffErr, ErrScopeViolation) {
			reason := FormatStructuredBlocker(BlockerStepGrant, diffErr.Error(), "Revert out-of-scope files or expand Grant AllowedFiles scope and resume", BlockerActorOwner)
			_, _ = st.MarkNeedsYou(ctx, sessionID, reason, diffRes.ViolatingFiles)
			return "", fmt.Errorf("[%s] %w; Revert out-of-scope files or expand Grant AllowedFiles scope and resume · Xử lý: %s", BlockerStepGrant, diffErr, BlockerActorOwner)
		}
		if diffErr != nil {
			reason := FormatStructuredBlocker(BlockerStepGrant, fmt.Sprintf("cannot verify grant scope before handoff: %v", diffErr), "Verify Grant base revision and git worktree, then resume", BlockerActorOwner)
			_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
			return "", errors.New(reason)
		}
	}

	curRev := wtSnap.HeadSHA
	if wtSnap.Dirty {
		committedRev, hErr := commitVerifiedSnapshotTree(ctx, trimmedPath, sessionID, wtSnap, hooks)
		if hErr != nil {
			if errors.Is(hErr, errHandoffHeadMoved) {
				actualRev, _, revErr := ComputeWorktreeRevisionWithOptions(ctx, trimmedPath, diffOpts.IgnoreGlobs)
				if revErr != nil {
					actualRev = wtSnap.Revision
				}
				reason := "worktree HEAD moved after QA_PASS before handoff"
				_, _ = st.MarkStale(ctx, sessionID, actualRev, reason)
				return "", errors.New(reason)
			}
			return "", fmt.Errorf("checkpoint worktree handoff failed: %w", hErr)
		}
		curRev = committedRev
	} else if recoveredCommit {
		if _, resetErr := runGitCommand(ctx, trimmedPath, "reset", "--mixed", "--quiet", curRev); resetErr != nil {
			reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("sync git index after handoff recovery: %v", resetErr), "Inspect git index in worktree and resume", BlockerActorOwner)
			_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
			return "", errors.New(reason)
		}
	}
	if curRev == "" {
		return "", errors.New("checkpoint worktree handoff produced empty commit revision")
	}

	postRev, dirty, postErr := ComputeWorktreeRevisionWithOptions(ctx, trimmedPath, diffOpts.IgnoreGlobs)
	if postErr != nil {
		reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("cannot verify worktree after handoff commit: %v", postErr), "Restore valid git worktree and resume", BlockerActorOwner)
		_, _ = st.MarkNeedsYou(ctx, sessionID, reason, nil)
		return "", errors.New(reason)
	}
	if dirty || postRev != curRev {
		reason := "worktree modified during checkpoint handoff"
		_, _ = st.MarkStale(ctx, sessionID, postRev, reason)
		return "", errors.New(reason)
	}

	if cpErr := st.MarkHarnessCheckpointRevision(ctx, sessionID, curRev); cpErr != nil {
		return "", fmt.Errorf("record checkpoint revision failed: %w", cpErr)
	}
	return curRev, nil
}
