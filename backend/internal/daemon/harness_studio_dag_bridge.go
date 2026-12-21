package daemon

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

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
	dataDir      string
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

func (s *harnessStudioDAGService) SetDataDir(dir string) {
	if s != nil {
		s.dataDir = strings.TrimSpace(dir)
	}
}

func (s *harnessStudioDAGService) RecoverOnStartup(ctx context.Context) (int, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return 0, nil
	}
	return s.defaults.batchRunner.RecoverOnStartup(ctx)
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
	policy.IgnoreGlobs = effectiveStudioIgnoreGlobs(policy)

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
		resolvedCmds := resolveEffectiveProjectHarnessCommands(ctx, s.store, pid, workspaceRoot)
		lintCmd, testCmd = strings.TrimSpace(resolvedCmds.LintCmd), strings.TrimSpace(resolvedCmds.TestCmd)
	}

	persistPoCBase := filepath.Join(os.TempDir(), "ao-studio-redteam-pocs")
	if strings.TrimSpace(s.dataDir) != "" {
		persistPoCBase = filepath.Join(strings.TrimSpace(s.dataDir), "studio-redteam-pocs")
	}
	persistPoCDir := filepath.Join(persistPoCBase, sanitizeStudioPathSegment(string(pid)), sanitizeStudioPathSegment(batchID))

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

	inPlaceMode := strings.EqualFold(strings.TrimSpace(policy.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease)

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
			if inPlaceMode && workspaceRoot != "" {
				return workspaceRoot, nil
			}
			if node.SessionID != "" {
				if sess, ok, sErr := s.store.GetSession(rCtx, node.SessionID); sErr == nil && ok && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
					return strings.TrimSpace(sess.Metadata.WorkspacePath), nil
				}
			}
			return workspaceRoot, nil
		},
		EnsureNodeSessionFn:   s.buildEnsureNodeSessionFn(policy, workspaceRoot, rootSID),
		InitialExecFn:         s.coord.DefaultInitialExecFn,
		AutoFixFn:             s.coord.DefaultAutoFixFn,
		AutoFixFreshSessionFn: s.coord.AutoFixFreshSessionFn,
		AutoQAFn:              s.coord.DefaultAutoQAFn,
		AutoCTOFn:             s.coord.DefaultAutoCTOFn,
		GuildQAFn:             s.defaults.guildQAFn,
		IntegratedUATFn:       s.defaults.integratedUATFn,
		BuildManifestFn:       s.buildSurfaceManifestFn(pid, batchID, workspaceRoot),
		RunRedTeamHackerFn:    redTeamHackerFn,
		RedTeamRepairFn:       s.buildRedTeamRepairFn(pid, batchID, workspaceRoot),
		PersistRedTeamPoCDir:  persistPoCDir,
		ReleaseMergeFn:        buildStudioReleaseMergeFn(s.store, s.dataDir, policy, workspaceRoot, s.log),
		CheckInteractiveFn:    checkInteractive,
	}

	return s.defaults.batchRunner.StartAsyncBatch(s.daemonCtx, runReq)
}

func (s *harnessStudioDAGService) buildEnsureNodeSessionFn(
	policy sqlitestore.HarnessProjectPolicy,
	workspaceRoot string,
	rootSID domain.SessionID,
) func(ctx context.Context, node sqlitestore.HarnessProductionDAGNode, guild sqlitestore.HarnessStudioGuild) (domain.SessionID, error) {
	if s.sessionSvc == nil {
		return nil
	}
	inPlace := strings.EqualFold(strings.TrimSpace(policy.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease)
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
			GuildID:             guild.GuildID,
			InPlaceWorkspace:    inPlace,
			DeferInitialTurn:    true,
			AgentConfig: ports.AgentConfig{
				Model:  strings.TrimSpace(guild.Model),
				Effort: strings.TrimSpace(guild.Effort),
			},
		})
		if err != nil {
			return "", err
		}
		if s.store != nil {
			wsForRev := strings.TrimSpace(spawned.Metadata.WorkspacePath)
			if inPlace && strings.TrimSpace(workspaceRoot) != "" {
				wsForRev = strings.TrimSpace(workspaceRoot)
			}
			var baseRev string
			if wsForRev != "" {
				if rev, _, revErr := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, wsForRev, policy.IgnoreGlobs); revErr == nil {
					baseRev = rev
				}
			}
			_, _ = s.store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
				SessionID:     spawned.ID,
				Scope:         strings.TrimSpace(node.AllowedFilesScope),
				Role:          "EXECUTOR",
				Model:         cmp.Or(strings.TrimSpace(guild.Model), strings.TrimSpace(spawned.Metadata.Model), "default"),
				OwnerOLID:     "OL-STUDIO-DAG-" + sanitizeStudioPathSegment(node.BatchID),
				Phase:         sqlitestore.HarnessPhase2,
				BaseRevision:  baseRev,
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
	workspaceRoot string,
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
		snap, err := s.store.GetHarnessProductionDAGSnapshot(ctx, projectID, batchID)
		if err != nil {
			return manifest, nil
		}

		cleanWorkspaceRoot := ""
		if strings.TrimSpace(workspaceRoot) != "" {
			if abs, absErr := filepath.Abs(strings.TrimSpace(workspaceRoot)); absErr == nil {
				cleanWorkspaceRoot = filepath.Clean(abs)
			}
		}

		seenEndpoints := map[string]bool{}
		seenPorts := map[int]bool{}
		seenControls := map[string]bool{}
		addEndpoint := func(raw string) {
			ep := strings.TrimSpace(raw)
			if ep == "" || seenEndpoints[ep] {
				return
			}
			seenEndpoints[ep] = true
			manifest.ServerEndpoints = append(manifest.ServerEndpoints, ep)
		}
		addPort := func(p int) {
			if p <= 0 || seenPorts[p] {
				return
			}
			seenPorts[p] = true
			manifest.Ports = append(manifest.Ports, p)
		}
		addControl := func(ctrl harnessloop.SurfaceInputControl) {
			ctrl.Name = strings.TrimSpace(ctrl.Name)
			ctrl.Binding = strings.TrimSpace(ctrl.Binding)
			if ctrl.Name == "" && ctrl.Binding == "" {
				return
			}
			key := strings.ToLower(ctrl.Name) + "|" + strings.ToLower(ctrl.Binding)
			if seenControls[key] {
				return
			}
			seenControls[key] = true
			manifest.InputControls = append(manifest.InputControls, ctrl)
		}
		setBuildPath := func(raw string) {
			cand := strings.TrimSpace(raw)
			if cand == "" {
				return
			}
			// Never expose the raw source workspace root as BuildOrServerPath (would trip isolation check).
			if cleanWorkspaceRoot != "" {
				if abs, absErr := filepath.Abs(cand); absErr == nil && strings.EqualFold(filepath.Clean(abs), cleanWorkspaceRoot) {
					return
				}
			}
			manifest.BuildOrServerPath = cand
		}

		// Aggregate surface descriptors from completed Phase 3 & Phase 4 nodes first,
		// then allow explicit Phase 5 handoff payload overrides.
		for _, phase := range []int{
			sqlitestore.HarnessDAGPhaseNoSpecialistExec,
			sqlitestore.HarnessDAGPhaseNoIntegratedUAT,
			sqlitestore.HarnessDAGPhaseNoBlackboxRedTeam,
		} {
			for _, n := range snap.Nodes {
				if n.PhaseNo != phase || len(n.HandoffPayload) == 0 {
					continue
				}
				if phase != sqlitestore.HarnessDAGPhaseNoBlackboxRedTeam &&
					!strings.EqualFold(strings.TrimSpace(n.Status), sqlitestore.HarnessDAGNodeDone) {
					continue
				}
				for _, epKey := range []string{"serverEndpoints", "endpoints"} {
					if rawList, ok := n.HandoffPayload[epKey].([]any); ok {
						for _, item := range rawList {
							if ep, sOK := item.(string); sOK {
								addEndpoint(ep)
							}
						}
					}
				}
				for _, singleKey := range []string{"serverEndpoint", "endpoint", "baseUrl", "url"} {
					if ep, ok := n.HandoffPayload[singleKey].(string); ok {
						addEndpoint(ep)
					}
				}
				for _, bpKey := range []string{"buildOrServerPath", "buildPath", "serverPath", "artifactPath"} {
					if bp, ok := n.HandoffPayload[bpKey].(string); ok && strings.TrimSpace(bp) != "" {
						setBuildPath(bp)
					}
				}
				for _, rpcKey := range []string{"playtestRpcAddr", "rpcAddr"} {
					if rpcAddr, ok := n.HandoffPayload[rpcKey].(string); ok && strings.TrimSpace(rpcAddr) != "" {
						manifest.PlaytestRPCAddr = strings.TrimSpace(rpcAddr)
					}
				}
				if rawPorts, ok := n.HandoffPayload["ports"].([]any); ok {
					for _, item := range rawPorts {
						switch v := item.(type) {
						case float64:
							addPort(int(v))
						case int:
							addPort(v)
						}
					}
				}
				if rawPort, ok := n.HandoffPayload["port"]; ok {
					switch v := rawPort.(type) {
					case float64:
						addPort(int(v))
					case int:
						addPort(v)
					}
				}
				if rawCtrls, ok := n.HandoffPayload["inputControls"].([]any); ok {
					for _, item := range rawCtrls {
						switch v := item.(type) {
						case string:
							addControl(harnessloop.SurfaceInputControl{Name: v})
						case map[string]any:
							name, _ := v["name"].(string)
							binding, _ := v["binding"].(string)
							ctype, _ := v["controlType"].(string)
							desc, _ := v["description"].(string)
							addControl(harnessloop.SurfaceInputControl{
								Name:        name,
								Binding:     binding,
								ControlType: ctype,
								Description: desc,
							})
						}
					}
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
		policy := resolveProjectStudioPolicy(ctx, s.store, projectID)
		policy.IgnoreGlobs = effectiveStudioIgnoreGlobs(policy)
		inPlace := strings.EqualFold(strings.TrimSpace(policy.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease)
		nodeWS := workspaceRoot
		if !inPlace {
			if sess, ok, sErr := s.store.GetSession(ctx, targetNode.SessionID); sErr == nil && ok && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
				nodeWS = strings.TrimSpace(sess.Metadata.WorkspacePath)
			}
		}

		mutexKeys := append([]string(nil), targetNode.RequiredMutexKeys...)
		var allowedMCP []string
		var requiredEv []string
		if guild, gErr := s.store.ResolveHarnessStudioGuild(ctx, string(projectID), string(targetNode.SessionID), order.GuildID); gErr == nil {
			if len(mutexKeys) == 0 {
				mutexKeys = append([]string(nil), guild.DefaultMutexKeys...)
			}
			allowedMCP, _ = harnessloop.FilterGuildMCPServers(guild, nil)
			requiredEv = append([]string(nil), guild.RequiredEvidenceKinds...)
		}

		repairRunID := "redteam-repair-" + uuid.NewString()[:8]
		leaseMgr := s.coord.LeaseManager
		if leaseMgr == nil {
			leaseMgr = &harnessloop.WorkspaceLeaseManager{Store: s.store}
		}
		lease, leaseErr := leaseMgr.Acquire(ctx, harnessloop.AcquireWorkspaceLeaseRequest{
			ProjectID:         projectID,
			SessionID:         targetNode.SessionID,
			RunID:             repairRunID,
			GuildID:           order.GuildID,
			WorkspaceRoot:     nodeWS,
			WorkspaceMode:     policy.WorkspaceMode,
			AutonomyMode:      policy.AutonomyMode,
			ProtectedBranches: policy.ProtectedBranches,
			IgnoreGlobs:       policy.IgnoreGlobs,
			RequiredMutexKeys: mutexKeys,
			WaitTimeout:       2 * time.Minute,
		})
		if leaseErr != nil {
			return "", fmt.Errorf("acquire workspace lease for red-team repair on %s: %w", order.GuildID, leaseErr)
		}
		defer func() {
			_ = lease.Release(context.WithoutCancel(ctx))
		}()

		preRev, preTreeSHA, _ := harnessloop.CaptureWorktreeTreeSHAWithOptions(ctx, nodeWS, policy.IgnoreGlobs)
		if preTreeSHA == "" {
			preTreeSHA = lease.PreLeaseTreeSHA
		}

		// Hold an active review run lock during DefaultAutoFixFn so the background StaleWatcher
		// does not race and mark the previously QA_PASS session STALE mid-repair.
		acquiredFixLock := false
		if _, acqErr := s.store.AcquireHarnessRun(ctx, storeAcquireRedTeamFixRun(targetNode.SessionID, repairRunID, cmp.Or(preRev, order.TargetRevision), order.GuildID, strings.Join(lease.ResourceKeys, ","))); acqErr == nil {
			acquiredFixLock = true
		}

		fixErr := s.coord.DefaultAutoFixFn(ctx, harnessloop.FixRequest{
			SessionID:             targetNode.SessionID,
			WorktreePath:          nodeWS,
			Stage:                 sqlitestore.HarnessStageRedTeam,
			Revision:              cmp.Or(preRev, order.TargetRevision),
			Summary:               order.RepairPrompt,
			Findings:              order.Findings,
			AllowedScope:          targetNode.AllowedFilesScope,
			GuildID:               order.GuildID,
			DAGNodeID:             targetNode.ID,
			AllowedMCPServers:     allowedMCP,
			RequiredEvidenceKinds: requiredEv,
			LeaseEnvVars:          lease.EnvVars(),
		})
		if acquiredFixLock {
			_, _ = s.store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), targetNode.SessionID, repairRunID)
		}
		if fixErr != nil {
			return "", fixErr
		}

		revSnap, trigErr := s.coord.TriggerReview(ctx, harnessloop.TriggerReviewInput{
			SessionID:             targetNode.SessionID,
			WorktreePath:          nodeWS,
			GuildID:               order.GuildID,
			DAGNodeID:             targetNode.ID,
			BaseTreeSHA:           preTreeSHA,
			AllowedMCPServers:     allowedMCP,
			RequiredEvidenceKinds: requiredEv,
			LeaseEnvVars:          lease.EnvVars(),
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

func storeAcquireRedTeamFixRun(sid domain.SessionID, runID, rev, guildID, mutexKey string) sqlitestore.AcquireHarnessRunInput {
	return sqlitestore.AcquireHarnessRunInput{
		SessionID:      sid,
		RunID:          runID,
		Stage:          sqlitestore.HarnessStageFix,
		Revision:       rev,
		GuildID:        guildID,
		CurrentPhase:   sqlitestore.HarnessDAGPhaseNoBlackboxRedTeam,
		ActiveMutexKey: mutexKey,
	}
}
