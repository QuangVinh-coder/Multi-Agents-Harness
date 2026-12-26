package specgen

import (
	"net/http"

	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
)

// harnessV2Operations describes Harness routes for the API document, from which the app's types are generated.
func harnessV2Operations() []operation {
	sid := []any{controllers.SessionIDParam{}}
	pid := []any{controllers.ProjectPathParam{}}
	pBatch := []any{controllers.ProjectBatchPathParam{}}
	errs := func(statuses ...int) []respUnit {
		out := make([]respUnit, 0, len(statuses))
		for _, status := range statuses {
			out = append(out, respUnit{status, envelope.APIError{}})
		}
		return out
	}
	return []operation{
		{
			method: http.MethodGet, path: "/api/v1/harness/packs", id: "listHarnessPacks", tag: "harness",
			summary: "List embedded V2 declarative Domain Packs",
			resps: append([]respUnit{{http.StatusOK, controllers.ListHarnessPacksResponse{}}},
				errs(http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodGet, path: "/api/v1/projects/{projectId}/harness-packs", id: "getProjectHarnessPacks", tag: "harness",
			summary:    "List effective V2 Domain Packs (including project .agents/packs/*.yaml overrides), auto-detected pack, and resolved commands",
			pathParams: pid,
			resps: append([]respUnit{{http.StatusOK, controllers.ProjectHarnessPacksResponse{}}},
				errs(http.StatusBadRequest, http.StatusNotFound, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodPost, path: "/api/v1/projects/{projectId}/harness-runs", id: "startProjectHarnessUnifiedRun", tag: "harness",
			summary:         "Start a V2 Unified DAG Engine run (preset: quick | standard | full-studio, runMode: step | unattended)",
			pathParams:      pid,
			reqBody:         controllers.StartHarnessUnifiedRunRequest{},
			optionalReqBody: true,
			resps: append([]respUnit{
				{http.StatusAccepted, controllers.HarnessUnifiedRunDTO{}},
				{http.StatusOK, controllers.HarnessUnifiedRunDTO{}},
			},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusPreconditionFailed, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodGet, path: "/api/v1/projects/{projectId}/harness-runs", id: "listProjectHarnessUnifiedRuns", tag: "harness",
			summary:    "List V2 Unified DAG Engine runs for a project",
			pathParams: []any{controllers.ProjectPathParam{}, controllers.ListHarnessUnifiedRunsQuery{}},
			resps: append([]respUnit{{http.StatusOK, controllers.ListHarnessUnifiedRunsResponse{}}},
				errs(http.StatusBadRequest, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodGet, path: "/api/v1/projects/{projectId}/harness-runs/{batchId}", id: "getProjectHarnessUnifiedRun", tag: "harness",
			summary:    "Get durable and live state for one V2 Unified DAG Engine run",
			pathParams: pBatch,
			resps: append([]respUnit{{http.StatusOK, controllers.HarnessUnifiedRunDTO{}}},
				errs(http.StatusBadRequest, http.StatusNotFound, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodPost, path: "/api/v1/projects/{projectId}/harness-runs/{batchId}/continue", id: "continueProjectHarnessUnifiedRun", tag: "harness",
			summary:    "Resume a step-mode Unified Run paused in AWAITING_STEP_APPROVAL (Owner loopback only)",
			pathParams: pBatch,
			resps: append([]respUnit{{http.StatusOK, controllers.HarnessUnifiedRunDTO{}}},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodPost, path: "/api/v1/projects/{projectId}/harness-runs/{batchId}/stop", id: "stopProjectHarnessUnifiedRun", tag: "harness",
			summary:    "Request a clean turn-boundary stop for a V2 Unified Run (Owner loopback only)",
			pathParams: pBatch,
			resps: append([]respUnit{{http.StatusOK, controllers.HarnessUnifiedRunDTO{}}},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodPost, path: "/api/v1/projects/{projectId}/harness-runs/{batchId}/replay", id: "replayProjectHarnessUnifiedRun", tag: "harness",
			summary:    "Replay a Unified Run from a failed/quarantined node or phase while preserving upstream DONE nodes and locked QualityContract (Owner loopback only)",
			pathParams: pBatch,
			reqBody:    controllers.ReplayHarnessUnifiedRunRequest{},
			resps: append([]respUnit{
				{http.StatusAccepted, controllers.HarnessUnifiedRunDTO{}},
				{http.StatusOK, controllers.HarnessUnifiedRunDTO{}},
			},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodGet, path: "/api/v1/projects/{projectId}/harness-runs/{batchId}/trace", id: "getProjectHarnessUnifiedRunTrace", tag: "harness",
			summary:    "Query append-only execution trace entries for a V2 Unified Run",
			pathParams: []any{controllers.ProjectBatchPathParam{}, controllers.ListHarnessBatchTraceQuery{}},
			resps: append([]respUnit{{http.StatusOK, controllers.ListHarnessBatchTraceResponse{}}},
				errs(http.StatusBadRequest, http.StatusNotFound, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodPost, path: "/api/v1/projects/{projectId}/harness-runs/{batchId}/nodes/{nodeId}/restore", id: "restoreProjectHarnessTask", tag: "harness",
			summary:    "Put the rejected version of an undone task back; refuses and names the files that changed after the undo (Owner loopback only)",
			pathParams: []any{controllers.ProjectBatchNodePathParam{}},
			resps: append([]respUnit{{http.StatusOK, controllers.RestoreHarnessTaskResponse{}}},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodPost, path: "/api/v1/projects/{projectId}/harness-runs/{batchId}/nodes/{nodeId}/undo", id: "undoProjectHarnessTaskAgain", tag: "harness",
			summary:    "Go on with the undo of a rejected task that a locked file had stopped (Owner loopback only)",
			pathParams: []any{controllers.ProjectBatchNodePathParam{}},
			resps: append([]respUnit{{http.StatusOK, controllers.UndoHarnessTaskResponse{}}},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodGet, path: "/api/v1/projects/{projectId}/harness-task-undos", id: "listProjectHarnessTaskUndos", tag: "harness",
			summary:    "List the undone, restored and half-finished tasks of a project or of one run, with names of files only (this computer only; an AI reads its own project)",
			pathParams: []any{controllers.ProjectPathParam{}, controllers.ListHarnessTaskUndosQuery{}},
			resps: append([]respUnit{{http.StatusOK, controllers.ListHarnessTaskUndosResponse{}}},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodGet, path: "/api/v1/projects/{projectId}/harness-workplace", id: "getProjectHarnessWorkplace", tag: "harness",
			summary:    "Read from Git where the tasks of a project work now: folder, checked-out branch, uncommitted files, the sentence the AI gets, and who writes there (this computer only; an AI reads its own project)",
			pathParams: []any{controllers.ProjectPathParam{}},
			resps: append([]respUnit{{http.StatusOK, controllers.HarnessWorkplaceResponse{}}},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodPost, path: "/api/v1/sessions/{sessionId}/harness-review/report-blocked", id: "reportSessionHarnessBlocked", tag: "harness",
			summary:    "Submit a Hinge 4 structured escape-hatch blocker report with on-disk evidence (zero fail-counter penalty)",
			pathParams: sid,
			reqBody:    controllers.ReportHarnessBlockedRequest{},
			resps: append([]respUnit{{http.StatusOK, controllers.HarnessReviewSnapshotDTO{}}},
				errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusInternalServerError, http.StatusNotImplemented)...),
		},
		{
			method: http.MethodGet, path: "/api/v1/projects/{projectId}/harness-evidence/{evidenceId}/raw", id: "getProjectHarnessEvidenceRaw", tag: "harness",
			summary:      "Stream a confined project multimodal evidence artifact file (loopback only)",
			pathParams:   []any{controllers.ProjectPathParam{}, controllers.EvidenceIDParam{}},
			resps:        append([]respUnit{{http.StatusOK, ""}}, errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusInternalServerError, http.StatusNotImplemented)...),
			contentTypes: map[int]string{http.StatusOK: "application/octet-stream"},
		},
		{
			method: http.MethodGet, path: "/api/v1/sessions/{sessionId}/harness-evidence/{evidenceId}/raw", id: "getSessionHarnessEvidenceRaw", tag: "harness",
			summary:      "Stream a confined session multimodal evidence artifact file (loopback only)",
			pathParams:   []any{controllers.SessionIDParam{}, controllers.EvidenceIDParam{}},
			resps:        append([]respUnit{{http.StatusOK, ""}}, errs(http.StatusBadRequest, http.StatusForbidden, http.StatusNotFound, http.StatusInternalServerError, http.StatusNotImplemented)...),
			contentTypes: map[int]string{http.StatusOK: "application/octet-stream"},
		},
	}
}
