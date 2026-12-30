package controllers_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type testUnifiedService struct {
	st     *store.Store
	runner *harnessloop.StudioDAGBatchRunner
	hooks  func(in controllers.StartUnifiedRunInput) harnessloop.UnifiedRunRequest
}

func (s *testUnifiedService) StartUnifiedRun(ctx context.Context, in controllers.StartUnifiedRunInput) (harnessloop.UnifiedRunState, error) {
	return s.runner.StartUnifiedRun(ctx, s.hooks(in))
}
func (s *testUnifiedService) ListUnifiedRuns(ctx context.Context, pid domain.ProjectID, limit int) ([]harnessloop.UnifiedRunState, error) {
	runs, err := s.st.ListHarnessUnifiedRuns(ctx, pid, limit)
	if err != nil {
		return nil, err
	}
	out := make([]harnessloop.UnifiedRunState, 0, len(runs))
	for _, r := range runs {
		if st, ok, _ := s.runner.GetUnifiedRunState(ctx, pid, r.BatchID); ok {
			out = append(out, st)
		} else {
			out = append(out, harnessloop.UnifiedRunState{HarnessUnifiedRun: r})
		}
	}
	return out, nil
}
func (s *testUnifiedService) GetUnifiedRun(ctx context.Context, pid domain.ProjectID, bid string) (harnessloop.UnifiedRunState, bool, error) {
	return s.runner.GetUnifiedRunState(ctx, pid, bid)
}
func (s *testUnifiedService) WaitUnifiedRun(ctx context.Context, bid string) (harnessloop.UnifiedRunState, error) {
	return s.runner.WaitUnifiedRun(ctx, bid)
}
func (s *testUnifiedService) ContinueUnifiedRun(ctx context.Context, pid domain.ProjectID, bid string) (harnessloop.UnifiedRunState, error) {
	return s.runner.ContinueBatchRun(ctx, pid, bid)
}
func (s *testUnifiedService) StopUnifiedRun(ctx context.Context, pid domain.ProjectID, bid string) (harnessloop.UnifiedRunState, error) {
	return s.runner.StopBatchRun(ctx, pid, bid)
}
func (s *testUnifiedService) ReplayUnifiedRun(ctx context.Context, in controllers.ReplayUnifiedRunInput) (harnessloop.UnifiedRunState, error) {
	return s.runner.ReplayBatchRun(ctx, harnessloop.ReplayUnifiedRunRequest{
		ProjectID: in.ProjectID, BatchID: in.BatchID, FromNodeID: in.FromNodeID,
		FromPhase: in.FromPhase, ResetDownstream: in.ResetDownstream, RunMode: in.RunMode, Note: in.Note,
	})
}
func (s *testUnifiedService) ListBatchTraces(ctx context.Context, filter store.ListHarnessBatchTracesFilter) ([]store.HarnessBatchTrace, error) {
	return s.st.ListHarnessBatchTraces(ctx, filter)
}

func doV2JSON(t *testing.T, r chi.Router, method, path string, body any, opts ...func(*http.Request)) *httptest.ResponseRecorder {
	t.Helper()
	var raw []byte
	if body != nil {
		var err error
		raw, err = json.Marshal(body)
		require.NoError(t, err)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for _, opt := range opts {
		opt(req)
	}
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

// TestHarnessEvidencePackCatalog checks the wire schema and both configuration refusals before a run starts.
func TestHarnessEvidencePackCatalog(test *testing.T) {
	projectStore := sqlitetest.MustOpen(test)
	projectRoot := test.TempDir()
	directory := filepath.Join(projectRoot, ".agents", "packs")
	require.NoError(test, os.MkdirAll(directory, 0o755))
	const projectID = "evidence-project"
	require.NoError(test, projectStore.UpsertProject(test.Context(), domain.ProjectRecord{ID: projectID, Path: projectRoot, RegisteredAt: time.Now().UTC()}))
	router := chi.NewRouter()
	(&controllers.HarnessPacksController{Store: projectStore}).Register(router)
	const endpoint = "/projects/" + projectID + "/harness-packs"
	packPath := filepath.Join(directory, "generic.yaml")
	const declaration = "id: generic\nverification:\n  evidenceKinds:\n    - id: test_report\n      command: node verify.cjs\n      outputGlobs: "
	for _, invalid := range []string{declaration + "[../escape.json]", "id: generic\nguilds:\n  - id: guild.app_code\n    requiredEvidenceKinds: [redteam_poc]"} {
		require.NoError(test, os.WriteFile(packPath, []byte(invalid), 0o600))
		response := doV2JSON(test, router, http.MethodGet, endpoint, nil)
		require.Equal(test, http.StatusBadRequest, response.Code)
		require.Contains(test, response.Body.String(), "HARNESS_PACK_INVALID")
	}
	require.NoError(test, os.WriteFile(packPath, []byte(declaration+"[reports/test.json]"), 0o600))
	response := doV2JSON(test, router, http.MethodGet, endpoint, nil)
	require.Equal(test, http.StatusOK, response.Code, response.Body.String())
	require.Contains(test, response.Body.String(), "\"command\":\"node verify.cjs\"")
	require.Contains(test, response.Body.String(), "\"outputGlobs\":[\"reports/test.json\"]")
}

func TestHarnessCommandShellResponsesAndInvalidPacks(test *testing.T) {
	projectStore := sqlitetest.MustOpen(test)
	projectRoot := test.TempDir()
	directory := filepath.Join(projectRoot, ".agents", "packs")
	require.NoError(test, os.MkdirAll(directory, 0o755))
	const projectID = "shell-project"
	require.NoError(test, projectStore.UpsertProject(test.Context(), domain.ProjectRecord{ID: projectID, Path: projectRoot, RegisteredAt: time.Now().UTC()}))
	_, policyError := projectStore.UpsertHarnessProjectPolicy(test.Context(), store.UpsertHarnessProjectPolicyInput{ProjectID: projectID, PackID: packs.PackIDGeneric})
	require.NoError(test, policyError)
	require.NoError(test, projectStore.SetProjectHarnessCommands(test.Context(), projectID, "", "saved test"))
	router := chi.NewRouter()
	(&controllers.HarnessPacksController{Store: projectStore}).Register(router)
	(&controllers.ProjectsController{HarnessCommands: projectStore}).Register(router)
	const projectPath = "/projects/" + projectID
	path := filepath.Join(directory, "generic.yaml")
	for _, setting := range []string{"fish", "powershell\n    testCmd: first && second"} {
		require.NoError(test, os.WriteFile(path, []byte("id: generic\nverification:\n  defaultCommands:\n    shell: "+setting+"\n"), 0o600))
		response := doV2JSON(test, router, http.MethodGet, projectPath+"/harness-packs", nil)
		require.Equal(test, http.StatusBadRequest, response.Code)
		require.Contains(test, response.Body.String(), "HARNESS_PACK_INVALID")
	}
	require.NoError(test, os.WriteFile(path, []byte("id: generic\nverification:\n  defaultCommands:\n    shell: PowerShell\n"), 0o600))
	response := doV2JSON(test, router, http.MethodGet, projectPath+"/harness-packs", nil)
	require.Equal(test, http.StatusOK, response.Code)
	var catalog controllers.ProjectHarnessPacksResponse
	require.NoError(test, json.Unmarshal(response.Body.Bytes(), &catalog))
	require.Equal(test, "powershell", catalog.ResolvedCommands.Shell)
	response = doV2JSON(test, router, http.MethodGet, projectPath+"/harness-commands", nil)
	require.Equal(test, http.StatusOK, response.Code)
	var commands harnessloop.ResolvedProjectHarnessCommands
	require.NoError(test, json.Unmarshal(response.Body.Bytes(), &commands))
	require.Equal(test, "powershell", commands.Shell)
	require.Equal(test, "saved test", commands.TestCmd)
	response = doV2JSON(test, router, http.MethodPut, projectPath+"/harness-commands", map[string]any{
		"lintCmd": "Write-Output ok", "testCmd": "saved test", "shell": "bash",
	})
	require.Equal(test, http.StatusBadRequest, response.Code)
	require.Contains(test, response.Body.String(), "INVALID_JSON")
	response = doV2JSON(test, router, http.MethodPut, projectPath+"/harness-commands", map[string]any{
		"lintCmd": "Write-Output ok", "testCmd": "saved test",
	})
	require.Equal(test, http.StatusOK, response.Code)
	var updatedCommands harnessloop.ResolvedProjectHarnessCommands
	require.NoError(test, json.Unmarshal(response.Body.Bytes(), &updatedCommands))
	require.Equal(test, "powershell", updatedCommands.Shell)
	require.Equal(test, "Write-Output ok", updatedCommands.LintCmd)
}

func TestHarnessV2API_PacksAndProjectRepoOverride(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	projDir := initReviewControllerRepo(t)
	require.NoError(t, os.WriteFile(filepath.Join(projDir, "go.mod"), []byte("module example.com/v2test\ngo 1.24\n"), 0o644))
	packDir := filepath.Join(projDir, ".agents", "packs")
	require.NoError(t, os.MkdirAll(packDir, 0o755))
	customYAML := `apiVersion: harness.v2/pack
id: custom-v2
displayName: Custom V2 Pack
legacyVerificationProfile: generic
detect:
  weight: 200
  allFiles: ["go.mod"]
workspace:
  defaultMode: WORKTREE
  protectedBranches: ["main", "master", "release"]
verification:
  protectedVerificationGlobs: ["tests/holdout/**"]
  defaultCommands:
    lintCmd: "go vet ./..."
    testCmd: "go test ./..."
  sliceLimits:
    maxFilesPerNode: 8
    maxDiffLines: 400
    enforcement: enforce
guilds:
  - id: core
    departmentNo: 1
    displayName: Core
    allowedWriteGlobs: ["src/**"]
`
	require.NoError(t, os.WriteFile(filepath.Join(packDir, "custom-v2.yaml"), []byte(customYAML), 0o644))

	const pid = domain.ProjectID("proj-v2-packs")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: projDir, RegisteredAt: now}))

	r := chi.NewRouter()
	(&controllers.HarnessPacksController{Store: st}).Register(r)

	rec := doV2JSON(t, r, http.MethodGet, "/harness/packs", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var listResp controllers.ListHarnessPacksResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &listResp))
	require.GreaterOrEqual(t, len(listResp.Packs), 3)

	rec = doV2JSON(t, r, http.MethodGet, "/projects/"+string(pid)+"/harness-packs", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var projResp controllers.ProjectHarnessPacksResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &projResp))
	require.Equal(t, "custom-v2", projResp.DetectedPackID)
	require.Equal(t, "custom-v2", projResp.ActivePackID)
	require.Equal(t, "go vet ./...", projResp.ResolvedCommands.LintCmd)
	var sawCustom bool
	for _, p := range projResp.Packs {
		if p.ID == "custom-v2" && p.Source == packs.PackSourceProject {
			sawCustom = true
		}
	}
	require.True(t, sawCustom)
}

func TestHarnessV2API_UnifiedRunsStepContinueStopReplayTrace_AndFullAutoAlias(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)
	const pid = domain.ProjectID("proj-v2-runs")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: worktree, RegisteredAt: now}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "echo lint", "echo test"))

	worker, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/v2", WorkspacePath: worktree},
		CreatedAt: now, UpdatedAt: now,
	})
	require.NoError(t, err)
	baseRev, _, err := harnessloop.ComputeWorktreeRevision(ctx, worktree)
	require.NoError(t, err)
	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: worker.ID, Scope: "src/**", Role: "EXECUTOR", Model: "gpt-6.2-sol",
		OwnerOLID: "OL-V2-RUN-1", Phase: store.HarnessPhase2, BaseRevision: baseRev,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrantWithBaseRevision(ctx, worker.ID, "ok", baseRev)
	require.NoError(t, err)

	coord := &harnessloop.Coordinator{
		Store: st,
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(context.Context, harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: store.HarnessRoundStatusPass, Summary: "pass"}, nil
		},
		DefaultInitialExecFn: func(_ context.Context, req harnessloop.InitialExecRequest) error {
			p := filepath.Join(req.WorktreePath, "src", "quick.txt")
			require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
			return os.WriteFile(p, []byte("quick-ok\n"), 0o644)
		},
	}
	orch, err := coord.NewStudioDAGOrchestrator()
	require.NoError(t, err)
	runner := harnessloop.NewStudioDAGBatchRunner(orch)
	orch.BatchRunner = runner
	defer runner.WaitAllBatches()

	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}
	svc := &testUnifiedService{
		st: st, runner: runner,
		hooks: func(in controllers.StartUnifiedRunInput) harnessloop.UnifiedRunRequest {
			return harnessloop.UnifiedRunRequest{
				ProjectID: in.ProjectID, BatchID: in.BatchID, PackID: packs.PackIDGeneric,
				Preset: in.Preset, RunMode: in.RunMode, WorkspaceRoot: worktree,
				Brief: in.Brief, SessionIDs: in.SessionIDs, FourPolarRoles: &roles,
				InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{{
					ID: "v2-n1", PhaseNo: 3, GuildID: "07", Title: "Build", TaskPrompt: "Write src/v2.txt", AllowedFilesScope: "src/**",
				}},
				SpecQAFn: func(_ context.Context, inv harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
					return harnessloop.SpecQAOutput{ContractID: "qc-v2", NormalizedBrief: inv.Brief}, nil
				},
				SpecialistExecFn: func(_ context.Context, inv harnessloop.SpecialistTurnInvocation) (harnessloop.SpecialistTurnOutput, error) {
					p := filepath.Join(inv.WorkspaceRoot, "src", "v2.txt")
					require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
					require.NoError(t, os.WriteFile(p, []byte("v2\n"), 0o644))
					return harnessloop.SpecialistTurnOutput{}, nil
				},
				GuildQAFn: func(context.Context, harnessloop.GuildQAInvocation) (harnessloop.QAResult, error) {
					return harnessloop.QAResult{Status: "QA_PASS"}, nil
				},
				RunAntimockFn: func(context.Context, harnessloop.AntimockInput) (harnessloop.AntimockResult, error) {
					return harnessloop.AntimockResult{Passed: true}, nil
				},
				IntegratedUATFn: func(context.Context, harnessloop.IntegratedUATInvocation) (harnessloop.IntegratedUATOutput, error) {
					return harnessloop.IntegratedUATOutput{Passed: true}, nil
				},
			}
		},
	}
	fullAutoCompat := &harnessloop.UnifiedFullAutoCompat{Store: st, Coordinator: coord, Runner: runner}

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessUnifiedRunsController{Service: svc, Store: st}).Register(r)
	(&controllers.HarnessFullAutoController{Service: fullAutoCompat}).Register(r)

	// 1. POST /harness-runs (standard + step, wait=true) -> AWAITING_STEP_APPROVAL at phase 1
	rec := doV2JSON(t, r, http.MethodPost, "/projects/"+string(pid)+"/harness-runs", map[string]any{
		"batchId": "b-step-1", "preset": "standard", "runMode": "step", "brief": "Step test", "wait": true,
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var runDTO controllers.HarnessUnifiedRunDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &runDTO))
	require.Equal(t, store.HarnessUnifiedStatusAwaitingStepApproval, runDTO.Status)
	require.Equal(t, 1, runDTO.PausedAtPhase)

	// 2. POST .../continue -> advances to phase 2 and pauses again; then POST .../stop -> STOPPED
	rec = doV2JSON(t, r, http.MethodPost, "/projects/"+string(pid)+"/harness-runs/b-step-1/continue", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	_, err = runner.WaitUnifiedRun(ctx, "b-step-1")
	require.NoError(t, err)

	rec = doV2JSON(t, r, http.MethodPost, "/projects/"+string(pid)+"/harness-runs/b-step-1/stop", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &runDTO))
	require.Equal(t, store.HarnessUnifiedStatusStopped, runDTO.Status)

	// 3. POST .../replay from phase 3 (unattended, wait=true) -> COMPLETED
	rec = doV2JSON(t, r, http.MethodPost, "/projects/"+string(pid)+"/harness-runs/b-step-1/replay", map[string]any{
		"fromNodeId": "v2-n1", "resetDownstream": true, "runMode": "unattended", "note": "retry n1", "wait": true,
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &runDTO))
	require.Equal(t, store.HarnessUnifiedStatusCompleted, runDTO.Status, "errorMessage=%q", runDTO.ErrorMessage)

	// 4. GET .../trace with query filters
	rec = doV2JSON(t, r, http.MethodGet, "/projects/"+string(pid)+"/harness-runs/b-step-1/trace?stepKind=NODE_REPLAY&nodeId=v2-n1&limit=10", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var traceResp controllers.ListHarnessBatchTraceResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &traceResp))
	require.Len(t, traceResp.Traces, 1)
	require.Equal(t, harnessloop.TraceStepNodeReplay, traceResp.Traces[0].StepKind)

	// 5. GET /harness-runs lists b-step-1; thin /harness-full-auto/start-selected alias forwards to Unified Quick!
	rec = doV2JSON(t, r, http.MethodGet, "/projects/"+string(pid)+"/harness-runs", nil)
	require.Equal(t, http.StatusOK, rec.Code)
	var listRuns controllers.ListHarnessUnifiedRunsResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &listRuns))
	require.NotEmpty(t, listRuns.Runs)

	rec = doV2JSON(t, r, http.MethodPost, "/projects/"+string(pid)+"/harness-full-auto/start-selected", map[string]any{
		"mode": "until_done", "sessionIds": []string{string(worker.ID)},
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	fullAutoCompat.Wait()
	rec = doV2JSON(t, r, http.MethodGet, "/projects/"+string(pid)+"/harness-full-auto", nil)
	require.Equal(t, http.StatusOK, rec.Code)
	var faSnap controllers.FullAutoSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &faSnap))
	require.NotNil(t, faSnap.Run)
	require.Equal(t, store.FullAutoStatusCompleted, faSnap.Run.Status)
	require.Equal(t, 1, faSnap.Run.DoneCount)
}

func TestHarnessV2API_Hinge3Producer_Hinge4EscapeHatch_GrantUnlock_PolicyValidation_AndRBACMatrix(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)
	outsideHoldout := t.TempDir()
	const pid = domain.ProjectID("proj-v2-sec")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: worktree, RegisteredAt: now}))

	worker, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/sec", WorkspacePath: worktree},
		CreatedAt: now, UpdatedAt: now,
	})
	require.NoError(t, err)
	evRel := "QA_Artifacts/check.log"
	evAbs := filepath.Join(worktree, filepath.FromSlash(evRel))
	require.NoError(t, os.MkdirAll(filepath.Dir(evAbs), 0o755))
	evBytes := []byte("real diagnostic output\n")
	require.NoError(t, os.WriteFile(evAbs, evBytes, 0o644))
	evSum := sha256.Sum256(evBytes)
	evSHA := hex.EncodeToString(evSum[:])

	coord := &harnessloop.Coordinator{Store: st}
	orch, _ := coord.NewStudioDAGOrchestrator()
	runner := harnessloop.NewStudioDAGBatchRunner(orch)
	uSvc := &testUnifiedService{st: st, runner: runner, hooks: func(in controllers.StartUnifiedRunInput) harnessloop.UnifiedRunRequest {
		return harnessloop.UnifiedRunRequest{ProjectID: in.ProjectID, BatchID: in.BatchID, Preset: in.Preset, RunMode: in.RunMode}
	}}

	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessGrantsController{Svc: st}).Register(r)
	(&controllers.HarnessReviewController{Store: st, Coordinator: coord}).Register(r)
	(&controllers.HarnessStudioController{Store: st, DataDir: t.TempDir()}).Register(r)
	(&controllers.HarnessUnifiedRunsController{Service: uSvc, Store: st}).Register(r)

	// A. Hinge 3: Producer spoof rejection & independent_qa stamping
	evPath := "/sessions/" + string(worker.ID) + "/harness-evidence"
	for _, spoof := range []string{store.HarnessEvidenceProducerHarnessRunner, store.HarnessEvidenceProducerIndependentQA} {
		rec := doV2JSON(t, r, http.MethodPost, evPath, map[string]any{
			"kind": "test_report", "producer": spoof, "filePath": evRel, "sha256": evSHA,
		}, func(req *http.Request) { req.Header.Set(caller.Header, string(worker.ID)) })
		require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
		require.Contains(t, rec.Body.String(), "EVIDENCE_PRODUCER_SPOOF_FORBIDDEN")
	}
	qaTokenCaller := func(req *http.Request) {
		*req = *req.WithContext(access.WithCaller(req.Context(), access.Caller{
			Kind: access.CallerToken, ID: "tok-qa",
			Grant: &access.Grant{Level: access.LevelOperate, Projects: []string{string(pid)}, Harness: &access.HarnessScope{
				SessionID: string(worker.ID), RunID: "run-qa-9", Revision: "rev-9", Role: access.HarnessRoleQAVerifier,
			}},
		}))
	}
	rec := doV2JSON(t, r, http.MethodPost, evPath, map[string]any{
		"kind": "test_report", "filePath": evRel, "sha256": evSHA,
	}, qaTokenCaller)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var evResp controllers.RegisterHarnessEvidenceResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &evResp))
	require.Equal(t, store.HarnessEvidenceProducerIndependentQA, evResp.Artifact.Producer)

	// B. Hinge 4: POST /harness-review/report-blocked -> BLOCKED_WITH_EVIDENCE with 0 fail-counter penalty
	rec = doV2JSON(t, r, http.MethodPost, "/sessions/"+string(worker.ID)+"/harness-review/report-blocked", map[string]any{
		"code":                harnessloop.EscapeCodeEnvBlocked,
		"summary":             "Docker daemon offline",
		"missingPrerequisite": "docker engine",
		"evidencePaths":       []string{evRel},
	}, func(req *http.Request) { req.Header.Set(caller.Header, string(worker.ID)) })
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var revResp controllers.HarnessReviewSnapshotDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &revResp))
	require.Equal(t, harnessloop.ReviewStatusBlockedWithEvidence, revResp.State.ReviewStatus)
	require.Zero(t, revResp.State.LintAttempts)
	require.Zero(t, revResp.State.QAFailCount)
	require.Zero(t, revResp.State.RedteamFailCount)

	// C. Owner Decision #6: per-Grant allowProtectedVerificationWrite Owner loopback-only
	grantPath := "/sessions/" + string(worker.ID) + "/harness-grant"
	grantBody := map[string]any{
		"scope": "tests/**", "role": "EXECUTOR", "model": "gpt-6.2-sol",
		"ownerOlId": "OL-SEC-6", "phase": "PHASE_2", "allowProtectedVerificationWrite": true,
	}
	rec = doV2JSON(t, r, http.MethodPut, grantPath, grantBody, func(req *http.Request) {
		*req = *req.WithContext(requestscope.WithLAN(req.Context()))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_PROTECTED_WRITE_OWNER_LOOPBACK_ONLY")

	rec = doV2JSON(t, r, http.MethodPut, grantPath, grantBody, func(req *http.Request) {
		*req = *req.WithContext(access.WithCaller(req.Context(), access.Caller{Kind: access.CallerToken, ID: "tok-agent"}))
	})
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	rec = doV2JSON(t, r, http.MethodPut, grantPath, grantBody)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var grantOut store.HarnessGrant
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &grantOut))
	require.True(t, grantOut.AllowProtectedVerificationWrite)

	// D. Policy holdoutVerificationDir outside-project + sliceEnforcement validation
	polPath := "/projects/" + string(pid) + "/harness-policy"
	insideDir := filepath.Join(worktree, "holdout-inside")
	rec = doV2JSON(t, r, http.MethodPut, polPath, map[string]any{"holdoutVerificationDir": insideDir})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_HOLDOUT_DIR_INSIDE_PROJECT")

	rec = doV2JSON(t, r, http.MethodPut, polPath, map[string]any{"sliceEnforcement": "bogus"})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "HARNESS_INVALID_SLICE_ENFORCEMENT")

	rec = doV2JSON(t, r, http.MethodPut, polPath, map[string]any{
		"packId":                     packs.PackIDGeneric,
		"protectedVerificationGlobs": []string{"tests/holdout/**"},
		"holdoutVerificationDir":     outsideHoldout,
		"holdoutVerificationCmd":     "echo holdout",
		"maxFilesPerNode":            10,
		"maxDiffLines":               500,
		"sliceEnforcement":           packs.SliceEnforcementEnforce,
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var polOut store.HarnessProjectPolicy
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &polOut))
	require.Equal(t, outsideHoldout, polOut.HoldoutVerificationDir)
	require.Equal(t, packs.SliceEnforcementEnforce, polOut.SliceEnforcement)

	// E. LAN & Agent RBAC 403 matrix across ALL new V2 mutation endpoints
	v2Mutations := []struct {
		method, path string
		body         any
	}{
		{http.MethodPost, "/projects/" + string(pid) + "/harness-runs", map[string]any{"preset": "quick"}},
		{http.MethodPost, "/projects/" + string(pid) + "/harness-runs/b-1/continue", map[string]any{}},
		{http.MethodPost, "/projects/" + string(pid) + "/harness-runs/b-1/stop", map[string]any{}},
		{http.MethodPost, "/projects/" + string(pid) + "/harness-runs/b-1/replay", map[string]any{"fromPhase": 3}},
		{http.MethodPost, "/sessions/" + string(worker.ID) + "/harness-review/report-blocked", map[string]any{"code": "ENV_BLOCKED", "summary": "x"}},
		{http.MethodPut, polPath, map[string]any{"maxFilesPerNode": 5}},
	}
	for _, tc := range v2Mutations {
		lanRec := doV2JSON(t, r, tc.method, tc.path, tc.body, func(req *http.Request) {
			*req = *req.WithContext(requestscope.WithLAN(req.Context()))
		})
		require.Equal(t, http.StatusForbidden, lanRec.Code, "LAN %s %s: %s", tc.method, tc.path, lanRec.Body.String())

		tokRec := doV2JSON(t, r, tc.method, tc.path, tc.body, func(req *http.Request) {
			*req = *req.WithContext(access.WithCaller(req.Context(), access.Caller{Kind: access.CallerToken, ID: "tok-op"}))
		})
		require.Equal(t, http.StatusForbidden, tokRec.Code, "AgentToken %s %s: %s", tc.method, tc.path, tokRec.Body.String())
	}
}
