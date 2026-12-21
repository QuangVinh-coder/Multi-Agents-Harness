package daemon

import (
	"context"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func appendLiveCatalogCTOCandidates(
	ctx context.Context,
	agentCatalog controllers.AgentCatalog,
	projectID domain.ProjectID,
	add func(provider, model, effort string),
) {
	if agentCatalog == nil {
		return
	}
	readyProviders := map[string]bool{}
	if inv, err := agentCatalog.List(ctx); err == nil {
		for _, a := range inv.Installed {
			id := strings.ToLower(strings.TrimSpace(a.ID))
			if id != "" {
				readyProviders[id] = true
			}
		}
	}
	for _, provider := range []string{
		string(domain.HarnessCodex),
		string(domain.HarnessAgy),
		string(domain.HarnessClaudeCode),
	} {
		if len(readyProviders) > 0 && !readyProviders[provider] {
			continue
		}
		cat, err := agentCatalog.Models(ctx, provider, string(projectID), false)
		if err != nil {
			continue
		}
		runnable := map[string]bool{}
		for _, rm := range cat.RunnableModels {
			if clean := strings.TrimSpace(rm); clean != "" {
				runnable[clean] = true
			}
		}
		// Prefer the provider's default runnable model first, then remaining runnable/available models.
		for pass := range 2 {
			for _, m := range cat.Models {
				if (pass == 0) != m.IsDefault {
					continue
				}
				if strings.TrimSpace(m.UnavailableReason) != "" || strings.TrimSpace(m.RequiresVersion) != "" {
					continue
				}
				modelID := strings.TrimSpace(m.ID)
				if modelID == "" {
					continue
				}
				if len(runnable) > 0 && !runnable[modelID] {
					continue
				}
				add(provider, modelID, strings.TrimSpace(m.DefaultEffort))
			}
		}
		if len(cat.Models) == 0 {
			for _, rm := range cat.RunnableModels {
				if clean := strings.TrimSpace(rm); clean != "" {
					add(provider, clean, "")
				}
			}
		}
	}
}

func initHarnessStudioRuntime(
	ctx context.Context,
	store *sqlite.Store,
	leaseMgr *harnessloop.WorkspaceLeaseManager,
	log *slog.Logger,
) {
	if store == nil {
		return
	}
	if err := store.SeedDefaultHarnessStudioGuilds(ctx); err != nil && log != nil {
		log.Warn("seed default studio guilds failed", "err", err)
	}
	if _, err := store.ReapExpiredHarnessResourceLeases(ctx, time.Now().UTC()); err != nil && log != nil {
		log.Warn("reap expired harness resource leases on startup failed", "err", err)
	}
	if leaseMgr != nil {
		if projects, pErr := store.ListProjects(ctx); pErr == nil {
			roots := make([]string, 0, len(projects))
			for _, p := range projects {
				if p.ArchivedAt.IsZero() && strings.TrimSpace(p.Path) != "" {
					roots = append(roots, p.Path)
				}
			}
			if len(roots) > 0 {
				if _, rErr := leaseMgr.RecoverStartupLeases(ctx, roots); rErr != nil && log != nil {
					log.Warn("recover startup in-place workspace leases failed", "err", rErr)
				}
			}
		}
	}
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_, _ = store.ReapExpiredHarnessResourceLeases(ctx, time.Now().UTC())
			}
		}
	}()
}

// SeedProjectOperationalPitfalls seeds `.harness/seed/operational_pitfalls_9.json` (or explicit overrides)
// into `harness_experience_memories` for projectID and mirrors `.harness/experience/<guild_id>.md` cards.
func SeedProjectOperationalPitfalls(
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	projectRoot, seedPathOverride string,
	explicit []sqlitestore.SeedHarnessExperienceMemoryInput,
) ([]sqlitestore.HarnessExperienceMemory, int, error) {
	if store == nil {
		return nil, 0, errors.New("store is required")
	}
	seeds := explicit
	if len(seeds) == 0 {
		loaded, err := controllers.LoadOperationalPitfallsSeed(seedPathOverride, projectRoot)
		if err != nil {
			return nil, 0, err
		}
		seeds = loaded
	}
	memories, inserted, err := store.BulkSeedHarnessExperienceMemories(ctx, projectID, seeds)
	if err != nil {
		return nil, 0, err
	}
	if strings.TrimSpace(projectRoot) != "" {
		eng := &harnessloop.ExperienceEngine{Store: store}
		seen := map[string]bool{}
		for _, m := range memories {
			if !seen[m.GuildID] {
				seen[m.GuildID] = true
				_, _ = eng.MirrorGuildMarkdownCard(ctx, projectID, projectRoot, m.GuildID)
			}
		}
	}
	return memories, inserted, nil
}

func mintHarnessRoleSubmitToken(
	registry *access.Registry,
	projectID domain.ProjectID,
	sessionID domain.SessionID,
	runID, revision, role string,
	ttl time.Duration,
) (tokenID, secret string) {
	if registry == nil || sessionID == "" || strings.TrimSpace(runID) == "" || strings.TrimSpace(revision) == "" {
		return "", ""
	}
	if ttl <= 0 {
		ttl = 30 * time.Minute
	}
	var projects []string
	if strings.TrimSpace(string(projectID)) != "" {
		projects = []string{string(projectID)}
	}
	grant, err := access.NewGrant(access.LevelOperate, projects, time.Now().UTC().Add(ttl))
	if err != nil {
		return "", ""
	}
	grant.Harness = &access.HarnessScope{
		SessionID: string(sessionID),
		RunID:     strings.TrimSpace(runID),
		Revision:  strings.TrimSpace(revision),
		Role:      strings.ToUpper(strings.TrimSpace(role)),
	}
	name := fmt.Sprintf("harness-%s-%s", strings.ToLower(grant.Harness.EffectiveRole()), uuid.NewString()[:8])
	tok, rawSecret, cErr := registry.Create(name, grant, time.Now().UTC())
	if cErr != nil {
		return "", ""
	}
	return tok.ID, rawSecret
}

func buildReviewerGitAndTokenEnv(accessToken string) map[string]string {
	projEnv := map[string]string{}
	if strings.TrimSpace(accessToken) != "" {
		projEnv["AO_ACCESS_TOKEN"] = strings.TrimSpace(accessToken)
	}
	if len(projEnv) == 0 {
		return nil
	}
	return projEnv
}

type harnessStudioDAGDefaults struct {
	orchestrator    *harnessloop.StudioDAGOrchestrator
	batchRunner     *harnessloop.StudioDAGBatchRunner
	specQAFn        func(ctx context.Context, inv harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error)
	guildQAFn       func(ctx context.Context, inv harnessloop.GuildQAInvocation) (harnessloop.QAResult, error)
	integratedUATFn func(ctx context.Context, inv harnessloop.IntegratedUATInvocation) (harnessloop.IntegratedUATOutput, error)
	redTeamFn       func(ctx context.Context, inv harnessloop.RedTeamTurnInvocation) (harnessloop.RedTeamTurnOutput, error)
}

func buildHarnessStudioDAGDefaults(
	store *sqlite.Store,
	coord *harnessloop.Coordinator,
	launcher reviewcore.Launcher,
	roChecker reviewcore.ReadOnlyChecker,
	agentTokens *access.Registry,
	baseURLFn func() string,
	dataDir ...string,
) (harnessStudioDAGDefaults, error) {
	if coord == nil {
		return harnessStudioDAGDefaults{}, errors.New("coordinator is required")
	}
	orch, err := coord.NewStudioDAGOrchestrator()
	if err != nil {
		return harnessStudioDAGDefaults{}, err
	}
	runner := harnessloop.NewStudioDAGBatchRunner(orch)
	orch.BatchRunner = runner
	return harnessStudioDAGDefaults{
		orchestrator:    orch,
		batchRunner:     runner,
		specQAFn:        buildHarnessSpecQAFn(store, launcher, roChecker, agentTokens, baseURLFn),
		guildQAFn:       buildHarnessGuildQAFn(store, launcher, roChecker, agentTokens, baseURLFn),
		integratedUATFn: buildHarnessIntegratedUATFnWithReviewer(store, launcher, roChecker, agentTokens, baseURLFn, dataDir...),
		redTeamFn:       buildHarnessRedTeamHackerFn(store, launcher, roChecker, agentTokens, baseURLFn),
	}, nil
}

func verifyStudioDAGProtectedBranches(
	ctx context.Context,
	store *sqlite.Store,
	policy sqlitestore.HarnessProjectPolicy,
	workspaceRoot string,
	rootSID domain.SessionID,
	nodes []sqlitestore.HarnessProductionDAGNode,
) error {
	checked := map[string]bool{}
	checkDir := func(ws string) error {
		clean := strings.TrimSpace(ws)
		if clean == "" {
			return nil
		}
		clean = filepath.Clean(clean)
		if checked[clean] {
			return nil
		}
		checked[clean] = true
		branch, err := harnessloop.ResolveCurrentGitBranch(ctx, clean)
		if err != nil {
			return nil
		}
		if harnessloop.IsProtectedBranch(branch, policy.ProtectedBranches) {
			return fmt.Errorf("%w: Studio DAG execution refused on protected branch %q (%s)",
				sqlitestore.ErrHarnessProtectedBranchLease, branch, clean)
		}
		return nil
	}

	inPlace := strings.EqualFold(strings.TrimSpace(policy.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease) ||
		strings.EqualFold(strings.TrimSpace(policy.AutonomyMode), sqlitestore.HarnessAutonomyZeroTouchDevLease)
	if inPlace {
		if err := checkDir(workspaceRoot); err != nil {
			return err
		}
	}

	phase3Count := 0
	for _, n := range nodes {
		if n.PhaseNo != sqlitestore.HarnessDAGPhaseNoSpecialistExec {
			continue
		}
		phase3Count++
		nodeWS := workspaceRoot
		if store != nil && n.SessionID != "" {
			if sess, ok, err := store.GetSession(ctx, n.SessionID); err == nil && ok && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
				nodeWS = sess.Metadata.WorkspacePath
			}
		}
		if err := checkDir(nodeWS); err != nil {
			return err
		}
	}

	if phase3Count == 0 {
		if store != nil && rootSID != "" {
			if sess, ok, err := store.GetSession(ctx, rootSID); err == nil && ok && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
				if err := checkDir(sess.Metadata.WorkspacePath); err != nil {
					return err
				}
			}
		}
		if err := checkDir(workspaceRoot); err != nil {
			return err
		}
	}
	return nil
}

func resolveStudioFourPolarRoles(
	ctx context.Context,
	store *sqlite.Store,
	roChecker reviewcore.ReadOnlyChecker,
	agentCatalog controllers.AgentCatalog,
	projectID domain.ProjectID,
	rootSID domain.SessionID,
) (sqlitestore.HarnessFourPolarRoles, error) {
	if store == nil {
		return sqlitestore.HarnessFourPolarRoles{}, nil
	}
	roles, err := store.ValidateProjectFourPolarRoleIndependence(ctx, string(projectID), string(rootSID))
	if err != nil {
		return roles, err
	}

	canUseReadOnly := func(provider, model string, others ...sqlitestore.HarnessRoleEndpoint) bool {
		p := strings.TrimSpace(provider)
		m := strings.TrimSpace(model)
		if p == "" || m == "" {
			return false
		}
		if roChecker != nil && roChecker.CheckReadOnly(domain.ReviewerHarness(p)) != nil {
			return false
		}
		for _, other := range others {
			if sqlitestore.CheckRoleIndependence(other.Provider, other.Model, p, m) != nil {
				return false
			}
		}
		return true
	}

	if strings.TrimSpace(roles.BlackBoxHacker.Model) == "" {
		if g10, gErr := store.ResolveHarnessStudioGuild(ctx, string(projectID), string(rootSID), sqlitestore.HarnessGuildQAPerfRedTeam); gErr == nil {
			if canUseReadOnly(g10.Provider, g10.Model, roles.Executor, roles.QAVerifier, roles.CTO) {
				roles.BlackBoxHacker = sqlitestore.HarnessRoleEndpoint{
					Provider: strings.TrimSpace(g10.Provider),
					Model:    strings.TrimSpace(g10.Model),
				}
			} else {
				for _, fbRaw := range g10.Fallbacks {
					if ep, _, ok := harnessloop.ParseFallbackRoleEndpoint(fbRaw, g10.Provider); ok &&
						canUseReadOnly(ep.Provider, ep.Model, roles.Executor, roles.QAVerifier, roles.CTO) {
						roles.BlackBoxHacker = ep
						break
					}
				}
			}
		}
	}

	if strings.TrimSpace(roles.BlackBoxHacker.Model) == "" || strings.TrimSpace(roles.CTO.Model) == "" {
		appendLiveCatalogCTOCandidates(ctx, agentCatalog, projectID, func(provider, model, _ string) {
			if strings.TrimSpace(roles.BlackBoxHacker.Model) == "" &&
				canUseReadOnly(provider, model, roles.Executor, roles.QAVerifier, roles.CTO) {
				roles.BlackBoxHacker = sqlitestore.HarnessRoleEndpoint{Provider: provider, Model: model}
				return
			}
			if strings.TrimSpace(roles.CTO.Model) == "" &&
				canUseReadOnly(provider, model, roles.Executor, roles.QAVerifier, roles.BlackBoxHacker) {
				roles.CTO = sqlitestore.HarnessRoleEndpoint{Provider: provider, Model: model}
			}
		})
	}

	if err := sqlitestore.CheckFourPolarRoleIndependence(roles); err != nil {
		return roles, err
	}
	return roles, nil
}
