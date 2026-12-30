package e2e_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/daemon"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// The sample project has a single specialist and three independent checks.
// WARNING: Keep generated reports outside the worker's allowed file so a leaked
// report breaks the run even when the worker stays in scope.
const (
	pipelineRoute            = "/projects/" + string(fullAutoProjectID) + "/harness-runs"
	pipelinePack             = "local-pipeline"
	pipelineTask             = "write-answer"
	pipelineFile             = "answer.txt"
	pipelineResult           = "42"
	pipelineTimeout          = time.Minute
	expectedContractAttempts = 3
	pipelinePackDefinition   = `apiVersion: harness.v2/pack
id: local-pipeline
displayName: Local pipeline
legacyVerificationProfile: generic
workspace:
  defaultMode: WORKTREE
  protectedBranches: ["main", "master"]
verification:
  protectedVerificationGlobs: ["check.cjs"]
  defaultCommands:
    lintCmd: "node check.cjs lint"
    testCmd: "node check.cjs test"
    realAppCmd: "node check.cjs app"
guilds:
  - id: core
    departmentNo: 1
    displayName: Core
    allowedWriteGlobs: ["answer.txt"]
    requiredEvidenceKinds: []
  - id: backup
    departmentNo: 2
    displayName: Backup
    allowedWriteGlobs: ["backup.txt"]
    requiredEvidenceKinds: []
`
	pipelineCheck = `const filesystem = require("node:fs");
const check = process.argv[2];
const answer = filesystem.readFileSync("answer.txt", "utf8");
if (answer !== "42") throw new Error("Unexpected answer");
filesystem.mkdirSync("QA_Artifacts", {recursive:true});
filesystem.writeFileSync("QA_Artifacts/" + check + ".txt", answer);
console.log("1 test passed");
`
)

// pipelineService binds the start route to the real asynchronous runner. Only
// vendor turns are supplied locally. Windows never has to launch a test binary.
type pipelineService struct {
	controllers.HarnessUnifiedRunService
	controllers.HarnessTaskUndoService
	runner         *harnessloop.StudioDAGBatchRunner
	request        harnessloop.UnifiedRunRequest
	attempts       atomic.Int32
	workerPrompt   string
	reviewerPrompt string
}

// StartUnifiedRun passes the selected batch and cadence through the production admission checks.
func (service *pipelineService) StartUnifiedRun(requestContext context.Context, input controllers.StartUnifiedRunInput) (harnessloop.UnifiedRunState, error) {
	request := service.request
	request.ProjectID = input.ProjectID
	request.BatchID = input.BatchID
	request.Preset = input.Preset
	request.RunMode = input.RunMode
	request.Brief = input.Brief
	return service.runner.StartUnifiedRun(requestContext, request)
}

// WaitUnifiedRun waits for the persisted outcome before the owner inspects files.
func (service *pipelineService) WaitUnifiedRun(requestContext context.Context, batchID string) (harnessloop.UnifiedRunState, error) {
	return service.runner.WaitUnifiedRun(requestContext, batchID)
}

// StopUnifiedRun uses the same turn boundary as the Stop button.
func (service *pipelineService) StopUnifiedRun(requestContext context.Context, projectID domain.ProjectID, batchID string) (harnessloop.UnifiedRunState, error) {
	return service.runner.StopBatchRun(requestContext, projectID, batchID)
}

// CheckReadOnly permits only the independent reviewer represented by the protocol sample.
func (service *pipelineService) CheckReadOnly(provider domain.ReviewerHarness) error {
	if provider != "claude-code" {
		return errors.New("reviewer cannot enforce read-only access")
	}
	return nil
}

// newPipeline creates a real SQLite project, Git folder and loopback HTTP API.
// WARNING: Register cleanup before starting a run so it cannot outlive the database.
func newPipeline(test *testing.T) (*fullAutoProject, *pipelineService) {
	test.Helper()
	project := newFullAutoProject(test)
	requestContext := test.Context()
	directory := filepath.Join(project.folder, ".agents", "packs")
	require.NoError(test, os.MkdirAll(directory, 0o755))
	require.NoError(test, os.WriteFile(filepath.Join(directory, pipelinePack+".yaml"), []byte(pipelinePackDefinition), 0o644))
	require.NoError(test, os.WriteFile(filepath.Join(project.folder, "check.cjs"), []byte(pipelineCheck), 0o644))
	policy, policyError := project.store.UpsertHarnessProjectPolicy(requestContext, store.UpsertHarnessProjectPolicyInput{
		ProjectID: fullAutoProjectID, PackID: pipelinePack, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease, IgnoreGlobs: []string{"build/**"},
	})
	require.NoError(test, policyError)
	activePack, found := harnessloop.ResolveActiveDomainPack(project.folder, policy, pipelinePack)
	require.True(test, found)
	require.Equal(test, pipelinePack, activePack.ID)
	commands := activePack.Verification.DefaultCommands
	require.NotEmpty(test, commands.RealAppCmd)
	service := &pipelineService{}
	project.coordinator.ReadOnlyChecker = service
	orchestrator, setupError := project.coordinator.NewStudioDAGOrchestrator()
	require.NoError(test, setupError)
	service.runner = harnessloop.NewStudioDAGBatchRunner(orchestrator)
	orchestrator.BatchRunner = service.runner
	service.HarnessTaskUndoService = service.runner
	router := chi.NewRouter()
	httpd.NewAPI(config.Config{}, httpd.APIDeps{HarnessUnifiedRuns: service, HarnessStudio: project.store, CDC: project.store}).Register(router)
	server := httptest.NewServer(router)
	test.Cleanup(server.Close)
	test.Cleanup(service.runner.WaitAllBatches)
	project.apiURL = server.URL + "/api/v1"
	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-5.6-luna"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-helium"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-sonnet-5-6"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.3-astra"},
	}
	service.runner.ListSpecQAAlternatives = func(context.Context, domain.ProjectID) []store.HarnessRoleEndpoint {
		return []store.HarnessRoleEndpoint{roles.QAVerifier, roles.Executor, roles.CTO, roles.BlackBoxHacker}
	}
	service.request = harnessloop.UnifiedRunRequest{
		PackID: pipelinePack, WorkspaceRoot: project.folder, FourPolarRoles: &roles, QuarantineOnStuck: true,
		LintCmd: commands.LintCmd, TestCmd: commands.TestCmd,
		InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{{
			ID: pipelineTask, PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, GuildID: "core", Title: "Answer", TaskPrompt: "Write 42", AllowedFilesScope: pipelineFile,
		}},
		SurfaceManifest: harnessloop.SurfaceManifest{ProjectID: string(fullAutoProjectID), PlaytestRPCAddr: strings.TrimPrefix(server.URL, "http://")},
		SpecQAFn: func(requestContext context.Context, invocation harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
			contractScope := harnessloop.ResolveContractScope(invocation.WorkspaceRoot, policy, invocation.PackID, invocation.DAGNodes, true)
			tasks := contractScope.PlannedTasks()
			if invocation.PackID != pipelinePack || invocation.WorkspaceRoot != project.folder || len(tasks) != len(service.request.InitialNodes) {
				return harnessloop.SpecQAOutput{}, errors.New("the architect did not receive the selected pack and plan")
			}
			if tasks[0].GuildID != "core" || tasks[0].NodeID != pipelineTask || tasks[0].TaskPrompt != "Write 42" {
				return harnessloop.SpecQAOutput{}, errors.New("the architect received another task")
			}
			attempt := service.attempts.Add(1)
			if attempt < expectedContractAttempts {
				if invocation.ArchitectProvider != roles.QAVerifier.Provider {
					return harnessloop.SpecQAOutput{}, errors.New("primary reviewer skipped")
				}
				if attempt == 1 {
					return harnessloop.SpecQAOutput{}, nil
				}
				return harnessloop.SpecQAOutput{}, harnessloop.ErrSpecQAContractMissing
			}
			if invocation.ArchitectProvider != roles.BlackBoxHacker.Provider || invocation.ArchitectModel != roles.BlackBoxHacker.Model {
				return harnessloop.SpecQAOutput{}, errors.New("wrong contract reviewer")
			}
			return harnessloop.SpecQAOutput{ContractID: "answer-contract", NormalizedBrief: "Answer", AcceptanceCriteria: []store.HarnessAcceptanceCriterion{
				{ID: "answer", Title: "Answer equals 42", GuildID: "core", Mandatory: true,
					Description:        "Write exactly two digits, with no newline.",
					VerificationMethod: "Compare both bytes of answer.txt to 42.",
					AntiMockRule:       "Read the file produced by the task."},
				{ID: "backup", Title: "Other guild only", GuildID: "backup"},
			}}, nil
		},
		SpecialistExecFn: func(requestContext context.Context, invocation harnessloop.SpecialistTurnInvocation) (harnessloop.SpecialistTurnOutput, error) {
			service.workerPrompt = invocation.Context.InjectedPrompt
			reportFolder := filepath.Join(invocation.WorkspaceRoot, "QA_Artifacts")
			folderError := os.MkdirAll(reportFolder, 0o755)
			if folderError != nil {
				return harnessloop.SpecialistTurnOutput{}, folderError
			}
			reportError := os.WriteFile(filepath.Join(reportFolder, "specialist.txt"), []byte(pipelineResult), 0o644)
			if reportError != nil {
				return harnessloop.SpecialistTurnOutput{}, reportError
			}
			return harnessloop.SpecialistTurnOutput{}, os.WriteFile(filepath.Join(invocation.WorkspaceRoot, pipelineFile), []byte(pipelineResult), 0o644)
		},
		GuildQAFn: func(requestContext context.Context, invocation harnessloop.GuildQAInvocation) (harnessloop.QAResult, error) {
			qualityContract := &review.QualityContractSpec{
				Criteria:               harnessloop.ReviewAcceptanceCriteria(invocation.Contract.AcceptanceCriteria),
				AcceptanceCriteriaJSON: invocation.Contract.AcceptanceCriteriaJSON,
			}
			service.reviewerPrompt, _ = review.BuildHarnessQAPrompt(review.LaunchSpec{
				HarnessQA: &review.HarnessQASpec{GuildID: invocation.Guild.GuildID, QualityContract: qualityContract},
			})
			if qualityContract.AcceptanceCriteriaJSON != "" {
				return harnessloop.QAResult{}, errors.New("raw batch criteria leaked into guild review")
			}
			return harnessloop.QAResult{Status: store.HarnessRoundStatusPass, Summary: "Answer checked"}, nil
		},
		IntegratedUATFn: func(requestContext context.Context, invocation harnessloop.IntegratedUATInvocation) (harnessloop.IntegratedUATOutput, error) {
			const expectedBatchCriteria = 2
			if len(invocation.Contract.AcceptanceCriteria) != expectedBatchCriteria {
				return harnessloop.IntegratedUATOutput{}, errors.New("integrated review lost a criterion")
			}
			result, commandError := harnessloop.RunLintTestWithEnv(requestContext, invocation.WorkspaceRoot, "", commands.RealAppCmd, invocation.LeaseEnvVars, pipelineTimeout, nil)
			if commandError != nil {
				return harnessloop.IntegratedUATOutput{}, commandError
			}
			ignored := harnessloop.EffectiveIgnoreGlobs(invocation.WorkspaceRoot, policy, pipelinePack)
			_, changed, readError := harnessloop.VerifyWorktreeRevisionWithOptions(requestContext, invocation.WorkspaceRoot, invocation.Revision, ignored)
			if changed {
				return harnessloop.IntegratedUATOutput{}, fmt.Errorf("evidence changed verified revision %s", invocation.Revision)
			}
			return harnessloop.IntegratedUATOutput{Passed: result.Passed, Summary: result.Output}, readError
		},
		RunRedTeamHackerFn: func(context.Context, harnessloop.RedTeamTurnInvocation) (harnessloop.RedTeamTurnOutput, error) {
			return harnessloop.RedTeamTurnOutput{Status: harnessloop.RedTeamStatusPass, Summary: "Loopback only"}, nil
		},
	}
	return project, service
}

// TestHarnessUnifiedPipeline proves admission, recovery, every completed phase,
// and both owner controls through the HTTP routes on Windows and Unix.
func TestHarnessUnifiedPipeline(test *testing.T) {
	start := controllers.StartHarnessUnifiedRunRequest{BatchID: "answer", Preset: store.HarnessUnifiedPresetFullStudio, RunMode: store.HarnessUnifiedRunModeUnattended, Wait: true}
	test.Run("shell mismatch spends no turns", func(test *testing.T) {
		project, service := newPipeline(test)
		service.request.TestCmd = "echo first; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }"
		var refusal envelope.APIError
		status, callError := project.call(http.MethodPost, pipelineRoute, start, &refusal)
		require.NoError(test, callError)
		require.Equal(test, http.StatusBadRequest, status)
		require.Equal(test, "HARNESS_COMMAND_SHELL_MISMATCH", refusal.Code)
		runs, listError := project.store.ListHarnessUnifiedRuns(test.Context(), fullAutoProjectID, 1)
		require.NoError(test, listError)
		require.Empty(test, runs)
		require.Zero(test, service.attempts.Load())
		require.NoFileExists(test, filepath.Join(project.folder, pipelineFile))
	})
	for _, failSecond := range []bool{false, true} {
		test.Run(fmt.Sprintf("declared shell second step fails=%t", failSecond), func(test *testing.T) {
			project, service := newPipeline(test)
			shell := "sh"
			first := "echo first"
			failure := "sh -c 'exit 7'"
			if runtime.GOOS == "windows" {
				shell = "powershell"
				first = "Write-Output first"
				failure = "cmd /c exit 7"
			}
			definition := strings.Replace(pipelinePackDefinition, "defaultCommands:", "defaultCommands:\n    shell: "+shell, 1)
			path := filepath.Join(project.folder, ".agents", "packs", pipelinePack+".yaml")
			require.NoError(test, os.WriteFile(path, []byte(definition), 0o644))
			second := "node check.cjs second"
			if failSecond {
				second = failure
			}
			service.request.TestCmd = first + "; " + second + "; node check.cjs third"
			var result controllers.HarnessUnifiedRunDTO
			status, callError := project.call(http.MethodPost, pipelineRoute, start, &result)
			require.NoError(test, callError)
			require.Equal(test, http.StatusOK, status)
			require.Contains(test, service.workerPrompt, "- Command Shell: `"+shell+"`")
			thirdReport := filepath.Join(project.folder, "QA_Artifacts", "third.txt")
			if failSecond {
				require.Contains(test, result.QuarantinedNodes, pipelineTask, result.ErrorMessage)
				require.NoFileExists(test, thirdReport)
				require.NoFileExists(test, filepath.Join(project.folder, "QA_Artifacts", "app.txt"))
				return
			}
			require.Equal(test, store.HarnessUnifiedStatusCompleted, result.Status, result.ErrorMessage)
			require.Equal(test, store.HarnessDAGPhaseNoReleaseDistill, result.CompletedPhase)
			require.FileExists(test, filepath.Join(project.folder, "QA_Artifacts", "second.txt"))
			require.FileExists(test, thirdReport)
			require.FileExists(test, filepath.Join(project.folder, "QA_Artifacts", "app.txt"))
		})
	}
	test.Run("empty batches spend no turns", func(test *testing.T) {
		project, service := newPipeline(test)
		service.request.InitialNodes = nil
		for _, preset := range []string{store.HarnessUnifiedPresetStandard, store.HarnessUnifiedPresetFullStudio} {
			for _, brief := range []string{"", "Text alone"} {
				request := start
				request.Preset = preset
				request.Brief = brief
				var refusal envelope.APIError
				status, callError := project.call(http.MethodPost, pipelineRoute, request, &refusal)
				require.NoError(test, callError)
				require.Equal(test, http.StatusConflict, status, refusal.Message)
				require.Equal(test, "HARNESS_DAG_TASKS_REQUIRED", refusal.Code)
			}
		}
		runs, listError := project.store.ListHarnessUnifiedRuns(test.Context(), fullAutoProjectID, 1)
		require.NoError(test, listError)
		require.Empty(test, runs)
		require.Zero(test, service.attempts.Load())
	})
	test.Run("contract refusals leave no locked rows", func(test *testing.T) {
		project, service := newPipeline(test)
		_, planError := project.store.UpsertHarnessProductionDAGNodes(test.Context(), fullAutoProjectID, start.BatchID, service.request.InitialNodes)
		require.NoError(test, planError)
		for _, sample := range []struct{ owner, code string }{
			{"guild.app_code", "HARNESS_UNKNOWN_STUDIO_GUILD"},
			{"", "HARNESS_CONTRACT_CRITERION_UNOWNED"},
			{"backup", "HARNESS_CONTRACT_CRITERION_UNOWNED"},
		} {
			test.Run("owner "+sample.owner, func(test *testing.T) {
				request := controllers.UpsertHarnessQualityContractRequest{
					BatchID: start.BatchID, NormalizedBrief: "Answer", ArchitectProvider: "agy", ArchitectModel: "gemini-helium-medium",
					AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "answer", GuildID: sample.owner, Title: "Answer equals 42", Mandatory: true}},
				}
				var refusal envelope.APIError
				status, callError := project.call(http.MethodPost, "/projects/"+string(fullAutoProjectID)+"/harness-contracts", request, &refusal)
				require.NoError(test, callError)
				require.Equal(test, http.StatusBadRequest, status)
				require.Equal(test, sample.code, refusal.Code)
				contracts, listError := project.store.ListHarnessQualityContracts(test.Context(), fullAutoProjectID)
				require.NoError(test, listError)
				require.Empty(test, contracts)
			})
		}
	})
	test.Run("six phases and evidence", func(test *testing.T) {
		project, service := newPipeline(test)
		var result controllers.HarnessUnifiedRunDTO
		status, callError := project.call(http.MethodPost, pipelineRoute, start, &result)
		require.NoError(test, callError)
		require.Equal(test, http.StatusOK, status)
		require.EqualValues(test, expectedContractAttempts, service.attempts.Load(), result.ErrorMessage)
		require.Equal(test, store.HarnessUnifiedStatusCompleted, result.Status, result.ErrorMessage)
		require.Equal(test, store.HarnessDAGPhaseNoReleaseDistill, result.CompletedPhase)
		require.NotEmpty(test, result.FinalRevision)
		require.Contains(test, result.DoneNodes, pipelineTask)
		const fullRequirement = "- **answer** (`MANDATORY` [guild=core]): Answer equals 42\n  - Requirement: Write exactly two digits, with no newline.\n  - `verificationMethod`: Compare both bytes of answer.txt to 42.\n  - `antiMockRule`: Read the file produced by the task."
		for _, prompt := range []string{service.workerPrompt, service.reviewerPrompt} {
			require.Contains(test, prompt, fullRequirement)
			require.NotContains(test, prompt, "Other guild only")
		}
		traces, traceError := project.store.ListHarnessBatchTraces(test.Context(), store.ListHarnessBatchTracesFilter{BatchID: start.BatchID})
		require.NoError(test, traceError)
		var completed []int
		for _, trace := range traces {
			if trace.StepKind == harnessloop.TraceStepPhaseComplete && trace.Status == harnessloop.TraceStatusCompleted {
				completed = append(completed, trace.PhaseNo)
			}
		}
		require.Equal(test, []int{1, 2, 3, 4, 5, 6}, completed)
		for _, file := range []string{pipelineFile, "QA_Artifacts/specialist.txt", "QA_Artifacts/lint.txt", "QA_Artifacts/test.txt", "QA_Artifacts/app.txt"} {
			contents, readError := os.ReadFile(filepath.Join(project.folder, file))
			require.NoError(test, readError)
			require.Equal(test, pipelineResult, string(contents))
		}
	})
	test.Run("rejected task is undone and restored", func(test *testing.T) {
		project, service := newPipeline(test)
		service.request.GuildQAFn = func(context.Context, harnessloop.GuildQAInvocation) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: store.HarnessRoundStatusFail, Summary: "Rejected answer"}, nil
		}
		var result controllers.HarnessUnifiedRunDTO
		status, callError := project.call(http.MethodPost, pipelineRoute, start, &result)
		require.NoError(test, callError)
		require.Equal(test, http.StatusOK, status)
		require.Contains(test, result.QuarantinedNodes, pipelineTask, result.ErrorMessage)
		answer := filepath.Join(project.folder, pipelineFile)
		require.NoFileExists(test, answer)
		require.FileExists(test, filepath.Join(project.folder, "QA_Artifacts", "specialist.txt"))
		var report map[string]any
		status, callError = project.call(http.MethodPost, pipelineRoute+"/"+start.BatchID+"/nodes/"+pipelineTask+"/restore", nil, &report)
		require.NoError(test, callError)
		require.Equal(test, http.StatusOK, status, report)
		contents, readError := os.ReadFile(answer)
		require.NoError(test, readError)
		require.Equal(test, pipelineResult, string(contents))
		traces, traceError := project.store.ListHarnessBatchTraces(test.Context(), store.ListHarnessBatchTracesFilter{BatchID: start.BatchID})
		require.NoError(test, traceError)
		var steps []string
		for _, trace := range traces {
			steps = append(steps, trace.StepKind)
		}
		require.Contains(test, steps, harnessloop.TraceStepNodeQuarantined)
		require.Contains(test, steps, harnessloop.TraceStepTaskRestored)
	})
	test.Run("stop before the reviewer", func(test *testing.T) {
		project, service := newPipeline(test)
		request := start
		request.RunMode = store.HarnessUnifiedRunModeStep
		var result controllers.HarnessUnifiedRunDTO
		status, callError := project.call(http.MethodPost, pipelineRoute, request, &result)
		require.NoError(test, callError)
		require.Equal(test, http.StatusOK, status)
		require.Equal(test, store.HarnessUnifiedStatusAwaitingStepApproval, result.Status, result.ErrorMessage)
		status, callError = project.call(http.MethodPost, pipelineRoute+"/"+start.BatchID+"/stop", nil, &result)
		require.NoError(test, callError)
		require.Equal(test, http.StatusOK, status)
		require.Equal(test, store.HarnessUnifiedStatusStopped, result.Status)
		require.Zero(test, service.attempts.Load())
		require.NoFileExists(test, filepath.Join(project.folder, pipelineFile))
	})
	// The specialist leaves its own report on disk. A successful check must create
	// a different report before QA, or stop without undoing the valid answer.
	for _, scenario := range []string{"fresh evidence before QA", "stale evidence", "missing evidence verdict"} {
		test.Run(scenario, func(test *testing.T) {
			project, service := newPipeline(test)
			project.coordinator.CollectEvidence = daemon.NewHarnessEvidenceCollector(project.store, test.TempDir())
			sessionID := project.addTask(test, "Answer", project.folder)
			service.request.InitialNodes[0].SessionID = sessionID
			command := "node check.cjs runner"
			if scenario == "stale evidence" {
				command = "node --version"
			}
			section := "  evidenceKinds:\n    - id: test_report\n      command: " + command + "\n      outputGlobs: [\"QA_Artifacts/specialist.txt\", \"QA_Artifacts/runner.txt\"]\n"
			definition := strings.Replace(pipelinePackDefinition, "  defaultCommands:", section+"  defaultCommands:", 1)
			packPath := filepath.Join(project.folder, ".agents", "packs", pipelinePack+".yaml")
			require.NoError(test, os.WriteFile(packPath, []byte(definition), 0o644))
			architect := service.request.SpecQAFn
			service.request.SpecQAFn = func(requestContext context.Context, invocation harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
				contract, contractError := architect(requestContext, invocation)
				if len(contract.AcceptanceCriteria) > 0 {
					contract.AcceptanceCriteria[0].RequiredEvidenceKind = "test_report"
				}
				return contract, contractError
			}
			var workerTurns, reviewTurns atomic.Int32
			worker := service.request.SpecialistExecFn
			service.request.SpecialistExecFn = func(requestContext context.Context, invocation harnessloop.SpecialistTurnInvocation) (harnessloop.SpecialistTurnOutput, error) {
				workerTurns.Add(1)
				return worker(requestContext, invocation)
			}
			service.request.GuildQAFn = func(requestContext context.Context, invocation harnessloop.GuildQAInvocation) (harnessloop.QAResult, error) {
				reviewTurns.Add(1)
				if len(invocation.EvidenceArtifacts) != 1 {
					return harnessloop.QAResult{}, errors.New("expected one fresh report before review")
				}
				report := invocation.EvidenceArtifacts[0]
				if report.VerifiedRevision != invocation.Revision || report.ACID != "answer" || report.RunID != invocation.RunID || report.RoundID == "" ||
					report.Producer != store.HarnessEvidenceProducerHarnessRunner || !strings.HasSuffix(report.FilePath, "runner.txt") {
					return harnessloop.QAResult{}, errors.New("runner did not stamp the reviewed revision and criterion")
				}
				if scenario == "missing evidence verdict" {
					return harnessloop.QAResult{Status: "EVIDENCE_MISSING", MissingEvidenceKinds: []string{"test_report"}, Summary: "Need another report"}, nil
				}
				return harnessloop.QAResult{Status: store.HarnessRoundStatusPass, Summary: "Report checked"}, nil
			}
			request := start
			request.Preset = store.HarnessUnifiedPresetStandard
			var result controllers.HarnessUnifiedRunDTO
			status, callError := project.call(http.MethodPost, pipelineRoute, request, &result)
			require.NoError(test, callError)
			require.Equal(test, http.StatusOK, status)
			require.EqualValues(test, 1, workerTurns.Load(), result.ErrorMessage)
			require.Empty(test, result.QuarantinedNodes, result.ErrorMessage)
			answer, readError := os.ReadFile(filepath.Join(project.folder, pipelineFile))
			require.NoError(test, readError)
			require.Equal(test, pipelineResult, string(answer))
			review, reviewError := project.store.GetHarnessReviewSnapshot(test.Context(), sessionID)
			require.NoError(test, reviewError)
			require.Zero(test, review.State.QAFailCount)
			if scenario == "fresh evidence before QA" {
				require.EqualValues(test, 1, reviewTurns.Load(), result.ErrorMessage)
				require.Equal(test, store.HarnessUnifiedStatusCompleted, result.Status, result.ErrorMessage)
				return
			}
			require.NotEqual(test, store.HarnessUnifiedStatusCompleted, result.Status)
			plan, planError := project.store.GetHarnessProductionDAGSnapshot(test.Context(), fullAutoProjectID, start.BatchID)
			require.NoError(test, planError)
			var reason string
			for _, node := range plan.Nodes {
				if node.ID == pipelineTask {
					require.Equal(test, store.HarnessDAGNodeBlocked, node.Status)
					reason = node.BlockReason
				}
			}
			require.Contains(test, reason, store.HarnessRoundStatusQAEvidenceMissing, result.ErrorMessage)
			if scenario == "stale evidence" {
				require.Zero(test, reviewTurns.Load())
				artifacts, listError := project.store.ListHarnessEvidenceArtifactsForSession(test.Context(), sessionID, "")
				require.NoError(test, listError)
				require.Empty(test, artifacts)
			} else {
				require.EqualValues(test, 1, reviewTurns.Load())
			}
		})
	}
	runPipelineFixtureChecks(test)
}
