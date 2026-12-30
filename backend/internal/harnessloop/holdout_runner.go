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

// RunHoldoutVerification runs a separate owner suite with the host default.
func RunHoldoutVerification(
	requestContext context.Context,
	holdoutDirectory, holdoutCommand, projectRoot, worktreePath, revision string,
	environment []string, timeout time.Duration,
) (HoldoutVerificationResult, error) {
	return RunHoldoutVerificationWithShell(requestContext, holdoutDirectory, "", holdoutCommand, projectRoot, worktreePath, revision, environment, timeout)
}

// RunHoldoutVerificationWithShell runs the owner's separate suite in the active pack's shell.
// It fails closed if holdoutDirectory overlaps projectRoot or worktreePath (including via symlinks),
// passes AO_TARGET_WORKSPACE, AO_TARGET_REVISION, and AO_HARNESS_EVIDENCE_DIR, and returns
// a sanitized pass/fail summary plus SHA-256 runner evidence artifacts (producer=harness_runner).
func RunHoldoutVerificationWithShell(
	requestContext context.Context,
	holdoutDirectory string,
	commandShell string,
	holdoutCommand string,
	projectRoot string,
	worktreePath string,
	revision string,
	environment []string,
	timeout time.Duration,
) (HoldoutVerificationResult, error) {
	directory := strings.TrimSpace(holdoutDirectory)
	command := strings.TrimSpace(holdoutCommand)
	if directory == "" || command == "" {
		return HoldoutVerificationResult{}, fmt.Errorf("%w: holdoutVerificationDir and holdoutVerificationCmd are required", ErrProtectedVerificationTampered)
	}
	absoluteHoldout, directoryError := filepath.Abs(directory)
	if directoryError != nil {
		return HoldoutVerificationResult{}, fmt.Errorf("%w: resolve holdout dir: %w", ErrProtectedVerificationTampered, directoryError)
	}
	absoluteHoldout = filepath.Clean(absoluteHoldout)
	realHoldout, directoryError := filepath.EvalSymlinks(absoluteHoldout)
	if directoryError != nil {
		return HoldoutVerificationResult{}, fmt.Errorf("%w: holdout dir %q is inaccessible: %w", ErrProtectedVerificationTampered, directory, directoryError)
	}
	realHoldout = filepath.Clean(realHoldout)
	info, statusError := os.Stat(realHoldout)
	if statusError != nil || !info.IsDir() {
		return HoldoutVerificationResult{}, fmt.Errorf("%w: holdout dir %q must be an existing directory", ErrProtectedVerificationTampered, directory)
	}

	// WARNING: Check both paths before executing any command. A symbolic link
	// must never let worker files replace the owner's independent checks.
	for _, labelRoot := range []struct{ label, path string }{
		{"projectRoot", projectRoot},
		{"worktreePath", worktreePath},
	} {
		trimmed := strings.TrimSpace(labelRoot.path)
		if trimmed == "" {
			continue
		}
		absoluteRoot, rootError := filepath.Abs(trimmed)
		if rootError != nil {
			return HoldoutVerificationResult{}, fmt.Errorf("%w: resolve %s: %w", ErrProtectedVerificationTampered, labelRoot.label, rootError)
		}
		absoluteRoot = filepath.Clean(absoluteRoot)
		realRoot := absoluteRoot
		evaluatedRoot, evaluationError := filepath.EvalSymlinks(absoluteRoot)
		if evaluationError == nil {
			realRoot = filepath.Clean(evaluatedRoot)
		}
		if pathsOverlapOS(absoluteHoldout, absoluteRoot) || pathsOverlapOS(realHoldout, realRoot) || pathsOverlapOS(realHoldout, absoluteRoot) {
			return HoldoutVerificationResult{}, fmt.Errorf("%w: holdout directory must reside strictly outside %s", ErrProtectedVerificationTampered, labelRoot.label)
		}
	}

	evidenceDirectory, directoryError := os.MkdirTemp("", "harness-holdout-evidence-*")
	if directoryError != nil {
		return HoldoutVerificationResult{}, fmt.Errorf("create holdout evidence dir: %w", directoryError)
	}
	verificationEnvironment := make([]string, 0, len(environment)+3)
	verificationEnvironment = append(verificationEnvironment, environment...)
	verificationEnvironment = append(verificationEnvironment,
		"AO_TARGET_WORKSPACE="+filepath.Clean(strings.TrimSpace(worktreePath)),
		"AO_TARGET_REVISION="+strings.TrimSpace(revision),
		"AO_HARNESS_EVIDENCE_DIR="+evidenceDirectory,
	)

	result, executionError := RunLintTestWithShell(requestContext, realHoldout, commandShell, "", command, verificationEnvironment, timeout, nil)
	if executionError != nil {
		return HoldoutVerificationResult{
			Passed:      false,
			Summary:     "holdout verification failed to launch",
			EvidenceDir: evidenceDirectory,
		}, fmt.Errorf("run holdout verification: %w", executionError)
	}

	summary := "holdout verification passed"
	if result.TimedOut {
		summary = "holdout verification timed out"
	} else if !result.Passed {
		summary = "holdout verification failed"
	}

	reportPath := filepath.Join(evidenceDirectory, "holdout_runner_report.json")
	reportBody, _ := json.MarshalIndent(map[string]any{
		"passed":   result.Passed,
		"timedOut": result.TimedOut,
		"revision": strings.TrimSpace(revision),
		"summary":  summary,
	}, "", "  ")
	_ = os.WriteFile(reportPath, append(reportBody, '\n'), 0o644)

	redactionError := secretredact.EvidenceDir(evidenceDirectory)
	if redactionError != nil {
		return HoldoutVerificationResult{
			Passed:      false,
			Summary:     "holdout evidence could not be redacted",
			EvidenceDir: evidenceDirectory,
			TimedOut:    result.TimedOut,
		}, fmt.Errorf("redact holdout evidence: %w", redactionError)
	}
	artifacts := collectRunnerEvidenceArtifacts(evidenceDirectory, strings.TrimSpace(revision))
	return HoldoutVerificationResult{
		Passed:            result.Passed,
		Summary:           summary,
		EvidenceDir:       evidenceDirectory,
		EvidenceArtifacts: artifacts,
		TimedOut:          result.TimedOut,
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
