package daemon

import (
	"context"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type policyAwareUnifiedFullAutoService struct {
	store  *sqlite.Store
	compat *harnessloop.UnifiedFullAutoCompat
}

func buildHarnessFullAutoService(store *sqlite.Store, compat *harnessloop.UnifiedFullAutoCompat) controllers.HarnessFullAutoService {
	if compat == nil {
		return nil
	}
	return &policyAwareUnifiedFullAutoService{store: store, compat: compat}
}

func (s *policyAwareUnifiedFullAutoService) Start(ctx context.Context, in harnessloop.StartFullAutoInput) (sqlitestore.HarnessFullAutoSnapshot, error) {
	if s.store != nil && strings.TrimSpace(string(in.ProjectID)) != "" && !in.QuarantineOnStuck {
		pol := resolveProjectStudioPolicy(ctx, s.store, in.ProjectID)
		if strings.EqualFold(strings.TrimSpace(pol.AutonomyMode), sqlitestore.HarnessAutonomyZeroTouchDevLease) {
			in.QuarantineOnStuck = true
		}
	}
	return s.compat.Start(ctx, in)
}

func (s *policyAwareUnifiedFullAutoService) Stop(ctx context.Context, projectID domain.ProjectID) (sqlitestore.HarnessFullAutoSnapshot, error) {
	return s.compat.Stop(ctx, projectID)
}

func (s *policyAwareUnifiedFullAutoService) GetLatest(ctx context.Context, projectID domain.ProjectID) (sqlitestore.HarnessFullAutoSnapshot, error) {
	return s.compat.GetLatest(ctx, projectID)
}

// RecoverUnifiedRunsOnStartup marks orphaned RUNNING/STOPPING unified runs cleanly STOPPED after a daemon restart
// so they can be inspected or replayed without stale active locks.
func (s *harnessStudioDAGService) RecoverUnifiedRunsOnStartup(ctx context.Context) (int, error) {
	if s == nil || s.store == nil {
		return 0, nil
	}
	active, err := s.store.ListActiveHarnessUnifiedRuns(ctx, "")
	if err != nil {
		return 0, err
	}
	recovered := 0
	now := time.Now().UTC().Truncate(time.Millisecond)
	stoppedStatus := sqlitestore.HarnessUnifiedStatusStopped
	zeroPause := 0
	errMsg := "interrupted by daemon restart; use replay to resume safely"
	for _, r := range active {
		if r.Status != sqlitestore.HarnessUnifiedStatusRunning && r.Status != sqlitestore.HarnessUnifiedStatusStopping {
			continue
		}
		if _, uErr := s.store.UpdateHarnessUnifiedRunState(ctx, sqlitestore.UpdateHarnessUnifiedRunStateInput{
			BatchID:       r.BatchID,
			Status:        &stoppedStatus,
			PausedAtPhase: &zeroPause,
			ErrorMessage:  &errMsg,
			StoppedAt:     &now,
			FinishedAt:    &now,
		}); uErr != nil {
			return recovered, uErr
		}
		_, _ = s.store.AppendHarnessBatchTrace(ctx, sqlitestore.AppendHarnessBatchTraceInput{
			ProjectID: r.ProjectID,
			BatchID:   r.BatchID,
			PhaseNo:   r.CurrentPhase,
			StepKind:  harnessloop.TraceStepBatchEnd,
			Status:    harnessloop.TraceStatusStopped,
			ActorRole: "HARNESS_RUNNER",
			Revision:  r.FinalRevision,
			Payload:   map[string]any{"reason": "daemon_restart_recovery"},
		})
		recovered++
	}
	return recovered, nil
}

func unifiedToLegacyBatchRunState(st harnessloop.UnifiedRunState) harnessloop.StudioDAGBatchRunState {
	return harnessloop.StudioDAGBatchRunState{
		ProjectID:        st.ProjectID,
		BatchID:          st.BatchID,
		Status:           st.Status,
		CurrentPhase:     st.CurrentPhase,
		CompletedPhase:   st.CompletedPhase,
		TotalNodes:       st.TotalNodes,
		DoneNodes:        st.DoneNodes,
		QuarantinedNodes: st.QuarantinedNodes,
		BlockedNodes:     st.BlockedNodes,
		RunningNodes:     st.RunningNodes,
		PendingNodes:     st.PendingNodes,
		DoneCount:        len(st.DoneNodes),
		QuarantinedCount: len(st.QuarantinedNodes),
		BlockedCount:     len(st.BlockedNodes),
		FinalRevision:    st.FinalRevision,
		Error:            st.ErrorMessage,
		StartedAt:        st.StartedAt,
		UpdatedAt:        st.UpdatedAt,
		FinishedAt:       st.FinishedAt,
		Result:           st.Result,
	}
}
