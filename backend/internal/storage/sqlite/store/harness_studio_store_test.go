package store_test

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestHarnessProjectPoliciesAndUnity3DStudioDefaults(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	seedProject(t, s, "proj-studio")

	// Unconfigured project returns conservative Manual Grants + Worktree defaults.
	def, err := s.GetHarnessProjectPolicy(ctx, "proj-studio")
	if err != nil {
		t.Fatalf("get default policy: %v", err)
	}
	if def.AutonomyMode != sqlitestore.HarnessAutonomyManualGrants ||
		def.WorkspaceMode != sqlitestore.HarnessWorkspaceModeWorktree ||
		def.VerificationProfile != sqlitestore.HarnessVerificationProfileGeneric ||
		def.MaxRedteamRounds != 2 ||
		def.MaxRepairIterations != 3 {
		t.Fatalf("unexpected default policy: %+v", def)
	}

	// Switching to unity-3d-studio populates canonical Unity/Blender ignore globs, .meta sidecars, and active processes,
	// while always keeping main and master protected even if caller omits them.
	pol, err := s.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:           "proj-studio",
		AutonomyMode:        sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		ProtectedBranches:   []string{"release"},
		VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
	})
	if err != nil {
		t.Fatalf("upsert unity-3d-studio policy: %v", err)
	}
	for _, mustBranch := range []string{"main", "master", "release"} {
		if !slices.Contains(pol.ProtectedBranches, mustBranch) {
			t.Fatalf("expected protected branches %v to contain %q", pol.ProtectedBranches, mustBranch)
		}
	}
	for _, mustIgnore := range []string{"Library/**", "Temp/**", "Logs/**", "Obj/**", "UserSettings/**", "*.csproj", "*.sln", "*.blend1", "QA_Artifacts/**"} {
		if !slices.Contains(pol.IgnoreGlobs, mustIgnore) {
			t.Fatalf("expected unity-3d-studio ignore globs %v to contain %q", pol.IgnoreGlobs, mustIgnore)
		}
	}
	if !slices.Contains(pol.AutoPairSidecarExts, ".meta") {
		t.Fatalf("expected .meta in sidecars, got %v", pol.AutoPairSidecarExts)
	}
	for _, proc := range []string{"Unity.exe", "blender.exe", "dotnet.exe", "msbuild.exe", "uv.exe", "psql.exe"} {
		if !slices.Contains(pol.ActiveProcessNames, proc) {
			t.Fatalf("expected %q in activeProcessNames, got %v", proc, pol.ActiveProcessNames)
		}
	}

	loaded, found, err := s.GetStoredHarnessProjectPolicy(ctx, "proj-studio")
	if err != nil || !found {
		t.Fatalf("expected stored policy, found=%v err=%v", found, err)
	}
	if loaded.AutonomyMode != sqlitestore.HarnessAutonomyZeroTouchDevLease ||
		loaded.WorkspaceMode != sqlitestore.HarnessWorkspaceModeInPlaceBranchLease {
		t.Fatalf("unexpected reloaded policy: %+v", loaded)
	}

	if _, err := s.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:    "proj-studio",
		AutonomyMode: "UNSAFE_AUTO_ROOT",
	}); err == nil {
		t.Fatalf("expected invalid autonomyMode to fail")
	}
}

func TestHarnessStudioGuildsTwelveDefaultsAndThreeTierInheritance(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	// Migration seeds all 12 canonical guilds (01..12) at APP/default scope out-of-the-box.
	guilds, err := s.ListHarnessStudioGuilds(ctx, sqlitestore.HarnessRoleScopeApp, sqlitestore.HarnessAppScopeDefaultID)
	if err != nil {
		t.Fatalf("list seeded APP studio guilds: %v", err)
	}
	if len(guilds) != 12 {
		t.Fatalf("expected 12 seeded studio guilds, got %d", len(guilds))
	}
	wantOrder := []string{
		sqlitestore.HarnessGuildDesignEconomy,
		sqlitestore.HarnessGuildConceptArt,
		sqlitestore.HarnessGuild3DTechArt,
		sqlitestore.HarnessGuildRigAnim,
		sqlitestore.HarnessGuildVFXRendering,
		sqlitestore.HarnessGuildAudio,
		sqlitestore.HarnessGuildGameplayUI,
		sqlitestore.HarnessGuildNetcodeBackend,
		sqlitestore.HarnessGuildPipelineTooling,
		sqlitestore.HarnessGuildQAPerfRedTeam,
		sqlitestore.HarnessGuildL10nLiveOps,
		sqlitestore.HarnessGuildHarnessMeta,
	}
	for idx, wantID := range wantOrder {
		if guilds[idx].GuildID != wantID || guilds[idx].DepartmentNo != idx+1 {
			t.Fatalf("guild[%d] = (%s, dept %d), want (%s, dept %d)",
				idx, guilds[idx].GuildID, guilds[idx].DepartmentNo, wantID, idx+1)
		}
		if len(guilds[idx].AllowedWriteGlobs) == 0 {
			t.Fatalf("guild %s must define non-empty allowedWriteGlobs", wantID)
		}
	}

	// Canonical defaults must not include shadowed dead-grant globs or legacy Unity Netcode directory.
	canonicalByID := make(map[string]sqlitestore.HarnessStudioGuild, 12)
	for _, g := range sqlitestore.CanonicalHarnessStudioGuilds() {
		canonicalByID[g.GuildID] = g
	}
	if slices.Contains(canonicalByID[sqlitestore.HarnessGuildDesignEconomy].AllowedWriteGlobs, "Contracts/Economy/**") {
		t.Fatalf("canonical guild.design_economy must not include shadowed Contracts/Economy/**")
	}
	if slices.Contains(canonicalByID[sqlitestore.HarnessGuildAudio].AllowedWriteGlobs, "Tools/Verification/audio_*") {
		t.Fatalf("canonical guild.audio must not include shadowed Tools/Verification/audio_*")
	}
	if slices.Contains(canonicalByID[sqlitestore.HarnessGuildHarnessMeta].AllowedWriteGlobs, "Contracts/**") {
		t.Fatalf("canonical guild.harness_meta must not include shadowed Contracts/**")
	}
	if !slices.Contains(canonicalByID[sqlitestore.HarnessGuildNetcodeBackend].AllowedWriteGlobs, "Assets/Scripts/Networking/**") ||
		slices.Contains(canonicalByID[sqlitestore.HarnessGuildNetcodeBackend].AllowedWriteGlobs, "Assets/Scripts/Netcode/**") {
		t.Fatalf("canonical guild.netcode_backend must use Assets/Scripts/Networking/**, got %v",
			canonicalByID[sqlitestore.HarnessGuildNetcodeBackend].AllowedWriteGlobs)
	}

	// Wildcard root "." write glob on a guild must be rejected fail-closed.
	if _, err := s.UpsertHarnessStudioGuild(ctx, sqlitestore.UpsertHarnessStudioGuildInput{
		ScopeType:         sqlitestore.HarnessRoleScopeProject,
		ScopeID:           "proj-g",
		GuildID:           sqlitestore.HarnessGuild3DTechArt,
		AllowedWriteGlobs: []string{"."},
	}); !stderrors.Is(err, sqlitestore.ErrHarnessGrantScopeUnbounded) {
		t.Fatalf("expected ErrHarnessGrantScopeUnbounded for wildcard guild write glob, got %v", err)
	}

	// APP -> PROJECT -> SESSION routing inheritance for a guild.
	if _, err := s.UpsertHarnessStudioGuild(ctx, sqlitestore.UpsertHarnessStudioGuildInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp,
		GuildID:   sqlitestore.HarnessGuild3DTechArt,
		Provider:  "codex",
		Model:     "gpt-5.4",
		Effort:    "high",
		Fallbacks: []string{"agy/gemini-4-hydrogen-medium"},
	}); err != nil {
		t.Fatalf("upsert APP guild routing: %v", err)
	}
	if _, err := s.UpsertHarnessStudioGuild(ctx, sqlitestore.UpsertHarnessStudioGuildInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject,
		ScopeID:   "proj-g",
		GuildID:   sqlitestore.HarnessGuild3DTechArt,
		Provider:  "claude-code",
		Model:     "claude-sonnet-4-5",
	}); err != nil {
		t.Fatalf("upsert PROJECT guild routing: %v", err)
	}
	resolved, err := s.ResolveHarnessStudioGuild(ctx, "proj-g", "sess-g", sqlitestore.HarnessGuild3DTechArt)
	if err != nil {
		t.Fatalf("resolve guild: %v", err)
	}
	if resolved.Provider != "claude-code" || resolved.Model != "claude-sonnet-4-5" || resolved.Effort != "" {
		t.Fatalf("expected provider switch at PROJECT scope to clear APP effort, got %+v", resolved)
	}
	if !slices.Contains(resolved.RequiredEvidenceKinds, sqlitestore.HarnessEvidenceBlenderViewport8View) {
		t.Fatalf("expected canonical 3d_techart evidence kinds preserved, got %v", resolved.RequiredEvidenceKinds)
	}
}

func TestHarnessStudioGuildsUpgradeOnlyLegacyAppGlobs(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	const audio = sqlitestore.HarnessGuildAudio
	legacy, err := s.GetHarnessStudioGuild(ctx, sqlitestore.HarnessRoleScopeApp, "", audio)
	if err != nil || !slices.Contains(legacy.AllowedWriteGlobs, "Tools/Verification/audio_*") {
		t.Fatalf("expected migration's legacy audio defaults, got %v, err=%v", legacy.AllowedWriteGlobs, err)
	}
	if _, err := s.UpsertHarnessStudioGuild(ctx, sqlitestore.UpsertHarnessStudioGuildInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: "project", GuildID: audio,
		AllowedWriteGlobs: legacy.AllowedWriteGlobs,
	}); err != nil {
		t.Fatal(err)
	}
	seed := func(wantEvents int) {
		t.Helper()
		before, err := s.LatestSeq(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.SeedDefaultHarnessStudioGuilds(ctx); err != nil {
			t.Fatal(err)
		}
		events, err := s.EventsAfter(ctx, before, 12)
		if err != nil || len(events) != wantEvents {
			t.Fatalf("guild upgrade emitted %d events, want %d, err=%v", len(events), wantEvents, err)
		}
		for _, event := range events {
			if event.Type != cdc.EventType(sqlitestore.ChangeLogEventHarnessDAGUpdated) {
				t.Fatalf("unexpected guild upgrade event %s", event.Type)
			}
		}
	}
	seed(4)
	for _, id := range []string{sqlitestore.HarnessGuildDesignEconomy, audio, sqlitestore.HarnessGuildNetcodeBackend, sqlitestore.HarnessGuildHarnessMeta} {
		want, ok := sqlitestore.CanonicalHarnessStudioGuildByID(id)
		got, err := s.ResolveHarnessStudioGuild(ctx, "other", "", id)
		if !ok || err != nil || !slices.Equal(got.AllowedWriteGlobs, want.AllowedWriteGlobs) {
			t.Errorf("%s after upgrade: got %v, want %v, err=%v", id, got.AllowedWriteGlobs, want.AllowedWriteGlobs, err)
		}
	}

	custom := append(slices.Clone(legacy.AllowedWriteGlobs), "Owner/Audio/**")
	if _, err := s.UpsertHarnessStudioGuild(ctx, sqlitestore.UpsertHarnessStudioGuildInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp, GuildID: audio, AllowedWriteGlobs: custom,
	}); err != nil {
		t.Fatal(err)
	}
	seed(0)
	for project, want := range map[string][]string{"other": custom, "project": legacy.AllowedWriteGlobs} {
		got, err := s.ResolveHarnessStudioGuild(ctx, project, "", audio)
		if err != nil || !slices.Equal(got.AllowedWriteGlobs, want) {
			t.Errorf("overrode %q audio scope: got %v, want %v, err=%v", project, got.AllowedWriteGlobs, want, err)
		}
	}
}

func TestHarnessQualityContractAndProductionDAGLifecycleWithCDC(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid := "proj-dag"
	seedProject(t, s, pid)

	beforeSeq, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	contract, err := s.UpsertHarnessQualityContract(ctx, sqlitestore.UpsertHarnessQualityContractInput{
		ID:              "qc-batch-1",
		ProjectID:       domain.ProjectID(pid),
		BatchID:         "batch-studio-1",
		NormalizedBrief: "Build combat sword slash with 8-view Blender check, URP filmstrip, and audio hit sync.",
		AcceptanceCriteria: []sqlitestore.HarnessAcceptanceCriterion{
			{
				ID:                   "AC-1",
				GuildID:              sqlitestore.HarnessGuild3DTechArt,
				Title:                "Manifold sword mesh with clean UVs",
				VerificationMethod:   "3d-qa-inspector",
				AntiMockRule:         "no_primitive_placeholder_meshes",
				RequiredEvidenceKind: sqlitestore.HarnessEvidenceBlenderViewport8View,
				Mandatory:            true,
				Status:               "PENDING",
			},
		},
		Rubric:            map[string]any{"minScore": 90},
		ArchitectProvider: "claude-code",
		ArchitectModel:    "claude-opus-4-6",
	})
	if err != nil {
		t.Fatalf("upsert quality contract: %v", err)
	}
	if len(contract.AcceptanceCriteria) != 1 || contract.AcceptanceCriteria[0].ID != "AC-1" {
		t.Fatalf("unexpected contract criteria: %+v", contract)
	}

	// Cycle in DAG must be rejected atomically without partial commit.
	if _, err := s.UpsertHarnessProductionDAGNodes(ctx, domain.ProjectID(pid), "batch-cycle", []sqlitestore.UpsertHarnessProductionDAGNodeInput{
		{
			ID: "n1", PhaseNo: 3, PhaseKind: sqlitestore.HarnessDAGPhaseSpecialistExec,
			GuildID: sqlitestore.HarnessGuild3DTechArt, Title: "Mesh", TaskPrompt: "Model mesh",
			DependsOnNodeIDs: []string{"n2"}, AllowedFilesScope: "Assets/Art/Models/**",
		},
		{
			ID: "n2", PhaseNo: 3, PhaseKind: sqlitestore.HarnessDAGPhaseSpecialistExec,
			GuildID: sqlitestore.HarnessGuildRigAnim, Title: "Rig", TaskPrompt: "Rig mesh",
			DependsOnNodeIDs: []string{"n1"}, AllowedFilesScope: "Assets/Art/Rigs/**",
		},
	}); !stderrors.Is(err, sqlitestore.ErrHarnessDAGCycle) {
		t.Fatalf("expected ErrHarnessDAGCycle, got %v", err)
	}

	// Valid 6-phase DAG batch.
	dagSnap, err := s.UpsertHarnessProductionDAGNodes(ctx, domain.ProjectID(pid), "batch-studio-1", []sqlitestore.UpsertHarnessProductionDAGNodeInput{
		{
			ID: "node-3d", PhaseNo: 3, PhaseKind: sqlitestore.HarnessDAGPhaseSpecialistExec,
			GuildID: sqlitestore.HarnessGuild3DTechArt, Title: "Sword Mesh", TaskPrompt: "Create sword",
			SeqOrder: 1,
		},
		{
			ID: "node-anim", PhaseNo: 3, PhaseKind: sqlitestore.HarnessDAGPhaseSpecialistExec,
			GuildID: sqlitestore.HarnessGuildRigAnim, Title: "Slash Anim", TaskPrompt: "Animate slash",
			DependsOnNodeIDs: []string{"node-3d"}, SeqOrder: 2,
		},
		{
			ID: "node-redteam", PhaseNo: 5, PhaseKind: sqlitestore.HarnessDAGPhaseBlackboxRedTeam,
			GuildID: sqlitestore.HarnessGuildQAPerfRedTeam, Title: "Adversarial Playtest", TaskPrompt: "Probe surface",
			DependsOnNodeIDs: []string{"node-anim"}, SeqOrder: 3,
		},
	})
	if err != nil {
		t.Fatalf("upsert valid DAG: %v", err)
	}
	if len(dagSnap.Nodes) != 3 {
		t.Fatalf("expected 3 DAG nodes, got %d", len(dagSnap.Nodes))
	}
	// node-3d derived AllowedFilesScope and RequiredMutexKeys automatically from guild.3d_techart!
	if dagSnap.Nodes[0].AllowedFilesScope == "" || dagSnap.Nodes[0].AllowedFilesScope == "." {
		t.Fatalf("expected derived guild scope on node-3d, got %q", dagSnap.Nodes[0].AllowedFilesScope)
	}

	ready, err := s.ListReadyHarnessProductionDAGNodes(ctx, domain.ProjectID(pid), "batch-studio-1")
	if err != nil || len(ready) != 1 || ready[0].ID != "node-3d" {
		t.Fatalf("expected only node-3d ready initially, got %+v err=%v", ready, err)
	}

	handoffRev := "abc1234"
	if _, err := s.UpdateHarnessProductionDAGNodeState(ctx, sqlitestore.UpdateHarnessProductionDAGNodeStateInput{
		NodeID:          "node-3d",
		Status:          sqlitestore.HarnessDAGNodeDone,
		HandoffRevision: &handoffRev,
	}); err != nil {
		t.Fatalf("mark node-3d DONE: %v", err)
	}

	readyAfter, err := s.ListReadyHarnessProductionDAGNodes(ctx, domain.ProjectID(pid), "batch-studio-1")
	if err != nil || len(readyAfter) != 1 || readyAfter[0].ID != "node-anim" {
		t.Fatalf("expected node-anim ready after node-3d DONE, got %+v err=%v", readyAfter, err)
	}

	events, err := s.EventsAfter(ctx, beforeSeq, 20)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	var contractEvents, dagEvents int
	for _, ev := range events {
		if ev.Type == cdc.EventType(sqlitestore.ChangeLogEventHarnessContractUpdated) && ev.ProjectID == pid && ev.SessionID == "" {
			contractEvents++
		}
		if ev.Type == cdc.EventType(sqlitestore.ChangeLogEventHarnessDAGUpdated) && ev.ProjectID == pid && ev.SessionID == "" {
			dagEvents++
		}
	}
	if contractEvents < 1 || dagEvents < 2 {
		t.Fatalf("expected contractEvents>=1 and dagEvents>=2, got contract=%d dag=%d", contractEvents, dagEvents)
	}
}

func TestHarnessEvidenceArtifactsAndCDC(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid := "proj-evidence"
	sid := seedHarnessReviewSession(t, s, pid)

	beforeSeq, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	if _, err := s.RegisterHarnessEvidenceArtifact(ctx, sqlitestore.RegisterHarnessEvidenceArtifactInput{
		ProjectID:        domain.ProjectID(pid),
		SessionID:        sid,
		RunID:            "run-ev-1",
		Kind:             "invalid kind!",
		FilePath:         "QA_Artifacts/bad.png",
		SHA256:           "deadbeef",
		VerifiedRevision: "rev-ev-1",
	}); err == nil {
		t.Fatalf("expected invalid evidence kind slug to fail")
	}

	ev1, err := s.RegisterHarnessEvidenceArtifact(ctx, sqlitestore.RegisterHarnessEvidenceArtifactInput{
		ID:               "ev-filmstrip-1",
		ProjectID:        domain.ProjectID(pid),
		SessionID:        sid,
		RunID:            "run-ev-1",
		RoundID:          "round-qa-1",
		ACID:             "AC-2",
		GuildID:          sqlitestore.HarnessGuildVFXRendering,
		Kind:             sqlitestore.HarnessEvidenceURPFilmstrip8Frame,
		FilePath:         "QA_Artifacts/slash_urp_8frame.png",
		SHA256:           "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		MimeType:         "image/png",
		Metrics:          map[string]any{"fpsAvg": 61.4, "vramMb": 1480},
		VerifiedRevision: "rev-ev-1",
	})
	if err != nil {
		t.Fatalf("register evidence artifact: %v", err)
	}
	if ev1.Metrics["fpsAvg"] != 61.4 {
		t.Fatalf("expected round-tripped metrics, got %+v", ev1.Metrics)
	}

	byRev, err := s.ListHarnessEvidenceArtifactsForSession(ctx, sid, "rev-ev-1")
	if err != nil || len(byRev) != 1 || byRev[0].ID != "ev-filmstrip-1" {
		t.Fatalf("expected 1 artifact at rev-ev-1, got %+v err=%v", byRev, err)
	}

	events, err := s.EventsAfter(ctx, beforeSeq, 20)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	var found bool
	for _, ev := range events {
		if ev.Type == cdc.EventType(sqlitestore.ChangeLogEventHarnessEvidenceUpdated) &&
			ev.ProjectID == pid &&
			ev.SessionID == string(sid) {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected session-scoped %s CDC event", sqlitestore.ChangeLogEventHarnessEvidenceUpdated)
	}
}

func TestHarnessResourceLeasesAtomicMutexProtectedBranchesAndReapCDC(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid := "proj-leases"
	seedProject(t, s, pid)

	beforeSeq, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	// Protected branches main and master must NEVER acquire an in-place lease!
	for _, protectedBranch := range []string{"main", "master", "MAIN"} {
		if _, err := s.AcquireHarnessResourceLease(ctx, sqlitestore.AcquireHarnessResourceLeaseInput{
			ResourceKey:     sqlitestore.HarnessResourceKeyWorkspace(`D:\GameProject\GameProject3D`),
			ProjectID:       domain.ProjectID(pid),
			HolderSessionID: "sess-1",
			HolderRunID:     "run-1",
			BranchName:      protectedBranch,
		}); !stderrors.Is(err, sqlitestore.ErrHarnessProtectedBranchLease) {
			t.Fatalf("expected ErrHarnessProtectedBranchLease for branch %q, got %v", protectedBranch, err)
		}
	}

	t0 := time.Now().UTC().Truncate(time.Millisecond)
	wsKey := sqlitestore.HarnessResourceKeyWorkspace(`D:\GameProject\GameProject3D`)
	leases, err := s.AcquireHarnessResourceLeases(ctx, []sqlitestore.AcquireHarnessResourceLeaseInput{
		{
			ResourceKey: wsKey, ProjectID: domain.ProjectID(pid),
			HolderSessionID: "sess-1", HolderRunID: "run-1", HolderPID: 1234,
			BranchName: "dev", PreLeaseHeadSHA: "head-sha-1", PreLeaseTreeSHA: "tree-sha-1",
			LeaseTokenHash: "sha256-tok-1", TTL: 5 * time.Minute, Now: t0,
		},
		{
			ResourceKey: sqlitestore.HarnessResourceKeyGPUHost, ProjectID: domain.ProjectID(pid),
			HolderSessionID: "sess-1", HolderRunID: "run-1", HolderPID: 1234,
			BranchName: "dev", TTL: 5 * time.Minute, Now: t0,
		},
	})
	if err != nil || len(leases) != 2 {
		t.Fatalf("acquire multi-key leases: leases=%+v err=%v", leases, err)
	}

	// Competing run trying to acquire gpu:host + blender:host must fail all-or-nothing without leaking blender:host.
	if _, err := s.AcquireHarnessResourceLeases(ctx, []sqlitestore.AcquireHarnessResourceLeaseInput{
		{
			ResourceKey: sqlitestore.HarnessResourceKeyBlenderHost, ProjectID: domain.ProjectID(pid),
			HolderSessionID: "sess-2", HolderRunID: "run-2", BranchName: "dev", TTL: 5 * time.Minute, Now: t0,
		},
		{
			ResourceKey: sqlitestore.HarnessResourceKeyGPUHost, ProjectID: domain.ProjectID(pid),
			HolderSessionID: "sess-2", HolderRunID: "run-2", BranchName: "dev", TTL: 5 * time.Minute, Now: t0,
		},
	}); !stderrors.Is(err, sqlitestore.ErrHarnessResourceLeaseBusy) {
		t.Fatalf("expected ErrHarnessResourceLeaseBusy, got %v", err)
	}
	if _, err := s.GetHarnessResourceLease(ctx, sqlitestore.HarnessResourceKeyBlenderHost); !stderrors.Is(err, sqlitestore.ErrHarnessResourceLeaseNotFound) {
		t.Fatalf("failed multi-key acquire must roll back blender:host, got err=%v", err)
	}

	// Renew by holder succeeds; renew by non-holder fails.
	if _, err := s.RenewHarnessResourceLease(ctx, sqlitestore.HarnessResourceKeyGPUHost, "sess-2", "run-2", 10*time.Minute); !stderrors.Is(err, sqlitestore.ErrHarnessResourceLeaseNotFound) {
		t.Fatalf("expected non-holder renew to fail, got %v", err)
	}
	renewed, err := s.RenewHarnessResourceLease(ctx, sqlitestore.HarnessResourceKeyGPUHost, "sess-1", "run-1", 10*time.Minute)
	if err != nil || !renewed.ExpiresAt.After(t0.Add(5*time.Minute)) {
		t.Fatalf("expected extended expiry on renew, got %+v err=%v", renewed, err)
	}

	// Reap expired leases when clock advances past wsKey expiry (5m), keeping renewed gpu:host (10m) intact!
	reaped, err := s.ReapExpiredHarnessResourceLeases(ctx, t0.Add(6*time.Minute))
	if err != nil || len(reaped) != 1 || reaped[0].ResourceKey != wsKey {
		t.Fatalf("expected only wsKey reaped at +6m, got %+v err=%v", reaped, err)
	}

	// Release remaining leases for run-1.
	releasedCount, err := s.ReleaseHarnessResourceLeasesForRun(ctx, "sess-1", "run-1")
	if err != nil || releasedCount != 1 {
		t.Fatalf("expected 1 remaining lease released, got %d err=%v", releasedCount, err)
	}

	events, err := s.EventsAfter(ctx, beforeSeq, 30)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	var leaseEvents int
	for _, ev := range events {
		if ev.Type == cdc.EventType(sqlitestore.ChangeLogEventHarnessLeaseUpdated) && ev.ProjectID == pid {
			leaseEvents++
		}
	}
	if leaseEvents < 5 {
		t.Fatalf("expected at least 5 %s CDC events (2 acquired + 1 renewed + 1 reaped + 1 released), got %d",
			sqlitestore.ChangeLogEventHarnessLeaseUpdated, leaseEvents)
	}
}

func TestHarnessExperienceMemoriesFingerprintHitCountTopKAndBulkSeedCDC(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid1 := "proj-mem-1"
	pid2 := "proj-mem-2"
	seedProject(t, s, pid1)
	seedProject(t, s, pid2)

	beforeSeq, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	// Upsert-by-fingerprint increments hit_count atomically from 1 -> 2.
	m1, err := s.UpsertHarnessExperienceMemory(ctx, sqlitestore.UpsertHarnessExperienceMemoryInput{
		ID:                "mem-shader-1",
		ProjectID:         domain.ProjectID(pid1),
		GuildID:           sqlitestore.HarnessGuildVFXRendering,
		SourceSessionID:   "sess-vfx-1",
		DefectFingerprint: "urp-pink-shader-missing-pass",
		Severity:          "CRITICAL",
		Symptom:           "Offscreen URP Camera renders magenta fallback",
		RootCause:         "Missing UniversalForward LightMode tag on SubShader pass",
		GuardrailRule:     "Always compile and render offscreen URP camera before QA submission",
	})
	if err != nil || m1.HitCount != 1 || m1.Status != sqlitestore.HarnessExperienceStatusActive {
		t.Fatalf("expected initial hitCount=1 ACTIVE, got %+v err=%v", m1, err)
	}

	m2, err := s.UpsertHarnessExperienceMemory(ctx, sqlitestore.UpsertHarnessExperienceMemoryInput{
		ProjectID:         domain.ProjectID(pid1),
		GuildID:           sqlitestore.HarnessGuildVFXRendering,
		SourceSessionID:   "sess-vfx-2",
		DefectFingerprint: "urp-pink-shader-missing-pass",
		Severity:          "CRITICAL",
		Symptom:           "Offscreen URP Camera renders magenta fallback",
		RootCause:         "Missing UniversalForward LightMode tag on SubShader pass",
		GuardrailRule:     "Always compile and render offscreen URP camera before QA submission",
	})
	if err != nil || m2.HitCount != 2 || m2.ID != m1.ID {
		t.Fatalf("expected fingerprint conflict to increment hitCount=2 on same ID, got %+v err=%v", m2, err)
	}

	// Second distinct memory promoted to a hard gate ranks first in ListTopHarnessExperienceMemories.
	mProm, err := s.UpsertHarnessExperienceMemory(ctx, sqlitestore.UpsertHarnessExperienceMemoryInput{
		ID:                "mem-shader-2",
		ProjectID:         domain.ProjectID(pid1),
		GuildID:           sqlitestore.HarnessGuildVFXRendering,
		DefectFingerprint: "urp-srp-batcher-cbuffer-mismatch",
		Symptom:           "SRP Batcher broken across variant keywords",
		RootCause:         "Per-material properties declared outside UnityPerMaterial CBUFFER",
		GuardrailRule:     "Declare all material properties identically in CBUFFER_START(UnityPerMaterial)",
	})
	if err != nil {
		t.Fatalf("upsert second memory: %v", err)
	}
	if _, err := s.PromoteHarnessExperienceMemory(ctx, mProm.ID, "unity_compile_shader --verify-srp-batcher"); err != nil {
		t.Fatalf("promote memory: %v", err)
	}

	top, err := s.ListTopHarnessExperienceMemories(ctx, domain.ProjectID(pid1), sqlitestore.HarnessGuildVFXRendering, 6)
	if err != nil || len(top) != 2 {
		t.Fatalf("expected 2 top memories, got %+v err=%v", top, err)
	}
	if top[0].ID != mProm.ID || top[0].Status != sqlitestore.HarnessExperienceStatusPromoted {
		t.Fatalf("expected PROMOTED memory ranked first, got %+v", top[0])
	}
	if top[1].ID != m1.ID || top[1].HitCount != 2 {
		t.Fatalf("expected hitCount=2 ACTIVE memory ranked second, got %+v", top[1])
	}

	// Idempotent bulk seed across repeat runs AND across multiple projects in the same database.
	seeds := []sqlitestore.SeedHarnessExperienceMemoryInput{
		{
			ID:                "pitfall-01",
			GuildID:           sqlitestore.HarnessGuild3DTechArt,
			DefectFingerprint: "blender-52-use-nodes-deprecated",
			Severity:          "MAJOR",
			Symptom:           "Deprecation warning on material.use_nodes = True in Blender 5.2",
			RootCause:         "Blender 5.2 node trees are always enabled on materials",
			GuardrailRule:     "Do not assign material.use_nodes = True on Blender 5.2+",
			ReproCheck:        "uv run pytest -v",
			Status:            sqlitestore.HarnessExperienceStatusPromoted,
		},
	}
	seeded1, ins1, err := s.BulkSeedHarnessExperienceMemories(ctx, domain.ProjectID(pid1), seeds)
	if err != nil || ins1 != 1 || len(seeded1) != 1 || seeded1[0].HitCount != 1 {
		t.Fatalf("first seed proj-1 failed: ins=%d seeded=%+v err=%v", ins1, seeded1, err)
	}
	seeded1Repeat, ins1Repeat, err := s.BulkSeedHarnessExperienceMemories(ctx, domain.ProjectID(pid1), seeds)
	if err != nil || ins1Repeat != 0 || seeded1Repeat[0].HitCount != 1 {
		t.Fatalf("repeat seed must be idempotent without bumping hitCount, got ins=%d seeded=%+v err=%v", ins1Repeat, seeded1Repeat, err)
	}
	seeded2, ins2, err := s.BulkSeedHarnessExperienceMemories(ctx, domain.ProjectID(pid2), seeds)
	if err != nil || ins2 != 1 || len(seeded2) != 1 {
		t.Fatalf("second project seed must not collide on template ID, got ins=%d seeded=%+v err=%v", ins2, seeded2, err)
	}

	// Verify real .harness/seed/operational_pitfalls_9.json schema seeds all 9 operational pitfalls cleanly.
	seedPath := filepath.Join("..", "..", "..", "..", "..", ".harness", "seed", "operational_pitfalls_9.json")
	if rawSeed, readErr := os.ReadFile(seedPath); readErr == nil {
		var canonicalSeeds []sqlitestore.SeedHarnessExperienceMemoryInput
		if err := json.Unmarshal(rawSeed, &canonicalSeeds); err != nil {
			t.Fatalf("unmarshal operational_pitfalls_9.json: %v", err)
		}
		if len(canonicalSeeds) != 9 {
			t.Fatalf("expected 9 canonical operational pitfalls, got %d", len(canonicalSeeds))
		}
		seeded9, ins9, err := s.BulkSeedHarnessExperienceMemories(ctx, domain.ProjectID(pid2), canonicalSeeds)
		if err != nil || ins9 != 9 || len(seeded9) != 9 {
			t.Fatalf("bulk seed 9 operational pitfalls failed: ins=%d len=%d err=%v", ins9, len(seeded9), err)
		}
	}

	events, err := s.EventsAfter(ctx, beforeSeq, 30)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	var memEvents int
	for _, ev := range events {
		if ev.Type == cdc.EventType(sqlitestore.ChangeLogEventHarnessMemoryUpdated) {
			memEvents++
		}
	}
	if memEvents < 5 {
		t.Fatalf("expected at least 5 %s CDC events, got %d", sqlitestore.ChangeLogEventHarnessMemoryUpdated, memEvents)
	}
}

func TestHarnessStudioGuildsPolicyAndRoleConfigEmitAtomicCDC(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid := "proj-cdc-config"
	seedProject(t, s, pid)

	beforeSeq, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	if _, err := s.UpsertHarnessStudioGuild(ctx, sqlitestore.UpsertHarnessStudioGuildInput{
		ScopeType:             sqlitestore.HarnessRoleScopeProject,
		ScopeID:               pid,
		GuildID:               sqlitestore.HarnessGuild3DTechArt,
		Provider:              "agy",
		Model:                 "gemini-4-neon-medium",
		AllowedWriteGlobs:     []string{"Assets/Art/**"},
		AllowedMCPServers:     []string{"blender-antigravity-mcp"},
		RequiredEvidenceKinds: []string{"contact_sheet_6view"},
		DefaultMutexKeys:      []string{"blender:host"},
		AntiMockRules:         []string{"no_placeholder_mesh"},
	}); err != nil {
		t.Fatalf("upsert guild: %v", err)
	}

	if _, err := s.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:           domain.ProjectID(pid),
		AutonomyMode:        sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
	}); err != nil {
		t.Fatalf("upsert policy: %v", err)
	}

	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject,
		ScopeID:   pid,
		Role:      "TESTER",
		Provider:  "codex",
		Model:     "gpt-5.4",
		Effort:    "high",
	}); err != nil {
		t.Fatalf("upsert role config: %v", err)
	}

	events, err := s.EventsAfter(ctx, beforeSeq, 30)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	seenKinds := map[string]bool{}
	for _, ev := range events {
		var payload map[string]any
		if err := json.Unmarshal(ev.Payload, &payload); err == nil {
			if kind, ok := payload["kind"].(string); ok {
				seenKinds[kind] = true
			}
		}
	}
	for _, want := range []string{
		"harness_studio_guild_updated",
		"harness_studio_policy_updated",
		"harness_role_config_updated",
	} {
		if !seenKinds[want] {
			t.Fatalf("expected atomic CDC event kind %q, saw %+v", want, seenKinds)
		}
	}
}

// TestHarnessStudioEvidenceUpgrade preserves owner requirements across subsequent daemon starts.
func TestHarnessStudioEvidenceUpgrade(test *testing.T) {
	database := newTestStore(test)
	requestContext := test.Context()
	const guildID = sqlitestore.HarnessGuildQAPerfRedTeam
	seedError := database.SeedDefaultHarnessStudioGuilds(requestContext)
	if seedError != nil {
		test.Fatal(seedError)
	}
	for _, required := range [][]string{{"test_report"}, {"owner_report", "redteam_poc"}} {
		if required[0] == "owner_report" {
			_, writeError := database.UpsertHarnessStudioGuild(requestContext, sqlitestore.UpsertHarnessStudioGuildInput{
				ScopeType: sqlitestore.HarnessRoleScopeApp, GuildID: guildID, RequiredEvidenceKinds: required,
			})
			if writeError != nil {
				test.Fatal(writeError)
			}
		}
		seedError = database.SeedDefaultHarnessStudioGuilds(requestContext)
		guild, readError := database.GetHarnessStudioGuild(requestContext, sqlitestore.HarnessRoleScopeApp, "", guildID)
		if seedError != nil || readError != nil || !slices.Equal(guild.RequiredEvidenceKinds, required) {
			test.Fatalf("seed %v read %v got %v want %v", seedError, readError, guild.RequiredEvidenceKinds, required)
		}
	}
}
