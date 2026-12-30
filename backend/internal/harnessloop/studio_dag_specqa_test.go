package harnessloop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type stubSpecQAReadOnlyChecker struct {
	allowed map[domain.ReviewerHarness]bool
}

func (checker stubSpecQAReadOnlyChecker) CheckReadOnly(provider domain.ReviewerHarness) error {
	if checker.allowed[provider] {
		return nil
	}
	return errors.New("provider cannot guarantee read-only execution")
}

func seedSpecQAGitFolder(test *testing.T) string {
	test.Helper()
	folder := test.TempDir()
	runGit(test, folder, "init")
	runGit(test, folder, "config", "user.email", "specqa@example.com")
	runGit(test, folder, "config", "user.name", "SpecQA Test")
	require.NoError(test, os.WriteFile(filepath.Join(folder, "README.md"), []byte("initial\n"), 0o644))
	runGit(test, folder, "add", ".")
	runGit(test, folder, "commit", "-m", "init")
	return folder
}

func TestRunPhase2QualityContract_RetriesPrimaryOnceThenSwitchesIndependentVendor(test *testing.T) {
	requestContext := context.Background()
	database := sqlitetest.MustOpen(test)
	folder := seedSpecQAGitFolder(test)
	projectID := domain.ProjectID("proj-specqa-retry")

	coordinator := &Coordinator{
		Store: database,
		ReadOnlyChecker: stubSpecQAReadOnlyChecker{
			allowed: map[domain.ReviewerHarness]bool{
				"agy":         true,
				"claude-code": true,
			},
		},
	}
	orchestrator, setupError := coordinator.NewStudioDAGOrchestrator()
	require.NoError(test, setupError)
	runner := NewStudioDAGBatchRunner(orchestrator)
	orchestrator.BatchRunner = runner

	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.3-astra"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-helium-medium"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-sonnet-5-6"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}
	runner.ListSpecQAAlternatives = func(context.Context, domain.ProjectID) []store.HarnessRoleEndpoint {
		return []store.HarnessRoleEndpoint{
			{Provider: "agy", Model: "gemini-other"},              // same vendor as primary -> skipped
			{Provider: "codex", Model: "gpt-6.3-astra"},           // same model as executor -> skipped
			{Provider: "unsupported", Model: "unsafe-model"},      // not read-only -> skipped
			{Provider: "claude-code", Model: "claude-sonnet-5-6"}, // independent + read-only -> selected
		}
	}

	var attemptedProviders []string
	contract, phaseError := orchestrator.RunPhase2QualityContract(
		requestContext,
		StudioDAGRunRequest{
			ProjectID:     projectID,
			BatchID:       "batch-specqa-1",
			WorkspaceRoot: folder,
			Brief:         "Implement answer file",
			SpecQAFn: func(_ context.Context, invocation SpecQAInvocation) (SpecQAOutput, error) {
				attemptedProviders = append(attemptedProviders, invocation.ArchitectProvider+"/"+invocation.ArchitectModel)
				if len(attemptedProviders) == 1 {
					// Writing under QA_Artifacts/** between attempts must not look like pre-contract code mutation.
					require.NoError(test, os.MkdirAll(filepath.Join(folder, "QA_Artifacts"), 0o755))
					require.NoError(test, os.WriteFile(filepath.Join(folder, "QA_Artifacts", "probe.log"), []byte("ok\n"), 0o644))
					return SpecQAOutput{}, nil
				}
				if len(attemptedProviders) == 2 {
					return SpecQAOutput{}, ErrSpecQAContractMissing
				}
				return SpecQAOutput{
					ContractID:         "qc-switched",
					NormalizedBrief:    "Implement answer file",
					AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Writes answer"}},
				}, nil
			},
		},
		store.DefaultHarnessProjectPolicy(projectID),
		roles,
		nil,
	)
	require.NoError(test, phaseError)
	require.Equal(test, []string{
		"agy/gemini-helium-medium",
		"agy/gemini-helium-medium",
		"claude-code/claude-sonnet-5-6",
	}, attemptedProviders)
	require.Equal(test, "qc-switched", contract.ID)
	require.Equal(test, "claude-code", contract.ArchitectProvider)
	require.Equal(test, "claude-sonnet-5-6", contract.ArchitectModel)
	require.False(test, contract.LockedAt.IsZero())
}

func TestRunPhase2QualityContract_NeverRetriesMutationOrStopAndHonorsLateSubmission(test *testing.T) {
	requestContext := context.Background()
	database := sqlitetest.MustOpen(test)
	folder := seedSpecQAGitFolder(test)
	projectID := domain.ProjectID("proj-specqa-guards")

	coordinator := &Coordinator{
		Store: database,
		ReadOnlyChecker: stubSpecQAReadOnlyChecker{
			allowed: map[domain.ReviewerHarness]bool{"agy": true, "claude-code": true},
		},
	}
	orchestrator, setupError := coordinator.NewStudioDAGOrchestrator()
	require.NoError(test, setupError)
	runner := NewStudioDAGBatchRunner(orchestrator)
	orchestrator.BatchRunner = runner
	runner.ListSpecQAAlternatives = func(context.Context, domain.ProjectID) []store.HarnessRoleEndpoint {
		return []store.HarnessRoleEndpoint{{Provider: "claude-code", Model: "claude-sonnet-5-6"}}
	}
	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.3-astra"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-helium-medium"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-sonnet-5-6"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}
	policy := store.DefaultHarnessProjectPolicy(projectID)

	test.Run("409 pre-contract workspace mutation stops after 1 attempt", func(test *testing.T) {
		attempts := 0
		_, phaseError := orchestrator.RunPhase2QualityContract(requestContext, StudioDAGRunRequest{
			ProjectID:     projectID,
			BatchID:       "batch-mutated",
			WorkspaceRoot: folder,
			SpecQAFn: func(context.Context, SpecQAInvocation) (SpecQAOutput, error) {
				attempts++
				return SpecQAOutput{}, ErrPreContractWorkspaceMutated
			},
		}, policy, roles, nil)
		require.ErrorIs(test, phaseError, ErrPreContractWorkspaceMutated)
		require.Equal(test, 1, attempts)
	})

	test.Run("user Stop stops before starting retry attempt", func(test *testing.T) {
		attempts := 0
		stopped := false
		_, phaseError := orchestrator.RunPhase2QualityContract(requestContext, StudioDAGRunRequest{
			ProjectID:     projectID,
			BatchID:       "batch-stopped",
			WorkspaceRoot: folder,
			ShouldStopFn:  func() bool { return stopped },
			SpecQAFn: func(context.Context, SpecQAInvocation) (SpecQAOutput, error) {
				attempts++
				stopped = true
				return SpecQAOutput{}, ErrSpecQAContractMissing
			},
		}, policy, roles, nil)
		require.ErrorIs(test, phaseError, ErrCutoffReached)
		require.Equal(test, 1, attempts)
	})

	test.Run("caps attempts at 3 when alternate reviewer also fails", func(test *testing.T) {
		attempts := 0
		_, phaseError := orchestrator.RunPhase2QualityContract(requestContext, StudioDAGRunRequest{
			ProjectID:     projectID,
			BatchID:       "batch-cap",
			WorkspaceRoot: folder,
			SpecQAFn: func(context.Context, SpecQAInvocation) (SpecQAOutput, error) {
				attempts++
				return SpecQAOutput{}, ErrSpecQAContractMissing
			},
		}, policy, roles, nil)
		require.ErrorIs(test, phaseError, ErrSpecQAContractMissing)
		require.Equal(test, maximumContractAttempts, attempts)
	})

	test.Run("late contract submission wins before retry", func(test *testing.T) {
		attempts := 0
		lockedTime := time.Now().UTC().Truncate(time.Millisecond)
		contract, phaseError := orchestrator.RunPhase2QualityContract(requestContext, StudioDAGRunRequest{
			ProjectID:     projectID,
			BatchID:       "batch-late-submit",
			WorkspaceRoot: folder,
			SpecQAFn: func(turnContext context.Context, invocation SpecQAInvocation) (SpecQAOutput, error) {
				attempts++
				_, upsertError := database.UpsertHarnessQualityContract(turnContext, store.UpsertHarnessQualityContractInput{
					ID:                 "qc-late",
					ProjectID:          projectID,
					BatchID:            invocation.BatchID,
					NormalizedBrief:    "Late locked brief",
					AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-LATE", Title: "Locked via submit"}},
					ArchitectProvider:  "agy",
					ArchitectModel:     "gemini-helium-medium",
					LockedAt:           &lockedTime,
				})
				require.NoError(test, upsertError)
				return SpecQAOutput{}, ErrSpecQAContractMissing
			},
		}, policy, roles, nil)
		require.NoError(test, phaseError)
		require.Equal(test, 1, attempts)
		require.Equal(test, "qc-late", contract.ID)
	})
}
