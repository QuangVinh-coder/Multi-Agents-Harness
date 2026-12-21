package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// executeQuickModePhase3 runs Phase 3 ONLY for preset="quick":
// parallel across distinct worktrees, strictly serialized on shared worktrees with verified
// handoff checkpointing, optional scoped quarantine, and optional final integration merge.
func executeQuickModePhase3(
	ctx context.Context,
	orch *StudioDAGOrchestrator,
	req UnifiedRunRequest,
	policy store.HarnessProjectPolicy,
	activePack *packs.DomainPack,
	shouldStop func() bool,
) ([]StudioNodeExecutionReport, string, error) {
	if _, err := PlanQuickModeNodes(ctx, orch.Store, activePack, req); err != nil {
		return nil, "", err
	}
	maxParallel := req.MaxParallel
	if maxParallel <= 0 {
		if strings.EqualFold(policy.WorkspaceMode, store.HarnessWorkspaceModeInPlaceBranchLease) {
			maxParallel = 1
		} else {
			maxParallel = 2
		}
	}
	diffOpts := DiffScopeOptions{
		IgnoreGlobs:         ensureInPlaceLeaseIgnoreGlobs(policy.WorkspaceMode, policy.IgnoreGlobs),
		AutoPairSidecarExts: policy.AutoPairSidecarExts,
	}
	quarantineEnabled := !req.DisableQuarantine && (req.QuarantineOnStuck || strings.EqualFold(policy.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease))
	qStore, hasQStore := orch.Store.(QuickModeSessionStore)

	var (
		reportsMu       sync.Mutex
		reports         []StudioNodeExecutionReport
		latestRev       string
		wtLocksMu       sync.Mutex
		wtLocks         = make(map[string]*sync.Mutex)
		lastHandoffByWT = make(map[string]string)
		readyWTs        = make(map[string]string)
		anyRegularBlock atomic.Bool
	)
	lockForWT := func(wtKey string) *sync.Mutex {
		wtLocksMu.Lock()
		defer wtLocksMu.Unlock()
		if wtLocks[wtKey] == nil {
			wtLocks[wtKey] = &sync.Mutex{}
		}
		return wtLocks[wtKey]
	}

	for {
		if shouldStop != nil && shouldStop() {
			return reports, latestRev, ErrCutoffReached
		}
		if ctx.Err() != nil {
			return reports, latestRev, ctx.Err()
		}
		snap, err := orch.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
		if err != nil {
			return reports, latestRev, err
		}
		var pending, hardBlocked []store.HarnessProductionDAGNode
		for _, n := range snap.Nodes {
			if n.PhaseNo != store.HarnessDAGPhaseNoSpecialistExec {
				continue
			}
			switch strings.ToUpper(strings.TrimSpace(n.Status)) {
			case store.HarnessDAGNodeDone, store.HarnessDAGNodeSkipped:
				if n.HandoffRevision != "" {
					latestRev = n.HandoffRevision
					wt := quickNodeWorktreePath(ctx, orch.Store, n, req.WorkspaceRoot)
					if wt != "" && !isQuickIntegrationNode(n) {
						wtKey := worktreeQueueKey(wt)
						lastHandoffByWT[wtKey] = n.HandoffRevision
						readyWTs[wtKey] = wt
					}
				}
			case StudioDAGNodeStatusQuarantined, ReviewStatusBlockedWithEvidence:
				// Quarantined or escape-hatched nodes do not halt independent sibling worktrees.
			case store.HarnessDAGNodeBlocked:
				if !isUpstreamQuarantineBlockReason(n.BlockReason) {
					hardBlocked = append(hardBlocked, n)
				}
			default:
				pending = append(pending, n)
			}
		}
		if len(pending) == 0 {
			if len(hardBlocked) > 0 {
				return reports, latestRev, fmt.Errorf("%w: %d quick-mode node(s) blocked", ErrStudioDAGBlocked, len(hardBlocked))
			}
			return reports, latestRev, nil
		}

		readyAll, err := orch.Store.ListReadyHarnessProductionDAGNodes(ctx, req.ProjectID, req.BatchID)
		if err != nil {
			return reports, latestRev, err
		}
		var readyWave []store.HarnessProductionDAGNode
		seenWTInWave := make(map[string]bool)
		for _, n := range readyAll {
			if n.PhaseNo != store.HarnessDAGPhaseNoSpecialistExec {
				continue
			}
			wtKey := worktreeQueueKey(quickNodeWorktreePath(ctx, orch.Store, n, req.WorkspaceRoot))
			if seenWTInWave[wtKey] {
				continue
			}
			seenWTInWave[wtKey] = true
			readyWave = append(readyWave, n)
			if len(readyWave) >= maxParallel {
				break
			}
		}
		if len(readyWave) == 0 {
			return reports, latestRev, fmt.Errorf("%w: no ready quick-mode nodes", ErrStudioDAGBlocked)
		}

		var wg sync.WaitGroup
		var firstErr error
		for _, node := range readyWave {
			node := node
			wg.Add(1)
			go func() {
				defer wg.Done()
				wt := quickNodeWorktreePath(ctx, orch.Store, node, req.WorkspaceRoot)
				wtKey := worktreeQueueKey(wt)
				mu := lockForWT(wtKey)
				mu.Lock()
				defer mu.Unlock()

				if shouldStop != nil && shouldStop() {
					reportsMu.Lock()
					if firstErr == nil {
						firstErr = ErrCutoffReached
					}
					reportsMu.Unlock()
					return
				}

				recordBatchTrace(ctx, orch.Store, store.AppendHarnessBatchTraceInput{
					ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: node.ID,
					SessionID: node.SessionID, PhaseNo: node.PhaseNo,
					StepKind: TraceStepNodeStart, Status: TraceStatusStarted, ActorRole: "EXECUTOR",
					Payload: map[string]any{"preset": store.HarnessUnifiedPresetQuick, "worktreePath": wt},
				})
				_, _ = orch.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
					NodeID: node.ID, Status: store.HarnessDAGNodeRunning,
				})

				var prepareIntegration func(context.Context, InitialExecRequest) error
				if isQuickIntegrationNode(node) {
					if anyRegularBlock.Load() {
						reason := FormatStructuredBlocker(BlockerStepMerge, "prerequisite quick-mode tasks blocked; skipping integration", "Resolve blocked tasks and replay integration", BlockerActorOwner)
						orch.markNodeBlocked(ctx, node.ID, StudioNodeExecutionReport{NodeID: node.ID, GuildID: node.GuildID, SessionID: node.SessionID}, reason)
						return
					}
					if req.MergeBranchesFn != nil {
						reportsMu.Lock()
						wtList := make([]string, 0, len(readyWTs))
						for _, p := range readyWTs {
							wtList = append(wtList, p)
						}
						sort.Strings(wtList)
						reportsMu.Unlock()
						prepareIntegration = func(mCtx context.Context, execReq InitialExecRequest) error {
							return req.MergeBranchesFn(mCtx, req.ProjectID, wtList, execReq)
						}
					}
				} else if hasQStore && node.SessionID != "" {
					reportsMu.Lock()
					prevHandoff := lastHandoffByWT[wtKey]
					reportsMu.Unlock()
					if prevHandoff != "" {
						_ = qStore.UpdateHarnessGrantBaseRevision(ctx, node.SessionID, prevHandoff)
					}
				}

				var rep StudioNodeExecutionReport
				var nodeErr error
				if orch.Coordinator != nil && node.SessionID != "" && req.SpecialistExecFn == nil {
					packID := req.PackID
					if packID == "" && activePack != nil {
						packID = activePack.ID
					}
					snap, tErr := orch.Coordinator.TriggerReview(ctx, TriggerReviewInput{
						SessionID: node.SessionID, BatchID: req.BatchID, PackID: packID,
						WorktreePath: wt, RequireInitialExec: true, GuildID: node.GuildID, DAGNodeID: node.ID,
						VerificationProfile: policy.VerificationProfile, IgnoreGlobs: diffOpts.IgnoreGlobs,
						AutoPairSidecarExts: diffOpts.AutoPairSidecarExts, ActiveProcessNames: policy.ActiveProcessNames,
						EnforceTrustedProducerLayer2: req.EnforceTrustedProducerLayer2,
						TrustedProducerEvidenceKinds: req.TrustedProducerEvidenceKinds,
						ShouldStopFn: shouldStop, PrepareIntegrationFn: prepareIntegration,
						InitialExecFn: req.InitialExecFn, AutoFixFn: req.AutoFixFn,
						AutoFixFreshSessionFn: req.AutoFixFreshSessionFn, AutoQAFn: req.AutoQAFn,
						AutoCTOFn: req.AutoCTOFn, CheckInteractiveFn: req.CheckInteractiveFn,
					})
					rep = StudioNodeExecutionReport{NodeID: node.ID, GuildID: node.GuildID, SessionID: node.SessionID}
					if errors.Is(tErr, ErrCutoffReached) {
						_, _ = orch.Store.UpdateHarnessProductionDAGNodeState(context.WithoutCancel(ctx), store.UpdateHarnessProductionDAGNodeStateInput{
							NodeID: node.ID, Status: store.HarnessDAGNodePending,
						})
						nodeErr = ErrCutoffReached
					} else if tErr == nil && snap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
						handoffRev := snap.State.CurrentRevision
						if hasQStore && !isQuickIntegrationNode(node) {
							if cpRev, cpErr := VerifyAndCheckpointWorktreeHandoff(ctx, qStore, wt, node.SessionID, snap.State.CurrentRevision, diffOpts, true, nil); cpErr != nil {
								anyRegularBlock.Store(true)
								rep = orch.markNodeBlocked(ctx, node.ID, rep, cpErr.Error())
								nodeErr = cpErr
							} else {
								handoffRev = cpRev
							}
						}
						if nodeErr == nil {
							rep.Status, rep.GuildQAPassed, rep.AntimockPassed, rep.HandoffRevision = store.HarnessDAGNodeDone, true, true, handoffRev
							empty := ""
							_, _ = orch.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
								NodeID: node.ID, Status: store.HarnessDAGNodeDone, HandoffRevision: &handoffRev, BlockReason: &empty,
							})
							reportsMu.Lock()
							latestRev = handoffRev
							if !isQuickIntegrationNode(node) {
								lastHandoffByWT[wtKey] = handoffRev
								readyWTs[wtKey] = wt
							}
							reportsMu.Unlock()
						}
					} else if tErr == nil && snap.State.ReviewStatus == ReviewStatusBlockedWithEvidence {
						reason := firstNonEmptyStr(snap.State.NeedsYouReason, ReviewStatusBlockedWithEvidence)
						if len(snap.Rounds) > 0 && strings.TrimSpace(snap.Rounds[len(snap.Rounds)-1].Summary) != "" {
							reason = strings.TrimSpace(snap.Rounds[len(snap.Rounds)-1].Summary)
						}
						rep = orch.markNodeBlockedWithEvidence(ctx, node.ID, rep, reason)
						_, _ = PropagateQuarantineToDownstreamDAGNodes(ctx, orch.Store, req.ProjectID, req.BatchID, node.ID)
					} else {
						reason := buildQuarantineBlockReason(snap, tErr, firstNonEmptyStr(snap.State.NeedsYouReason, snap.State.StaleReason, snap.State.ReviewStatus))
						if quarantineEnabled && isQuarantinableNodeFailure(ctx, tErr) {
							rep, nodeErr = orch.quarantineOrBlockNode(ctx, req.toStudioDAGRequest(shouldStop), policy, node, node.GuildID, wt, "", node.SessionID, nil, rep, reason, tErr)
							_, _ = PropagateQuarantineToDownstreamDAGNodes(ctx, orch.Store, req.ProjectID, req.BatchID, node.ID)
						} else {
							anyRegularBlock.Store(true)
							rep = orch.markNodeBlocked(ctx, node.ID, rep, reason)
							nodeErr = firstNonNilErr(tErr, fmt.Errorf("%w: %s", ErrStudioDAGBlocked, reason))
						}
					}
				} else {
					if prepareIntegration != nil {
						if mErr := prepareIntegration(ctx, InitialExecRequest{SessionID: node.SessionID, WorktreePath: wt}); mErr != nil {
							rep = orch.markNodeBlocked(ctx, node.ID, StudioNodeExecutionReport{NodeID: node.ID, GuildID: node.GuildID, SessionID: node.SessionID}, mErr.Error())
							nodeErr = mErr
						}
					}
					if nodeErr == nil {
						subReq := req.toStudioDAGRequest(shouldStop)
						subReq.WorkspaceRoot = wt
						rep, nodeErr = orch.executeSingleSpecialistNode(ctx, subReq, policy, store.HarnessFourPolarRoles{}, store.HarnessQualityContract{}, node)
						if nodeErr == nil && rep.Status == store.HarnessDAGNodeDone {
							reportsMu.Lock()
							if rep.HandoffRevision != "" {
								latestRev = rep.HandoffRevision
								lastHandoffByWT[wtKey] = rep.HandoffRevision
							}
							if !isQuickIntegrationNode(node) {
								readyWTs[wtKey] = wt
							}
							reportsMu.Unlock()
						}
					}
				}

				reportsMu.Lock()
				reports = append(reports, rep)
				if nodeErr != nil && firstErr == nil {
					firstErr = nodeErr
				}
				reportsMu.Unlock()
			}()
		}
		wg.Wait()
		if firstErr != nil {
			return reports, latestRev, firstErr
		}
	}
}

func firstNonNilErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}
