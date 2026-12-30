package harnessloop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// TestEvidenceReviewOrder proves real-app checks precede independent review and
// a report-only request never spends a repair turn, even after the single retry.
func TestEvidenceReviewOrder(test *testing.T) {
	for _, example := range []struct {
		name                                      string
		requestReport, allowCollection, passRetry bool
		reviews                                   int32
	}{
		{"pass", false, false, false, 1},
		{"missing", true, false, false, 1},
		{"collected", true, true, true, 2},
		{"still missing", true, true, false, 2},
	} {
		test.Run(example.name, func(test *testing.T) {
			database := sqlitetest.MustOpen(test)
			workspace := initTestWorktree(test)
			sessionID := seedCoordinatorSession(test, database, workspace)
			requestContext := test.Context()
			folder := filepath.Join(workspace, ".agents", "packs")
			require.NoError(test, os.MkdirAll(folder, 0o755))
			definition := "id: generic\nverification:\n  evidenceKinds:\n    - id: test_report\n      command: node report.cjs\n"
			require.NoError(test, os.WriteFile(filepath.Join(folder, "generic.yaml"), []byte(definition), 0o644))
			runGit(test, workspace, "add", ".agents/packs/generic.yaml")
			runGit(test, workspace, "commit", "-m", "add test pack")
			source := filepath.Join(workspace, "source.txt")
			require.NoError(test, os.WriteFile(source, []byte("keep"), 0o644))
			var applications, reviews, repairs, collections atomic.Int32
			coordinator := &Coordinator{Store: database}
			coordinator.DefaultVerifyQARealAppFn = func(turnContext context.Context, request QARequest, result QAResult) error {
				applications.Add(1)
				return database.RecordHarnessRealAppVerification(turnContext, sessionID, request.QARoundID, request.Revision)
			}
			coordinator.CollectEvidence = func(turnContext context.Context, request EvidenceCommandRequest) (bool, error) {
				collections.Add(1)
				if !example.allowCollection {
					return false, ErrEvidenceCommandNoFreshOutput
				}
				digest, hashError := computeFileSHA256Hex(source)
				if hashError != nil {
					return false, hashError
				}
				_, registrationError := database.RegisterHarnessEvidenceArtifact(turnContext, store.RegisterHarnessEvidenceArtifactInput{
					ProjectID: request.ProjectID, SessionID: sessionID, RunID: request.RunID, RoundID: request.RoundID,
					Kind: request.Kind.ID, FilePath: source, SHA256: digest, VerifiedRevision: request.Revision, Producer: store.HarnessEvidenceProducerHarnessRunner,
				})
				return registrationError == nil, registrationError
			}
			snapshot, reviewError := coordinator.TriggerReview(requestContext, TriggerReviewInput{
				SessionID: sessionID, ExecutorProvider: "codex", ExecutorModel: "gpt-5.6-luna", ReviewerProvider: "agy", ReviewerModel: "gemini-helium-medium",
				AutoFixFn: func(context.Context, FixRequest) error {
					repairs.Add(1)
					return errors.New("missing evidence cannot request a worker")
				},
				AutoQAFn: func(turnContext context.Context, request QARequest) (QAResult, error) {
					round := reviews.Add(1)
					if applications.Load() != 1 {
						return QAResult{}, errors.New("real application must run exactly once before QA")
					}
					if example.requestReport && (round == 1 || !example.passRetry) {
						return QAResult{Status: "EVIDENCE_MISSING", MissingEvidenceKinds: []string{"test_report"}}, nil
					}
					return QAResult{Status: store.HarnessRoundStatusPass, Summary: "review passed"}, nil
				},
			})
			require.NoError(test, reviewError)
			require.EqualValues(test, 1, applications.Load(), snapshot.State.NeedsYouReason)
			require.Equal(test, example.reviews, reviews.Load(), snapshot.State.NeedsYouReason)
			require.Zero(test, repairs.Load())
			require.Zero(test, snapshot.State.QAFailCount)
			if example.requestReport {
				require.EqualValues(test, 1, collections.Load())
			}
			if example.requestReport && !example.passRetry {
				require.Equal(test, store.HarnessReviewStatusNeedsYou, snapshot.State.ReviewStatus)
				require.Contains(test, snapshot.State.NeedsYouReason, "test_report")
				require.Contains(test, snapshot.State.NeedsYouReason, store.HarnessRoundStatusQAEvidenceMissing)
				reason := errors.New(snapshot.State.NeedsYouReason)
				require.False(test, isQuarantinableNodeFailure(requestContext, reason))
				require.False(test, IsTransientHarnessError(reason))
				require.True(test, isOwnerConfigOrPermissionError(reason))
			} else {
				require.Equal(test, store.HarnessReviewStatusQAPass, snapshot.State.ReviewStatus, snapshot.State.NeedsYouReason)
			}
			data, readError := os.ReadFile(source)
			require.NoError(test, readError)
			require.Equal(test, "keep", string(data))
		})
	}
}

// TestEvidenceRuntimeFailureBeforeQA uses the same repair path as an ordinary
// failed check. A clean revision gets one review after the repair.
func TestEvidenceRuntimeFailureBeforeQA(test *testing.T) {
	database := sqlitetest.MustOpen(test)
	workspace := initTestWorktree(test)
	sessionID := seedCoordinatorSession(test, database, workspace)
	var applications, repairs, reviews atomic.Int32
	coordinator := &Coordinator{Store: database}
	coordinator.DefaultVerifyQARealAppFn = func(context.Context, QARequest, QAResult) error {
		if applications.Add(1) == 1 {
			return errors.New("live endpoint returned the wrong answer")
		}
		return nil
	}
	snapshot, reviewError := coordinator.TriggerReview(test.Context(), TriggerReviewInput{
		SessionID: sessionID, ExecutorProvider: "codex", ExecutorModel: "gpt-5.6-luna", ReviewerProvider: "agy", ReviewerModel: "gemini-helium-medium",
		AutoFixFn: func(turnContext context.Context, request FixRequest) error {
			repairs.Add(1)
			if reviews.Load() != 0 || len(request.Findings) == 0 || request.Findings[0].ID != "REAL_APP_TEST_FAILED" {
				return errors.New("expected a runtime finding before any review")
			}
			return os.WriteFile(filepath.Join(workspace, "source.txt"), []byte("fixed"), 0o644)
		},
		AutoQAFn: func(context.Context, QARequest) (QAResult, error) {
			reviews.Add(1)
			return QAResult{Status: store.HarnessRoundStatusPass}, nil
		},
	})
	require.NoError(test, reviewError)
	require.Equal(test, store.HarnessReviewStatusQAPass, snapshot.State.ReviewStatus, snapshot.State.NeedsYouReason)
	require.EqualValues(test, 1, repairs.Load())
	require.EqualValues(test, 1, reviews.Load())
	require.EqualValues(test, 2, applications.Load())
}
