package daemon

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// TestHarnessEvidenceCollector binds the masked file to each criterion and
// skips a repeated invocation only when the trusted copy still matches.
func TestHarnessEvidenceCollector(test *testing.T) {
	fixture := newRealAppFixture(test, map[string]string{"REPORT_MARKER": "project-check"})
	requestContext := test.Context()
	const writer = `const filesystem = require("node:fs")
const directory = process.env.AO_HARNESS_EVIDENCE_DIR
if (!directory || process.env.REPORT_MARKER !== "project-check") throw Error("missing project environment")
filesystem.writeFileSync(require("node:path").join(directory,"runner.json"),process.env.AO_HARNESS_REVISION)`
	require.NoError(test, os.WriteFile(filepath.Join(fixture.worktree, "write.cjs"), []byte(writer), 0o644))
	revision, _, revisionError := harnessloop.ComputeWorktreeRevision(requestContext, fixture.worktree)
	require.NoError(test, revisionError)
	collect := NewHarnessEvidenceCollector(fixture.store, fixture.dataDir)
	request := harnessloop.EvidenceCommandRequest{
		ProjectID: realAppProject, SessionID: fixture.session, RunID: fixture.req.RunID, RoundID: fixture.req.QARoundID, WorktreePath: fixture.worktree, Revision: revision,
		Kind: packs.EvidenceKindSpec{ID: "test_report", Command: "node write.cjs"}, Timeout: time.Minute,
		CriterionIDs: []string{"first", "second"}, CriterionGuilds: map[string]string{"first": "core", "second": "backend"},
	}
	created, collectionError := collect(requestContext, request)
	require.NoError(test, collectionError)
	require.True(test, created)
	artifacts, readError := fixture.store.ListHarnessEvidenceArtifactsForSession(requestContext, fixture.session, revision)
	require.NoError(test, readError)
	require.Len(test, artifacts, len(request.CriterionIDs))
	var criteria []string
	for _, artifact := range artifacts {
		require.Equal(test, sqlitestore.HarnessEvidenceProducerHarnessRunner, artifact.Producer)
		require.Equal(test, revision, artifact.VerifiedRevision)
		require.Equal(test, request.CriterionGuilds[artifact.ACID], artifact.GuildID)
		require.Equal(test, request.RunID, artifact.RunID)
		require.Equal(test, request.RoundID, artifact.RoundID)
		require.True(test, verifyDaemonEvidenceArtifactOnDisk(fixture.worktree, artifact))
		require.Contains(test, artifact.FilePath, filepath.Join("harness-runner-evidence", string(realAppProject)))
		criteria = append(criteria, artifact.ACID)
	}
	require.ElementsMatch(test, request.CriterionIDs, criteria)
	request.Kind.Command = "node missing.cjs"
	created, collectionError = collect(requestContext, request)
	require.NoError(test, collectionError)
	require.False(test, created)
	require.NoError(test, os.WriteFile(artifacts[0].FilePath, []byte("changed"), 0o600))
	_, collectionError = collect(requestContext, request)
	require.ErrorIs(test, collectionError, harnessloop.ErrEvidenceCommandFailed)
}

// TestHarnessEvidenceCollectionLock proves a second command for the same project
// waits for release, and a cancelled caller does not leak the lock.
func TestHarnessEvidenceCollectionLock(test *testing.T) {
	release, lockError := acquireProjectVerificationLock(test.Context(), "evidence-lock")
	require.NoError(test, lockError)
	cancelled, cancel := context.WithCancel(test.Context())
	cancel()
	_, waitError := acquireProjectVerificationLock(cancelled, "evidence-lock")
	release()
	require.ErrorIs(test, waitError, context.Canceled)
	unlock, retryError := acquireProjectVerificationLock(test.Context(), "evidence-lock")
	require.NoError(test, retryError)
	unlock()
}

// TestHarnessEvidenceMissingVerdict keeps code findings distinct from missing runtime reports.
func TestHarnessEvidenceMissingVerdict(test *testing.T) {
	for _, status := range []string{"EVIDENCE_MISSING", "QA_EVIDENCE_MISSING"} {
		verdict, parseError := parseHarnessQAVerdict(fmt.Sprintf(`{"status":"%s","missingEvidenceKinds":["test_report"],"summary":"Need a report"}`, status))
		require.NoError(test, parseError)
		require.Equal(test, sqlitestore.HarnessRoundStatusQAEvidenceMissing, verdict.Status)
		require.Equal(test, []string{"test_report"}, verdict.MissingEvidenceKinds)
	}
	_, parseError := parseHarnessQAVerdict(`{"status":"EVIDENCE_MISSING","findings":[{"title":"Code defect"}]}`)
	require.Error(test, parseError)
}
