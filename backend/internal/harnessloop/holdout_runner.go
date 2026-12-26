package harnessloop

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// RunHoldoutVerification runs an Owner-configured out-of-repo Holdout Verification Suite.
// It fails closed if holdoutDir overlaps projectRoot or worktreePath (including via symlinks),
// passes AO_TARGET_WORKSPACE, AO_TARGET_REVISION, and AO_HARNESS_EVIDENCE_DIR, and returns
// a sanitized pass/fail summary plus SHA-256 runner evidence artifacts (producer=harness_runner).
func RunHoldoutVerification(
	ctx context.Context,
	holdoutDir string,
	holdoutCmd string,
	projectRoot string,
	worktreePath string,
	revision string,
	env []string,
	timeout time.Duration,
) (HoldoutVerificationResult, error) {
	dir := strings.TrimSpace(holdoutDir)
	cmd := strings.TrimSpace(holdoutCmd)
	if dir == "" || cmd == "" {
		return HoldoutVerificationResult{}, fmt.Errorf("%w: holdoutVerificationDir and holdoutVerificationCmd are required", ErrProtectedVerificationTampered)
	}
	absHoldout, err := filepath.Abs(dir)
	if err != nil {
		return HoldoutVerificationResult{}, fmt.Errorf("%w: resolve holdout dir: %v", ErrProtectedVerificationTampered, err)
	}
	absHoldout = filepath.Clean(absHoldout)
	realHoldout, err := filepath.EvalSymlinks(absHoldout)
	if err != nil {
		return HoldoutVerificationResult{}, fmt.Errorf("%w: holdout dir %q is inaccessible: %v", ErrProtectedVerificationTampered, dir, err)
	}
	realHoldout = filepath.Clean(realHoldout)
	info, statErr := os.Stat(realHoldout)
	if statErr != nil || !info.IsDir() {
		return HoldoutVerificationResult{}, fmt.Errorf("%w: holdout dir %q must be an existing directory", ErrProtectedVerificationTampered, dir)
	}

	for _, labelRoot := range []struct{ label, path string }{
		{"projectRoot", projectRoot},
		{"worktreePath", worktreePath},
	} {
		trimmed := strings.TrimSpace(labelRoot.path)
		if trimmed == "" {
			continue
		}
		absRoot, aErr := filepath.Abs(trimmed)
		if aErr != nil {
			return HoldoutVerificationResult{}, fmt.Errorf("%w: resolve %s: %v", ErrProtectedVerificationTampered, labelRoot.label, aErr)
		}
		absRoot = filepath.Clean(absRoot)
		realRoot := absRoot
		if evalRoot, eErr := filepath.EvalSymlinks(absRoot); eErr == nil {
			realRoot = filepath.Clean(evalRoot)
		}
		if pathsOverlapOS(absHoldout, absRoot) || pathsOverlapOS(realHoldout, realRoot) || pathsOverlapOS(realHoldout, absRoot) {
			return HoldoutVerificationResult{}, fmt.Errorf("%w: holdout directory must reside strictly outside %s", ErrProtectedVerificationTampered, labelRoot.label)
		}
	}

	evidenceDir, err := os.MkdirTemp("", "harness-holdout-evidence-*")
	if err != nil {
		return HoldoutVerificationResult{}, fmt.Errorf("create holdout evidence dir: %w", err)
	}
	runEnv := make([]string, 0, len(env)+3)
	runEnv = append(runEnv, env...)
	runEnv = append(runEnv,
		"AO_TARGET_WORKSPACE="+filepath.Clean(strings.TrimSpace(worktreePath)),
		"AO_TARGET_REVISION="+strings.TrimSpace(revision),
		"AO_HARNESS_EVIDENCE_DIR="+evidenceDir,
	)

	res, runErr := RunLintTestWithEnv(ctx, realHoldout, "", cmd, runEnv, timeout, nil)
	if runErr != nil {
		return HoldoutVerificationResult{
			Passed:      false,
			Summary:     "holdout verification failed to launch",
			EvidenceDir: evidenceDir,
		}, fmt.Errorf("run holdout verification: %w", runErr)
	}

	summary := "holdout verification passed"
	if res.TimedOut {
		summary = "holdout verification timed out"
	} else if !res.Passed {
		summary = "holdout verification failed"
	}

	reportPath := filepath.Join(evidenceDir, "holdout_runner_report.json")
	reportBody, _ := json.MarshalIndent(map[string]any{
		"passed":   res.Passed,
		"timedOut": res.TimedOut,
		"revision": strings.TrimSpace(revision),
		"summary":  summary,
	}, "", "  ")
	_ = os.WriteFile(reportPath, append(reportBody, '\n'), 0o644)

	if redactErr := secretredact.EvidenceDir(evidenceDir); redactErr != nil {
		return HoldoutVerificationResult{
			Passed:      false,
			Summary:     "holdout evidence could not be redacted",
			EvidenceDir: evidenceDir,
			TimedOut:    res.TimedOut,
		}, fmt.Errorf("redact holdout evidence: %w", redactErr)
	}
	artifacts := collectRunnerEvidenceArtifacts(evidenceDir, strings.TrimSpace(revision))
	return HoldoutVerificationResult{
		Passed:            res.Passed,
		Summary:           summary,
		EvidenceDir:       evidenceDir,
		EvidenceArtifacts: artifacts,
		TimedOut:          res.TimedOut,
	}, nil
}

func collectRunnerEvidenceArtifacts(evidenceDir, revision string) []EvidenceArtifactInput {
	realDir, err := filepath.EvalSymlinks(evidenceDir)
	if err != nil {
		realDir = filepath.Clean(evidenceDir)
	}
	var artifacts []EvidenceArtifactInput
	_ = filepath.WalkDir(realDir, func(cur string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		realFile, evalErr := filepath.EvalSymlinks(cur)
		if evalErr != nil || !isSubpathOrEqualOS(realFile, realDir) {
			return nil
		}
		info, statErr := os.Stat(realFile)
		if statErr != nil || info.IsDir() || info.Size() == 0 {
			return nil
		}
		sha, hashErr := computeFileSHA256Hex(realFile)
		if hashErr != nil {
			return nil
		}
		kind := "test_report"
		switch strings.ToLower(filepath.Ext(realFile)) {
		case ".png", ".jpg", ".jpeg", ".webp":
			kind = "browser_screenshot"
		}
		artifacts = append(artifacts, EvidenceArtifactInput{
			Kind:             kind,
			Producer:         store.HarnessEvidenceProducerHarnessRunner,
			FilePath:         filepath.ToSlash(realFile),
			SHA256:           sha,
			VerifiedRevision: revision,
		})
		return nil
	})
	return artifacts
}

func pathsOverlapOS(a, b string) bool {
	return isSubpathOrEqualOS(a, b) || isSubpathOrEqualOS(b, a)
}

func isSubpathOrEqualOS(candidate, parent string) bool {
	c, p := filepath.Clean(candidate), filepath.Clean(parent)
	if runtime.GOOS == "windows" {
		c, p = strings.ToLower(c), strings.ToLower(p)
	}
	rel, err := filepath.Rel(p, c)
	if err != nil {
		return false
	}
	rel = filepath.ToSlash(filepath.Clean(rel))
	return rel == "." || (!strings.HasPrefix(rel, "../") && rel != "..")
}
