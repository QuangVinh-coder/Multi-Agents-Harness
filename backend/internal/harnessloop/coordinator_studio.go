package harnessloop

import (
	"context"
	"errors"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// StudioReviewStore is an optional extension of ReviewStore implemented by *store.Store
// providing 12-Guild Studio policies, QualityContracts, multimodal evidence, and 6-Phase DAG bindings.
type StudioReviewStore interface {
	GetHarnessProjectPolicy(ctx context.Context, projectID domain.ProjectID) (store.HarnessProjectPolicy, error)
	ResolveHarnessStudioGuild(ctx context.Context, projectID, sessionID, guildID string) (store.HarnessStudioGuild, error)
	GetHarnessQualityContract(ctx context.Context, id string) (store.HarnessQualityContract, error)
	GetLatestHarnessQualityContractForBatch(ctx context.Context, projectID domain.ProjectID, batchID string) (store.HarnessQualityContract, error)
	ListHarnessEvidenceArtifactsForSession(ctx context.Context, sessionID domain.SessionID, verifiedRevision string) ([]store.HarnessEvidenceArtifact, error)
	ListHarnessEvidenceArtifactsForRun(ctx context.Context, sessionID domain.SessionID, runID string) ([]store.HarnessEvidenceArtifact, error)
	GetHarnessProductionDAGNode(ctx context.Context, id string) (store.HarnessProductionDAGNode, error)
	GetHarnessProductionDAGNodeBySession(ctx context.Context, sessionID domain.SessionID) (store.HarnessProductionDAGNode, error)
	UpdateHarnessReviewStudioMetadata(ctx context.Context, sessionID domain.SessionID, currentPhase *int, activeMutexKey, qualityContractID *string) (store.HarnessReviewState, error)
	UpdateHarnessProductionDAGNodeState(ctx context.Context, in store.UpdateHarnessProductionDAGNodeStateInput) (store.HarnessProductionDAGNode, error)
}

// NewStudioDAGOrchestrator constructs a 6-Phase / Unified StudioDAGOrchestrator backed by Coordinator.
func (c *Coordinator) NewStudioDAGOrchestrator() (*StudioDAGOrchestrator, error) {
	if c == nil || c.Store == nil {
		return nil, errors.New("coordinator store is required")
	}
	dagStore, ok := c.Store.(StudioDAGStore)
	if !ok {
		return nil, errors.New("coordinator store does not implement StudioDAGStore")
	}
	leaseMgr := c.LeaseManager
	if leaseMgr == nil {
		leaseMgr = &WorkspaceLeaseManager{Store: dagStore}
	}
	expEng := c.Experience
	if expEng == nil {
		expEng = &ExperienceEngine{Store: dagStore}
	}
	return &StudioDAGOrchestrator{
		Store:        dagStore,
		Coordinator:  c,
		LeaseManager: leaseMgr,
		Experience:   expEng,
	}, nil
}

func (c *Coordinator) resolveExecutorFallbackCandidates(
	ctx context.Context,
	projectID string,
	sid domain.SessionID,
	hasGrant bool,
	grant store.HarnessGrant,
	studioCtx studioRuntimeContext,
	defaultProvider string,
	explicit []store.HarnessRoleEndpoint,
) []store.HarnessRoleEndpoint {
	var out []store.HarnessRoleEndpoint
	for _, ep := range explicit {
		out = appendUniqueRoleEndpoint(out, normalizeRoleEndpoint(ep, defaultProvider))
	}
	if studioSt, ok := c.Store.(StudioReviewStore); ok && strings.TrimSpace(studioCtx.GuildID) != "" {
		if g, err := studioSt.ResolveHarnessStudioGuild(ctx, projectID, string(sid), studioCtx.GuildID); err == nil {
			gProv := firstNonEmptyStr(g.Provider, defaultProvider)
			if strings.TrimSpace(g.Provider) != "" && strings.TrimSpace(g.Model) != "" {
				out = appendUniqueRoleEndpoint(out, store.HarnessRoleEndpoint{Provider: g.Provider, Model: g.Model})
			}
			for _, ep := range ParseFallbackRoleEndpoints(g.Fallbacks, gProv) {
				out = appendUniqueRoleEndpoint(out, ep)
			}
		}
	}
	if hasGrant {
		if locked, ok := grant.LockedRoleConfig("EXECUTOR"); ok {
			lProv := firstNonEmptyStr(locked.Provider, defaultProvider)
			for _, ep := range ParseFallbackRoleEndpoints(locked.Fallbacks, lProv) {
				out = appendUniqueRoleEndpoint(out, ep)
			}
		}
	}
	if c.Store != nil {
		if cfg, err := c.Store.ResolveRoleConfig(ctx, projectID, string(sid), "EXECUTOR"); err == nil {
			cProv := firstNonEmptyStr(cfg.Provider, defaultProvider)
			for _, ep := range ParseFallbackRoleEndpoints(cfg.Fallbacks, cProv) {
				out = appendUniqueRoleEndpoint(out, ep)
			}
		}
	}
	return out
}

func (c *Coordinator) resolveFourPolarExcludedEndpoints(
	ctx context.Context,
	projectID string,
	sid domain.SessionID,
	hasGrant bool,
	grant store.HarnessGrant,
	revProvider, revModel string,
	ctoProvider, ctoModel string,
	explicit []store.HarnessRoleEndpoint,
) []store.HarnessRoleEndpoint {
	var out []store.HarnessRoleEndpoint
	addExcluded := func(ep store.HarnessRoleEndpoint) {
		p, m := strings.TrimSpace(ep.Provider), strings.TrimSpace(ep.Model)
		if p == "" && m == "" {
			return
		}
		for _, ex := range out {
			if strings.EqualFold(ex.Provider, p) && strings.EqualFold(ex.Model, m) {
				return
			}
		}
		out = append(out, store.HarnessRoleEndpoint{Provider: p, Model: m})
	}
	addExcluded(store.HarnessRoleEndpoint{Provider: revProvider, Model: revModel})
	addExcluded(store.HarnessRoleEndpoint{Provider: ctoProvider, Model: ctoModel})
	for _, ep := range explicit {
		addExcluded(ep)
	}
	nonExecutorRoles := []string{"QA_VERIFIER", "TESTER", "REVIEWER", "RED_TEAM", "BLACKBOX_HACKER", "REDTEAM", "CTO"}
	if hasGrant {
		for _, role := range nonExecutorRoles {
			if locked, ok := grant.LockedRoleConfig(role); ok && strings.TrimSpace(locked.Model) != "" {
				addExcluded(store.HarnessRoleEndpoint{Provider: locked.Provider, Model: locked.Model})
			}
		}
	}
	if c.Store != nil {
		for _, role := range nonExecutorRoles {
			if cfg, err := c.Store.ResolveRoleConfig(ctx, projectID, string(sid), role); err == nil && strings.TrimSpace(cfg.Model) != "" {
				addExcluded(store.HarnessRoleEndpoint{Provider: cfg.Provider, Model: cfg.Model})
			}
		}
	}
	return out
}

func collectTriedExecutorsSinceLastPass(
	snap store.HarnessReviewSnapshot,
	current store.HarnessRoleEndpoint,
	extra []store.HarnessRoleEndpoint,
) []store.HarnessRoleEndpoint {
	lastPassIdx := -1
	for i, rd := range snap.Rounds {
		upperStage := strings.ToUpper(strings.TrimSpace(rd.Stage))
		upperStatus := strings.ToUpper(strings.TrimSpace(rd.Status))
		if (upperStage == store.HarnessStageQA || upperStage == store.HarnessStageReview || upperStage == store.HarnessReviewStatusQAReview || upperStage == store.HarnessStageCTO) &&
			(upperStatus == store.HarnessRoundStatusPass || upperStatus == store.HarnessReviewStatusQAPass || upperStatus == store.HarnessRoundStatusCTOApprove) {
			lastPassIdx = i
		}
	}
	var out []store.HarnessRoleEndpoint
	out = appendUniqueRoleEndpoint(out, current)
	for i := lastPassIdx + 1; i < len(snap.Rounds); i++ {
		out = appendUniqueRoleEndpoint(out, store.HarnessRoleEndpoint{Provider: snap.Rounds[i].ExecutorProvider, Model: snap.Rounds[i].ExecutorModel})
	}
	for _, ep := range extra {
		out = appendUniqueRoleEndpoint(out, ep)
	}
	return out
}

// studioRuntimeContext keeps one pack's commands, scopes and evidence rules together throughout review.
type studioRuntimeContext struct {
	CommandShell                 string
	ContractScope                ContractScope
	BatchID                      string
	PackID                       string
	ProjectRoot                  string
	InProjectFolder              bool // the task shares its folder with older files of the user and with the other tasks
	ActivePack                   *packs.DomainPack
	AutonomyMode                 string
	WorkspaceMode                string
	ProtectedBranches            []string
	VerificationProfile          string
	IgnoreGlobs                  []string
	AutoPairSidecarExts          []string
	ActiveProcessNames           []string
	ProtectedVerificationGlobs   []string
	HoldoutVerificationDir       string
	HoldoutVerificationCmd       string
	MaxFilesPerNode              int
	MaxDiffLines                 int
	SliceEnforcement             string
	EnforceTrustedProducerLayer2 bool
	TrustedProducerEvidenceKinds map[string]bool
	GuildID                      string
	DAGNodeID                    string
	QualityContractID            string
	CurrentPhase                 int
	ActiveMutexKey               string
	RequiredMutexKeys            []string
	AllowedMCPServers            []string
	ExperiencePromptBlock        string
	LeaseEnvVars                 []string
	BaseTreeSHA                  string
	StudioInjectedPrompt         string
	AcceptanceCriteria           []QualityContractAC
	RequiredEvidenceKinds        []string
	EvidenceArtifacts            []EvidenceArtifactInput
}

func (c *Coordinator) effectiveLeaseManager() *WorkspaceLeaseManager {
	if c == nil {
		return nil
	}
	if c.LeaseManager != nil {
		return c.LeaseManager
	}
	if ls, ok := c.Store.(WorkspaceLeaseStore); ok {
		return &WorkspaceLeaseManager{Store: ls}
	}
	return nil
}

// resolveStudioRuntimeContext builds the effective policy, pack exclusions, guild rules,
// and contract inputs shared by every gate of one task review.
// WARNING: Scope checks, review and final acceptance must compare the same set of files.
func (c *Coordinator) resolveStudioRuntimeContext(
	ctx context.Context,
	projectID string,
	sid domain.SessionID,
	worktreePath string,
	grant store.HarnessGrant,
	state store.HarnessReviewState,
	in TriggerReviewInput,
) studioRuntimeContext {
	rc := studioRuntimeContext{
		BatchID:                      strings.TrimSpace(in.BatchID),
		PackID:                       strings.ToLower(strings.TrimSpace(in.PackID)),
		ProjectRoot:                  strings.TrimSpace(worktreePath),
		AutonomyMode:                 store.HarnessAutonomyManualGrants,
		WorkspaceMode:                firstNonEmptyStr(grant.WorkspaceMode, store.HarnessWorkspaceModeWorktree),
		ProtectedBranches:            []string{"main", "master"},
		VerificationProfile:          firstNonEmptyStr(in.VerificationProfile, store.HarnessVerificationProfileGeneric),
		IgnoreGlobs:                  append([]string(nil), in.IgnoreGlobs...),
		AutoPairSidecarExts:          append([]string(nil), in.AutoPairSidecarExts...),
		ActiveProcessNames:           append([]string(nil), in.ActiveProcessNames...),
		ProtectedVerificationGlobs:   append([]string(nil), in.ProtectedVerificationGlobs...),
		HoldoutVerificationDir:       strings.TrimSpace(in.HoldoutVerificationDir),
		HoldoutVerificationCmd:       strings.TrimSpace(in.HoldoutVerificationCmd),
		MaxFilesPerNode:              in.MaxFilesPerNode,
		MaxDiffLines:                 in.MaxDiffLines,
		SliceEnforcement:             strings.ToLower(strings.TrimSpace(in.SliceEnforcement)),
		EnforceTrustedProducerLayer2: in.EnforceTrustedProducerLayer2 || (c != nil && c.EnforceTrustedProducerLayer2),
		TrustedProducerEvidenceKinds: in.TrustedProducerEvidenceKinds,
		GuildID:                      firstNonEmptyStr(in.GuildID, grant.GuildID),
		DAGNodeID:                    firstNonEmptyStr(in.DAGNodeID, grant.DAGNodeID),
		QualityContractID:            firstNonEmptyStr(in.QualityContractID, grant.QualityContractID, state.QualityContractID),
		CurrentPhase:                 state.CurrentPhase,
		ActiveMutexKey:               state.ActiveMutexKey,
		RequiredMutexKeys:            append([]string(nil), in.RequiredMutexKeys...),
		AllowedMCPServers:            append([]string(nil), in.AllowedMCPServers...),
		ExperiencePromptBlock:        in.ExperiencePromptBlock,
		LeaseEnvVars:                 append([]string(nil), in.LeaseEnvVars...),
		BaseTreeSHA:                  strings.TrimSpace(in.BaseTreeSHA),
		StudioInjectedPrompt:         strings.TrimSpace(in.StudioInjectedPrompt),
		AcceptanceCriteria:           append([]QualityContractAC(nil), in.AcceptanceCriteria...),
		RequiredEvidenceKinds:        append([]string(nil), in.RequiredEvidenceKinds...),
		EvidenceArtifacts:            append([]EvidenceArtifactInput(nil), in.EvidenceArtifacts...),
	}

	if projReader, ok := c.Store.(interface {
		GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	}); ok && strings.TrimSpace(projectID) != "" {
		if proj, found, pErr := projReader.GetProject(ctx, projectID); pErr == nil && found && strings.TrimSpace(proj.Path) != "" {
			rc.ProjectRoot = strings.TrimSpace(proj.Path)
			rc.InProjectFolder = workplace.SameFolder(worktreePath, proj.Path)
		}
	}

	var pol store.HarnessProjectPolicy
	hasPol := false
	studioSt, hasStudioStore := c.Store.(StudioReviewStore)
	if hasStudioStore && strings.TrimSpace(projectID) != "" {
		if loadedPol, err := studioSt.GetHarnessProjectPolicy(ctx, domain.ProjectID(projectID)); err == nil {
			pol = loadedPol
			hasPol = true
			rc.AutonomyMode = pol.AutonomyMode
			if strings.TrimSpace(grant.WorkspaceMode) == "" {
				rc.WorkspaceMode = pol.WorkspaceMode
			}
			if rc.InProjectFolder {
				rc.WorkspaceMode = leaseModeInProjectFolder(ctx, worktreePath, rc.WorkspaceMode, pol)
			}
			rc.ProtectedBranches = pol.ProtectedBranches
			if strings.TrimSpace(in.VerificationProfile) == "" {
				rc.VerificationProfile = pol.VerificationProfile
			}
			if rc.PackID == "" {
				rc.PackID = strings.ToLower(strings.TrimSpace(pol.PackID))
			}
			if len(rc.IgnoreGlobs) == 0 {
				rc.IgnoreGlobs = pol.IgnoreGlobs
			}
			if len(rc.AutoPairSidecarExts) == 0 {
				rc.AutoPairSidecarExts = pol.AutoPairSidecarExts
			}
			if len(rc.ActiveProcessNames) == 0 {
				rc.ActiveProcessNames = pol.ActiveProcessNames
			}
			if rc.HoldoutVerificationDir == "" {
				rc.HoldoutVerificationDir = strings.TrimSpace(pol.HoldoutVerificationDir)
			}
			if rc.HoldoutVerificationCmd == "" {
				rc.HoldoutVerificationCmd = strings.TrimSpace(pol.HoldoutVerificationCmd)
			}
			if rc.MaxFilesPerNode == 0 {
				rc.MaxFilesPerNode = pol.MaxFilesPerNode
			}
			if rc.MaxDiffLines == 0 {
				rc.MaxDiffLines = pol.MaxDiffLines
			}
			if rc.SliceEnforcement == "" {
				rc.SliceEnforcement = pol.SliceEnforcement
			}
			if strings.TrimSpace(pol.PackID) != "" {
				rc.EnforceTrustedProducerLayer2 = true
			}
		}
	}
	if hasStudioStore {
		var node store.HarnessProductionDAGNode
		var nodeError error
		if rc.DAGNodeID != "" {
			node, nodeError = studioSt.GetHarnessProductionDAGNode(ctx, rc.DAGNodeID)
		} else {
			node, nodeError = studioSt.GetHarnessProductionDAGNodeBySession(ctx, sid)
		}
		if nodeError == nil {
			rc.DAGNodeID = node.ID
			if rc.BatchID == "" {
				rc.BatchID = node.BatchID
			}
			if rc.GuildID == "" {
				rc.GuildID = node.GuildID
			}
			if rc.CurrentPhase == 0 {
				rc.CurrentPhase = node.PhaseNo
			}
			if len(rc.RequiredMutexKeys) == 0 && len(node.RequiredMutexKeys) > 0 {
				rc.RequiredMutexKeys = append([]string(nil), node.RequiredMutexKeys...)
			}
		}
	}

	// The gate checks the complete saved contract. A guild with no criteria must
	// still see shared advisories without inheriting another specialist's work.
	fullCriteria := criteriaFromGate(rc.AcceptanceCriteria)
	if hasStudioStore && rc.QualityContractID != "" {
		qualityContract, contractError := studioSt.GetHarnessQualityContract(ctx, rc.QualityContractID)
		if contractError == nil {
			fullCriteria = qualityContract.AcceptanceCriteria
			rc.BatchID = firstNonEmptyStr(rc.BatchID, qualityContract.BatchID)
		}
	}
	// WARNING: A submitted verdict may carry only the session or contract.
	// Recover its batch before choosing the shell or the project default can
	// replace a per-run override between the worker and final verification.
	requestedPackID := strings.TrimSpace(in.PackID)
	runs, supportsRuns := c.Store.(interface {
		GetHarnessUnifiedRun(context.Context, string) (store.HarnessUnifiedRun, error)
	})
	if requestedPackID == "" && rc.BatchID != "" && supportsRuns {
		run, readError := runs.GetHarnessUnifiedRun(ctx, rc.BatchID)
		if readError == nil && string(run.ProjectID) == projectID {
			requestedPackID = run.PackID
		}
	}
	if requestedPackID != "" {
		rc.PackID = requestedPackID
		rc.EnforceTrustedProducerLayer2 = true
	}

	// Resolve active Declarative Domain Pack (explicit packId -> policy.packId -> auto-detect -> profile fallback).
	if activePack, ok := ResolveActiveDomainPack(firstNonEmptyStr(rc.ProjectRoot, worktreePath), pol, rc.PackID); ok {
		packCopy := activePack
		rc.ActivePack = &packCopy
		rc.CommandShell = packs.EffectiveCommandShell(rc.ActivePack)
		if rc.PackID == "" {
			rc.PackID = activePack.ID
		}
		if len(rc.ProtectedVerificationGlobs) > 0 || (hasPol && len(pol.ProtectedVerificationGlobs) > 0) || rc.EnforceTrustedProducerLayer2 || len(activePack.Verification.ProtectedVerificationGlobs) > 0 {
			combinedProjGlobs := mergeGlobSlices(pol.ProtectedVerificationGlobs, rc.ProtectedVerificationGlobs)
			rc.ProtectedVerificationGlobs = packs.EffectiveProtectedVerificationGlobs(activePack, combinedProjGlobs)
		}
		if len(rc.TrustedProducerEvidenceKinds) == 0 {
			rc.TrustedProducerEvidenceKinds = TrustedProducerEvidenceKindsFromPack(&packCopy)
		}
		if len(rc.ActiveProcessNames) == 0 && len(activePack.Workspace.ActiveProcessNames) > 0 {
			rc.ActiveProcessNames = append([]string(nil), activePack.Workspace.ActiveProcessNames...)
		}
		if rc.SliceEnforcement == "" {
			rc.SliceEnforcement = activePack.Verification.SliceLimits.Enforcement
		}
	} else {
		rc.ProtectedVerificationGlobs = mergeGlobSlices(packs.SystemProtectedVerificationGlobs(), pol.ProtectedVerificationGlobs, rc.ProtectedVerificationGlobs)
	}

	if strings.EqualFold(rc.VerificationProfile, store.HarnessVerificationProfileUnity3DStudio) {
		_, defSidecars, defProcs := store.Unity3DStudioProfileDefaults()
		if len(rc.AutoPairSidecarExts) == 0 {
			rc.AutoPairSidecarExts = defSidecars
		}
		if len(rc.ActiveProcessNames) == 0 {
			rc.ActiveProcessNames = defProcs
		}
	}
	if len(rc.AutoPairSidecarExts) == 0 {
		rc.AutoPairSidecarExts = DefaultAutoPairSidecarExts()
	}
	revisionPolicy := pol
	revisionPolicy.IgnoreGlobs = rc.IgnoreGlobs
	revisionPolicy.WorkspaceMode = rc.WorkspaceMode
	revisionPolicy.VerificationProfile = rc.VerificationProfile
	revisionPolicy.ProtectedVerificationGlobs = mergeGlobSlices(pol.ProtectedVerificationGlobs, rc.ProtectedVerificationGlobs)
	rc.IgnoreGlobs = effectivePackIgnoreGlobs(revisionPolicy, rc.ActivePack)

	if hasStudioStore {
		guildPack := ResolveGuildPackForBinding(firstNonEmptyStr(rc.ProjectRoot, worktreePath), pol, firstNonEmptyStr(requestedPackID, pol.PackID))
		if resolvedGuild, _, ok := ResolveGuildIDForPack(guildPack, rc.GuildID); ok {
			rc.GuildID = resolvedGuild
			if g, err := resolveEffectiveStudioGuild(ctx, studioSt, guildPack, projectID, string(sid), resolvedGuild); err == nil {
				if len(rc.AllowedMCPServers) == 0 {
					rc.AllowedMCPServers, _ = FilterGuildMCPServers(g, nil)
				}
				if len(rc.RequiredMutexKeys) == 0 && len(g.DefaultMutexKeys) > 0 {
					rc.RequiredMutexKeys = append([]string(nil), g.DefaultMutexKeys...)
				}
				if len(rc.RequiredEvidenceKinds) == 0 && len(g.RequiredEvidenceKinds) > 0 &&
					(len(commandEvidenceKinds(rc.ActivePack)) > 0 || strings.EqualFold(rc.VerificationProfile, store.HarnessVerificationProfileUnity3DStudio) || rc.QualityContractID != "") {
					rc.RequiredEvidenceKinds = append([]string(nil), g.RequiredEvidenceKinds...)
				}
			}
		}
	}

	if len(commandEvidenceKinds(rc.ActivePack)) != 0 {
		rc.ContractScope.ActivePack = rc.ActivePack
	}
	if len(fullCriteria) > 0 {
		var plannedNodes []store.HarnessProductionDAGNode
		planStore, available := c.Store.(StudioDAGStore)
		if rc.BatchID != "" && available {
			// WARNING: Missing plans leave no eligible owners. Never treat a failed read as an unbound template.
			plan, planError := planStore.GetHarnessProductionDAGSnapshot(ctx, domain.ProjectID(projectID), rc.BatchID)
			if planError == nil {
				plannedNodes = plan.Nodes
			}
		}
		rc.ContractScope = ResolveContractScope(rc.ProjectRoot, pol, requestedPackID, plannedNodes, rc.BatchID != "")
		rc.ContractScope.ContractAcceptanceCriteria = fullCriteria
		selected := FilterAcceptanceCriteriaForGuild(rc.ContractScope.ActivePack, fullCriteria, rc.GuildID)
		rc.AcceptanceCriteria = QualityContractACsFromStore(selected)
	}

	if rc.ExperiencePromptBlock == "" && rc.GuildID != "" && projectID != "" {
		exp := c.Experience
		if exp == nil {
			if expStore, ok := c.Store.(ExperienceEngineStore); ok {
				exp = &ExperienceEngine{Store: expStore}
			}
		}
		if exp != nil {
			if block, _, err := exp.FormatTopGuildExperiencePromptBlock(ctx, domain.ProjectID(projectID), rc.GuildID, DefaultExperienceTopK); err == nil {
				rc.ExperiencePromptBlock = block
			}
		}
	}

	if rc.BaseTreeSHA == "" && (rc.InProjectFolder || strings.HasPrefix(strings.TrimSpace(grant.BaseRevision), "snap:") || strings.EqualFold(rc.WorkspaceMode, store.HarnessWorkspaceModeInPlaceBranchLease)) {
		if leaseSt, ok := c.Store.(WorkspaceLeaseStore); ok {
			if leases, lErr := leaseSt.ListAllActiveHarnessResourceLeases(ctx); lErr == nil {
				for _, l := range leases {
					if l.HolderSessionID == sid && strings.TrimSpace(l.PreLeaseTreeSHA) != "" {
						rc.BaseTreeSHA = strings.TrimSpace(l.PreLeaseTreeSHA)
						break
					}
				}
			}
		}
	}
	return rc
}

// collectSessionEvidenceInputs combines current evidence with same-run artifacts
// eligible for carry-forward. A runner report for an older revision cannot
// attest to a later repair and must not invalidate its replacement.
func (c *Coordinator) collectSessionEvidenceInputs(
	ctx context.Context,
	sid domain.SessionID,
	runID string,
	revision string,
	explicit []EvidenceArtifactInput,
) []EvidenceArtifactInput {
	combined := append([]EvidenceArtifactInput(nil), explicit...)
	studioSt, ok := c.Store.(StudioReviewStore)
	if !ok {
		return combined
	}
	if revArts, err := studioSt.ListHarnessEvidenceArtifactsForSession(ctx, sid, revision); err == nil {
		combined = mergeEvidenceArtifactInputs(combined, EvidenceArtifactInputsFromStore(revArts))
	}
	if runID != "" {
		if runArts, err := studioSt.ListHarnessEvidenceArtifactsForRun(ctx, sid, runID); err == nil {
			var currentReports []store.HarnessEvidenceArtifact
			for _, artifact := range runArts {
				if artifact.Producer == store.HarnessEvidenceProducerHarnessRunner && revision != "" && artifact.VerifiedRevision != revision {
					continue
				}
				currentReports = append(currentReports, artifact)
			}
			combined = mergeEvidenceArtifactInputs(combined, EvidenceArtifactInputsFromStore(currentReports))
		}
	}
	return combined
}

func (c *Coordinator) buildRoleWatchdogConfig(
	sid domain.SessionID,
	studioCtx studioRuntimeContext,
	role string,
	inputInteractiveFn func(ctx context.Context) (bool, string),
) LivenessConfig {
	cfg := ProfileWatchdogConfig(studioCtx.VerificationProfile, role)
	cfg.ActiveProcessNames = NormalizeActiveProcessNames(studioCtx.ActiveProcessNames)
	if inputInteractiveFn != nil || c.CheckInteractiveFn != nil {
		cfg.CheckInteractive = func(checkCtx context.Context) (bool, string) {
			if inputInteractiveFn != nil {
				if needs, detail := inputInteractiveFn(checkCtx); needs {
					return true, detail
				}
			}
			if c.CheckInteractiveFn != nil {
				if needs, detail := c.CheckInteractiveFn(checkCtx, sid); needs {
					return true, detail
				}
			}
			return false, ""
		}
	}
	return cfg
}

func (c *Coordinator) syncStudioDAGNodeStatus(ctx context.Context, dagNodeID string, snap store.HarnessReviewSnapshot) {
	if strings.TrimSpace(dagNodeID) == "" || snap.State.ActiveRunID != "" {
		return
	}
	studioSt, ok := c.Store.(StudioReviewStore)
	if !ok {
		return
	}
	switch snap.State.ReviewStatus {
	case store.HarnessReviewStatusQAPass:
		rev, empty := strings.TrimSpace(snap.State.CurrentRevision), ""
		_, _ = studioSt.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID: dagNodeID, Status: store.HarnessDAGNodeDone, HandoffRevision: &rev, BlockReason: &empty,
		})
	case StudioDAGNodeStatusQuarantined, ReviewStatusBlockedWithEvidence:
		var reasonPtr *string
		if len(snap.Rounds) > 0 {
			if s := strings.TrimSpace(snap.Rounds[len(snap.Rounds)-1].Summary); s != "" {
				reasonPtr = &s
			}
		}
		_, _ = studioSt.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID: dagNodeID, Status: snap.State.ReviewStatus, BlockReason: reasonPtr,
		})
	case store.HarnessReviewStatusNeedsYou, store.HarnessReviewStatusQAFail, store.HarnessReviewStatusRedTeamFail, store.HarnessReviewStatusCTOArbitration, store.HarnessRoundStatusLintFail:
		if curNode, err := studioSt.GetHarnessProductionDAGNode(ctx, dagNodeID); err == nil &&
			strings.EqualFold(strings.TrimSpace(curNode.Status), StudioDAGNodeStatusQuarantined) {
			return
		}
		reason := firstNonEmptyStr(snap.State.NeedsYouReason, snap.State.ReviewStatus)
		_, _ = studioSt.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID: dagNodeID, Status: store.HarnessDAGNodeBlocked, BlockReason: &reason,
		})
	}
}
