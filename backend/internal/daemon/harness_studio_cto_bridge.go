package daemon

import (
	"cmp"
	"context"
	stderrors "errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// =========================================================================
// Enhancement #2: CTO Clean-Session Auto-Fallback & Stuck-Node Quarantine
// =========================================================================

// harnessFreshSessionChatDriver captures the chat controller clean-branch & provider-switch
// operations used by buildHarnessAutoFixFreshSessionFn. Satisfied directly by *chatsvc.Service.
type harnessFreshSessionChatDriver interface {
	Interrupt(ctx context.Context, session domain.SessionID) error
	SwitchProviderReport(ctx context.Context, session domain.SessionID, request domain.ProviderSwitchRequest) (domain.ProviderSwitchResult, error)
	SwitchProviderAndSend(ctx context.Context, session domain.SessionID, request domain.ProviderSwitchRequest, msg ports.ChatUserMessage) (chatsvc.ProviderSwitchSendResult, error)
	EditMessage(ctx context.Context, session domain.SessionID, turnID string, msg ports.ChatUserMessage) (chatsvc.EditMessageResult, error)
}

func isAuthorizedFallbackExecutorTarget(
	ctx context.Context,
	store *sqlite.Store,
	sid domain.SessionID,
	grant sqlitestore.HarnessGrant,
	locked sqlitestore.LockedHarnessRoleConfig,
	provider, model string,
) bool {
	p := strings.TrimSpace(provider)
	m := strings.TrimSpace(model)
	if p == "" || m == "" {
		return false
	}
	if strings.EqualFold(p, strings.TrimSpace(locked.Provider)) && strings.EqualFold(m, strings.TrimSpace(locked.Model)) {
		return false
	}
	for _, fb := range harnessloop.ParseFallbackRoleEndpoints(locked.Fallbacks, cmp.Or(strings.TrimSpace(locked.Provider), p)) {
		if strings.EqualFold(fb.Provider, p) && strings.EqualFold(fb.Model, m) {
			return true
		}
	}
	if store != nil {
		var pid string
		if s, ok, err := store.GetSession(ctx, sid); err == nil && ok {
			pid = string(s.ProjectID)
			if strings.EqualFold(string(s.Harness), p) && strings.EqualFold(strings.TrimSpace(s.Metadata.Model), m) {
				return true
			}
		}
		if gID := strings.TrimSpace(grant.GuildID); gID != "" {
			if g, gErr := store.ResolveHarnessStudioGuild(ctx, pid, string(sid), gID); gErr == nil {
				if strings.EqualFold(strings.TrimSpace(g.Provider), p) && strings.EqualFold(strings.TrimSpace(g.Model), m) {
					return true
				}
				for _, fb := range harnessloop.ParseFallbackRoleEndpoints(g.Fallbacks, cmp.Or(strings.TrimSpace(g.Provider), p)) {
					if strings.EqualFold(fb.Provider, p) && strings.EqualFold(fb.Model, m) {
						return true
					}
				}
			}
		}
		if cfg, cErr := store.ResolveRoleConfig(ctx, pid, string(sid), "EXECUTOR"); cErr == nil {
			for _, fb := range harnessloop.ParseFallbackRoleEndpoints(cfg.Fallbacks, cmp.Or(strings.TrimSpace(cfg.Provider), p)) {
				if strings.EqualFold(fb.Provider, p) && strings.EqualFold(fb.Model, m) {
					return true
				}
			}
		}
	}
	return false
}

// buildHarnessAutoFixFreshSessionFn returns the CTO clean-session recovery callback that selects the next 4-polar-
// independent fallback executor, interrupts any stuck turn, renews write confinement, starts a fresh conversation turn
// (switching provider or branching before turn 1), syncs the locked EXECUTOR role in SQLite, and waits for completion.
// It returns nil when neither sessionSvc nor chatDriver is available, and refuses READ_ONLY audit grants.
//
// WARNING: Only app-dispatched main turns count toward completion of this step; a provider helper sub-turn can finish
// before its parent or keep running after it, so waiting on helper turns would end recovery prematurely.
func buildHarnessAutoFixFreshSessionFn(
	dataDir string,
	store *sqlite.Store,
	sessionSvc controllers.SessionService,
	chatDriver harnessFreshSessionChatDriver,
	agentCatalog controllers.AgentCatalog,
	log *slog.Logger,
) func(ctx context.Context, req harnessloop.FreshSessionFixRequest) error {
	if svc, ok := chatDriver.(*chatsvc.Service); ok && svc == nil {
		chatDriver = nil
	}
	if sessionSvc == nil && chatDriver == nil {
		return nil
	}

	return func(ctx context.Context, req harnessloop.FreshSessionFixRequest) error {
		var (
			grant    sqlitestore.HarnessGrant
			hasGrant bool
			sessRec  domain.SessionRecord
			hasSess  bool
		)
		if store != nil {
			if g, gErr := store.GetHarnessGrant(ctx, req.SessionID); gErr == nil {
				if err := g.ValidateApprovedForRun(); err != nil {
					return err
				}
				if harnessloop.IsReadOnlyAuditScope(g.Scope) {
					return fmt.Errorf("fresh-session auto-fix is disabled for READ_ONLY audit grant on session %s", req.SessionID)
				}
				grant = g
				hasGrant = true
			} else if !stderrors.Is(gErr, sqlitestore.ErrHarnessGrantNotFound) {
				return gErr
			}
			if s, found, sErr := store.GetSession(ctx, req.SessionID); sErr == nil && found {
				sessRec = s
				hasSess = true
			}
		}
		if harnessloop.IsReadOnlyAuditScope(req.AllowedScope) {
			return fmt.Errorf("fresh-session auto-fix is disabled for READ_ONLY audit scope on session %s", req.SessionID)
		}

		projectID := req.ProjectID
		if projectID == "" && hasSess {
			projectID = sessRec.ProjectID
		}
		worktreePath := strings.TrimSpace(req.WorktreePath)
		if worktreePath == "" && hasSess {
			worktreePath = strings.TrimSpace(sessRec.Metadata.WorkspacePath)
		}
		pol := resolveProjectStudioPolicy(ctx, store, projectID)

		targetExec, targetEffort, hasSwitch, selErr := resolveFreshSessionFallbackTarget(
			ctx, store, agentCatalog, projectID, req, sessRec, hasSess, grant, hasGrant,
		)
		if selErr != nil {
			return selErr
		}

		prompt := buildHarnessFreshSessionFixPrompt(ctx, store, pol, projectID, worktreePath, grant, req, targetExec, hasSwitch)

		if log != nil {
			log.Info("harness CTO clean-session fallback starting",
				"sessionId", req.SessionID,
				"attempt", req.Attempt,
				"fromProvider", req.CurrentProvider,
				"fromModel", req.CurrentModel,
				"targetProvider", targetExec.Provider,
				"targetModel", targetExec.Model,
				"switchedModel", hasSwitch,
			)
		}

		// Stop any in-flight stuck turn before resetting/switching conversation context.
		if chatDriver != nil {
			_ = chatDriver.Interrupt(ctx, req.SessionID)
		}
		if sessionSvc != nil {
			if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 30*time.Minute); err != nil {
				return fmt.Errorf("wait for executor idle before CTO fresh-session retry: %w", err)
			}
		}

		var (
			convID           string
			prevTurnID       string
			firstHumanTurnID string
		)
		if store != nil {
			if conv, cErr := store.ConversationForSession(ctx, req.SessionID); cErr == nil {
				convID = conv.ID
				if turn, tErr := store.LatestMainConversationTurn(ctx, convID); tErr == nil {
					prevTurnID = turn.ID
					if !turn.State.Terminal() {
						_ = waitForConversationTurnTerminal(ctx, store, convID, "", 30*time.Second)
					}
				}
				if snap, sErr := store.LoadConversationSnapshot(ctx, convID); sErr == nil {
					for _, t := range snap.Turns {
						if t.BranchID == snap.Conversation.ActiveBranchID && t.HasHumanPrompt {
							firstHumanTurnID = t.ID
							break
						}
					}
					if firstHumanTurnID == "" && len(snap.Turns) > 0 && snap.Turns[0].HasHumanPrompt {
						firstHumanTurnID = snap.Turns[0].ID
					}
				}
			}
		}

		curHarness := strings.TrimSpace(req.CurrentProvider)
		if hasSess && strings.TrimSpace(string(sessRec.Harness)) != "" {
			curHarness = strings.TrimSpace(string(sessRec.Harness))
		} else if sessionSvc != nil {
			if live, lErr := sessionSvc.Get(ctx, req.SessionID); lErr == nil && strings.TrimSpace(string(live.Harness)) != "" {
				curHarness = strings.TrimSpace(string(live.Harness))
			}
		}

		var workplaceText strings.Builder
		writeWorkerWorkplace(ctx, &workplaceText, store, req.SessionID, worktreePath, workplace.ReturningWorker)
		prompt = workplaceText.String() + prompt
		// This is for the vendor that the worker has now. When that agent is still running, a message below can reach it without
		// a new start. The next vendor is checked when its process starts.
		checkError := renewWriteCheck(ctx, sessionSvc, req.SessionID)
		if checkError != nil {
			return checkError
		}

		runNonce := cmp.Or(strings.TrimSpace(req.RunID), uuid.NewString())
		userMsg := ports.ChatUserMessage{
			Text:            prompt,
			ClientMessageID: fmt.Sprintf("cto-fresh-%s-%d", runNonce, req.Attempt),
			Origin:          domain.MessageOriginHuman,
		}

		dispatched := false
		crossProvider := targetExec.Provider != "" && curHarness != "" && !strings.EqualFold(curHarness, targetExec.Provider)
		syncLockedGrantRole := func() {
			if store == nil || !hasGrant || (!hasSwitch && !crossProvider) {
				return
			}
			if _, upErr := store.UpdateHarnessGrantLockedRoleConfig(
				ctx,
				req.SessionID,
				"EXECUTOR",
				cmp.Or(targetExec.Provider, curHarness),
				targetExec.Model,
				targetEffort,
			); upErr != nil && log != nil {
				log.Warn("sync locked Grant EXECUTOR config after CTO fallback switch failed", "sessionId", req.SessionID, "err", upErr)
			}
		}

		if chatDriver != nil && crossProvider {
			_, swErr := chatDriver.SwitchProviderAndSend(ctx, req.SessionID, domain.ProviderSwitchRequest{
				TargetHarness:  domain.AgentHarness(targetExec.Provider),
				Model:          targetExec.Model,
				Effort:         targetEffort,
				IdempotencyKey: fmt.Sprintf("cto-switch-%s-%d", runNonce, req.Attempt),
				Force:          true,
			}, userMsg)
			if swErr == nil {
				dispatched = true
				syncLockedGrantRole()
			} else if log != nil {
				log.Warn("harness CTO fresh-session SwitchProviderAndSend fallback path", "sessionId", req.SessionID, "err", swErr)
			}
		}

		if !dispatched && chatDriver != nil && firstHumanTurnID != "" {
			if targetExec.Provider != "" || targetExec.Model != "" || targetEffort != "" {
				_, _ = chatDriver.SwitchProviderReport(ctx, req.SessionID, domain.ProviderSwitchRequest{
					TargetHarness: domain.AgentHarness(cmp.Or(targetExec.Provider, curHarness)),
					Model:         targetExec.Model,
					Effort:        targetEffort,
					Force:         true,
				})
			}
			// Fork before Turn #1 so the active branch launches a clean provider conversation
			// with zero prior stuck turns while preserving session worktree and Grant.
			if _, editErr := chatDriver.EditMessage(ctx, req.SessionID, firstHumanTurnID, userMsg); editErr == nil {
				dispatched = true
				syncLockedGrantRole()
			} else if log != nil {
				log.Warn("harness CTO fresh-session EditMessage clean-branch fallback path", "sessionId", req.SessionID, "err", editErr)
			}
		}

		if !dispatched {
			if sessionSvc == nil {
				return errors.New("session service unavailable for CTO fresh-session delivery")
			}
			if crossProvider && chatDriver != nil {
				if _, swErr := chatDriver.SwitchProviderReport(ctx, req.SessionID, domain.ProviderSwitchRequest{
					TargetHarness: domain.AgentHarness(targetExec.Provider),
					Model:         targetExec.Model,
					Effort:        targetEffort,
					Force:         true,
				}); swErr != nil && log != nil {
					log.Warn("harness CTO TUI provider switch failed", "sessionId", req.SessionID, "err", swErr)
				}
			}
			syncLockedGrantRole()
			sendTarget := executorRoleTarget{
				provider: targetExec.Provider,
				model:    targetExec.Model,
				effort:   targetEffort,
			}
			if sendErr := sendSessionPromptWithResume(ctx, sessionSvc, req.SessionID, prompt, sendTarget, log); sendErr != nil {
				// If a test or custom SessionService does not support cross-provider RestoreWithSettings,
				// still deliver the clean-session prompt when crossProvider was requested without a chatDriver.
				if crossProvider && chatDriver == nil {
					if rawErr := sessionSvc.Send(ctx, req.SessionID, prompt, nil); rawErr != nil {
						return fmt.Errorf("session send CTO fresh-session prompt: %w", rawErr)
					}
				} else {
					return fmt.Errorf("session send CTO fresh-session prompt: %w", sendErr)
				}
			}
		}

		if store != nil && req.RunID != "" && dataDir != "" {
			if pid, alive := persistenthost.HostPID(dataDir, string(req.SessionID)); alive && pid > 0 {
				startedAt, ok := processalive.StartTime(pid)
				if !ok {
					startedAt = time.Now().UTC()
				}
				_ = store.UpdateActiveHarnessPID(ctx, req.SessionID, req.RunID, pid, startedAt)
			}
		}

		if store != nil && convID != "" {
			return waitForConversationTurnWithWatchdog(ctx, store, sessionSvc, req.SessionID, convID, prevTurnID, worktreePath, log)
		}
		if sessionSvc != nil {
			watchCfg := harnessloop.ProfileWatchdogConfig(pol.VerificationProfile, harnessloop.WatchdogRoleExecutor)
			if len(pol.ActiveProcessNames) > 0 {
				watchCfg.ActiveProcessNames = harnessloop.NormalizeActiveProcessNames(pol.ActiveProcessNames)
			}
			isZeroTouch := strings.EqualFold(pol.AutonomyMode, sqlitestore.HarnessAutonomyZeroTouchDevLease)
			return harnessloop.WaitWithLivenessWatchdog(
				ctx,
				watchCfg,
				func(checkCtx context.Context) (bool, error) {
					live, err := sessionSvc.Get(checkCtx, req.SessionID)
					if err != nil {
						return true, err
					}
					if live.Activity.State == domain.ActivityBlocked {
						return true, fmt.Errorf("%w: executor session %s entered blocked state requiring input",
							harnessloop.ErrTurnNeedsInput, req.SessionID)
					}
					if live.Activity.State.NeedsInput() && isZeroTouch {
						return true, fmt.Errorf("%w: executor session %s entered %s under ZERO_TOUCH_DEV_LEASE",
							harnessloop.ErrTurnNeedsInput, req.SessionID, live.Activity.State)
					}
					return live.Activity.State != domain.ActivityActive, nil
				},
				func(probeCtx context.Context) harnessloop.LivenessProbeResult {
					token := ""
					if live, err := sessionSvc.Get(probeCtx, req.SessionID); err == nil {
						token = fmt.Sprintf("act=%s:%d", live.Activity.State, live.Activity.LastActivityAt.Unix())
					}
					activeChild := false
					if strings.TrimSpace(worktreePath) != "" {
						activeChild = harnessloop.HasActiveWorktreeProcessWithNames(probeCtx, worktreePath, pol.ActiveProcessNames)
					}
					return harnessloop.LivenessProbeResult{
						ProgressToken: token,
						ActiveChild:   activeChild,
					}
				},
				nil,
			)
		}
		return nil
	}
}

func resolveFreshSessionFallbackTarget(
	ctx context.Context,
	store *sqlite.Store,
	agentCatalog controllers.AgentCatalog,
	projectID domain.ProjectID,
	req harnessloop.FreshSessionFixRequest,
	sessRec domain.SessionRecord,
	hasSess bool,
	grant sqlitestore.HarnessGrant,
	hasGrant bool,
) (target sqlitestore.HarnessRoleEndpoint, effort string, switched bool, err error) {
	currentExec := sqlitestore.HarnessRoleEndpoint{
		Provider: strings.TrimSpace(req.CurrentProvider),
		Model:    strings.TrimSpace(req.CurrentModel),
	}
	if currentExec.Provider == "" && hasSess {
		currentExec.Provider = strings.TrimSpace(string(sessRec.Harness))
	}
	if currentExec.Model == "" && hasSess {
		currentExec.Model = strings.TrimSpace(sessRec.Metadata.Model)
	}

	excluded := append([]sqlitestore.HarnessRoleEndpoint(nil), req.ExcludedProvidersOrModels...)
	addEx := func(p, m string) {
		p, m = strings.TrimSpace(p), strings.TrimSpace(m)
		if p == "" && m == "" {
			return
		}
		for _, ex := range excluded {
			if strings.EqualFold(ex.Provider, p) && strings.EqualFold(ex.Model, m) {
				return
			}
		}
		excluded = append(excluded, sqlitestore.HarnessRoleEndpoint{Provider: p, Model: m})
	}
	nonExecRoles := []string{"QA_VERIFIER", "TESTER", "REVIEWER", "RED_TEAM", "BLACKBOX_HACKER", "REDTEAM", "CTO"}
	if hasGrant {
		for _, rName := range nonExecRoles {
			if locked, ok := grant.LockedRoleConfig(rName); ok && strings.TrimSpace(locked.Model) != "" {
				addEx(locked.Provider, locked.Model)
			}
		}
	}
	if store != nil {
		for _, rName := range nonExecRoles {
			if cfg, rErr := store.ResolveRoleConfig(ctx, string(projectID), string(req.SessionID), rName); rErr == nil && strings.TrimSpace(cfg.Model) != "" {
				addEx(cfg.Provider, cfg.Model)
			}
		}
	}

	effortByEndpoint := map[string]string{}
	epKey := func(p, m string) string {
		return strings.ToLower(strings.TrimSpace(p)) + "\x00" + strings.ToLower(strings.TrimSpace(m))
	}
	var candidates []sqlitestore.HarnessRoleEndpoint
	addCand := func(p, m, eff string) {
		p, m = strings.TrimSpace(p), strings.TrimSpace(m)
		if p == "" || m == "" {
			return
		}
		k := epKey(p, m)
		if eff != "" && effortByEndpoint[k] == "" {
			effortByEndpoint[k] = strings.TrimSpace(eff)
		}
		for _, existing := range candidates {
			if epKey(existing.Provider, existing.Model) == k {
				return
			}
		}
		candidates = append(candidates, sqlitestore.HarnessRoleEndpoint{Provider: p, Model: m})
	}
	for _, ep := range req.FallbackCandidates {
		addCand(cmp.Or(strings.TrimSpace(ep.Provider), currentExec.Provider), ep.Model, "")
	}
	guildID := cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID))
	if store != nil && guildID != "" {
		if g, gErr := store.ResolveHarnessStudioGuild(ctx, string(projectID), string(req.SessionID), guildID); gErr == nil {
			gProv := cmp.Or(strings.TrimSpace(g.Provider), currentExec.Provider)
			addCand(g.Provider, g.Model, g.Effort)
			for _, rawFB := range g.Fallbacks {
				if ep, eff, ok := harnessloop.ParseFallbackRoleEndpoint(rawFB, gProv); ok {
					addCand(ep.Provider, ep.Model, eff)
				}
			}
		}
	}
	if hasGrant {
		if locked, ok := grant.LockedRoleConfig("EXECUTOR"); ok {
			lProv := cmp.Or(strings.TrimSpace(locked.Provider), currentExec.Provider)
			for _, rawFB := range locked.Fallbacks {
				if ep, eff, fbOK := harnessloop.ParseFallbackRoleEndpoint(rawFB, lProv); fbOK {
					addCand(ep.Provider, ep.Model, eff)
				}
			}
		}
	}
	if store != nil {
		if cfg, cErr := store.ResolveRoleConfig(ctx, string(projectID), string(req.SessionID), "EXECUTOR"); cErr == nil {
			cProv := cmp.Or(strings.TrimSpace(cfg.Provider), currentExec.Provider)
			for _, rawFB := range cfg.Fallbacks {
				if ep, eff, fbOK := harnessloop.ParseFallbackRoleEndpoint(rawFB, cProv); fbOK {
					addCand(ep.Provider, ep.Model, eff)
				}
			}
		}
	}
	appendLiveCatalogCTOCandidates(ctx, agentCatalog, projectID, func(provider, model, eff string) {
		addCand(provider, model, eff)
	})

	isIndependent := func(cand sqlitestore.HarnessRoleEndpoint) bool {
		for _, ex := range excluded {
			ep, em := strings.TrimSpace(ex.Provider), strings.TrimSpace(ex.Model)
			switch {
			case ep != "" && em != "":
				if sqlitestore.CheckRoleIndependence(cand.Provider, cand.Model, ep, em) != nil {
					return false
				}
			case ep != "" && em == "":
				if strings.EqualFold(cand.Provider, ep) {
					return false
				}
			case ep == "" && em != "":
				if strings.EqualFold(cand.Model, em) {
					return false
				}
			}
		}
		return true
	}

	if req.HasFallbackSwitch && strings.TrimSpace(req.SelectedFallback.Provider) != "" && strings.TrimSpace(req.SelectedFallback.Model) != "" && isIndependent(req.SelectedFallback) {
		target = sqlitestore.HarnessRoleEndpoint{
			Provider: strings.TrimSpace(req.SelectedFallback.Provider),
			Model:    strings.TrimSpace(req.SelectedFallback.Model),
		}
		effort = cmp.Or(effortByEndpoint[epKey(target.Provider, target.Model)], strings.TrimSpace(req.CurrentEffort), "high")
		return target, effort, true, nil
	}

	if next, ok := harnessloop.SelectNextFallbackExecutor(currentExec, candidates, excluded, req.TriedExecutors); ok {
		effort = cmp.Or(effortByEndpoint[epKey(next.Provider, next.Model)], strings.TrimSpace(req.CurrentEffort), "high")
		return next, effort, true, nil
	}

	if strings.TrimSpace(req.SelectedFallback.Provider) != "" && strings.TrimSpace(req.SelectedFallback.Model) != "" && isIndependent(req.SelectedFallback) {
		same := strings.EqualFold(req.SelectedFallback.Provider, currentExec.Provider) && strings.EqualFold(req.SelectedFallback.Model, currentExec.Model)
		if !same || (len(candidates) == 0 && req.Attempt <= 1) {
			target = sqlitestore.HarnessRoleEndpoint{
				Provider: strings.TrimSpace(req.SelectedFallback.Provider),
				Model:    strings.TrimSpace(req.SelectedFallback.Model),
			}
			effort = cmp.Or(effortByEndpoint[epKey(target.Provider, target.Model)], strings.TrimSpace(req.CurrentEffort), "high")
			return target, effort, !same, nil
		}
	}

	if len(candidates) == 0 && req.Attempt <= 1 && isIndependent(currentExec) {
		return currentExec, cmp.Or(strings.TrimSpace(req.CurrentEffort), "high"), false, nil
	}
	return sqlitestore.HarnessRoleEndpoint{}, "", false, fmt.Errorf("%w: no eligible 4-polar-independent fallback executor remaining", harnessloop.ErrCTOFallbackExhausted)
}
