package daemon

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func effectiveStudioIgnoreGlobs(pol sqlitestore.HarnessProjectPolicy) []string {
	globs := append([]string(nil), pol.IgnoreGlobs...)
	if strings.EqualFold(strings.TrimSpace(pol.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease) {
		if !harnessloop.MatchesAnyIgnoreGlob(harnessloop.HarnessLeaseRelPath, globs) {
			globs = append(globs, "Library/AntigravityBridgeV2/**")
		}
	}
	return globs
}

func resolveEffectiveProjectHarnessCommands(
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	fallbackWorktree string,
) harnessloop.ResolvedProjectHarnessCommands {
	var (
		savedLint    string
		savedTest    string
		savedRealApp string
		projectPath  = strings.TrimSpace(fallbackWorktree)
		profile      string
	)
	if store != nil && strings.TrimSpace(string(projectID)) != "" {
		if l, t, err := store.GetProjectHarnessCommands(ctx, projectID); err == nil {
			savedLint, savedTest = l, t
		}
		if r, err := store.GetProjectRealAppTestCommand(ctx, projectID); err == nil {
			savedRealApp = r
		}
		if proj, found, err := store.GetProject(ctx, string(projectID)); err == nil && found && strings.TrimSpace(proj.Path) != "" {
			if projectPath == "" {
				projectPath = strings.TrimSpace(proj.Path)
			}
		}
		pol := resolveProjectStudioPolicy(ctx, store, projectID)
		profile = pol.VerificationProfile
		if pack, ok := harnessloop.ResolveActiveDomainPack(projectPath, pol, pol.PackID); ok {
			pCopy := pack
			return harnessloop.ResolveProjectHarnessCommandsWithPack(projectPath, &pCopy, savedLint, savedTest, savedRealApp)
		}
	}
	return harnessloop.ResolveProjectHarnessCommands(projectPath, profile, savedLint, savedTest, savedRealApp)
}

func appendExecutorLayer1AndLeaseContext(
	b *strings.Builder,
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	sessionID domain.SessionID,
	worktreePath string,
	guildID string,
	allowedMCP []string,
	requiredEvidence []string,
	leaseEnvVars []string,
	studioInjectedPrompt string,
	readOnlyAudit bool,
) {
	if b == nil {
		return
	}
	injected := strings.TrimSpace(studioInjectedPrompt)
	if injected != "" {
		fmt.Fprintf(b, "\n%s\n", injected)
	}

	if store != nil && strings.TrimSpace(guildID) != "" && (len(allowedMCP) == 0 || len(requiredEvidence) == 0) {
		if g, err := store.ResolveHarnessStudioGuild(ctx, string(projectID), string(sessionID), guildID); err == nil {
			if len(allowedMCP) == 0 {
				allowedMCP, _ = harnessloop.FilterGuildMCPServers(g, nil)
			}
			if len(requiredEvidence) == 0 {
				requiredEvidence = append([]string(nil), g.RequiredEvidenceKinds...)
			}
		}
	}

	// Avoid duplicating the Layer 1 section if StudioInjectedPrompt already rendered it.
	if readOnlyAudit || strings.Contains(injected, "### Layer 1 Mandatory Real Verification & UAT") {
		// Even if readOnlyAudit or already rendered, still propagate lease env vars if missing from injected prompt.
		if len(leaseEnvVars) > 0 && !strings.Contains(injected, "### Active Workspace Lease Environment") {
			if sec := harnessloop.FormatExecutorUATPromptSection(harnessloop.ResolvedProjectHarnessCommands{}, "", nil, nil, leaseEnvVars); sec != "" {
				fmt.Fprintf(b, "\n%s\n", sec)
			}
		}
		return
	}

	pol := resolveProjectStudioPolicy(ctx, store, projectID)
	cmds := resolveEffectiveProjectHarnessCommands(ctx, store, projectID, worktreePath)
	if sec := harnessloop.FormatExecutorUATPromptSection(cmds, pol.VerificationProfile, requiredEvidence, allowedMCP, leaseEnvVars); sec != "" {
		fmt.Fprintf(b, "\n%s\n", sec)
	}
}

func sanitizeStudioPathSegment(raw string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	out := strings.Trim(b.String(), "._-")
	if out == "" {
		return "default"
	}
	return out
}

// buildStudioReleaseMergeFn constructs the Phase 6 ReleaseMergeFn for Studio DAG runs.
//   - Under IN_PLACE_BRANCH_LEASE: verifies we are on a non-protected dev branch and returns its current revision.
//   - Under WORKTREE: merges completed Phase 3 worker worktrees inside an isolated temporary integration worktree
//     on a new release branch (with UnityYAMLMerge smart pre-merge for .unity/.prefab) without ever mutating
//     Owner's primary repository working tree.
func buildStudioReleaseMergeFn(
	store *sqlite.Store,
	dataDir string,
	policy sqlitestore.HarnessProjectPolicy,
	workspaceRoot string,
	log *slog.Logger,
) func(ctx context.Context, projectID domain.ProjectID, batchID, finalRevision string, nodes []sqlitestore.HarnessProductionDAGNode) (string, error) {
	return func(ctx context.Context, projectID domain.ProjectID, batchID, finalRevision string, nodes []sqlitestore.HarnessProductionDAGNode) (string, error) {
		wsRoot := strings.TrimSpace(workspaceRoot)
		if wsRoot == "" && store != nil {
			if proj, found, err := store.GetProject(ctx, string(projectID)); err == nil && found {
				wsRoot = strings.TrimSpace(proj.Path)
			}
		}
		if wsRoot == "" {
			return finalRevision, nil
		}

		// Under IN_PLACE_BRANCH_LEASE, all Phase 3 work already resides on the leased non-protected dev branch.
		if strings.EqualFold(strings.TrimSpace(policy.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease) {
			if branch, bErr := harnessloop.ResolveCurrentGitBranch(ctx, wsRoot); bErr == nil {
				if harnessloop.IsProtectedBranch(branch, policy.ProtectedBranches) {
					return "", fmt.Errorf("%w: refusing Phase 6 release finalization on protected branch %q",
						sqlitestore.ErrHarnessProtectedBranchLease, branch)
				}
			}
			if curRev, _, revErr := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, wsRoot, policy.IgnoreGlobs); revErr == nil && curRev != "" {
				return curRev, nil
			}
			return finalRevision, nil
		}

		// WORKTREE mode: collect completed Phase 3 nodes running in distinct worker worktrees.
		type sourceWT struct {
			nodeID  string
			guildID string
			wtPath  string
			rev     string
		}
		var sources []sourceWT
		seenWT := map[string]bool{}
		cleanPrimary := filepath.Clean(wsRoot)
		for _, n := range nodes {
			if n.PhaseNo != sqlitestore.HarnessDAGPhaseNoSpecialistExec ||
				!strings.EqualFold(strings.TrimSpace(n.Status), sqlitestore.HarnessDAGNodeDone) ||
				n.SessionID == "" {
				continue
			}
			if store == nil {
				continue
			}
			sess, ok, err := store.GetSession(ctx, n.SessionID)
			if err != nil || !ok {
				continue
			}
			wt := strings.TrimSpace(sess.Metadata.WorkspacePath)
			if wt == "" {
				continue
			}
			cleanWT := filepath.Clean(wt)
			if strings.EqualFold(cleanWT, cleanPrimary) || seenWT[strings.ToLower(cleanWT)] {
				continue
			}
			seenWT[strings.ToLower(cleanWT)] = true
			sources = append(sources, sourceWT{
				nodeID:  n.ID,
				guildID: n.GuildID,
				wtPath:  cleanWT,
				rev:     strings.TrimSpace(n.HandoffRevision),
			})
		}
		if len(sources) == 0 {
			return finalRevision, nil
		}

		// Prepare each worker worktree's commit SHA (if dirty, create a handoff commit in that worker's own worktree).
		commits := make([]struct {
			src sourceWT
			sha string
		}, 0, len(sources))
		for _, src := range sources {
			sha, cErr := ensureWorkerWorktreeCommitSHA(ctx, src.wtPath, src.rev, src.nodeID, src.guildID, policy.IgnoreGlobs)
			if cErr != nil {
				return "", fmt.Errorf("prepare worktree commit for node %s (%s): %w", src.nodeID, src.wtPath, cErr)
			}
			commits = append(commits, struct {
				src sourceWT
				sha string
			}{src: src, sha: sha})
		}

		// Create an isolated integration worktree on a dedicated non-protected branch so Owner's primary checkout is untouched.
		baseRoot := filepath.Join(os.TempDir(), "ao-studio-merge")
		if strings.TrimSpace(dataDir) != "" {
			baseRoot = filepath.Join(strings.TrimSpace(dataDir), "studio-integration")
		}
		if err := os.MkdirAll(baseRoot, 0o755); err != nil {
			return "", fmt.Errorf("create integration worktree parent dir: %w", err)
		}
		shortID := uuid.NewString()[:8]
		integBranch := fmt.Sprintf("studio/release-%s-%s", sanitizeStudioPathSegment(batchID), shortID)
		integDir := filepath.Join(baseRoot, fmt.Sprintf("%s-%s-%s", sanitizeStudioPathSegment(string(projectID)), sanitizeStudioPathSegment(batchID), shortID))

		addOut, addErr := exec.CommandContext(ctx, "git", "-C", wsRoot, "worktree", "add", "-b", integBranch, integDir, "HEAD").CombinedOutput()
		if addErr != nil {
			return "", fmt.Errorf("create isolated integration worktree %s: %v (%s)", integDir, addErr, strings.TrimSpace(string(addOut)))
		}
		defer func() {
			cleanCtx := context.WithoutCancel(ctx)
			_ = exec.CommandContext(cleanCtx, "git", "-C", wsRoot, "worktree", "remove", "--force", integDir).Run()
			_ = os.RemoveAll(integDir)
		}()

		seenCommit := map[string]bool{}
		for _, item := range commits {
			if seenCommit[item.sha] {
				continue
			}
			seenCommit[item.sha] = true
			if exec.CommandContext(ctx, "git", "-C", integDir, "cat-file", "-e", item.sha+"^{commit}").Run() != nil {
				if fOut, fErr := exec.CommandContext(ctx, "git", "-C", integDir, "fetch", item.src.wtPath, item.sha).CombinedOutput(); fErr != nil {
					return "", fmt.Errorf("fetch node %s commit %s into integration worktree: %v (%s)", item.src.nodeID, item.sha, fErr, strings.TrimSpace(string(fOut)))
				}
			}
			mOut, mErr := exec.CommandContext(ctx, "git", "-C", integDir, "merge", "--no-edit", item.sha).CombinedOutput()
			if mErr != nil {
				conflicted := listConflictedFiles(ctx, integDir)
				resolvedYAML := false
				if len(conflicted) > 0 {
					allYAML := true
					for _, cf := range conflicted {
						if !isUnityYAMLAssetPath(cf) {
							allYAML = false
							break
						}
					}
					if allYAML && tryPremergeUnityYAMLConflicts(ctx, integDir, "", conflicted) == nil {
						stillConflicted := false
						for _, cf := range conflicted {
							data, rErr := os.ReadFile(filepath.Join(integDir, filepath.FromSlash(cf)))
							if rErr != nil || hasGitConflictMarkers(data) {
								stillConflicted = true
								break
							}
						}
						if !stillConflicted {
							if _, aErr := exec.CommandContext(ctx, "git", append([]string{"-C", integDir, "add", "--"}, conflicted...)...).CombinedOutput(); aErr == nil {
								if _, cErr := exec.CommandContext(ctx, "git", "-C", integDir, "commit", "--no-edit").CombinedOutput(); cErr == nil {
									resolvedYAML = true
								}
							}
						}
					}
				}
				if !resolvedYAML {
					_ = exec.CommandContext(ctx, "git", "-C", integDir, "merge", "--abort").Run()
					return "", fmt.Errorf("phase 6 release merge conflict on node %s (%s) commit %s (files: %s): %s",
						item.src.nodeID, item.src.guildID, item.sha, strings.Join(conflicted, ", "), strings.TrimSpace(string(mOut)))
				}
			}
		}

		headOut, headErr := exec.CommandContext(ctx, "git", "-C", integDir, "rev-parse", "HEAD").CombinedOutput()
		if headErr != nil {
			return "", fmt.Errorf("read merged integration HEAD: %v (%s)", headErr, strings.TrimSpace(string(headOut)))
		}
		mergedSHA := strings.TrimSpace(string(headOut))
		if log != nil {
			log.Info("studio DAG Phase 6 isolated integration merge completed",
				"projectId", projectID,
				"batchId", batchID,
				"branch", integBranch,
				"mergedSha", mergedSHA,
				"mergedNodes", len(commits),
			)
		}
		return cmp.Or(mergedSHA, finalRevision), nil
	}
}

func ensureWorkerWorktreeCommitSHA(ctx context.Context, wtPath, rev, nodeID, guildID string, ignoreGlobs []string) (string, error) {
	if rev != "" && !strings.HasPrefix(rev, "snap:") {
		if exec.CommandContext(ctx, "git", "-C", wtPath, "cat-file", "-e", rev+"^{commit}").Run() == nil {
			return rev, nil
		}
	}
	statusOut, err := exec.CommandContext(ctx, "git", "-C", wtPath, "status", "--porcelain").CombinedOutput()
	if err != nil {
		return "", errors.Errorf("git status %s: %v (%s)", wtPath, err, strings.TrimSpace(string(statusOut)))
	}
	if strings.TrimSpace(string(statusOut)) != "" {
		changed, lErr := harnessloop.ListWorktreeChangedFilesWithOptions(ctx, wtPath, "HEAD", ignoreGlobs)
		if lErr != nil {
			return "", lErr
		}
		if len(changed) > 0 {
			args := append([]string{"-C", wtPath, "add", "-A", "--"}, changed...)
			if aOut, aErr := exec.CommandContext(ctx, "git", args...).CombinedOutput(); aErr != nil {
				return "", errors.Errorf("git add worker changes %s: %v (%s)", wtPath, aErr, strings.TrimSpace(string(aOut)))
			}
			msg := fmt.Sprintf("studio(%s): handoff %s", cmp.Or(guildID, "worker"), nodeID)
			cArgs := []string{"-C", wtPath, "-c", "user.name=Multi-Agents-Harness", "-c", "user.email=harness@local", "commit", "-m", msg}
			if cOut, cErr := exec.CommandContext(ctx, "git", cArgs...).CombinedOutput(); cErr != nil {
				if !strings.Contains(strings.ToLower(string(cOut)), "nothing to commit") {
					return "", errors.Errorf("git commit worker handoff %s: %v (%s)", wtPath, cErr, strings.TrimSpace(string(cOut)))
				}
			}
		}
	}
	headOut, headErr := exec.CommandContext(ctx, "git", "-C", wtPath, "rev-parse", "HEAD").CombinedOutput()
	if headErr != nil {
		return "", errors.Errorf("git rev-parse HEAD %s: %v (%s)", wtPath, headErr, strings.TrimSpace(string(headOut)))
	}
	return strings.TrimSpace(string(headOut)), nil
}
