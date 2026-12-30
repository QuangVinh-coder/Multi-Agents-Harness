package harnessloop

import (
	"context"
	"log/slog"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// BatchTraceStore is an optional SQLite store extension satisfied by *store.Store
// for appending and querying immutable V2 batch execution traces.
type BatchTraceStore interface {
	AppendHarnessBatchTrace(ctx context.Context, in store.AppendHarnessBatchTraceInput) (store.HarnessBatchTrace, error)
	ListHarnessBatchTraces(ctx context.Context, filter store.ListHarnessBatchTracesFilter) ([]store.HarnessBatchTrace, error)
}

const (
	TraceStepBatchStart        = "BATCH_START"
	TraceStepPhaseStart        = "PHASE_START"
	TraceStepPhaseComplete     = "PHASE_COMPLETE"
	TraceStepPhasePausedStep   = "PHASE_PAUSED_STEP"
	TraceStepNodeStart         = "NODE_START"
	TraceStepSpecQA            = "SPEC_QA"
	TraceStepExecutorTurn      = "EXECUTOR_TURN"
	TraceStepProtectedPathGate = "PROTECTED_PATH_GATE"
	TraceStepScopeGate         = "SCOPE_GATE"
	TraceStepSliceLimitGate    = "SLICE_LIMIT_GATE"
	TraceStepLintTest          = "LINT_TEST"
	TraceStepAntimockGate      = "ANTIMOCK_GATE"
	TraceStepEvidenceCheck     = "EVIDENCE_CHECK"
	TraceStepQAVerdict         = "QA_VERDICT"
	TraceStepRealAppUAT        = "REAL_APP_UAT"
	TraceStepCTOArbitration    = "CTO_ARBITRATION"
	TraceStepEscapeHatch       = "ESCAPE_HATCH"
	TraceStepRedTeamRound      = "RED_TEAM_ROUND"
	TraceStepReleaseDistill    = "RELEASE_DISTILL"
	TraceStepNodeQuarantined   = "NODE_QUARANTINED"
	TraceStepNodeReplay        = "NODE_REPLAY"
	TraceStepBatchEnd          = "BATCH_END"

	// TraceStepTaskRestored is the line a finished Restore leaves: the rejected version of a task is back in its folder and
	// has not passed any check yet.
	TraceStepTaskRestored = "TASK_RESTORED"

	TraceStatusStarted        = "STARTED"
	TraceStatusPass           = "PASS"
	TraceStatusWarn           = "WARN"
	TraceStatusFail           = "FAIL"
	TraceStatusBlocked        = "BLOCKED"
	TraceStatusPaused         = "PAUSED"
	TraceStatusCompleted      = "COMPLETED"
	TraceStatusStopped        = "STOPPED"
	TraceStatusTimedOut       = "TIMED_OUT"
	TraceStatusBudgetExceeded = "BUDGET_EXCEEDED"
	TraceStatusQuarantined    = "QUARANTINED"
)

// RecordBatchTrace appends an immutable trace entry if anyStore implements BatchTraceStore.
// It is a safe no-op when trace storage is unavailable or batch context is unset,
// and never fails or blocks the caller's execution flow on storage errors.
func RecordBatchTrace(ctx context.Context, anyStore any, in store.AppendHarnessBatchTraceInput) {
	recordBatchTrace(ctx, anyStore, in)
}

func recordBatchTrace(ctx context.Context, anyStore any, in store.AppendHarnessBatchTraceInput) {
	if anyStore == nil {
		return
	}
	traceStore, ok := anyStore.(BatchTraceStore)
	if !ok {
		return
	}
	if strings.TrimSpace(string(in.ProjectID)) == "" ||
		strings.TrimSpace(in.BatchID) == "" ||
		strings.TrimSpace(in.StepKind) == "" ||
		strings.TrimSpace(in.Status) == "" {
		return
	}
	traceCtx := context.Background()
	if ctx != nil {
		traceCtx = context.WithoutCancel(ctx)
	}
	if _, err := traceStore.AppendHarnessBatchTrace(traceCtx, in); err != nil {
		slog.Debug("harness batch trace append skipped on error",
			"projectId", in.ProjectID,
			"batchId", in.BatchID,
			"stepKind", in.StepKind,
			"status", in.Status,
			"err", err,
		)
	}
}
