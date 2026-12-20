package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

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

// FilterGuildMCPServers enforces per-guild MCP tool isolation during Phase 3 SPECIALIST_EXEC.
// If requestedMCPServers is empty, it returns the guild's full AllowedMCPServers allowlist.
// Otherwise it partitions requestedMCPServers into allowed and blocked lists case-insensitively.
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
		} else {
			if _, dup := seenBlocked[lower]; !dup {
				seenBlocked[lower] = struct{}{}
				blocked = append(blocked, clean)
			}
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
		if n.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec &&
			strings.EqualFold(strings.TrimSpace(n.Status), store.HarnessDAGNodeDone) {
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
			if st == StudioDAGNodeStatusQuarantined {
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
	ProjectID             domain.ProjectID                 `json:"projectId"`
	BatchID               string                           `json:"batchId"`
	Node                  store.HarnessProductionDAGNode   `json:"node"`
	Guild                 store.HarnessStudioGuild         `json:"guild"`
	AllowedMCPServers     []string                         `json:"allowedMcpServers"`
	BlockedMCPServers     []string                         `json:"blockedMcpServers,omitempty"`
	TopExperienceMemories []store.HarnessExperienceMemory  `json:"topExperienceMemories,omitempty"`
	ExperiencePromptBlock string                           `json:"experiencePromptBlock,omitempty"`
	AcceptanceCriteria    []store.HarnessAcceptanceCriterion `json:"acceptanceCriteria,omitempty"`
	RequiredEvidenceKinds []string                         `json:"requiredEvidenceKinds,omitempty"`
	InjectedPrompt        string                           `json:"injectedPrompt"`
}

// BuildSpecialistExecutionContext prepares the guild-scoped execution context for a Phase 3 DAG node,
// applying guild MCP filtering and injecting the top-K (default 6) verified ExperienceMemories.
func BuildSpecialistExecutionContext(
	ctx context.Context,
	st StudioDAGStore,
	exp *ExperienceEngine,
	node store.HarnessProductionDAGNode,
	contract *store.HarnessQualityContract,
	requestedMCPServers []string,
	experienceTopK int,
) (StudioSpecialistContext, error) {
	if st == nil {
		return StudioSpecialistContext{}, errors.New("studio DAG store is required")
	}
	canonicalGuildID, _, ok := ResolveCanonicalStudioGuildID(node.GuildID)
	if !ok {
		return StudioSpecialistContext{}, fmt.Errorf("%w: %q on node %s", ErrUnknownStudioGuild, node.GuildID, node.ID)
	}
	node.GuildID = canonicalGuildID

	guild, err := st.ResolveHarnessStudioGuild(ctx, string(node.ProjectID), string(node.SessionID), canonicalGuildID)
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
	expBlock, memories, err := exp.FormatTopGuildExperiencePromptBlock(ctx, node.ProjectID, canonicalGuildID, experienceTopK)
	if err != nil {
		return StudioSpecialistContext{}, err
	}

	var guildACs []store.HarnessAcceptanceCriterion
	evSeen := make(map[string]struct{})
	var reqEvKinds []string
	addEv := func(k string) {
		trimmed := strings.ToLower(strings.TrimSpace(k))
		if trimmed == "" {
			return
		}
		if _, dup := evSeen[trimmed]; !dup {
			evSeen[trimmed] = struct{}{}
			reqEvKinds = append(reqEvKinds, trimmed)
		}
	}
	for _, k := range guild.RequiredEvidenceKinds {
		addEv(k)
	}
	if contract != nil {
		for _, ac := range contract.AcceptanceCriteria {
			if strings.TrimSpace(ac.GuildID) == "" || strings.EqualFold(strings.TrimSpace(ac.GuildID), canonicalGuildID) {
				guildACs = append(guildACs, ac)
				if ac.Mandatory && strings.TrimSpace(ac.RequiredEvidenceKind) != "" {
					addEv(ac.RequiredEvidenceKind)
				}
			}
		}
	}

	var promptBuilder strings.Builder
	fmt.Fprintf(&promptBuilder, "[STUDIO PHASE 3 SPECIALIST_EXEC — %s (%s)]\n", guild.DisplayName, guild.GuildID)
	fmt.Fprintf(&promptBuilder, "Node: %s — %s\n", node.ID, node.Title)
	fmt.Fprintf(&promptBuilder, "AllowedFilesScope: %s\n", node.AllowedFilesScope)
	fmt.Fprintf(&promptBuilder, "AllowedMCPServers: %s\n", strings.Join(allowedMCP, ", "))
	if len(reqEvKinds) > 0 {
		fmt.Fprintf(&promptBuilder, "RequiredEvidenceKinds (SHA-256 verified): %s\n", strings.Join(reqEvKinds, ", "))
	}
	promptBuilder.WriteString("\n### Task Assignment\n")
	promptBuilder.WriteString(strings.TrimSpace(node.TaskPrompt))
	promptBuilder.WriteString("\n")
	if len(guildACs) > 0 {
		promptBuilder.WriteString("\n### Shift-Left QualityContract Acceptance Criteria\n")
		for _, ac := range guildACs {
			evTag := ""
			if ac.RequiredEvidenceKind != "" {
				evTag = fmt.Sprintf(" [evidence=%s]", ac.RequiredEvidenceKind)
			}
			fmt.Fprintf(&promptBuilder, "- %s: %s%s\n", ac.ID, firstNonEmptyStr(ac.Title, ac.Description), evTag)
		}
	}
	if expBlock != "" {
		promptBuilder.WriteString("\n")
		promptBuilder.WriteString(expBlock)
		promptBuilder.WriteString("\n")
	}

	return StudioSpecialistContext{
		ProjectID:             node.ProjectID,
		BatchID:               node.BatchID,
		Node:                  node,
		Guild:                 guild,
		AllowedMCPServers:     allowedMCP,
		BlockedMCPServers:     blockedMCP,
		TopExperienceMemories: memories,
		ExperiencePromptBlock: expBlock,
		AcceptanceCriteria:    guildACs,
		RequiredEvidenceKinds: reqEvKinds,
		InjectedPrompt:        strings.TrimSpace(promptBuilder.String()),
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
		ID:               art.ID,
		ProjectID:        projectID,
		SessionID:        sessionID,
		RunID:            runID,
		ACID:             art.ACID,
		GuildID:          firstNonEmptyStr(art.GuildID, defaultGuildID),
		Kind:             art.Kind,
		FilePath:         firstNonEmptyStr(art.FilePath, resolvedPath),
		SHA256:           sha,
		MimeType:         art.MimeType,
		MetricsJSON:      art.MetricsJSON,
		VerifiedRevision: firstNonEmptyStr(art.VerifiedRevision, verifiedRev),
	})
}

func (o *StudioDAGOrchestrator) markNodeBlocked(ctx context.Context, nodeID string, rep StudioNodeExecutionReport, reason string) StudioNodeExecutionReport {
	rep.Status = store.HarnessDAGNodeBlocked
	r := strings.TrimSpace(reason)
	rep.BlockReason = r
	_, _ = o.Store.UpdateHarnessProductionDAGNodeState(context.WithoutCancel(ctx), store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID:      nodeID,
		Status:      store.HarnessDAGNodeBlocked,
		BlockReason: &r,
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

func isQuarantinableNodeFailure(ctx context.Context, err error) bool {
	if ctx != nil && ctx.Err() != nil {
		return false
	}
	if err == nil {
		return true
	}
	if errors.Is(err, context.Canceled) ||
		errors.Is(err, ErrCutoffReached) ||
		errors.Is(err, store.ErrHarnessProtectedBranchLease) {
		return false
	}
	return true
}

func (o *StudioDAGOrchestrator) resolveNodeFallbackCandidates(
	ctx context.Context,
	req StudioDAGRunRequest,
	guild store.HarnessStudioGuild,
	defaultProvider string,
) []store.HarnessRoleEndpoint {
	var out []store.HarnessRoleEndpoint
	for _, ep := range req.FallbackCandidates {
		out = appendUniqueRoleEndpoint(out, normalizeRoleEndpoint(ep, defaultProvider))
	}
	gProv := firstNonEmptyStr(guild.Provider, defaultProvider)
	for _, ep := range ParseFallbackRoleEndpoints(guild.Fallbacks, gProv) {
		out = appendUniqueRoleEndpoint(out, ep)
	}
	if roleReader, ok := o.Store.(interface {
		ResolveRoleConfig(ctx context.Context, projectID, sessionID, role string) (store.HarnessRoleConfig, error)
	}); ok {
		if cfg, err := roleReader.ResolveRoleConfig(ctx, string(req.ProjectID), string(req.RootSessionID), "EXECUTOR"); err == nil {
			cProv := firstNonEmptyStr(cfg.Provider, defaultProvider)
			for _, ep := range ParseFallbackRoleEndpoints(cfg.Fallbacks, cProv) {
				out = appendUniqueRoleEndpoint(out, ep)
			}
		}
	}
	return out
}

func (o *StudioDAGOrchestrator) resolveNodeExcludedEndpoints(
	req StudioDAGRunRequest,
	roles store.HarnessFourPolarRoles,
	ctoProvider, ctoModel string,
) []store.HarnessRoleEndpoint {
	var out []store.HarnessRoleEndpoint
	addEx := func(ep store.HarnessRoleEndpoint) {
		p := strings.TrimSpace(ep.Provider)
		m := strings.TrimSpace(ep.Model)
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
	addEx(roles.QAVerifier)
	addEx(roles.BlackBoxHacker)
	addEx(roles.CTO)
	addEx(store.HarnessRoleEndpoint{Provider: ctoProvider, Model: ctoModel})
	for _, ep := range req.ExcludedProvidersOrModels {
		addEx(ep)
	}
	return out
}

// quarantineOrBlockNode executes a safe scoped rollback (strictly restricted to node.AllowedFilesScope
// on a verified non-protected branch while still holding the node's workspace lease), updates the
// DAG node status to "QUARANTINED" with full root-cause + CTO diagnosis (emitting harness_dag_updated),
// and returns a non-fatal report so independent sibling nodes continue running overnight.
func (o *StudioDAGOrchestrator) quarantineOrBlockNode(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	node store.HarnessProductionDAGNode,
	guildID string,
	wsRoot string,
	baseTreeSHA string,
	sessionID domain.SessionID,
	lease *ActiveWorkspaceLease,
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

	if lease != nil && lease.HasJournalBackup() {
		_ = lease.RestoreJournalBackup()
	}

	rollbackReq := NodeRollbackRequest{
		ProjectID:           req.ProjectID,
		BatchID:             req.BatchID,
		NodeID:              node.ID,
		SessionID:           sessionID,
		GuildID:             guildID,
		WorkspaceRoot:       wsRoot,
		AllowedFilesScope:   node.AllowedFilesScope,
		BaseRevision:        baseTreeSHA,
		ProtectedBranches:   policy.ProtectedBranches,
		IgnoreGlobs:         policy.IgnoreGlobs,
		AutoPairSidecarExts: policy.AutoPairSidecarExts,
		Reason:              cleanReason,
	}
	if req.RollbackNodeChangesFn != nil {
		if rbErr := req.RollbackNodeChangesFn(cleanCtx, rollbackReq); rbErr != nil {
			failMsg := fmt.Sprintf("scoped rollback failed during quarantine (%v): %s", rbErr, cleanReason)
			return o.markNodeBlocked(cleanCtx, node.ID, rep, failMsg), errors.Join(rbErr, fallbackCause)
		}
	} else {
		rolledBack, rbErr := RollbackScopedNodeChanges(cleanCtx, rollbackReq)
		if rbErr != nil {
			failMsg := fmt.Sprintf("scoped rollback failed during quarantine (%v): %s", rbErr, cleanReason)
			return o.markNodeBlocked(cleanCtx, node.ID, rep, failMsg), errors.Join(rbErr, fallbackCause)
		}
		rep.RolledBackFiles = rolledBack
	}

	if sessionID != "" {
		if revSt, ok := o.Store.(ReviewStore); ok {
			markSessionReviewQuarantined(cleanCtx, revSt, sessionID, wsRoot, guildID, cleanReason, policy.IgnoreGlobs)
		}
	}

	var sidPtr *domain.SessionID
	if sessionID != "" {
		sidPtr = &sessionID
	}
	emptyHandoff := ""
	if _, uErr := o.Store.UpdateHarnessProductionDAGNodeState(cleanCtx, store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID:          node.ID,
		SessionID:       sidPtr,
		Status:          StudioDAGNodeStatusQuarantined,
		HandoffRevision: &emptyHandoff,
		BlockReason:     &cleanReason,
	}); uErr != nil {
		return o.markNodeBlocked(cleanCtx, node.ID, rep, cleanReason), uErr
	}

	rep.Status = StudioDAGNodeStatusQuarantined
	rep.BlockReason = cleanReason
	rep.HandoffRevision = ""
	return rep, nil
}

func (o *StudioDAGOrchestrator) markPhaseNodesBlocked(ctx context.Context, nodes []store.HarnessProductionDAGNode, reason string) {
	r := strings.TrimSpace(reason)
	for _, n := range nodes {
		_, _ = o.Store.UpdateHarnessProductionDAGNodeState(context.WithoutCancel(ctx), store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID:      n.ID,
			Status:      store.HarnessDAGNodeBlocked,
			BlockReason: &r,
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
		key := strings.ToLower(strings.TrimSpace(a.Kind)) + "|" + strings.ToLower(strings.TrimSpace(a.ACID)) + "|" + normPath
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
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Kind < out[j].Kind
	})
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
