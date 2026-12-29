package daemon

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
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

// buildHarnessStudioDAGRunner wires the installed reviewer catalog before accepting runs.
// WARNING: Set callbacks during construction so concurrent runs only read them.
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
	defaults.batchRunner.ListSpecQAAlternatives = func(requestContext context.Context, projectID domain.ProjectID) []sqlitestore.HarnessRoleEndpoint {
		var candidates []sqlitestore.HarnessRoleEndpoint
		appendLiveCatalogCTOCandidates(requestContext, agentCatalog, projectID, func(provider, model, effort string) {
			candidates = append(candidates, sqlitestore.HarnessRoleEndpoint{Provider: provider, Model: model})
		})
		return candidates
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

// CheckRunsOfLastStart looks at the runs that the last start of the app has left; see the function of the same name in
// harnessloop. Without a runner the coordinator checks them alone.
func (s *harnessStudioDAGService) CheckRunsOfLastStart(startContext context.Context, coordinator *harnessloop.Coordinator, interrupted []sqlitestore.HarnessReviewState) error {
	if s == nil || s.defaults.batchRunner == nil {
		_, checkError := coordinator.ReconcileCapturedRuns(startContext, interrupted)
		return checkError
	}
	return s.defaults.batchRunner.CheckRunsOfLastStart(startContext, interrupted)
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
	if uSt, ok, err := s.GetUnifiedRun(ctx, projectID, batchID); err == nil && ok {
		return unifiedToLegacyBatchRunState(uSt), true, nil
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
	if uSt, err := s.defaults.batchRunner.WaitUnifiedRun(ctx, batchID); err == nil {
		return unifiedToLegacyBatchRunState(uSt), nil
	}
	return s.defaults.batchRunner.WaitBatchRun(ctx, batchID)
}

func (s *harnessStudioDAGService) StartBatchRun(ctx context.Context, in controllers.RunHarnessStudioDAGInput) (harnessloop.StudioDAGBatchRunState, error) {
	return s.startBatchViaUnifiedRun(ctx, in)
}

func (s *harnessStudioDAGService) buildEnsureNodeSessionFn(
	policy sqlitestore.HarnessProjectPolicy,
	workspaceRoot string,
	rootSID domain.SessionID,
) func(ctx context.Context, node sqlitestore.HarnessProductionDAGNode, guild sqlitestore.HarnessStudioGuild) (domain.SessionID, error) {
	if s.sessionSvc == nil {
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
			GuildID:             guild.GuildID,
			DeferInitialTurn:    true,
			InPlaceWorkspace:    s.worksInProjectFolder(ctx, node.ProjectID),
			AgentConfig: ports.AgentConfig{
				Model:  strings.TrimSpace(guild.Model),
				Effort: strings.TrimSpace(guild.Effort),
			},
		})
		if err != nil {
			return "", err
		}
		if s.store != nil {
			wsForRev := cmp.Or(strings.TrimSpace(spawned.Metadata.WorkspacePath), strings.TrimSpace(workspaceRoot))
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

// worksInProjectFolder reports whether the tasks of a project share the folder that the user added. A project made of several
// repositories keeps a copy for each task.
func (service *harnessStudioDAGService) worksInProjectFolder(requestContext context.Context, projectID domain.ProjectID) bool {
	if service.store == nil {
		return false
	}
	project, found, readError := service.store.GetProject(requestContext, string(projectID))
	return readError == nil && found && project.TasksShareFolder()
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

// buildRedTeamRepairFn returns the Phase 5 repair callback that routes a reproducible red-team exploit back to the
// owning guild's Phase 3 worker session, runs an automated fix under a workspace lease and active review lock, and
// re-runs full verification until QA_PASS. It returns nil when the store, coordinator, or auto-fix hook is unavailable.
//
// WARNING: Keep the workspace lease and active review lock held across DefaultAutoFixFn, and route any fix failure
// through LeaveFailedRepair before unlocking. Releasing early lets the stale watcher demote the session or lets another
// task write into the same folder while the worker is still editing files.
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
		// The worker's own folder: the project folder, or its copy in a project made of several repositories.
		nodeWS := workspaceRoot
		worker, found, readError := s.store.GetSession(ctx, targetNode.SessionID)
		if readError == nil && found && strings.TrimSpace(worker.Metadata.WorkspacePath) != "" {
			nodeWS = strings.TrimSpace(worker.Metadata.WorkspacePath)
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
			BatchID:           batchID,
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
		//
		// WARNING: without the lock there is no repair. The lock is refused while somebody else works in the folder, or while a
		// worker that could not be stopped may still write there. A repair beside them would mix the work of two tasks.
		_, lockError := s.store.AcquireHarnessRun(ctx, storeAcquireRedTeamFixRun(targetNode.SessionID, repairRunID, cmp.Or(preRev, order.TargetRevision), order.GuildID, strings.Join(lease.ResourceKeys, ",")))
		if lockError != nil {
			return "", errors.Errorf("the repair after the red-team test did not start, because the folder of task %s is not free: %w", targetNode.SessionID, lockError)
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
		if fixErr != nil {
			leaveError := s.coord.LeaveFailedRepair(ctx, harnessloop.FailedRepair{
				ProjectID: projectID, BatchID: batchID, NodeID: targetNode.ID, Phase: targetNode.PhaseNo,
				SessionID: targetNode.SessionID, RunID: repairRunID, Cause: fixErr,
			})
			return "", errors.Join(fixErr, leaveError)
		}
		_, releaseError := s.store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), targetNode.SessionID, repairRunID)
		if releaseError != nil {
			return "", releaseError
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
