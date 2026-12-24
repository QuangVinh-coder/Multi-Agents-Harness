package daemon

import (
	"context"
	"fmt"
	"log/slog"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func resolveMergeSnapshotForProject(ctx context.Context, store *sqlite.Store, projectID domain.ProjectID) (sqlitestore.HarnessFullAutoSnapshot, error) {
	legacySnap, legacyErr := store.GetLatestHarnessFullAutoSnapshot(ctx, projectID)
	runs, uErr := store.ListHarnessUnifiedRuns(ctx, projectID, 5)
	if uErr == nil {
		for _, r := range runs {
			if r.Preset != sqlitestore.HarnessUnifiedPresetQuick {
				continue
			}
			dagSnap, dErr := store.GetHarnessProductionDAGSnapshot(ctx, projectID, r.BatchID)
			if dErr != nil {
				break
			}
			unifiedSnap := harnessloop.ProjectUnifiedRunToFullAutoSnapshot(r, dagSnap.Nodes, "", 0, nil)
			if legacyErr != nil || legacySnap.Run == nil {
				return unifiedSnap, nil
			}
			if r.Status == sqlitestore.HarnessUnifiedStatusRunning || r.Status == sqlitestore.HarnessUnifiedStatusStopping || !r.StartedAt.Before(legacySnap.Run.StartedAt) {
				return unifiedSnap, nil
			}
			break
		}
	}
	return legacySnap, legacyErr
}

func buildHarnessMergeBranchesFn(store *sqlite.Store, log *slog.Logger, resolution ...harnessMergeResolution) func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string) error {
	return func(ctx context.Context, projectID domain.ProjectID, _ []string) error {
		if store == nil {
			return nil
		}
		snap, err := resolveMergeSnapshotForProject(ctx, store, projectID)
		if err != nil || snap.Run == nil {
			return err
		}
		var targetWT string
		var integrationSessionID domain.SessionID
		locked := len(resolution) > 0
		for _, it := range snap.Items {
			if it.IsIntegration {
				integrationSessionID = it.SessionID
				if strings.TrimSpace(it.WorktreePath) != "" {
					targetWT = filepath.Clean(strings.TrimSpace(it.WorktreePath))
				}
				break
			}
		}
		if locked && (integrationSessionID != resolution[0].request.SessionID || targetWT != filepath.Clean(resolution[0].request.WorktreePath)) {
			return errors.New("integration target changed after acquiring the worktree lock")
		}
		if locked && harnessloop.IsReadOnlyAuditScope(resolution[0].request.Scope) {
			return errors.New("integration merge requires a writable Grant")
		}
		if targetWT == "" {
			reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, fmt.Sprintf("integration target worktree not found for project %s", projectID), "Ensure the integration session has a valid worktree and resume", harnessloop.BlockerActorOwner)
			if !locked && integrationSessionID != "" {
				_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, nil)
			}
			return fmt.Errorf("%s", reason)
		}
		statusCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "status", "--porcelain")
		statusOut, sErr := statusCmd.CombinedOutput()
		if sErr != nil {
			reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, fmt.Sprintf("cannot inspect integration worktree %s before merge: %v (%s)", targetWT, sErr, strings.TrimSpace(string(statusOut))), "Restore git worktree health and resume", harnessloop.BlockerActorOwner)
			if !locked && integrationSessionID != "" {
				_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, nil)
			}
			return fmt.Errorf("%s", reason)
		}
		if strings.TrimSpace(string(statusOut)) != "" {
			reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, fmt.Sprintf("integration worktree %s has uncommitted changes; clean or commit before merging completed branches", targetWT), "Clean or commit uncommitted changes in the integration worktree and resume", harnessloop.BlockerActorOwner)
			if !locked && integrationSessionID != "" {
				_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, nil)
			}
			return fmt.Errorf("%s", reason)
		}
		headCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "rev-parse", "HEAD")
		headOut, hErr := headCmd.CombinedOutput()
		if hErr != nil {
			reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, fmt.Sprintf("cannot resolve integration worktree HEAD %s: %v (%s)", targetWT, hErr, strings.TrimSpace(string(headOut))), "Ensure integration worktree has a valid HEAD commit and resume", harnessloop.BlockerActorOwner)
			if !locked && integrationSessionID != "" {
				_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, nil)
			}
			return fmt.Errorf("%s", reason)
		}
		preMergeHEAD := strings.TrimSpace(string(headOut))
		rollbackToPreMergeHEAD := func() error {
			resetCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "reset", "--keep", preMergeHEAD)
			if resetOut, rErr := resetCmd.CombinedOutput(); rErr != nil {
				return fmt.Errorf("reset %s to pre-merge HEAD %s failed: %v (%s)", targetWT, preMergeHEAD, rErr, strings.TrimSpace(string(resetOut)))
			}
			return nil
		}

		policy := resolveProjectStudioPolicy(ctx, store, projectID)
		acceptedByFolder := map[string][]string{}
		for _, it := range snap.Items {
			if !it.IsIntegration && it.Status == sqlitestore.FullAutoItemDone {
				folder := filepath.Clean(strings.TrimSpace(it.WorktreePath))
				acceptedByFolder[folder] = append(acceptedByFolder[folder], strings.TrimSpace(it.HandoffRevision))
			}
		}
		seenCommits := map[string]struct{}{}
		mergedAny := false
		attemptsRemaining := 2
		for _, it := range snap.Items {
			if locked && resolution[0].request.ShouldStop != nil && resolution[0].request.ShouldStop() {
				return harnessloop.ErrCutoffReached
			}
			if it.IsIntegration || it.Status != sqlitestore.FullAutoItemDone {
				continue
			}
			wt := strings.TrimSpace(it.WorktreePath)
			if wt == "" {
				continue
			}
			wt = filepath.Clean(wt)
			if wt == targetWT {
				continue
			}
			commitSHA := strings.TrimSpace(it.HandoffRevision)
			if commitSHA == "" {
				if mergedAny {
					_ = rollbackToPreMergeHEAD()
				}
				return fmt.Errorf("handoff revision is empty for completed item %s (%s)", it.SessionID, wt)
			}
			if strings.HasPrefix(commitSHA, "snap:") {
				object, oErr := harnessloop.HandoffCommitObject(ctx, wt, commitSHA, acceptedByFolder[wt], policy)
				if oErr != nil {
					if mergedAny {
						_ = rollbackToPreMergeHEAD()
					}
					return fmt.Errorf("accepted work of item %s (%s) cannot be merged: %w", it.SessionID, wt, oErr)
				}
				if object == "" {
					continue
				}
				commitSHA = object
			}
			catCmd := exec.CommandContext(ctx, "git", "-C", wt, "cat-file", "-e", commitSHA+"^{commit}")
			if out, cErr := catCmd.CombinedOutput(); cErr != nil {
				if mergedAny {
					_ = rollbackToPreMergeHEAD()
				}
				return fmt.Errorf("invalid handoff revision %q for item %s (%s): %v (%s)", commitSHA, it.SessionID, wt, cErr, strings.TrimSpace(string(out)))
			}
			if _, ok := seenCommits[commitSHA]; ok {
				continue
			}
			seenCommits[commitSHA] = struct{}{}
			if targetCatErr := exec.CommandContext(ctx, "git", "-C", targetWT, "cat-file", "-e", commitSHA+"^{commit}").Run(); targetCatErr != nil {
				fetchCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "fetch", wt, commitSHA)
				if out, fErr := fetchCmd.CombinedOutput(); fErr != nil {
					if mergedAny {
						_ = rollbackToPreMergeHEAD()
					}
					return fmt.Errorf("fetch %s (%s) into %s failed: %v (%s)", wt, commitSHA, targetWT, fErr, strings.TrimSpace(string(out)))
				}
			}
			branchName := resolveMergeSourceBranch(ctx, store, it.SessionID, wt)
			mergeCmd := exec.CommandContext(ctx, "git", "-C", targetWT, "merge", "--no-edit", commitSHA)
			if out, mErr := mergeCmd.CombinedOutput(); mErr != nil {
				conflictedFiles := listConflictedFiles(ctx, targetWT)
				reason := formatMergeConflictReason(branchName, it.SessionID, commitSHA, conflictedFiles, string(out), mErr)
				var resolveErr error
				if locked && resolution[0].runExecutor != nil && len(conflictedFiles) > 0 {
					var abortSafe bool
					abortSafe, resolveErr = resolveHarnessMergeConflict(ctx, resolution[0], commitSHA, &attemptsRemaining)
					if resolveErr == nil {
						mergedAny = true
						continue
					}
					if !abortSafe {
						return fmt.Errorf("%s; preserving integration changes for inspection: %w", reason, resolveErr)
					}
					reason = fmt.Sprintf("%s; %v", reason, resolveErr)
				}
				_ = exec.CommandContext(ctx, "git", "-C", targetWT, "merge", "--abort").Run()
				if rErr := rollbackToPreMergeHEAD(); rErr != nil {
					reason = fmt.Sprintf("%s; rollback error: %v", reason, rErr)
				} else if errors.Is(resolveErr, harnessloop.ErrCutoffReached) {
					return resolveErr
				}
				if !locked && integrationSessionID != "" {
					_, _ = store.MarkNeedsYou(ctx, integrationSessionID, reason, conflictedFiles)
				}
				return fmt.Errorf("%s", reason)
			}
			mergedAny = true
			if log != nil {
				log.Info("harness full auto merged handoff revision", "projectId", projectID, "sessionId", it.SessionID, "branch", branchName, "source", wt, "commit", commitSHA, "target", targetWT)
			}
		}
		return nil
	}
}

func resolveMergeSourceBranch(ctx context.Context, store *sqlite.Store, sessionID domain.SessionID, wt string) string {
	if store != nil {
		if sess, found, err := store.GetSession(ctx, sessionID); err == nil && found {
			if branch := strings.TrimSpace(sess.Metadata.Branch); branch != "" {
				return branch
			}
		}
	}
	cmd := exec.CommandContext(ctx, "git", "-C", wt, "rev-parse", "--abbrev-ref", "HEAD")
	if out, err := cmd.CombinedOutput(); err == nil {
		branch := strings.TrimSpace(string(out))
		if branch != "" && branch != "HEAD" {
			return branch
		}
	}
	return ""
}

func listConflictedFiles(ctx context.Context, worktreePath string) []string {
	diffCmd := exec.CommandContext(ctx, "git", "-C", worktreePath, "diff", "--name-only", "--diff-filter=U")
	if out, err := diffCmd.CombinedOutput(); err == nil {
		if files := splitNonEmptyUniqueLines(string(out)); len(files) > 0 {
			return files
		}
	}
	statusCmd := exec.CommandContext(ctx, "git", "-C", worktreePath, "status", "--porcelain")
	out, err := statusCmd.CombinedOutput()
	if err != nil {
		return nil
	}
	return parsePorcelainConflictedPaths(string(out))
}

func splitNonEmptyUniqueLines(raw string) []string {
	seen := map[string]struct{}{}
	var out []string
	for _, line := range strings.Split(raw, "\n") {
		clean := strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if clean == "" {
			continue
		}
		if _, ok := seen[clean]; ok {
			continue
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	return out
}

func parsePorcelainConflictedPaths(raw string) []string {
	var unmerged []string
	var fallback []string
	seenUnmerged := map[string]struct{}{}
	seenFallback := map[string]struct{}{}
	for _, rawLine := range strings.Split(raw, "\n") {
		line := strings.TrimSuffix(rawLine, "\r")
		if len(line) < 4 || strings.TrimSpace(line) == "" {
			continue
		}
		code := line[:2]
		path := strings.TrimSpace(line[3:])
		if idx := strings.Index(path, " -> "); idx >= 0 {
			path = strings.TrimSpace(path[idx+4:])
		}
		path = strings.Trim(path, "\"")
		if path == "" {
			continue
		}
		if _, ok := seenFallback[path]; !ok {
			seenFallback[path] = struct{}{}
			fallback = append(fallback, path)
		}
		switch code {
		case "DD", "AU", "UD", "UA", "DU", "AA", "UU":
			if _, ok := seenUnmerged[path]; !ok {
				seenUnmerged[path] = struct{}{}
				unmerged = append(unmerged, path)
			}
		}
	}
	if len(unmerged) > 0 {
		return unmerged
	}
	return fallback
}

func formatMergeConflictReason(branchName string, sessionID domain.SessionID, commitSHA string, conflictedFiles []string, mergeOut string, mergeErr error) string {
	targetDesc := fmt.Sprintf("session %s", sessionID)
	if branchName != "" {
		targetDesc = fmt.Sprintf("branch %s (session %s)", branchName, sessionID)
	}
	var raw string
	if len(conflictedFiles) > 0 {
		raw = fmt.Sprintf("merge conflict merging %s commit %s into integration worktree; conflicting files: %s", targetDesc, commitSHA, strings.Join(conflictedFiles, ", "))
	} else {
		detail := strings.TrimSpace(mergeOut)
		if detail == "" && mergeErr != nil {
			detail = mergeErr.Error()
		}
		raw = fmt.Sprintf("merge conflict merging %s commit %s into integration worktree: %s", targetDesc, commitSHA, detail)
	}
	return harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepMerge, raw, "Resolve conflicts on the conflicting branch or integration worktree and resume", harnessloop.BlockerActorOwner)
}
