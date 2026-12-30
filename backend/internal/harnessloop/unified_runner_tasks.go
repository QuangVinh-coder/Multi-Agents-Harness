package harnessloop

import (
	"context"
	"errors"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrHarnessNoSpecialistTasks means intake cannot hand any work to a specialist.
var ErrHarnessNoSpecialistTasks = errors.New("create at least one specialist task with the Orchestrator in Chat before starting this run")

// HasSpecialistTasks reports whether this batch has any work for Phase 3.
// Intake, review and release nodes alone cannot deliver a change.
func HasSpecialistTasks(nodes []store.HarnessProductionDAGNode) bool {
	for _, node := range nodes {
		if node.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec {
			return true
		}
	}
	return false
}

// requirePlannedTasks protects starts and previously saved runs before they enter the queue.
// WARNING: Call before persisting RUNNING or resetting nodes for replay. Only a fresh
// intake can create tasks from initial nodes or a planner. Quick selects sessions separately.
func (runner *StudioDAGBatchRunner) requirePlannedTasks(requestContext context.Context, request UnifiedRunRequest, freshIntake bool) error {
	if request.Preset != store.HarnessUnifiedPresetStandard && request.Preset != store.HarnessUnifiedPresetFullStudio {
		return nil
	}
	if freshIntake {
		if request.IntakePlannerFn != nil && len(request.InitialNodes) == 0 {
			return nil
		}
		for _, node := range request.InitialNodes {
			kind := strings.TrimSpace(node.PhaseKind)
			if node.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec {
				return nil
			}
			if node.PhaseNo == 0 && (kind == "" || strings.EqualFold(kind, store.HarnessDAGPhaseSpecialistExec)) {
				return nil
			}
		}
	}
	snapshot, readError := runner.Orchestrator.Store.GetHarnessProductionDAGSnapshot(requestContext, request.ProjectID, request.BatchID)
	if readError != nil {
		return readError
	}
	if !HasSpecialistTasks(snapshot.Nodes) {
		return ErrHarnessNoSpecialistTasks
	}
	return nil
}
