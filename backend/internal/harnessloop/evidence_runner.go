package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrEvidenceCommandNoFreshOutput reports that an evidence command exited 0 without creating or updating any
// evidence file. The review stops for the Owner to fix the pack command or outputGlobs without undoing worker code.
var ErrEvidenceCommandNoFreshOutput = errors.New("evidence command exited 0 without producing any fresh evidence file")

// ErrEvidenceCommandFailed lets Phase 3 spend a repair attempt for a failing check.
var ErrEvidenceCommandFailed = errors.New("evidence command failed")

// EvidenceCommandRequest binds a single report command to its reviewed source and all its consumers.
type EvidenceCommandRequest struct {
	ProjectID                     domain.ProjectID
	SessionID                     domain.SessionID
	RunID, RoundID, GuildID       string
	WorktreePath, Revision, Shell string
	IgnoreGlobs, LeaseEnvVars     []string
	Timeout                       time.Duration
	Kind                          packs.EvidenceKindSpec
	CriterionIDs                  []string
	CriterionGuilds               map[string]string
	GuildByKind                   map[string]string
}

// EvidenceCollector serializes a command with the project's other checks and reports
// whether any new runner evidence was registered.
type EvidenceCollector func(context.Context, EvidenceCommandRequest) (bool, error)

// ValidatePackCommandsForShell includes report commands even if no task has been planned yet.
func ValidatePackCommandsForShell(activePack *packs.DomainPack, shell, operatingSystem string, commands map[string]string) error {
	if commands == nil {
		commands = make(map[string]string)
	}
	if activePack != nil {
		for _, evidenceKind := range activePack.Verification.EvidenceKinds {
			if strings.TrimSpace(evidenceKind.Command) != "" {
				commands["evidenceKinds["+evidenceKind.ID+"].command"] = evidenceKind.Command
			}
		}
	}
	return ValidateEffectiveCommandsForShell(shell, operatingSystem, commands)
}

// collectRequiredEvidence runs each declared command once for all matching mandatory criteria.
// A guild-only report gets a single row with an empty criterion.
func (coordinator *Coordinator) collectRequiredEvidence(requestContext context.Context, request EvidenceCommandRequest, activePack *packs.DomainPack, requiredKinds []string, criteria []store.HarnessAcceptanceCriterion) (bool, error) {
	if activePack == nil {
		return false, nil
	}
	created := false
	for _, evidenceKind := range activePack.Verification.EvidenceKinds {
		if strings.TrimSpace(evidenceKind.Command) == "" || evidenceKind.ID == packs.RedTeamPoCEvidenceKindID {
			continue
		}
		request.Kind = evidenceKind
		request.Shell = packs.EffectiveCommandShell(activePack)
		request.CriterionIDs = nil
		request.CriterionGuilds = make(map[string]string)
		for _, criterion := range criteria {
			if !criterion.Mandatory || !strings.EqualFold(strings.TrimSpace(criterion.RequiredEvidenceKind), evidenceKind.ID) {
				continue
			}
			criterionID := strings.TrimSpace(criterion.ID)
			if !slices.Contains(request.CriterionIDs, criterionID) {
				request.CriterionIDs = append(request.CriterionIDs, criterionID)
				request.CriterionGuilds[criterionID] = criterion.GuildID
			}
		}
		if len(request.CriterionIDs) == 0 {
			for _, requiredKind := range requiredKinds {
				if strings.EqualFold(strings.TrimSpace(requiredKind), evidenceKind.ID) {
					request.CriterionIDs = []string{""}
					request.CriterionGuilds[""] = request.GuildByKind[evidenceKind.ID]
					break
				}
			}
		}
		if len(request.CriterionIDs) == 0 {
			continue
		}
		if coordinator == nil || coordinator.CollectEvidence == nil {
			return false, fmt.Errorf("%w: daemon evidence collector is unavailable", ErrMissingVerificationConfig)
		}
		registered, collectionError := coordinator.CollectEvidence(requestContext, request)
		if collectionError != nil {
			return false, collectionError
		}
		created = created || registered
	}
	return created, nil
}

// evidenceFileSnapshot distinguishes a deterministic rewrite from an untouched worker report.
type evidenceFileSnapshot struct {
	size     int64
	modified time.Time
	digest   string
}

// snapshotEvidenceFiles walks without following directory links. Workspace outputs must
// also be excluded from the revision so a protected file cannot become evidence.
func snapshotEvidenceFiles(requestContext context.Context, root string, request EvidenceCommandRequest, workspace bool) (map[string]evidenceFileSnapshot, error) {
	files := make(map[string]evidenceFileSnapshot)
	if workspace && len(request.Kind.OutputGlobs) == 0 {
		return files, nil
	}
	walkError := filepath.WalkDir(root, func(filePath string, entry fs.DirEntry, visitError error) error {
		if visitError != nil {
			return visitError
		}
		if requestContext.Err() != nil {
			return requestContext.Err()
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if entry.IsDir() {
			if strings.EqualFold(entry.Name(), ".git") {
				return filepath.SkipDir
			}
			return nil
		}
		relativePath, relativeError := filepath.Rel(root, filePath)
		if relativeError != nil {
			return relativeError
		}
		if workspace && (!MatchesAnyIgnoreGlob(relativePath, request.Kind.OutputGlobs) || !MatchesAnyIgnoreGlob(relativePath, request.IgnoreGlobs)) {
			return nil
		}
		baseName := strings.ToLower(entry.Name())
		if baseName == ".env" || strings.HasPrefix(baseName, ".env.") || strings.HasPrefix(baseName, ".dev.vars") || baseName == "harness_lease.json" {
			return nil
		}
		if len(request.Kind.Extensions) != 0 {
			accepted := false
			for _, extension := range request.Kind.Extensions {
				if strings.EqualFold(filepath.Ext(baseName), "."+strings.TrimPrefix(strings.TrimSpace(extension), ".")) {
					accepted = true
					break
				}
			}
			if !accepted {
				return nil
			}
		}
		information, metadataError := entry.Info()
		if metadataError != nil {
			return metadataError
		}
		if !information.Mode().IsRegular() || information.Size() == 0 {
			return nil
		}
		resolvedPath, resolutionError := filepath.EvalSymlinks(filePath)
		withinRoot := resolutionError == nil && isSubpathOrEqualOS(resolvedPath, root)
		if !withinRoot {
			return nil
		}
		digest, hashError := computeFileSHA256Hex(filePath)
		if hashError != nil {
			return hashError
		}
		files[relativePath] = evidenceFileSnapshot{size: information.Size(), modified: information.ModTime(), digest: digest}
		return nil
	})
	return files, walkError
}

// waitForEvidenceClock gives identical-byte writes a distinct timestamp.
// WARNING: A file with a future timestamp must never delay review indefinitely.
func waitForEvidenceClock(requestContext context.Context, existing map[string]evidenceFileSnapshot) error {
	const timestampMargin = 20 * time.Millisecond
	const maximumClockWait = 1100 * time.Millisecond
	var latest time.Time
	for _, snapshot := range existing {
		if snapshot.modified.After(latest) {
			latest = snapshot.modified
		}
	}
	delay := time.Until(latest.Add(timestampMargin))
	if delay <= 0 {
		return nil
	}
	select {
	case <-requestContext.Done():
		return requestContext.Err()
	case <-time.After(min(delay, maximumClockWait)):
		return nil
	}
}

// copyFreshEvidence saves only files written by this invocation in a private directory.
// WARNING: Open relative to a fixed root to prevent path swaps from escaping the workspace.
func copyFreshEvidence(requestContext context.Context, request EvidenceCommandRequest, root, destination string, previous map[string]evidenceFileSnapshot, collected []string) ([]string, error) {
	current, scanError := snapshotEvidenceFiles(requestContext, root, request, previous != nil)
	if scanError != nil {
		return nil, scanError
	}
	relativePaths := make([]string, 0, len(current))
	for relativePath := range current {
		relativePaths = append(relativePaths, relativePath)
	}
	slices.Sort(relativePaths)
	for _, relativePath := range relativePaths {
		snapshot := current[relativePath]
		before, existed := previous[relativePath]
		if existed && before.modified.Equal(snapshot.modified) && snapshot.size == before.size && snapshot.digest == before.digest {
			continue
		}
		input, openError := os.OpenInRoot(root, relativePath)
		if openError != nil {
			return nil, openError
		}
		outputPath := filepath.Join(destination, fmt.Sprintf("%d_%s", len(collected), filepath.Base(relativePath)))
		output, createError := os.OpenFile(outputPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if createError != nil {
			_ = input.Close()
			return nil, createError
		}
		_, copyError := io.Copy(output, input)
		fileError := errors.Join(copyError, input.Close(), output.Close())
		if fileError != nil {
			return nil, fileError
		}
		digest, hashError := computeFileSHA256Hex(outputPath)
		if hashError != nil || digest != snapshot.digest {
			return nil, fmt.Errorf("evidence changed during collection: %s", relativePath)
		}
		collected = append(collected, outputPath)
	}
	return collected, nil
}

// RunEvidenceCommand runs the pack check with isolated state and returns redacted copies.
// WARNING: Snapshot before launch, verify the source revision after success, and only then
// admit fresh output. A worker may have left convincing reports at the exact target paths.
func RunEvidenceCommand(requestContext context.Context, projectStore any, request EvidenceCommandRequest, destination string) ([]string, error) {
	workspace, resolveError := filepath.EvalSymlinks(request.WorktreePath)
	if resolveError != nil {
		return nil, resolveError
	}
	temporaryRoot, temporaryError := filepath.EvalSymlinks(os.TempDir())
	if temporaryError != nil {
		return nil, temporaryError
	}
	if isSubpathOrEqualOS(temporaryRoot, workspace) {
		temporaryRoot = filepath.Dir(workspace)
		if temporaryRoot == workspace {
			return nil, errors.New("evidence requires a temporary directory outside the workspace")
		}
	}
	outputDirectory, outputError := os.MkdirTemp(temporaryRoot, "harness-evidence-out-*")
	if outputError != nil {
		return nil, outputError
	}
	defer func() { _ = os.RemoveAll(outputDirectory) }()
	dataDirectory, dataError := os.MkdirTemp(temporaryRoot, "ao-evidence-data-*")
	if dataError != nil {
		return nil, dataError
	}
	defer func() { _ = os.RemoveAll(dataDirectory) }()
	overrides := slices.Clone(request.LeaseEnvVars)
	overrides = append(overrides, "AO_DATA_DIR="+dataDirectory, "AO_RUN_FILE="+filepath.Join(dataDirectory, "running.json"),
		"HARNESS_ENABLE_AGY_ACCOUNTS=0", "AO_HARNESS_EVIDENCE_DIR="+outputDirectory,
		"AO_HARNESS_EVIDENCE_KIND="+request.Kind.ID, "AO_HARNESS_REVISION="+request.Revision)
	environment, releaseEnvironment, environmentError := ProjectVerificationEnv(requestContext, projectStore, request.ProjectID, overrides)
	defer releaseEnvironment()
	if environmentError != nil {
		return nil, environmentError
	}
	before, scanError := snapshotEvidenceFiles(requestContext, workspace, request, true)
	if scanError != nil {
		return nil, scanError
	}
	clockError := waitForEvidenceClock(requestContext, before)
	if clockError != nil {
		return nil, clockError
	}
	result, runError := RunLintTestWithShell(requestContext, workspace, request.Shell, "", request.Kind.Command, environment, request.Timeout, nil)
	if isCommandShellError(runError) {
		return nil, runError
	}
	if runError != nil {
		return nil, fmt.Errorf("%w (%s): %w", ErrEvidenceCommandFailed, request.Kind.ID, secretredact.Error(runError))
	}
	if !result.Passed {
		return nil, fmt.Errorf("%w (%s), exit %d: %s", ErrEvidenceCommandFailed, request.Kind.ID, result.ExitCode, secretredact.String(result.Output))
	}
	_, drifted, revisionError := VerifyWorktreeRevisionWithOptions(requestContext, workspace, request.Revision, request.IgnoreGlobs)
	if revisionError != nil {
		return nil, revisionError
	}
	if drifted {
		return nil, fmt.Errorf("%w: worktree revision drifted during %s", store.ErrHarnessStaleRun, request.Kind.ID)
	}
	collected, copyError := copyFreshEvidence(requestContext, request, outputDirectory, destination, nil, nil)
	if copyError != nil {
		return nil, copyError
	}
	collected, copyError = copyFreshEvidence(requestContext, request, workspace, destination, before, collected)
	if copyError != nil {
		return nil, copyError
	}
	if len(collected) == 0 {
		return nil, fmt.Errorf("%w: %s", ErrEvidenceCommandNoFreshOutput, request.Kind.ID)
	}
	// WARNING: Mask while the project's secrets are still registered and before computing stored hashes.
	redactionError := secretredact.EvidenceDir(destination)
	if redactionError != nil {
		return nil, redactionError
	}
	return collected, nil
}
