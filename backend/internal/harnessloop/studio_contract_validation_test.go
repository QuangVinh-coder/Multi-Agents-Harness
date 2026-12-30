package harnessloop

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestStudioContractOwnersAndAliases(test *testing.T) {
	testCases := []struct {
		name, packID, taskGuild, criterionGuild, canonicalGuild string
		expectedError                                           error
	}{
		{"generic legacy code", "generic", "07", "gameplay_ui", "guild.app_code", nil},
		{"generic rejects undeclared legacy name", "generic", "07", "guild.3d_techart", "", ErrUnknownStudioGuild},
		{"unconfigured legacy studio", "", "guild.3d_techart", "guild.3d_techart", "guild.3d_techart", nil},
		{"unity does not use generic guilds", "unity-3d-studio", "07", "guild.app_code", "", ErrUnknownStudioGuild},
		{"go rejects undeclared legacy guild", "go-daemon", "backend", "guild.3d_techart", "", ErrUnknownStudioGuild},
		{"go resolves aliases", "go-daemon", "01", "daemon", "guild.netcode_backend", nil},
		{"go requires matching tasks", "go-daemon", "backend", "ui", "", ErrMandatoryCriterionWithoutTask},
		{"empty mandatory", "go-daemon", "backend", " ", "", ErrMandatoryCriterionWithoutTask},
	}
	for _, sample := range testCases {
		test.Run(sample.name, func(test *testing.T) {
			plan := []store.HarnessProductionDAGNode{
				{PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, GuildID: sample.taskGuild},
				{PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, GuildID: "ui", Status: store.HarnessDAGNodeSkipped},
				{PhaseNo: store.HarnessDAGPhaseNoQualityContract, GuildID: "ui"},
			}
			scope := ResolveContractScope("", store.HarnessProjectPolicy{}, sample.packID, plan, true)
			criteria := []store.HarnessAcceptanceCriterion{{ID: "mandatory", GuildID: sample.criterionGuild, Mandatory: true}, {ID: "shared"}}
			normalized, validationError := scope.ValidateAcceptanceCriteria(criteria)
			require.ErrorIs(test, validationError, sample.expectedError)
			require.Equal(test, sample.criterionGuild, criteria[0].GuildID)
			if sample.expectedError != nil {
				require.ErrorContains(test, validationError, "mandatory")
				return
			}
			require.Equal(test, sample.canonicalGuild, normalized[0].GuildID)
			require.Equal(test, normalized, FilterAcceptanceCriteriaForGuild(scope.ActivePack, normalized, sample.taskGuild))
			require.Equal(test, normalized, FilterAcceptanceCriteriaForGuild(scope.ActivePack, normalized, ""))
		})
	}
}

func TestStudioContractRefusesStaticAndPreviouslyLockedOrphans(test *testing.T) {
	requestContext := test.Context()
	database := sqlitetest.MustOpen(test)
	const projectID = domain.ProjectID("old-contract")
	const batchID = "old-batch"
	plan, planError := database.UpsertHarnessProductionDAGNodes(requestContext, projectID, batchID, []store.UpsertHarnessProductionDAGNodeInput{{
		ID: "owner", PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, GuildID: "backend",
		Title: "API", TaskPrompt: "Write a handler", AllowedFilesScope: "api.go",
	}})
	require.NoError(test, planError)
	roles := store.HarnessFourPolarRoles{
		Executor:   store.HarnessRoleEndpoint{Provider: "codex", Model: "worker"},
		QAVerifier: store.HarnessRoleEndpoint{Provider: "agy", Model: "reviewer"},
	}
	criteria := []store.HarnessAcceptanceCriterion{{ID: "orphan", GuildID: "ui", Mandatory: true}}
	request := StudioDAGRunRequest{
		ProjectID: projectID, BatchID: batchID, PackID: packs.PackIDGoDaemon,
		QualityContract: &store.HarnessQualityContract{ID: "old", AcceptanceCriteria: criteria, NormalizedBrief: "Review"},
	}
	orchestrator := &StudioDAGOrchestrator{Store: database}
	policy := store.DefaultHarnessProjectPolicy(projectID)
	_, phaseError := orchestrator.RunPhase2QualityContract(requestContext, request, policy, roles, plan.Nodes)
	require.ErrorIs(test, phaseError, ErrMandatoryCriterionWithoutTask)
	contracts, listError := database.ListHarnessQualityContracts(requestContext, projectID)
	require.NoError(test, listError)
	require.Empty(test, contracts)

	// Seed a contract from an older daemon that did not check ownership at lock time.
	locked, lockError := database.UpsertHarnessQualityContract(requestContext, store.UpsertHarnessQualityContractInput{
		ProjectID: projectID, BatchID: batchID, NormalizedBrief: "Review", AcceptanceCriteria: criteria,
		ArchitectProvider: "agy", ArchitectModel: "reviewer",
	})
	require.NoError(test, lockError)
	request.QualityContract = nil
	_, phaseError = orchestrator.RunPhase2QualityContract(requestContext, request, policy, roles, plan.Nodes)
	require.ErrorIs(test, phaseError, ErrMandatoryCriterionWithoutTask)
	reports, _, _, executionError := orchestrator.RunPhase3SpecialistExec(requestContext, request, policy, roles, locked)
	require.ErrorIs(test, executionError, ErrMandatoryCriterionWithoutTask)
	require.Empty(test, reports)
}

func TestStudioContractRetriesInvalidInlineAnswersWithinPhaseBudget(test *testing.T) {
	requestContext := test.Context()
	database := sqlitetest.MustOpen(test)
	folder := seedSpecQAGitFolder(test)
	const projectID = domain.ProjectID("review-project")
	roles := store.HarnessFourPolarRoles{
		Executor:   store.HarnessRoleEndpoint{Provider: "codex", Model: "worker"},
		QAVerifier: store.HarnessRoleEndpoint{Provider: "agy", Model: "reviewer"},
	}
	coordinator := &Coordinator{Store: database, ReadOnlyChecker: stubSpecQAReadOnlyChecker{allowed: map[domain.ReviewerHarness]bool{"codex": true}}}
	orchestrator, setupError := coordinator.NewStudioDAGOrchestrator()
	require.NoError(test, setupError)
	orchestrator.BatchRunner = NewStudioDAGBatchRunner(orchestrator)
	orchestrator.BatchRunner.ListSpecQAAlternatives = func(context.Context, domain.ProjectID) []store.HarnessRoleEndpoint {
		return []store.HarnessRoleEndpoint{{Provider: "codex", Model: "independent"}}
	}
	plan := []store.HarnessProductionDAGNode{{PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, GuildID: "backend"}}
	for _, lastOwner := range []string{"ui", "daemon"} {
		var providers []string
		request := StudioDAGRunRequest{
			ProjectID: projectID, BatchID: "attempts-" + lastOwner, PackID: packs.PackIDGoDaemon, WorkspaceRoot: folder,
			SpecQAFn: func(turnContext context.Context, invocation SpecQAInvocation) (SpecQAOutput, error) {
				providers = append(providers, invocation.ArchitectProvider)
				if invocation.PackID != packs.PackIDGoDaemon || invocation.WorkspaceRoot != folder {
					return SpecQAOutput{}, ErrUnknownStudioGuild
				}
				owner := "guild.app_code"
				if len(providers) == primaryContractAttempts {
					owner = ""
				}
				if len(providers) == maximumContractAttempts {
					owner = lastOwner
				}
				return SpecQAOutput{NormalizedBrief: "Check the answer", AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-owned", Title: "Answer", GuildID: owner, Mandatory: true}}}, nil
			},
		}
		contract, phaseError := orchestrator.RunPhase2QualityContract(requestContext, request, store.DefaultHarnessProjectPolicy(projectID), roles, plan)
		require.Equal(test, []string{"agy", "agy", "codex"}, providers)
		if lastOwner == "ui" {
			require.ErrorIs(test, phaseError, ErrMandatoryCriterionWithoutTask)
			_, lookupError := database.GetLatestHarnessQualityContractForBatch(requestContext, projectID, request.BatchID)
			require.ErrorIs(test, lookupError, store.ErrHarnessQualityContractNotFound)
		} else {
			require.NoError(test, phaseError)
			require.Equal(test, "guild.netcode_backend", contract.AcceptanceCriteria[0].GuildID)
		}
	}
}

func TestStudioContractEvidenceChecksOwnershipBeforeGuildFiltering(test *testing.T) {
	folder := seedSpecQAGitFolder(test)
	nodes := []store.HarnessProductionDAGNode{{PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, GuildID: "backend"}}
	scope := ResolveContractScope(folder, store.HarnessProjectPolicy{}, packs.PackIDGoDaemon, nodes, true)
	for _, sample := range []struct{ owner, code string }{
		{"guild.3d_techart", "HARNESS_UNKNOWN_STUDIO_GUILD"},
		{"ui", "HARNESS_CONTRACT_CRITERION_UNOWNED"},
		{"", "HARNESS_CONTRACT_CRITERION_UNOWNED"},
		{"daemon", ""},
	} {
		scope.ContractAcceptanceCriteria = []store.HarnessAcceptanceCriterion{{ID: "check-owner", GuildID: sample.owner, Mandatory: true}}
		result, gateError := RunAntimockGate(test.Context(), AntimockInput{WorktreePath: folder, GuildID: "backend", ContractScope: scope})
		require.NoError(test, gateError)
		require.Equal(test, sample.code == "", result.Passed, result.Summary)
		if sample.code != "" {
			require.Contains(test, result.Summary, sample.code)
			require.Contains(test, result.Summary, "check-owner")
		}
	}
}
