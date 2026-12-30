package controllers_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type tasksRequiredStubService struct {
	controllers.HarnessUnifiedRunService
	controllers.HarnessStudioDAGRunner
	startError error
}

func (service tasksRequiredStubService) StartUnifiedRun(context.Context, controllers.StartUnifiedRunInput) (harnessloop.UnifiedRunState, error) {
	return harnessloop.UnifiedRunState{}, service.startError
}

func (service tasksRequiredStubService) StartBatchRun(context.Context, controllers.RunHarnessStudioDAGInput) (harnessloop.StudioDAGBatchRunState, error) {
	return harnessloop.StudioDAGBatchRunState{}, service.startError
}

func TestHarnessStudioAndUnifiedRuns_MapsTasksRequiredToHTTP409WhilePreservingBrief400(test *testing.T) {
	database := sqlitetest.MustOpen(test)
	const projectID = domain.ProjectID("proj-tasks-required")

	router := chi.NewRouter()
	stub := tasksRequiredStubService{startError: controllers.ErrHarnessDAGTasksRequired}
	(&controllers.HarnessUnifiedRunsController{Service: stub, Store: database}).Register(router)
	(&controllers.HarnessStudioController{Store: database, DAGRunner: stub}).Register(router)

	for _, endpoint := range []string{
		"/projects/" + string(projectID) + "/harness-runs",
		"/projects/" + string(projectID) + "/harness-dag/latest/run",
	} {
		recorder := doV2JSON(test, router, http.MethodPost, endpoint, map[string]any{
			"preset":  store.HarnessUnifiedPresetStandard,
			"runMode": store.HarnessUnifiedRunModeStep,
		})
		require.Equal(test, http.StatusConflict, recorder.Code, "POST %s: %s", endpoint, recorder.Body.String())
		require.Contains(test, recorder.Body.String(), "HARNESS_DAG_TASKS_REQUIRED")
	}

	briefRouter := chi.NewRouter()
	briefStub := tasksRequiredStubService{startError: controllers.ErrHarnessBriefRequired}
	(&controllers.HarnessUnifiedRunsController{Service: briefStub, Store: database}).Register(briefRouter)
	recorder := doV2JSON(test, briefRouter, http.MethodPost, "/projects/"+string(projectID)+"/harness-runs", map[string]any{
		"preset": store.HarnessUnifiedPresetStandard,
	})
	require.Equal(test, http.StatusBadRequest, recorder.Code, recorder.Body.String())
	require.Contains(test, recorder.Body.String(), "HARNESS_BRIEF_REQUIRED")
}

func TestHarnessStudioContractSubmitAndEvidence_IgnoreQAArtifactsUnderDefaultPolicy(test *testing.T) {
	database := sqlitetest.MustOpen(test)
	requestContext := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(test)
	const projectID = domain.ProjectID("proj-qa-artifacts")

	require.NoError(test, database.UpsertProject(requestContext, domain.ProjectRecord{
		ID:           string(projectID),
		Path:         worktree,
		RegisteredAt: now,
	}))
	session, createError := database.CreateSession(requestContext, domain.SessionRecord{
		ProjectID: projectID,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "work", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(test, createError)

	policy := store.DefaultHarnessProjectPolicy(projectID)
	policy.WorkspaceMode = store.HarnessWorkspaceModeInPlaceBranchLease
	exclusions := harnessloop.EffectiveIgnoreGlobs(worktree, policy, "")
	baselineRevision, _, baselineError := harnessloop.ComputeWorktreeRevisionWithOptions(requestContext, worktree, exclusions)
	require.NoError(test, baselineError)

	// Write a verification artifact under QA_Artifacts/** with default empty project policy IgnoreGlobs.
	artifactRelative := "QA_Artifacts/live-check.log"
	artifactFull := filepath.Join(worktree, filepath.FromSlash(artifactRelative))
	require.NoError(test, os.MkdirAll(filepath.Dir(artifactFull), 0o755))
	artifactBytes := []byte("real-check-output\n")
	require.NoError(test, os.WriteFile(artifactFull, artifactBytes, 0o644))
	sum := sha256.Sum256(artifactBytes)
	artifactSHA := hex.EncodeToString(sum[:])

	router := chi.NewRouter()
	(&controllers.HarnessStudioController{Store: database, DataDir: test.TempDir()}).Register(router)

	// 1. registerSessionEvidence must stamp the same VerifiedRevision despite QA_Artifacts/live-check.log.
	evidenceRecorder := doV2JSON(test, router, http.MethodPost, "/sessions/"+string(session.ID)+"/harness-evidence", map[string]any{
		"kind":     "test_report",
		"filePath": artifactRelative,
		"sha256":   artifactSHA,
	})
	require.Equal(test, http.StatusOK, evidenceRecorder.Code, evidenceRecorder.Body.String())
	var evidenceResponse controllers.RegisterHarnessEvidenceResponse
	require.NoError(test, json.Unmarshal(evidenceRecorder.Body.Bytes(), &evidenceResponse))
	require.Equal(test, baselineRevision, evidenceResponse.Artifact.VerifiedRevision)

	// 2. contract-submit must accept baselineRevision despite QA_Artifacts/live-check.log.
	specQACaller := func(request *http.Request) {
		*request = *request.WithContext(access.WithCaller(request.Context(), access.Caller{
			Kind: access.CallerToken,
			ID:   "tok-specqa",
			Grant: &access.Grant{
				Level:    access.LevelOperate,
				Projects: []string{string(projectID)},
				Harness: &access.HarnessScope{
					SessionID: string(session.ID),
					RunID:     "run-specqa-1",
					Revision:  baselineRevision,
					Role:      access.HarnessRoleSpecQA,
				},
			},
		}))
	}
	contractBody := map[string]any{
		"batchId":            "batch-qa-artifacts",
		"runId":              "run-specqa-1",
		"expectedRevision":   baselineRevision,
		"normalizedBrief":    "Verify QA_Artifacts exclusion",
		"acceptanceCriteria": []map[string]any{{"id": "AC-1", "title": "Clean contract"}},
		"architectProvider":  "agy",
		"architectModel":     "gemini-helium-medium",
	}
	contractRecorder := doV2JSON(test, router, http.MethodPost, "/sessions/"+string(session.ID)+"/harness-review/contract-submit", contractBody, specQACaller)
	require.Equal(test, http.StatusOK, contractRecorder.Code, contractRecorder.Body.String())

	// 3. Control: editing a real code file MUST still trigger 409 HARNESS_PRE_CONTRACT_WORKSPACE_MUTATED.
	require.NoError(test, os.WriteFile(filepath.Join(worktree, "mutated.txt"), []byte("code change\n"), 0o644))
	mutatedRecorder := doV2JSON(test, router, http.MethodPost, "/sessions/"+string(session.ID)+"/harness-review/contract-submit", contractBody, specQACaller)
	require.Equal(test, http.StatusConflict, mutatedRecorder.Code, mutatedRecorder.Body.String())
	require.Contains(test, mutatedRecorder.Body.String(), "HARNESS_PRE_CONTRACT_WORKSPACE_MUTATED")
}
