package controllers_test

import (
	"net/http"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestStudioContractRoutesRejectInvalidOwnersBeforeLocking(test *testing.T) {
	database := sqlitetest.MustOpen(test)
	requestContext := test.Context()
	now := time.Now().UTC().Truncate(time.Second)
	folder := test.TempDir()
	const projectID = domain.ProjectID("contract-project")
	const batchID = "contract-batch"
	require.NoError(test, database.UpsertProject(requestContext, domain.ProjectRecord{
		ID: string(projectID), Path: folder, RegisteredAt: now,
	}))
	session, sessionError := database.CreateSession(requestContext, domain.SessionRecord{
		ProjectID: projectID, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "work", WorkspacePath: folder},
		CreatedAt: now, UpdatedAt: now,
	})
	require.NoError(test, sessionError)
	_, policyError := database.UpsertHarnessProjectPolicy(requestContext, store.UpsertHarnessProjectPolicyInput{
		ProjectID: projectID, PackID: packs.PackIDGoDaemon,
	})
	require.NoError(test, policyError)
	_, planError := database.UpsertHarnessProductionDAGNodes(requestContext, projectID, batchID, []store.UpsertHarnessProductionDAGNodeInput{{
		ID: "api-task", PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, GuildID: "backend",
		Title: "Answer", TaskPrompt: "Return the answer", AllowedFilesScope: "answer.go",
	}})
	require.NoError(test, planError)
	router := chi.NewRouter()
	(&controllers.HarnessStudioController{Store: database}).Register(router)
	projectRoute := "/projects/" + string(projectID) + "/harness-contracts"
	sessionRoute := "/sessions/" + string(session.ID) + "/harness-review/contract-submit"
	submission := controllers.SubmitHarnessContractRequest{
		NormalizedBrief: "Persist only owned criteria", ArchitectProvider: "agy", ArchitectModel: "gemini-helium-medium",
	}
	for _, route := range []string{projectRoute, sessionRoute} {
		// A reviewer with no node or explicit batch still belongs to the latest saved plan.
		submission.BatchID = ""
		if route == projectRoute {
			submission.BatchID = batchID
		}
		for _, sample := range []struct {
			guildID   string
			mandatory bool
			code      string
		}{
			{"guild.3d_techart", true, "HARNESS_UNKNOWN_STUDIO_GUILD"},
			{"guild.3d_techart", false, "HARNESS_UNKNOWN_STUDIO_GUILD"},
			{"", true, "HARNESS_CONTRACT_CRITERION_UNOWNED"},
			{"ui", true, "HARNESS_CONTRACT_CRITERION_UNOWNED"},
		} {
			submission.AcceptanceCriteria = []store.HarnessAcceptanceCriterion{{
				ID: "AC-invalid", Title: "Check the answer", GuildID: sample.guildID, Mandatory: sample.mandatory,
			}}
			answer := doV2JSON(test, router, http.MethodPost, route, submission)
			require.Equal(test, http.StatusBadRequest, answer.Code, answer.Body.String())
			require.Contains(test, answer.Body.String(), sample.code)
			require.Contains(test, answer.Body.String(), "AC-invalid")
			require.Contains(test, answer.Body.String(), "guild.netcode_backend")
			contracts, listError := database.ListHarnessQualityContracts(requestContext, projectID)
			require.NoError(test, listError)
			require.Empty(test, contracts)
		}
	}
	submission.AcceptanceCriteria = []store.HarnessAcceptanceCriterion{
		{ID: "AC-code", Title: "Check the answer", GuildID: "01", Mandatory: true},
		{ID: "AC-shared", Title: "Prefer clear names"},
	}
	answer := doV2JSON(test, router, http.MethodPost, sessionRoute, submission)
	require.Equal(test, http.StatusOK, answer.Code, answer.Body.String())
	locked, readError := database.GetLatestHarnessQualityContractForBatch(requestContext, projectID, batchID)
	require.NoError(test, readError)
	require.Len(test, locked.AcceptanceCriteria, len(submission.AcceptanceCriteria))
	require.Equal(test, "guild.netcode_backend", locked.AcceptanceCriteria[0].GuildID)
	require.Empty(test, locked.AcceptanceCriteria[1].GuildID)

	// A reusable project template can precede its scheduled tasks.
	submission.AcceptanceCriteria[0].GuildID = "ui"
	answer = doV2JSON(test, router, http.MethodPost, projectRoute, submission)
	require.Equal(test, http.StatusOK, answer.Code, answer.Body.String())
	require.Contains(test, answer.Body.String(), "guild.gameplay_ui")
}
