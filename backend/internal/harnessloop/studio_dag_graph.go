package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ResolveActiveDomainPack resolves the effective V2 DomainPack for a workspace & policy:
// requestedPackID -> policy.PackID -> packs.ResolvePack(workspaceRoot, "") -> legacy VerificationProfile fallback.
func ResolveActiveDomainPack(workspaceRoot string, policy store.HarnessProjectPolicy, requestedPackID string) (packs.DomainPack, bool) {
	reqID := strings.ToLower(strings.TrimSpace(firstNonEmptyStr(requestedPackID, policy.PackID)))
	root := strings.TrimSpace(workspaceRoot)
	if reqID != "" {
		if p, err := packs.ResolvePack(root, reqID); err == nil && p.ID != "" {
			return p, true
		}
	}
	if root != "" {
		if p, err := packs.ResolvePack(root, ""); err == nil && p.ID != "" {
			if reqID == "" && strings.EqualFold(policy.VerificationProfile, store.HarnessVerificationProfileUnity3DStudio) && p.ID == packs.PackIDGeneric {
				if up, uErr := packs.ResolvePack(root, packs.PackIDUnity3DStudio); uErr == nil && up.ID != "" {
					return up, true
				}
			}
			return p, true
		}
	}
	fallbackID := packs.PackIDGeneric
	switch strings.ToLower(strings.TrimSpace(policy.VerificationProfile)) {
	case store.HarnessVerificationProfileUnity3DStudio:
		fallbackID = packs.PackIDUnity3DStudio
	case store.HarnessVerificationProfileGoDaemon:
		fallbackID = packs.PackIDGoDaemon
	}
	if p, err := packs.ResolvePack("", fallbackID); err == nil && p.ID != "" {
		return p, true
	}
	return packs.DomainPack{}, false
}

// ResolveCanonicalStudioGuildID resolves either a canonical guild ID ("guild.3d_techart")
// or a 2-digit / numeric department code ("01".."12" or "1".."12") to its canonical guild ID and department number.
func ResolveCanonicalStudioGuildID(guildIDOrCode string) (guildID string, departmentNo int, ok bool) {
	trimmed := strings.ToLower(strings.TrimSpace(guildIDOrCode))
	if trimmed == "" {
		return "", 0, false
	}
	if g, found := store.CanonicalHarnessStudioGuildByID(trimmed); found {
		return g.GuildID, g.DepartmentNo, true
	}
	if n, err := strconv.Atoi(trimmed); err == nil && n >= 1 && n <= 12 {
		for _, g := range store.CanonicalHarnessStudioGuilds() {
			if g.DepartmentNo == n {
				return g.GuildID, g.DepartmentNo, true
			}
		}
	}
	return "", 0, false
}

// ResolveGuildPackForBinding returns the DomainPack that owns guild ID/alias resolution.
// When neither policy.PackID nor requestedPackID is set and detection falls back to the
// builtin "generic" pack, it returns nil so legacy V1 12-Guild Studio codes ("01".."12")
// continue resolving to the 12 canonical SQLite Studio guilds.
func ResolveGuildPackForBinding(workspaceRoot string, policy store.HarnessProjectPolicy, requestedPackID string) *packs.DomainPack {
	p, ok := ResolveActiveDomainPack(workspaceRoot, policy, requestedPackID)
	if !ok {
		return nil
	}
	explicit := strings.TrimSpace(firstNonEmptyStr(requestedPackID, policy.PackID)) != ""
	if !explicit && p.ID == packs.PackIDGeneric && (p.Source == "" || p.Source == packs.PackSourceBuiltin) {
		return nil
	}
	return &p
}

// ResolveGuildIDForPack resolves a guild ID, alias, short code, or department number against pack first,
// falling back to the 12 canonical Unity Studio guilds (01..12) for full backwards compatibility.
func ResolveGuildIDForPack(pack *packs.DomainPack, guildIDOrCode string) (guildID string, departmentNo int, ok bool) {
	if pack != nil {
		if g, found := packs.ResolveGuildInPack(*pack, guildIDOrCode); found {
			return g.ID, g.DepartmentNo, true
		}
	}
	return ResolveCanonicalStudioGuildID(guildIDOrCode)
}

func studioGuildFromPackSpec(packID string, spec packs.GuildSpec) store.HarnessStudioGuild {
	return store.HarnessStudioGuild{
		ScopeType:             store.HarnessRoleScopeApp,
		ScopeID:               store.HarnessAppScopeDefaultID,
		GuildID:               spec.ID,
		PackID:                packID,
		DepartmentNo:          spec.DepartmentNo,
		DisplayName:           spec.DisplayName,
		AllowedWriteGlobs:     append([]string(nil), spec.AllowedWriteGlobs...),
		AllowedMCPServers:     append([]string(nil), spec.AllowedMCPServers...),
		RequiredEvidenceKinds: append([]string(nil), spec.RequiredEvidenceKinds...),
		DefaultMutexKeys:      append([]string(nil), spec.DefaultMutexKeys...),
		AntiMockRules:         append([]string(nil), spec.AntiMockRules...),
		Fallbacks:             []string{},
	}
}

// resolveEffectiveStudioGuild keeps saved routing while letting a project pack or
// project override replace seeded app-level evidence requirements, including an
// explicit empty list, without discarding an explicit project or session SQLite
// override under a builtin pack.
func resolveEffectiveStudioGuild(
	ctx context.Context,
	st interface {
		ResolveHarnessStudioGuild(ctx context.Context, projectID, sessionID, guildID string) (store.HarnessStudioGuild, error)
	},
	pack *packs.DomainPack,
	projectID, sessionID, guildID string,
) (store.HarnessStudioGuild, error) {
	if st != nil {
		guild, lookupError := st.ResolveHarnessStudioGuild(ctx, projectID, sessionID, guildID)
		if lookupError == nil {
			if pack != nil {
				specification, declared := packs.ResolveGuildInPack(*pack, guildID)
				isProjectPack := pack.Source == packs.PackSourceProject || pack.Source == packs.PackSourceProjectOverride
				if declared && (isProjectPack || guild.ScopeType == store.HarnessRoleScopeApp) {
					guild.RequiredEvidenceKinds = specification.RequiredEvidenceKinds
				}
			}
			return guild, nil
		}
		if !errors.Is(lookupError, store.ErrHarnessStudioGuildNotFound) {
			return store.HarnessStudioGuild{}, lookupError
		}
	}
	if pack != nil {
		if spec, ok := packs.ResolveGuildInPack(*pack, guildID); ok {
			return studioGuildFromPackSpec(pack.ID, spec), nil
		}
	}
	return store.HarnessStudioGuild{}, store.ErrHarnessStudioGuildNotFound
}

// FilterGuildMCPServers enforces per-guild MCP tool isolation during Phase 3 SPECIALIST_EXEC.
func FilterGuildMCPServers(guild store.HarnessStudioGuild, requestedMCPServers []string) (allowed []string, blocked []string) {
	allowSet := make(map[string]string, len(guild.AllowedMCPServers))
	allowList := make([]string, 0, len(guild.AllowedMCPServers))
	for _, raw := range guild.AllowedMCPServers {
		clean := strings.TrimSpace(raw)
		if clean == "" {
			continue
		}
		lower := strings.ToLower(clean)
		if _, dup := allowSet[lower]; !dup {
			allowSet[lower] = clean
			allowList = append(allowList, clean)
		}
	}
	if len(requestedMCPServers) == 0 {
		return allowList, nil
	}
	seenAllowed := make(map[string]struct{}, len(requestedMCPServers))
	seenBlocked := make(map[string]struct{}, len(requestedMCPServers))
	for _, req := range requestedMCPServers {
		clean := strings.TrimSpace(req)
		if clean == "" {
			continue
		}
		lower := strings.ToLower(clean)
		if canonical, ok := allowSet[lower]; ok {
			if _, dup := seenAllowed[lower]; !dup {
				seenAllowed[lower] = struct{}{}
				allowed = append(allowed, canonical)
			}
		} else if _, dup := seenBlocked[lower]; !dup {
			seenBlocked[lower] = struct{}{}
			blocked = append(blocked, clean)
		}
	}
	return allowed, blocked
}

// DeriveStudioDAGCurrentPhase computes the active phase number (1..6) for a Studio DAG batch snapshot.
func DeriveStudioDAGCurrentPhase(nodes []store.HarnessProductionDAGNode, hasLockedContract bool) int {
	if len(nodes) == 0 {
		return store.HarnessDAGPhaseNoIntakeDAG
	}
	if !hasLockedContract {
		return store.HarnessDAGPhaseNoQualityContract
	}
	hasHealthyPhase3Done := false
	for _, n := range nodes {
		if n.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec && strings.EqualFold(strings.TrimSpace(n.Status), store.HarnessDAGNodeDone) {
			hasHealthyPhase3Done = true
			break
		}
	}
	lowestIncomplete := 0
	highestSeen := store.HarnessDAGPhaseNoIntakeDAG
	for _, n := range nodes {
		if n.PhaseNo > highestSeen {
			highestSeen = n.PhaseNo
		}
		st := strings.ToUpper(strings.TrimSpace(n.Status))
		if st == store.HarnessDAGNodeDone || st == store.HarnessDAGNodeSkipped {
			continue
		}
		if n.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec && hasHealthyPhase3Done {
			if st == StudioDAGNodeStatusQuarantined || st == ReviewStatusBlockedWithEvidence {
				continue
			}
			if st == store.HarnessDAGNodeBlocked && isUpstreamQuarantineBlockReason(n.BlockReason) {
				continue
			}
		}
		if lowestIncomplete == 0 || n.PhaseNo < lowestIncomplete {
			lowestIncomplete = n.PhaseNo
		}
	}
	if lowestIncomplete > 0 {
		return lowestIncomplete
	}
	if highestSeen < store.HarnessDAGPhaseNoReleaseDistill {
		return store.HarnessDAGPhaseNoReleaseDistill
	}
	return highestSeen
}

// StudioSpecialistContext bundles the guild-isolated MCP allowlist, top-6 ExperienceMemory prompt block,
// QualityContract acceptance criteria, mandatory evidence kinds, and lease environment prepared for a Phase 3 node.
type StudioSpecialistContext struct {
	// commandShell is the active verification shell even for packs with no guild binding.
	commandShell          string
	ProjectID             domain.ProjectID                   `json:"projectId"`
	BatchID               string                             `json:"batchId"`
	Node                  store.HarnessProductionDAGNode     `json:"node"`
	Guild                 store.HarnessStudioGuild           `json:"guild"`
	AllowedMCPServers     []string                           `json:"allowedMcpServers"`
	BlockedMCPServers     []string                           `json:"blockedMcpServers,omitempty"`
	TopExperienceMemories []store.HarnessExperienceMemory    `json:"topExperienceMemories,omitempty"`
	ExperiencePromptBlock string                             `json:"experiencePromptBlock,omitempty"`
	AcceptanceCriteria    []store.HarnessAcceptanceCriterion `json:"acceptanceCriteria,omitempty"`
	RequiredEvidenceKinds []string                           `json:"requiredEvidenceKinds,omitempty"`
	InjectedPrompt        string                             `json:"injectedPrompt"`
}

// BuildSpecialistExecutionContext prepares the guild-scoped execution context for a Phase 3 DAG node.
func BuildSpecialistExecutionContext(
	ctx context.Context,
	st StudioDAGStore,
	exp *ExperienceEngine,
	node store.HarnessProductionDAGNode,
	contract *store.HarnessQualityContract,
	requestedMCPServers []string,
	experienceTopK int,
) (StudioSpecialistContext, error) {
	return BuildSpecialistExecutionContextWithPack(ctx, st, exp, nil, node, contract, requestedMCPServers, experienceTopK)
}

// BuildSpecialistExecutionContextWithPack prepares the guild-scoped execution context using pack when present,
// enabling custom drop-in YAML guilds alongside the 12 canonical Unity Studio guilds.
func BuildSpecialistExecutionContextWithPack(
	ctx context.Context,
	st StudioDAGStore,
	exp *ExperienceEngine,
	pack *packs.DomainPack,
	node store.HarnessProductionDAGNode,
	contract *store.HarnessQualityContract,
	requestedMCPServers []string,
	experienceTopK int,
) (StudioSpecialistContext, error) {
	if st == nil {
		return StudioSpecialistContext{}, errors.New("studio DAG store is required")
	}
	resolvedGuildID, _, ok := ResolveGuildIDForPack(pack, node.GuildID)
	if !ok {
		return StudioSpecialistContext{}, fmt.Errorf("%w: %q on node %s", ErrUnknownStudioGuild, node.GuildID, node.ID)
	}
	node.GuildID = resolvedGuildID

	guild, err := resolveEffectiveStudioGuild(ctx, st, pack, string(node.ProjectID), string(node.SessionID), resolvedGuildID)
	if err != nil {
		return StudioSpecialistContext{}, err
	}
	allowedMCP, blockedMCP := FilterGuildMCPServers(guild, requestedMCPServers)

	if exp == nil {
		exp = &ExperienceEngine{Store: st}
	}
	if experienceTopK <= 0 {
		experienceTopK = DefaultExperienceTopK
	}
	expBlock, memories, err := exp.FormatTopGuildExperiencePromptBlock(ctx, node.ProjectID, resolvedGuildID, experienceTopK)
	if err != nil {
		return StudioSpecialistContext{}, err
	}

	var guildCriteria []store.HarnessAcceptanceCriterion
	seenKinds := make(map[string]struct{})
	var requiredKinds []string
	addEvidenceKind := func(kind string) {
		trimmed := strings.ToLower(strings.TrimSpace(kind))
		_, duplicate := seenKinds[trimmed]
		if trimmed != "" && !duplicate {
			seenKinds[trimmed] = struct{}{}
			requiredKinds = append(requiredKinds, trimmed)
		}
	}
	for _, kind := range guild.RequiredEvidenceKinds {
		addEvidenceKind(kind)
	}
	if contract != nil {
		guildCriteria = FilterAcceptanceCriteriaForGuild(pack, contract.AcceptanceCriteria, resolvedGuildID)
		for _, criterion := range guildCriteria {
			if criterion.Mandatory {
				addEvidenceKind(criterion.RequiredEvidenceKind)
			}
		}
	}

	var promptBuilder strings.Builder
	fmt.Fprintf(&promptBuilder, "[STUDIO PHASE 3 SPECIALIST_EXEC — %s (%s)]\n", guild.DisplayName, guild.GuildID)
	fmt.Fprintf(&promptBuilder, "Node: %s — %s\n", node.ID, node.Title)
	fmt.Fprintf(&promptBuilder, "AllowedFilesScope: %s\n", node.AllowedFilesScope)
	fmt.Fprintf(&promptBuilder, "AllowedMCPServers: %s\n", strings.Join(allowedMCP, ", "))
	if len(requiredKinds) > 0 {
		fmt.Fprintf(&promptBuilder, "RequiredEvidenceKinds (SHA-256 verified): %s\n", strings.Join(requiredKinds, ", "))
	}
	promptBuilder.WriteString("\n### Task Assignment\n" + strings.TrimSpace(node.TaskPrompt) + "\n")
	if len(guildCriteria) > 0 {
		promptBuilder.WriteString("\n### Shift-Left QualityContract Acceptance Criteria\n")
		promptBuilder.WriteString(review.FormatAcceptanceCriteria(ReviewAcceptanceCriteria(guildCriteria)))
	}
	if impactSection := FormatExecutorImpactAuditAndPrecedenceSection(contract); impactSection != "" {
		promptBuilder.WriteString("\n" + impactSection + "\n")
	}
	if expBlock != "" {
		promptBuilder.WriteString("\n" + expBlock + "\n")
	}

	return StudioSpecialistContext{
		ProjectID: node.ProjectID, BatchID: node.BatchID, Node: node, Guild: guild,
		AllowedMCPServers: allowedMCP, BlockedMCPServers: blockedMCP,
		TopExperienceMemories: memories, ExperiencePromptBlock: expBlock,
		AcceptanceCriteria: guildCriteria, RequiredEvidenceKinds: requiredKinds,
		InjectedPrompt: strings.TrimSpace(promptBuilder.String()),
	}, nil
}

func (o *StudioDAGOrchestrator) registerNodeEvidenceArtifact(
	ctx context.Context,
	projectID domain.ProjectID,
	sessionID domain.SessionID,
	runID string,
	defaultGuildID string,
	verifiedRev string,
	wsRoot string,
	art EvidenceArtifactInput,
) (store.HarnessEvidenceArtifact, error) {
	resolvedPath := resolveEvidenceFilePath(wsRoot, art.FilePath)
	sha := strings.ToLower(strings.TrimSpace(art.SHA256))
	if sha == "" && resolvedPath != "" {
		if computed, err := computeFileSHA256Hex(resolvedPath); err == nil {
			sha = computed
		}
	}
	if resolvedPath != "" {
		actualSHA, err := computeFileSHA256Hex(resolvedPath)
		if err != nil {
			return store.HarnessEvidenceArtifact{}, fmt.Errorf("%w: cannot read evidence artifact %q: %v", ErrAntimockRejected, art.FilePath, err)
		}
		if sha != "" && actualSHA != sha {
			return store.HarnessEvidenceArtifact{}, fmt.Errorf("%w: evidence artifact %q sha256 mismatch (got %s, want %s)", ErrAntimockRejected, art.FilePath, actualSHA, sha)
		}
		sha = actualSHA
	}
	return o.Store.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
		ID: art.ID, ProjectID: projectID, SessionID: sessionID, RunID: runID,
		ACID: art.ACID, GuildID: firstNonEmptyStr(art.GuildID, defaultGuildID),
		Kind: art.Kind, Producer: art.Producer, FilePath: firstNonEmptyStr(art.FilePath, resolvedPath),
		SHA256: sha, MimeType: art.MimeType, MetricsJSON: art.MetricsJSON,
		VerifiedRevision: firstNonEmptyStr(art.VerifiedRevision, verifiedRev),
	})
}

func (o *StudioDAGOrchestrator) markNodeBlocked(ctx context.Context, nodeID string, rep StudioNodeExecutionReport, reason string) StudioNodeExecutionReport {
	rep.Status = store.HarnessDAGNodeBlocked
	r := strings.TrimSpace(reason)
	rep.BlockReason = r
	_, _ = o.Store.UpdateHarnessProductionDAGNodeState(context.WithoutCancel(ctx), store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID: nodeID, Status: store.HarnessDAGNodeBlocked, BlockReason: &r,
	})
	return rep
}

func (o *StudioDAGOrchestrator) markNodeBlockedWithEvidence(ctx context.Context, nodeID string, rep StudioNodeExecutionReport, reason string) StudioNodeExecutionReport {
	rep.Status = ReviewStatusBlockedWithEvidence
	r := strings.TrimSpace(reason)
	rep.BlockReason = r
	_, _ = o.Store.UpdateHarnessProductionDAGNodeState(context.WithoutCancel(ctx), store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID: nodeID, Status: ReviewStatusBlockedWithEvidence, BlockReason: &r,
	})
	return rep
}

func shouldQuarantineStuckNode(req StudioDAGRunRequest, policy store.HarnessProjectPolicy) bool {
	if req.DisableQuarantine {
		return false
	}
	if req.QuarantineOnStuck {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(policy.AutonomyMode), store.HarnessAutonomyZeroTouchDevLease)
}

// isQuarantinableNodeFailure distinguishes a rejected task from a blocked review.
// WARNING: Never undo the worker's changes when the owner needs to fix shell or evidence settings.
func isQuarantinableNodeFailure(ctx context.Context, err error) bool {
	if isCommandShellError(err) || isEvidenceSetupError(err) {
		return false
	}
	if ctx != nil && ctx.Err() != nil {
		return false
	}
	if err == nil {
		return true
	}
	if errors.Is(err, context.Canceled) ||
		errors.Is(err, ErrCutoffReached) ||
		errors.Is(err, ErrProtectedVerificationTampered) ||
		errors.Is(err, store.ErrHarnessRunBusy) || // another review is at work: no verdict on this task
		errors.Is(err, store.ErrHarnessProtectedBranchLease) {
		return false
	}
	return true
}

func (o *StudioDAGOrchestrator) quarantineOrBlockNode(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	node store.HarnessProductionDAGNode,
	guildID, wsRoot string,
	sessionID domain.SessionID,
	task *folderTask,
	rep StudioNodeExecutionReport,
	reason string,
	fallbackCause error,
) (StudioNodeExecutionReport, error) {
	cleanCtx := context.WithoutCancel(ctx)
	cleanReason := strings.TrimSpace(reason)
	if cleanReason == "" && fallbackCause != nil {
		cleanReason = fallbackCause.Error()
	}
	if cleanReason == "" {
		cleanReason = "stuck node quarantined after exhausting automated recovery"
	}
	hasStopped, whyNotStopped := o.Coordinator.stopBeforeUndo(cleanCtx, sessionID, tracePlace{
		projectID: string(req.ProjectID), batchID: req.BatchID, nodeID: node.ID, phase: node.PhaseNo,
	})
	if !hasStopped {
		return o.oweUndo(cleanCtx, req, node, task, rep, cleanReason, whyNotStopped, fallbackCause)
	}
	rollbackReq := NodeRollbackRequest{
		ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: node.ID, SessionID: sessionID,
		GuildID: guildID, WorkspaceRoot: wsRoot, AllowedFilesScope: node.AllowedFilesScope,
		BaseRevision: task.rec.BaseTreeSHA, ProtectedBranches: policy.ProtectedBranches,
		IgnoreGlobs: policy.IgnoreGlobs, AutoPairSidecarExts: policy.AutoPairSidecarExts, Reason: cleanReason, task: task,
	}
	var rbErr error
	if req.RollbackNodeChangesFn != nil {
		rbErr = req.RollbackNodeChangesFn(cleanCtx, rollbackReq)
	} else {
		_, rbErr = UndoNodeChanges(cleanCtx, o.Store, rollbackReq)
	}
	undo := task.rec.Undo
	if undo != nil {
		rep.RolledBackFiles = undo.touched()
	}
	if rbErr != nil {
		if undo != nil {
			o.traceUndo(cleanCtx, req, node, task.rec, cleanReason, TraceStatusBlocked)
		}
		failMsg := fmt.Sprintf("the rejected task could not be undone (%v): %s", rbErr, cleanReason)
		return o.markNodeBlocked(cleanCtx, node.ID, rep, failMsg), errors.Join(rbErr, fallbackCause)
	}
	cleanReason += undo.note()
	if uErr := o.markNodeUndone(cleanCtx, node.ID, sessionID, guildID, wsRoot, cleanReason, policy.IgnoreGlobs); uErr != nil {
		return o.markNodeBlocked(cleanCtx, node.ID, rep, cleanReason), uErr
	}
	recordBatchTrace(cleanCtx, o.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: node.ID, SessionID: sessionID,
		PhaseNo: node.PhaseNo, StepKind: TraceStepNodeQuarantined, Status: TraceStatusQuarantined,
		ActorRole: "HARNESS_RUNNER", Payload: undoTracePayload(cleanReason, undo),
	})
	rep.Status = StudioDAGNodeStatusQuarantined
	rep.BlockReason = cleanReason
	rep.HandoffRevision = ""
	return rep, nil
}

// markNodeUndone settles a node whose changes are out of its folder. The next start gives the task to the worker again.
func (o *StudioDAGOrchestrator) markNodeUndone(ctx context.Context, nodeID string, sessionID domain.SessionID, guildID, wsRoot, reason string, ignoreGlobs []string) error {
	var sidPtr *domain.SessionID
	if sessionID != "" {
		sidPtr = &sessionID
		if revSt, ok := o.Store.(ReviewStore); ok {
			markSessionReviewQuarantined(ctx, revSt, sessionID, wsRoot, guildID, reason, ignoreGlobs)
		}
		if review, ok := o.Store.(taskReviewStore); ok {
			if err := review.SetHarnessWorkerTurnDone(ctx, sessionID, false); err != nil {
				return err
			}
		}
	}
	emptyHandoff := ""
	_, err := o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID: nodeID, SessionID: sidPtr, Status: StudioDAGNodeStatusQuarantined,
		HandoffRevision: &emptyHandoff, BlockReason: &reason,
	})
	return err
}

func (o *StudioDAGOrchestrator) markPhaseNodesBlocked(ctx context.Context, nodes []store.HarnessProductionDAGNode, reason string) {
	r := strings.TrimSpace(reason)
	for _, n := range nodes {
		_, _ = o.Store.UpdateHarnessProductionDAGNodeState(context.WithoutCancel(ctx), store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID: n.ID, Status: store.HarnessDAGNodeBlocked, BlockReason: &r,
		})
	}
}

func mergeEvidenceArtifactInputs(primary, extra []EvidenceArtifactInput) []EvidenceArtifactInput {
	if len(extra) == 0 {
		return primary
	}
	seen := make(map[string]struct{}, len(primary)+len(extra))
	out := make([]EvidenceArtifactInput, 0, len(primary)+len(extra))
	add := func(a EvidenceArtifactInput) {
		normPath := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(a.FilePath), "\\", "/"))
		key := strings.ToLower(strings.TrimSpace(a.Kind)) + "|" + strings.ToLower(strings.TrimSpace(a.ACID)) + "|" + normPath + "|" + strings.ToLower(strings.TrimSpace(a.Producer))
		if _, dup := seen[key]; dup {
			return
		}
		seen[key] = struct{}{}
		out = append(out, a)
	}
	for _, a := range primary {
		add(a)
	}
	for _, a := range extra {
		add(a)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Kind < out[j].Kind })
	return out
}

func firstNonEmptySessionID(vals ...domain.SessionID) domain.SessionID {
	for _, v := range vals {
		if trimmed := strings.TrimSpace(string(v)); trimmed != "" {
			return domain.SessionID(trimmed)
		}
	}
	return ""
}
