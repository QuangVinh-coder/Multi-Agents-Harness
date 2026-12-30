package daemon

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
)

type harnessRealAppRunner func(
	ctx context.Context,
	worktreePath, lintCmd, testCmd string,
	envOverrides []string,
	timeout time.Duration,
	onStart func(pid int),
) (harnessloop.LintTestResult, error)

// buildHarnessVerifyQARealAppFn selects the real pack-aware runner for QA approval.
func buildHarnessVerifyQARealAppFn(store *sqlite.Store, dataDirs ...string) func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
	return buildHarnessVerifyQARealAppFnWithRunner(store, nil, dataDirs...)
}

// buildHarnessVerifyQARealAppFnWithRunner returns the daemon-side real-app verification callback run before independent
// review or on a direct QA submission without a previous check. When changed files require real-app verification or a project real_app_test_cmd is configured, it
// runs the command inside an isolated temp data directory with an allowlisted environment, captures harness_runner
// evidence, checks for worktree drift before and after execution, and records the verified round and revision in SQLite.
//
// WARNING: Keep the per-project lock around the entire run so two sessions never collide on local ports or data, and
// never record verification when the command fails, artifacts fail redaction/capture, or the worktree revision drifts.
func buildHarnessVerifyQARealAppFnWithRunner(store *sqlite.Store, runFn harnessRealAppRunner, dataDirs ...string) func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
	var configuredDataDir string
	if len(dataDirs) > 0 {
		configuredDataDir = strings.TrimSpace(dataDirs[0])
	}
	return func(ctx context.Context, req harnessloop.QARequest, res harnessloop.QAResult) error {
		var (
			sess    domain.SessionRecord
			baseRev string
		)
		if store != nil {
			if grant, gErr := store.GetHarnessGrant(ctx, req.SessionID); gErr == nil {
				baseRev = strings.TrimSpace(grant.BaseRevision)
			}
			if s, found, sErr := store.GetSession(ctx, req.SessionID); sErr == nil && found {
				sess = s
			}
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		profile := cmp.Or(strings.TrimSpace(req.VerificationProfile), pol.VerificationProfile)
		packID := req.PackID
		if packID == "" {
			packID = sessionCommandPack(ctx, store, sess.ProjectID, req.SessionID)
		}
		pol.IgnoreGlobs = harnessloop.EffectiveIgnoreGlobs(req.WorktreePath, pol, packID)
		commands := resolveEffectiveProjectHarnessCommands(ctx, store, sess.ProjectID, req.WorktreePath, cmp.Or(packID, pol.PackID))
		realAppCommand := strings.TrimSpace(commands.RealAppTestCmd)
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
		if len(changed) == 0 && realAppCommand == "" {
			return nil
		}
		needsRealApp := needsRealAppForProfile(profile, changed)
		if !needsRealApp && realAppCommand == "" {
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
		if realAppCommand == "" {
			return errors.Errorf("%w for daemon real-app verification", harnessloop.ErrMissingRealAppTestCmd)
		}
		unlock, lockError := acquireProjectVerificationLock(ctx, sess.ProjectID)
		if lockError != nil {
			return lockError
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

		// WARNING: A separate empty folder keeps pack reports and older repairs
		// out of the real-app capture, which infers artifact kinds from filenames.
		entries, listError := os.ReadDir(evidenceDir)
		if listError != nil {
			return listError
		}
		if len(entries) != 0 {
			evidenceDir, evDirErr = os.MkdirTemp(evidenceDir, "realapp-")
			if evDirErr != nil {
				return evDirErr
			}
		}
		isoEnv := []string{
			"AO_DATA_DIR=" + tmpDataDir,
			"AO_RUN_FILE=" + filepath.Join(tmpDataDir, "running.json"),
			"HARNESS_DATA_DIR=" + tmpDataDir,
			envHarnessEvidenceDir + "=" + evidenceDir,
			envHarnessRevision + "=" + strings.TrimSpace(req.Revision),
		}
		runEnv, releaseEnv, envErr := harnessloop.ProjectVerificationEnv(ctx, store, sess.ProjectID, isoEnv)
		defer releaseEnv()
		if envErr != nil {
			return envErr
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
		var testResult harnessloop.LintTestResult
		var executionError error
		if runFn == nil {
			testResult, executionError = harnessloop.RunLintTestWithShell(ctx, req.WorktreePath, commands.Shell, "", realAppCommand, runEnv, realAppTimeout, nil)
		} else {
			testResult, executionError = runFn(ctx, req.WorktreePath, "", realAppCommand, runEnv, realAppTimeout, nil)
		}
		elapsed := time.Since(startedAt)
		if cleanupDevVars != nil {
			cleanupDevVars()
		}
		if executionError != nil {
			return errors.Errorf("daemon real-app test execution failed: %w", secretredact.Error(executionError))
		}
		testResult.Output = secretredact.String(testResult.Output)

		_, captureErr := captureHarnessRunnerEvidenceArtifacts(
			ctx, store, sess.ProjectID, req.SessionID, effectiveRunID, req.QARoundID,
			req.GuildID, req.Revision, profile, evidenceDir, realAppCommand, testResult, elapsed,
		)
		if !testResult.Passed {
			statusDetail := "non-zero exit status"
			if testResult.TimedOut {
				statusDetail = fmt.Sprintf("timed out after %s", realAppTimeout)
			} else if testResult.Killed {
				statusDetail = "killed before completion"
			}
			outTail := strings.TrimSpace(testResult.Output)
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
		// Guild reviews without a Coordinator round are bound by the artifact run and revision.
		if req.GuildReview {
			return nil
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
	for _, p := range harnessloop.FindDevVarsFiles(srcRoot) {
		rel, relErr := filepath.Rel(srcRoot, p)
		if relErr != nil {
			continue
		}
		dstPath := filepath.Join(dstRoot, rel)
		if _, statErr := os.Stat(dstPath); statErr == nil {
			continue
		}
		// Only hydrate if the destination path is gitignored in the worktree.
		if exec.CommandContext(ctx, "git", "-C", dstRoot, "check-ignore", "-q", filepath.ToSlash(rel)).Run() != nil {
			continue
		}
		if _, parentErr := os.Stat(filepath.Dir(dstPath)); parentErr != nil {
			continue
		}
		data, readErr := os.ReadFile(p)
		if readErr != nil {
			continue
		}
		if writeErr := os.WriteFile(dstPath, data, 0o600); writeErr == nil {
			created = append(created, dstPath)
		}
	}
	if len(created) == 0 {
		return nil
	}
	return func() {
		for _, p := range created {
			_ = os.Remove(p)
		}
	}
}
