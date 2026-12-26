package harnessloop

import (
	"context"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type pathBCTORecovery struct {
	orch             *StudioDAGOrchestrator
	req              StudioDAGRunRequest
	policy           store.HarnessProjectPolicy
	roles            store.HarnessFourPolarRoles
	contract         store.HarnessQualityContract
	specCtx          StudioSpecialistContext
	wsRoot           string
	runID            string
	leaseSessionID   domain.SessionID
	lease            *ActiveWorkspaceLease
	autoCTOFn        func(ctx context.Context, req CTORequest) (CTOResult, error)
	autoFixFreshFn   func(ctx context.Context, req FreshSessionFixRequest) error
	curExec          store.HarnessRoleEndpoint
	triedExecutors   []store.HarnessRoleEndpoint
	ctoRetriesUsed   int
	cleanSessionUsed bool
	skipNextExec     bool
}

func (r *pathBCTORecovery) tryRecover(
	ctx context.Context,
	attempts int,
	curRev string,
	failSummary string,
	failFindings []store.HarnessReviewFinding,
) (recovered bool, approved bool, diagnosis string) {
	if r.autoCTOFn == nil || r.ctoRetriesUsed >= store.HarnessMaxTotalCTORetries {
		return false, false, failSummary
	}
	ctoWatch := ProfileWatchdogConfig(r.policy.VerificationProfile, WatchdogRoleCTO)
	ctoWatch.ActiveProcessNames = NormalizeActiveProcessNames(r.policy.ActiveProcessNames)
	ctoWatch.CheckInteractive = r.req.CheckInteractiveFn

	ctoRes, ctoErr := RunWithRoleWatchdog(ctx, ctoWatch, func(turnCtx context.Context) (CTOResult, error) {
		return r.autoCTOFn(turnCtx, CTORequest{
			SessionID: r.leaseSessionID, RunID: r.runID, Revision: curRev, WorktreePath: r.wsRoot,
			QAFailCount: attempts, LastSummary: failSummary, LastFindings: failFindings,
			RepeatedSameError: true, ConsecutiveSameError: r.ctoRetriesUsed + 1,
			ExecutorProvider: r.curExec.Provider, ExecutorModel: r.curExec.Model,
			ReviewerProvider: r.roles.QAVerifier.Provider, ReviewerModel: r.roles.QAVerifier.Model,
		})
	}, nil, nil)
	if ctoErr != nil {
		return false, false, fmt.Sprintf("%s | CTO arbitration failed: %v", failSummary, ctoErr)
	}
	decision := strings.ToUpper(strings.TrimSpace(ctoRes.Decision))
	recordBatchTrace(ctx, r.orch.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: r.req.ProjectID, BatchID: r.req.BatchID, NodeID: r.specCtx.Node.ID,
		SessionID: r.leaseSessionID, RunID: r.runID, PhaseNo: r.specCtx.Node.PhaseNo,
		StepKind: TraceStepCTOArbitration, Status: decision, ActorRole: "CTO",
		Provider: ctoRes.Provider, Model: ctoRes.Model, Revision: curRev,
		Payload: map[string]any{"decision": decision, "reason": ctoRes.Reason},
	})

	switch decision {
	case CTODecisionApprove:
		return false, true, firstNonEmptyStr(ctoRes.Reason, "CTO approved node")
	case CTODecisionRetryFix:
		directive := firstNonEmptyStr(ctoRes.Reason, "CTO instructed targeted retry")
		if g := strings.TrimSpace(ctoRes.Guidance); g != "" {
			directive += "\n\nCTO Guidance:\n" + g
		}
		if r.autoFixFreshFn != nil {
			candidates := r.orch.resolveNodeFallbackCandidates(ctx, r.req, r.specCtx.Guild, r.curExec.Provider)
			excluded := r.orch.resolveNodeExcludedEndpoints(r.req, r.roles, ctoRes.Provider, ctoRes.Model)
			nextExec, hasFallback := SelectNextFallbackExecutor(r.curExec, candidates, excluded, r.triedExecutors)
			canCleanCurrent := !hasFallback && len(candidates) == 0 && !r.cleanSessionUsed && r.ctoRetriesUsed == 0 && !isExcludedRoleEndpoint(r.curExec, excluded)
			if !hasFallback && !canCleanCurrent {
				return false, false, fmt.Sprintf("%s | CTO diagnosis: %s (%s)", failSummary, ErrCTOFallbackExhausted.Error(), firstNonEmptyStr(ctoRes.Reason, "no remaining eligible 4-polar fallback models"))
			}
			targetExec := r.curExec
			if hasFallback {
				targetExec = nextExec
			} else {
				r.cleanSessionUsed = true
			}
			r.ctoRetriesUsed++
			freshErr := r.autoFixFreshFn(ctx, FreshSessionFixRequest{
				SessionID: r.leaseSessionID, ProjectID: r.req.ProjectID, WorktreePath: r.wsRoot, RunID: r.runID,
				GuildID: r.specCtx.Guild.GuildID, DAGNodeID: r.specCtx.Node.ID, QualityContractID: r.contract.ID,
				AllowedScope: r.specCtx.Node.AllowedFilesScope, AllowedMCPServers: r.specCtx.AllowedMCPServers,
				ExperiencePromptBlock: r.specCtx.ExperiencePromptBlock, LeaseEnvVars: r.lease.EnvVars(),
				CurrentProvider: r.curExec.Provider, CurrentModel: r.curExec.Model,
				SelectedFallback: targetExec, HasFallbackSwitch: hasFallback,
				FallbackCandidates: candidates, ExcludedProvidersOrModels: excluded, TriedExecutors: r.triedExecutors,
				CTODirective: directive, RepeatedErrorSummary: failSummary, Findings: failFindings,
				StagnationStats: store.CTOStagnationStats{ConsecutiveSameError: r.ctoRetriesUsed, TotalCTORetries: r.ctoRetriesUsed - 1, RepeatedSameError: true},
				Attempt:         r.ctoRetriesUsed,
			})
			r.triedExecutors = appendUniqueRoleEndpoint(r.triedExecutors, targetExec)
			if freshErr != nil {
				return false, false, fmt.Sprintf("%s | CTO fresh-session fallback (%s/%s) failed: %v", failSummary, targetExec.Provider, targetExec.Model, freshErr)
			}
			if hasFallback {
				r.curExec = targetExec
			}
			r.skipNextExec = true
			return true, false, directive
		}
		if r.ctoRetriesUsed >= store.HarnessMaxCTORetries {
			return false, false, fmt.Sprintf("%s | CTO diagnosis: max CTO retries reached (%s)", failSummary, firstNonEmptyStr(ctoRes.Reason, "exhausted"))
		}
		r.ctoRetriesUsed++
		return true, false, directive
	default:
		return false, false, fmt.Sprintf("%s | CTO diagnosis: %s", failSummary, firstNonEmptyStr(ctoRes.Reason, "ESCALATE_OWNER"))
	}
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
	addEx(roles.QAVerifier)
	addEx(roles.BlackBoxHacker)
	addEx(roles.CTO)
	addEx(store.HarnessRoleEndpoint{Provider: ctoProvider, Model: ctoModel})
	for _, ep := range req.ExcludedProvidersOrModels {
		addEx(ep)
	}
	return out
}
