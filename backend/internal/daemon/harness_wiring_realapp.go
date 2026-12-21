package daemon

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
)

type harnessRealAppRunner func(
	ctx context.Context,
	worktreePath, lintCmd, testCmd string,
	envOverrides []string,
	timeout time.Duration,
	onStart func(pid int),
) (harnessloop.LintTestResult, error)

func buildHarnessVerifyQARealAppFn(store *sqlite.Store, dataDirs ...string) func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
	return buildHarnessVerifyQARealAppFnWithRunner(store, harnessloop.RunLintTestWithEnv, dataDirs...)
}

func buildHarnessVerifyQARealAppFnWithRunner(store *sqlite.Store, runFn harnessRealAppRunner, dataDirs ...string) func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
	if runFn == nil {
		runFn = harnessloop.RunLintTestWithEnv
	}
	var configuredDataDir string
	if len(dataDirs) > 0 {
		configuredDataDir = strings.TrimSpace(dataDirs[0])
	}
	var (
		projectLocksMu sync.Mutex
		projectLocks   = make(map[domain.ProjectID]chan struct{})
	)
	acquireProjectLock := func(ctx context.Context, projectID domain.ProjectID) (func(), error) {
		projectLocksMu.Lock()
		sem, ok := projectLocks[projectID]
		if !ok {
			sem = make(chan struct{}, 1)
			projectLocks[projectID] = sem
		}
		projectLocksMu.Unlock()
		select {
		case sem <- struct{}{}:
			return func() { <-sem }, nil
		case <-ctx.Done():
			return nil, fmt.Errorf("wait for project %s real-app verification lock: %w", projectID, ctx.Err())
		}
	}

	return func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
		var (
			sess       domain.SessionRecord
			realAppCmd string
			baseRev    string
		)
		if store != nil {
			if grant, gErr := store.GetHarnessGrant(ctx, req.SessionID); gErr == nil {
				baseRev = strings.TrimSpace(grant.BaseRevision)
			}
			if s, found, sErr := store.GetSession(ctx, req.SessionID); sErr == nil && found {
				sess = s
				if cmd, cmdErr := store.GetProjectRealAppTestCommand(ctx, sess.ProjectID); cmdErr == nil {
					realAppCmd = strings.TrimSpace(cmd)
				}
			}
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		pol.IgnoreGlobs = effectiveStudioIgnoreGlobs(pol)
		profile := cmp.Or(strings.TrimSpace(req.VerificationProfile), pol.VerificationProfile)
		if realAppCmd == "" {
			resolvedCmds := resolveEffectiveProjectHarnessCommands(ctx, store, sess.ProjectID, req.WorktreePath)
			realAppCmd = strings.TrimSpace(resolvedCmds.RealAppTestCmd)
		}
		var (
			changed []string
			err     error
		)
		if strings.TrimSpace(req.BaseTreeSHA) != "" {
			changed, err = harnessloop.ListWorktreeChangedFilesAgainstTreeWithOptions(ctx, req.WorktreePath, req.BaseTreeSHA, pol.IgnoreGlobs)
		} else {
			changed, err = harnessloop.ListWorktreeChangedFilesWithOptions(ctx, req.WorktreePath, baseRev, pol.IgnoreGlobs)
		}
		if err != nil {
			return err
		}
		if len(changed) == 0 {
			return nil
		}
		needsRealApp := needsRealAppForProfile(profile, changed)
		if !needsRealApp && realAppCmd == "" {
			return nil
		}
		if strings.TrimSpace(req.QARoundID) == "" || strings.TrimSpace(req.Revision) == "" {
			return fmt.Errorf("missing qaRoundId or revision for daemon real-app verification")
		}
		if store == nil {
			return fmt.Errorf("store unavailable to resolve project real-app test command")
		}
		if sess.ID == "" {
			s, found, sErr := store.GetSession(ctx, req.SessionID)
			if sErr != nil || !found {
				return fmt.Errorf("session not found for real-app verification")
			}
			sess = s
		}
		if realAppCmd == "" {
			cmd, cmdErr := store.GetProjectRealAppTestCommand(ctx, sess.ProjectID)
			if cmdErr != nil || strings.TrimSpace(cmd) == "" {
				return fmt.Errorf("%w for daemon real-app verification", harnessloop.ErrMissingRealAppTestCmd)
			}
			realAppCmd = strings.TrimSpace(cmd)
		}
		unlock, lockErr := acquireProjectLock(ctx, sess.ProjectID)
		if lockErr != nil {
			return lockErr
		}
		defer unlock()

		if _, drifted, rErr := harnessloop.VerifyWorktreeRevisionWithOptions(ctx, req.WorktreePath, req.Revision, pol.IgnoreGlobs); rErr != nil {
			return fmt.Errorf("verify revision before real-app test: %w", rErr)
		} else if drifted {
			return fmt.Errorf("worktree revision drifted during daemon real-app verification")
		}
		tmpDataDir, mkErr := os.MkdirTemp("", "ao-qa-realapp-*")
		if mkErr != nil {
			return fmt.Errorf("create isolated temp data dir for real-app test: %w", mkErr)
		}
		defer os.RemoveAll(tmpDataDir)

		effectiveRunID := strings.TrimSpace(req.RunID)
		if effectiveRunID == "" {
			if snap, snapErr := store.GetHarnessReviewSnapshot(ctx, req.SessionID); snapErr == nil {
				effectiveRunID = strings.TrimSpace(snap.State.ActiveRunID)
			}
		}
		if effectiveRunID == "" {
			effectiveRunID = strings.TrimSpace(req.QARoundID)
		}
		evidenceDir, evDirErr := prepareHarnessRunnerEvidenceDir(configuredDataDir, sess.ProjectID, effectiveRunID)
		if evDirErr != nil {
			return fmt.Errorf("create harness runner evidence dir: %w", evDirErr)
		}

		isoEnv := []string{
			"AO_DATA_DIR=" + tmpDataDir,
			"AO_RUN_FILE=" + filepath.Join(tmpDataDir, "running.json"),
			"HARNESS_DATA_DIR=" + tmpDataDir,
			envHarnessEvidenceDir + "=" + evidenceDir,
			envHarnessRevision + "=" + strings.TrimSpace(req.Revision),
		}
		var cleanupDevVars func()
		if proj, projFound, pErr := store.GetProject(ctx, string(sess.ProjectID)); pErr == nil && projFound && strings.TrimSpace(proj.Path) != "" {
			cleanupDevVars = hydrateGitignoredDevVars(ctx, proj.Path, req.WorktreePath)
		}
		realAppTimeout := harnessloop.ProfileStageTimeout(profile, harnessloop.WatchdogRoleRealAppUAT)
		if realAppTimeout <= 0 {
			realAppTimeout = 5 * time.Minute
		}
		startedAt := time.Now()
		testRes, runErr := runFn(ctx, req.WorktreePath, "", realAppCmd, isoEnv, realAppTimeout, nil)
		elapsed := time.Since(startedAt)
		if cleanupDevVars != nil {
			cleanupDevVars()
		}
		if runErr != nil {
			return fmt.Errorf("daemon real-app test execution failed: %w", runErr)
		}

		_, captureErr := captureHarnessRunnerEvidenceArtifacts(
			ctx, store, sess.ProjectID, req.SessionID, effectiveRunID, req.QARoundID,
			req.GuildID, req.Revision, profile, evidenceDir, realAppCmd, testRes, elapsed,
		)
		if !testRes.Passed {
			statusDetail := "non-zero exit status"
			switch {
			case testRes.TimedOut:
				statusDetail = fmt.Sprintf("timed out after %s", realAppTimeout)
			case testRes.Killed:
				statusDetail = "killed before completion"
			}
			outTail := strings.TrimSpace(testRes.Output)
			if len(outTail) > 500 {
				outTail = outTail[len(outTail)-500:]
			}
			if outTail != "" {
				return fmt.Errorf("daemon real-app test failed (%s) for round %s revision %s: %s", statusDetail, req.QARoundID, req.Revision, outTail)
			}
			return fmt.Errorf("daemon real-app test failed (%s) for round %s revision %s", statusDetail, req.QARoundID, req.Revision)
		}
		if captureErr != nil {
			return fmt.Errorf("capture harness runner evidence artifacts: %w", captureErr)
		}
		if _, drifted, rErr := harnessloop.VerifyWorktreeRevisionWithOptions(ctx, req.WorktreePath, req.Revision, pol.IgnoreGlobs); rErr != nil {
			return fmt.Errorf("verify revision after real-app test: %w", rErr)
		} else if drifted {
			return fmt.Errorf("worktree revision drifted after daemon real-app verification")
		}
		if recErr := store.RecordHarnessRealAppVerification(ctx, req.SessionID, req.QARoundID, req.Revision); recErr != nil {
			return fmt.Errorf("record daemon real-app verification: %w", recErr)
		}
		return nil
	}
}

// hydrateGitignoredDevVars temporarily copies gitignored .dev.vars files from the project's
// main repo root into a worktree before running real_app_test_cmd, returning a cleanup closure.
func hydrateGitignoredDevVars(ctx context.Context, projectRoot, worktreePath string) func() {
	srcRoot := filepath.Clean(strings.TrimSpace(projectRoot))
	dstRoot := filepath.Clean(strings.TrimSpace(worktreePath))
	if srcRoot == "" || dstRoot == "" || strings.EqualFold(srcRoot, dstRoot) {
		return nil
	}
	var created []string
	_ = filepath.WalkDir(srcRoot, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, relErr := filepath.Rel(srcRoot, p)
		if relErr != nil || rel == "." {
			return nil
		}
		depth := strings.Count(filepath.ToSlash(rel), "/")
		if d.IsDir() {
			name := strings.ToLower(d.Name())
			if depth >= 3 || name == ".git" || name == "node_modules" || name == "target" || name == "dist" || name == ".wrangler" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.EqualFold(d.Name(), ".dev.vars") {
			return nil
		}
		dstPath := filepath.Join(dstRoot, rel)
		if _, statErr := os.Stat(dstPath); statErr == nil {
			return nil
		}
		// Only hydrate if the destination path is gitignored in the worktree.
		if exec.CommandContext(ctx, "git", "-C", dstRoot, "check-ignore", "-q", filepath.ToSlash(rel)).Run() != nil {
			return nil
		}
		if _, parentErr := os.Stat(filepath.Dir(dstPath)); parentErr != nil {
			return nil
		}
		data, readErr := os.ReadFile(p)
		if readErr != nil {
			return nil
		}
		if writeErr := os.WriteFile(dstPath, data, 0o600); writeErr == nil {
			created = append(created, dstPath)
		}
		return nil
	})
	if len(created) == 0 {
		return nil
	}
	return func() {
		for _, p := range created {
			_ = os.Remove(p)
		}
	}
}
