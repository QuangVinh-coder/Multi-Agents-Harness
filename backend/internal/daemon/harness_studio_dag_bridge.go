package daemon

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"strings"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type harnessStudioDAGService struct {
	daemonCtx    context.Context
	store        *sqlite.Store
	coord        *harnessloop.Coordinator
	defaults     harnessStudioDAGDefaults
	sessionSvc   controllers.SessionService
	agentCatalog controllers.AgentCatalog
	log          *slog.Logger
}

func buildHarnessStudioDAGRunner(
	daemonCtx context.Context,
	store *sqlite.Store,
	coord *harnessloop.Coordinator,
	defaults harnessStudioDAGDefaults,
	sessionSvc controllers.SessionService,
	agentCatalog controllers.AgentCatalog,
	log *slog.Logger,
) *harnessStudioDAGService {
	if store == nil || coord == nil || defaults.orchestrator == nil || defaults.batchRunner == nil {
		return nil
	}
	if daemonCtx == nil {
		daemonCtx = context.Background()
	}
	return &harnessStudioDAGService{
		daemonCtx:    daemonCtx,
		store:        store,
		coord:        coord,
		defaults:     defaults,
		sessionSvc:   sessionSvc,
		agentCatalog: agentCatalog,
		log:          log,
	}
}

func (s *harnessStudioDAGService) WaitAll() {
	if s != nil && s.defaults.batchRunner != nil {
		s.defaults.batchRunner.WaitAllBatches()
	}
}

func (s *harnessStudioDAGService) GetBatchRunState(ctx context.Context, projectID domain.ProjectID, batchID string) (harnessloop.StudioDAGBatchRunState, bool, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return harnessloop.StudioDAGBatchRunState{}, false, nil
	}
	bid := strings.TrimSpace(batchID)
	if bid == "" || strings.EqualFold(bid, "latest") {
		if s.store != nil {
			if snap, err := s.store.GetHarnessProductionDAGSnapshot(ctx, projectID, ""); err == nil && strings.TrimSpace(snap.BatchID) != "" {
				bid = snap.BatchID
			}
		}
	}
	if bid == "" || strings.EqualFold(bid, "latest") {
		runs := s.defaults.batchRunner.ListProjectBatchRuns(projectID)
		if len(runs) == 0 {
			return harnessloop.StudioDAGBatchRunState{}, false, nil
		}
		return runs[len(runs)-1], true, nil
	}
	st, ok := s.defaults.batchRunner.GetBatchRunState(bid)
	if !ok || (projectID != "" && st.ProjectID != "" && st.ProjectID != projectID) {
		return harnessloop.StudioDAGBatchRunState{}, false, nil
	}
	return st, true, nil
}

func (s *harnessStudioDAGService) WaitBatchRun(ctx context.Context, batchID string) (harnessloop.StudioDAGBatchRunState, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return harnessloop.StudioDAGBatchRunState{}, harnessloop.ErrStudioDAGBatchNotFound
	}
	return s.defaults.batchRunner.WaitBatchRun(ctx, batchID)
}

func (s *harnessStudioDAGService) StartBatchRun(ctx context.Context, in controllers.RunHarnessStudioDAGInput) (harnessloop.StudioDAGBatchRunState, error) {
	if s == nil || s.store == nil || s.defaults.batchRunner == nil {
		return harnessloop.StudioDAGBatchRunState{}, errors.New("studio DAG runner is unavailable")
	}
	pid := domain.ProjectID(strings.TrimSpace(string(in.ProjectID)))
	if pid == "" {
		return harnessloop.StudioDAGBatchRunState{}, errors.New("projectId is required")
	}
	proj, found, err := s.store.GetProject(ctx, string(pid))
	if err != nil {
		return harnessloop.StudioDAGBatchRunState{}, err
	}
	if !found {
		return harnessloop.StudioDAGBatchRunState{}, sqlitestore.ErrFullAutoNotFound
	}
	workspaceRoot := strings.TrimSpace(proj.Path)
	policy := resolveProjectStudioPolicy(ctx, s.store, pid)

	batchID := strings.TrimSpace(in.BatchID)
	if batchID == "" || strings.EqualFold(batchID, "latest") {
		if latestSnap, sErr := s.store.GetHarnessProductionDAGSnapshot(ctx, pid, ""); sErr == nil && strings.TrimSpace(latestSnap.BatchID) != "" {
			batchID = latestSnap.BatchID
		} else if strings.TrimSpace(in.Brief) != "" {
			batchID = "studio-batch-" + uuid.NewString()[:8]
		} else {
			return harnessloop.StudioDAGBatchRunState{}, harnessloop.ErrStudioDAGBatchNotFound
		}
	}

	existingSnap, snapErr := s.store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID)
	if snapErr != nil {
		return harnessloop.StudioDAGBatchRunState{}, snapErr
	}
	if len(existingSnap.Nodes) == 0 && strings.TrimSpace(in.Brief) == "" {
		return harnessloop.StudioDAGBatchRunState{}, harnessloop.ErrStudioDAGBatchNotFound
	}

	if activeState, ok := s.defaults.batchRunner.GetBatchRunState(batchID); ok && activeState.Status == harnessloop.StudioDAGBatchStatusRunning {
		return activeState, harnessloop.ErrStudioDAGBatchBusy
	}

	rootSID := in.RootSessionID
	if rootSID == "" {
		if sessions, lErr := s.store.ListSessions(ctx, pid); lErr == nil {
			for _, sess := range sessions {
				if !sess.IsTerminated && sess.Kind == domain.KindOrchestrator {
					rootSID = sess.ID
					break
				}
			}
		}
		if rootSID == "" {
			for _, n := range existingSnap.Nodes {
				if n.SessionID != "" {
					rootSID = n.SessionID
					break
				}
			}
		}
	}

	if err := verifyStudioDAGProtectedBranches(ctx, s.store, policy, workspaceRoot, rootSID, existingSnap.Nodes); err != nil {
		return harnessloop.StudioDAGBatchRunState{}, err
	}

	roles, rErr := resolveStudioFourPolarRoles(ctx, s.store, s.coord.ReadOnlyChecker, s.agentCatalog, pid, rootSID)
	if rErr != nil {
		return harnessloop.StudioDAGBatchRunState{}, rErr
	}

	var lockedContractPtr *sqlitestore.HarnessQualityContract
	if qc, qcErr := s.store.GetLatestHarnessQualityContractForBatch(ctx, pid, batchID); qcErr == nil && qc.ID != "" && !qc.LockedAt.IsZero() {
		qcCopy := qc
		lockedContractPtr = &qcCopy
	}

	brief := strings.TrimSpace(in.Brief)
	if brief == "" && lockedContractPtr != nil {
		brief = strings.TrimSpace(lockedContractPtr.NormalizedBrief)
	}
	if brief == "" && rootSID != "" {
		if rootSess, ok, _ := s.store.GetSession(ctx, rootSID); ok {
			brief = strings.TrimSpace(rootSess.Metadata.Prompt)
		}
	}
	if brief == "" {
		titles := make([]string, 0, len(existingSnap.Nodes))
		for _, n := range existingSnap.Nodes {
			if t := strings.TrimSpace(n.Title); t != "" {
				titles = append(titles, fmt.Sprintf("[%s] %s", n.GuildID, t))
			}
		}
		brief = cmp.Or(strings.Join(titles, "; "), "Studio 6-Phase Production Batch "+batchID)
	}

	lintCmd, testCmd := strings.TrimSpace(in.LintCmd), strings.TrimSpace(in.TestCmd)
	if lintCmd == "" && testCmd == "" {
		pLint, pTest, _ := s.store.GetProjectHarnessCommands(ctx, pid)
		lintCmd, testCmd = strings.TrimSpace(pLint), strings.TrimSpace(pTest)
	}

	quarantineOnStuck := strings.EqualFold(strings.TrimSpace(policy.AutonomyMode), sqlitestore.HarnessAutonomyZeroTouchDevLease)
	disableQuarantine := false
	if in.QuarantineOnStuck != nil {
		quarantineOnStuck = *in.QuarantineOnStuck
		disableQuarantine = !*in.QuarantineOnStuck
	}

	hasPhase5Node := false
	for _, n := range existingSnap.Nodes {
		if n.PhaseNo == sqlitestore.HarnessDAGPhaseNoBlackboxRedTeam {
			hasPhase5Node = true
			break
		}
	}
	var redTeamHackerFn func(ctx context.Context, inv harnessloop.RedTeamTurnInvocation) (harnessloop.RedTeamTurnOutput, error)
	if s.defaults.redTeamFn != nil && (strings.TrimSpace(roles.BlackBoxHacker.Provider) != "" || hasPhase5Node) {
		redTeamHackerFn = s.defaults.redTeamFn
	}

	var checkInteractive func(ctx context.Context) (bool, string)
	if rootSID != "" && s.coord.CheckInteractiveFn != nil {
		checkInteractive = func(cCtx context.Context) (bool, string) {
			return s.coord.CheckInteractiveFn(cCtx, rootSID)
		}
	}

	runReq := harnessloop.StudioDAGRunRequest{
		ProjectID:             pid,
		BatchID:               batchID,
		RootSessionID:         rootSID,
		WorkspaceRoot:         workspaceRoot,
		Brief:                 brief,
		MaxParallelNodes:      in.MaxParallel,
		LintCmd:               lintCmd,
		TestCmd:               testCmd,
		QuarantineOnStuck:     quarantineOnStuck,
		DisableQuarantine:     disableQuarantine,
		RollbackNodeChangesFn: buildHarnessScopedRollbackFn(s.store, s.log),
		FourPolarRoles:        &roles,
		QualityContract:       lockedContractPtr,
		SpecQAFn:              s.defaults.specQAFn,
		ResolveNodeWorkspaceFn: func(rCtx context.Context, node sqlitestore.HarnessProductionDAGNode) (string, error) {
			if node.SessionID != "" {
				if sess, ok, sErr := s.store.GetSession(rCtx, node.SessionID); sErr == nil && ok && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
					return strings.TrimSpace(sess.Metadata.WorkspacePath), nil
				}
			}
			return workspaceRoot, nil
		},
		EnsureNodeSessionFn:   s.buildEnsureNodeSessionFn(policy, rootSID),
		InitialExecFn:         s.coord.DefaultInitialExecFn,
		AutoFixFn:             s.coord.DefaultAutoFixFn,
		AutoFixFreshSessionFn: s.coord.AutoFixFreshSessionFn,
		AutoQAFn:              s.coord.DefaultAutoQAFn,
		AutoCTOFn:             s.coord.DefaultAutoCTOFn,
		GuildQAFn:             s.defaults.guildQAFn,
		IntegratedUATFn:       s.defaults.integratedUATFn,
		BuildManifestFn:       s.buildSurfaceManifestFn(pid, batchID),
		RunRedTeamHackerFn:    redTeamHackerFn,
		RedTeamRepairFn:       s.buildRedTeamRepairFn(pid, batchID, workspaceRoot),
		CheckInteractiveFn:    checkInteractive,
	}

	return s.defaults.batchRunner.StartAsyncBatch(s.daemonCtx, runReq)
}

func (s *harnessStudioDAGService) buildEnsureNodeSessionFn(
	policy sqlitestore.HarnessProjectPolicy,
	rootSID domain.SessionID,
) func(ctx context.Context, node sqlitestore.HarnessProductionDAGNode, guild sqlitestore.HarnessStudioGuild) (domain.SessionID, error) {
	if s.sessionSvc == nil || strings.EqualFold(strings.TrimSpace(policy.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease) {
		return nil
	}
	return func(ctx context.Context, node sqlitestore.HarnessProductionDAGNode, guild sqlitestore.HarnessStudioGuild) (domain.SessionID, error) {
		if node.SessionID != "" {
			return node.SessionID, nil
		}
		prompt := strings.TrimSpace(node.TaskPrompt)
		if prompt == "" {
			prompt = fmt.Sprintf("[%s] %s", guild.GuildID, node.Title)
		}
		spawned, _, _, err := s.sessionSvc.Spawn(ctx, ports.SpawnConfig{
			ProjectID:           node.ProjectID,
			ParentSessionID:     rootSID,
			Kind:                domain.KindWorker,
			Harness:             domain.AgentHarness(strings.TrimSpace(guild.Provider)),
			Prompt:              prompt,
			DisplayName:         strings.TrimSpace(node.Title),
			DisplayNameExplicit: strings.TrimSpace(node.Title) != "",
			KeepDisplayName:     strings.TrimSpace(node.Title) != "",
			GrantScope:          strings.TrimSpace(node.AllowedFilesScope),
			AgentConfig: ports.AgentConfig{
				Model:  strings.TrimSpace(guild.Model),
				Effort: strings.TrimSpace(guild.Effort),
			},
		})
		if err != nil {
			return "", err
		}
		if s.store != nil {
			_, _ = s.store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
				SessionID:     spawned.ID,
				Scope:         strings.TrimSpace(node.AllowedFilesScope),
				Role:          "EXECUTOR",
				Model:         cmp.Or(strings.TrimSpace(guild.Model), "default"),
				OwnerOLID:     "OL-STUDIO-DAG-" + node.BatchID,
				Phase:         sqlitestore.HarnessPhase2,
				GuildID:       guild.GuildID,
				DAGNodeID:     node.ID,
				WorkspaceMode: policy.WorkspaceMode,
			})
		}
		return spawned.ID, nil
	}
}

func (s *harnessStudioDAGService) buildSurfaceManifestFn(
	projectID domain.ProjectID,
	batchID string,
) func(ctx context.Context, targetRevision string) (harnessloop.SurfaceManifest, error) {
	return func(ctx context.Context, targetRevision string) (harnessloop.SurfaceManifest, error) {
		manifest := harnessloop.SurfaceManifest{
			Version:        harnessloop.SurfaceManifestVersion,
			ProjectID:      string(projectID),
			TargetRevision: strings.TrimSpace(targetRevision),
		}
		if s.store == nil {
			return manifest, nil
		}
		if snap, err := s.store.GetHarnessProductionDAGSnapshot(ctx, projectID, batchID); err == nil {
			for _, n := range snap.Nodes {
				if n.PhaseNo != sqlitestore.HarnessDAGPhaseNoBlackboxRedTeam || len(n.HandoffPayload) == 0 {
					continue
				}
				if rawEndpoints, ok := n.HandoffPayload["serverEndpoints"].([]any); ok {
					for _, item := range rawEndpoints {
						if ep, sOK := item.(string); sOK && strings.TrimSpace(ep) != "" {
							manifest.ServerEndpoints = append(manifest.ServerEndpoints, strings.TrimSpace(ep))
						}
					}
				}
				if buildPath, ok := n.HandoffPayload["buildOrServerPath"].(string); ok && strings.TrimSpace(buildPath) != "" {
					manifest.BuildOrServerPath = strings.TrimSpace(buildPath)
				}
				if rpcAddr, ok := n.HandoffPayload["playtestRpcAddr"].(string); ok && strings.TrimSpace(rpcAddr) != "" {
					manifest.PlaytestRPCAddr = strings.TrimSpace(rpcAddr)
				}
			}
		}
		return manifest, nil
	}
}

func (s *harnessStudioDAGService) buildRedTeamRepairFn(
	projectID domain.ProjectID,
	batchID string,
	workspaceRoot string,
) func(ctx context.Context, order harnessloop.GuildRedTeamRepairOrder) (string, error) {
	if s.store == nil || s.coord == nil || s.coord.DefaultAutoFixFn == nil {
		return nil
	}
	return func(ctx context.Context, order harnessloop.GuildRedTeamRepairOrder) (string, error) {
		snap, err := s.store.GetHarnessProductionDAGSnapshot(ctx, projectID, batchID)
		if err != nil {
			return "", err
		}
		var targetNode *sqlitestore.HarnessProductionDAGNode
		for i := range snap.Nodes {
			n := snap.Nodes[i]
			if n.PhaseNo == sqlitestore.HarnessDAGPhaseNoSpecialistExec &&
				n.SessionID != "" &&
				strings.EqualFold(strings.TrimSpace(n.GuildID), strings.TrimSpace(order.GuildID)) {
				targetNode = &snap.Nodes[i]
				break
			}
		}
		if targetNode == nil {
			return "", fmt.Errorf("no session-bound Phase 3 DAG node found for owning guild %s", order.GuildID)
		}
		nodeWS := workspaceRoot
		if sess, ok, sErr := s.store.GetSession(ctx, targetNode.SessionID); sErr == nil && ok && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
			nodeWS = strings.TrimSpace(sess.Metadata.WorkspacePath)
		}
		if fixErr := s.coord.DefaultAutoFixFn(ctx, harnessloop.FixRequest{
			SessionID:    targetNode.SessionID,
			WorktreePath: nodeWS,
			Stage:        sqlitestore.HarnessStageRedTeam,
			Revision:     order.TargetRevision,
			Summary:      order.RepairPrompt,
			Findings:     order.Findings,
			GuildID:      order.GuildID,
			DAGNodeID:    targetNode.ID,
		}); fixErr != nil {
			return "", fixErr
		}
		revSnap, trigErr := s.coord.TriggerReview(ctx, harnessloop.TriggerReviewInput{
			SessionID: targetNode.SessionID,
			WorktreePath: nodeWS,
			GuildID:   order.GuildID,
			DAGNodeID: targetNode.ID,
		})
		if trigErr != nil {
			return "", trigErr
		}
		if revSnap.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
			return "", fmt.Errorf("post-redteam repair GuildQA status=%s on session %s", revSnap.State.ReviewStatus, targetNode.SessionID)
		}
		return revSnap.State.CurrentRevision, nil
	}
}
