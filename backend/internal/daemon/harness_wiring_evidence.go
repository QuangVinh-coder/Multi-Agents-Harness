package daemon

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// projectVerificationLocks keeps commands for one project from sharing a port or report file concurrently.
var projectVerificationLocks sync.Map

// acquireProjectVerificationLock waits for exclusive command access within one project.
// WARNING: Take this before reading the evidence cache and release it before any AI turn.
// Never hold a database transaction while waiting for the lock or a child process.
func acquireProjectVerificationLock(requestContext context.Context, projectID domain.ProjectID) (func(), error) {
	lock, _ := projectVerificationLocks.LoadOrStore(projectID, make(chan struct{}, 1))
	available, validChannel := lock.(chan struct{})
	if !validChannel {
		return nil, errors.Errorf("invalid project %s verification lock state", projectID)
	}
	select {
	case available <- struct{}{}:
		return func() { <-available }, nil
	case <-requestContext.Done():
		return nil, errors.Errorf("wait for project %s verification lock: %w", projectID, requestContext.Err())
	}
}

// NewHarnessEvidenceCollector connects pack commands to daemon-owned storage. Every
// criterion gets its own record pointing to the same redacted, immutable file.
func NewHarnessEvidenceCollector(projectStore *sqlite.Store, dataDirectory string) harnessloop.EvidenceCollector {
	return func(requestContext context.Context, request harnessloop.EvidenceCommandRequest) (bool, error) {
		release, lockError := acquireProjectVerificationLock(requestContext, request.ProjectID)
		if lockError != nil {
			return false, lockError
		}
		defer release()
		existing, readError := projectStore.ListHarnessEvidenceArtifactsForSession(requestContext, request.SessionID, request.Revision)
		if readError != nil {
			return false, readError
		}
		// WARNING: An executor's registration or a guild-only row cannot satisfy
		// a command required for a particular acceptance criterion.
		verified := make(map[string]bool)
		for _, artifact := range existing {
			if artifact.Producer == sqlitestore.HarnessEvidenceProducerHarnessRunner && artifact.Kind == request.Kind.ID &&
				artifact.VerifiedRevision == request.Revision && verifyDaemonEvidenceArtifactOnDisk(request.WorktreePath, artifact) {
				verified[artifact.ACID] = true
			}
		}
		complete := true
		for _, criterionID := range request.CriterionIDs {
			if !verified[criterionID] {
				complete = false
				break
			}
		}
		if complete {
			return false, nil
		}
		// WARNING: Keep command-collected reports under a sibling run directory ("cmd-"+RunID)
		// inside harness-runner-evidence so real-app recursive capture never re-walks them while
		// the raw evidence file controller still authorizes reads under harness-runner-evidence.
		runDirectory, directoryError := prepareHarnessRunnerEvidenceDir(dataDirectory, request.ProjectID, "cmd-"+request.RunID)
		if directoryError != nil {
			return false, directoryError
		}
		kindDirectory := filepath.Join(runDirectory, sanitizeStudioPathSegment(request.Kind.ID))
		createError := os.MkdirAll(kindDirectory, 0o700)
		if createError != nil {
			return false, createError
		}
		// A repair can produce a different revision under the same run ID.
		// WARNING: Reusing an earlier path would invalidate the previous round's stored hash.
		destination, destinationError := os.MkdirTemp(kindDirectory, "collection-")
		if destinationError != nil {
			return false, destinationError
		}
		files, commandError := harnessloop.RunEvidenceCommand(requestContext, projectStore, request, destination)
		if commandError != nil {
			_ = os.RemoveAll(destination)
			return false, commandError
		}
		for _, filePath := range files {
			digest, hashError := computeHarnessRunnerFileSHA256(filePath)
			if hashError != nil {
				return false, hashError
			}
			information, metadataError := os.Stat(filePath)
			if metadataError != nil {
				return false, metadataError
			}
			for _, criterionID := range request.CriterionIDs {
				guildID := request.CriterionGuilds[criterionID]
				if guildID == "" {
					guildID = request.GuildID
				}
				_, registrationError := projectStore.RegisterHarnessEvidenceArtifact(requestContext, sqlitestore.RegisterHarnessEvidenceArtifactInput{
					ProjectID: request.ProjectID, SessionID: request.SessionID, RunID: request.RunID, RoundID: request.RoundID,
					GuildID: guildID, ACID: criterionID, Kind: request.Kind.ID, VerifiedRevision: request.Revision,
					Producer: sqlitestore.HarnessEvidenceProducerHarnessRunner, FilePath: filePath, SHA256: digest,
					MimeType: inferHarnessRunnerEvidenceMIME(filePath), Metrics: map[string]any{"sizeBytes": information.Size()},
				})
				if registrationError != nil {
					return false, registrationError
				}
			}
		}
		return true, nil
	}
}

// realAppReportOutput gives the independent reviewer the masked command log even
// when its sandbox cannot open a report outside the project folder.
func realAppReportOutput(requestContext context.Context, projectStore *sqlite.Store, sessionID domain.SessionID, runID, revision string) string {
	artifacts, readError := projectStore.ListHarnessEvidenceArtifactsForRun(requestContext, sessionID, runID)
	if readError != nil {
		return ""
	}
	for _, artifact := range artifacts {
		if artifact.Kind != realAppRunnerReportKind || artifact.Producer != sqlitestore.HarnessEvidenceProducerHarnessRunner ||
			artifact.VerifiedRevision != revision || !verifyDaemonEvidenceArtifactOnDisk("", artifact) {
			continue
		}
		data, fileError := os.ReadFile(artifact.FilePath)
		var report harnessRunnerEvidenceReport
		if fileError == nil && json.Unmarshal(data, &report) == nil && report.Passed {
			return "\n\nDaemon real-app command passed on " + revision + ". Output:\n" + strings.TrimSpace(report.OutputTail)
		}
	}
	return ""
}
