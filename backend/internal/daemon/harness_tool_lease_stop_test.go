package daemon

import (
	"context"
	"errors"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// TestToolLease_StopFindsTheRedTeamRepair: the repair after an attack takes a
// lease of its own, outside of the executors. Only the Stop of its run ends it.
func TestToolLease_StopFindsTheRedTeamRepair(t *testing.T) {
	f := newToolLeaseFixture(t)
	sid := f.session(domain.KindWorker, "src/**")
	if _, err := f.store.UpsertHarnessProjectPolicy(f.ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID: f.project, PackID: "generic", WorkspaceMode: sqlitestore.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: zeroTouch,
	}); err != nil {
		t.Fatal(err)
	}
	for _, batch := range []string{"batch-repair", "batch-other"} {
		if _, err := f.store.UpsertHarnessUnifiedRun(f.ctx, sqlitestore.UpsertHarnessUnifiedRunInput{
			BatchID: batch, ProjectID: f.project, PackID: "generic", Preset: sqlitestore.HarnessUnifiedPresetFullStudio,
			RunMode: sqlitestore.HarnessUnifiedRunModeUnattended, Status: sqlitestore.HarnessUnifiedStatusRunning, CurrentPhase: 5,
		}); err != nil {
			t.Fatal(err)
		}
		// Both runs have a task for this session.
		if _, err := f.store.UpsertHarnessProductionDAGNode(f.ctx, sqlitestore.UpsertHarnessProductionDAGNodeInput{
			ID: "node-" + batch, ProjectID: f.project, BatchID: batch, PhaseNo: sqlitestore.HarnessDAGPhaseNoSpecialistExec, GuildID: "07",
			Title: "Repaired", TaskPrompt: "Work", AllowedFilesScope: "src/**", SessionID: sid,
		}); err != nil {
			t.Fatal(err)
		}
	}
	node, err := f.store.GetHarnessProductionDAGNode(f.ctx, "node-batch-repair")
	if err != nil {
		t.Fatal(err)
	}
	stop := func(batch string) {
		if _, err := (&harnessloop.StudioDAGOrchestrator{Store: f.store}).StopBatchRun(f.ctx, f.project, batch); err != nil {
			t.Fatal(err)
		}
	}
	turnEnded := errors.New("the repair turn ended")
	svc := &harnessStudioDAGService{store: f.store, coord: &harnessloop.Coordinator{Store: f.store, DefaultAutoFixFn: func(context.Context, harnessloop.FixRequest) error {
		f.turn(sid, domain.MessageOriginAutomation)
		bearer := f.bearer(string(sid))
		if got := f.ask(string(sid), "unity-antigravity-v2", bearer); got.Action != "token" || got.Token == "" {
			t.Errorf("under its own lease: %q %s", got.Action, got.Message)
		}
		stop("batch-other")
		if got := f.ask(string(sid), "unity-antigravity-v2", bearer); got.Action != "token" || got.Token == "" {
			t.Errorf("after the stop of another run: %q %s", got.Action, got.Message)
		}
		stop("batch-repair")
		f.want(sid, "refuse", "", "after the stop of its own run")
		return turnEnded
	}}}
	if _, err := svc.buildRedTeamRepairFn(f.project, "batch-repair", f.root)(f.ctx, harnessloop.GuildRedTeamRepairOrder{GuildID: node.GuildID}); !errors.Is(err, turnEnded) {
		t.Fatalf("repair = %v", err)
	}
}
