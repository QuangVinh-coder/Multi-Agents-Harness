package daemon

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// waitForConversationTurnWithWatchdog waits under the profile-aware liveness watchdog until an Executor session's new
// main conversation turn (after prevTurnID) reaches a terminal completed state, failing fast with ErrTurnNeedsInput if
// the worker blocks or requests approval under ZERO_TOUCH_DEV_LEASE.
//
// WARNING: Only app-dispatched main turns count toward completion and liveness; a provider helper sub-turn can finish
// before its parent or keep running after it, which would either end the wait early or mask a stalled worker.
func waitForConversationTurnWithWatchdog(
	ctx context.Context,
	store *sqlite.Store,
	sessionSvc controllers.SessionService,
	sid domain.SessionID,
	convID, prevTurnID, worktreePath string,
	log *slog.Logger,
) error {
	var projectID domain.ProjectID
	if store != nil {
		if s, found, err := store.GetSession(ctx, sid); err == nil && found {
			projectID = s.ProjectID
		}
	}
	pol := resolveProjectStudioPolicy(ctx, store, projectID)
	isZeroTouch := strings.EqualFold(pol.AutonomyMode, sqlitestore.HarnessAutonomyZeroTouchDevLease)
	watchCfg := harnessloop.ProfileWatchdogConfig(pol.VerificationProfile, harnessloop.WatchdogRoleExecutor)

	var prevToken string
	return harnessloop.WaitWithLivenessWatchdog(
		ctx,
		watchCfg,
		func(checkCtx context.Context) (bool, error) {
			if store != nil && convID != "" && isZeroTouch {
				if pending, pErr := store.HasPendingConversationInteractions(checkCtx, convID); pErr == nil && pending {
					return true, fmt.Errorf("%w: executor conversation %s requested interactive approval/input under ZERO_TOUCH_DEV_LEASE",
						harnessloop.ErrTurnNeedsInput, convID)
				}
			}
			if sessionSvc != nil {
				if live, sErr := sessionSvc.Get(checkCtx, sid); sErr == nil {
					if live.Activity.State == domain.ActivityBlocked {
						return true, fmt.Errorf("%w: executor session %s entered blocked state requiring input",
							harnessloop.ErrTurnNeedsInput, sid)
					}
					if live.Activity.State.NeedsInput() && isZeroTouch {
						return true, fmt.Errorf("%w: executor session %s entered %s under ZERO_TOUCH_DEV_LEASE",
							harnessloop.ErrTurnNeedsInput, sid, live.Activity.State)
					}
				}
			}
			turn, err := store.LatestMainConversationTurn(checkCtx, convID)
			if err == nil && (prevTurnID == "" || turn.ID != prevTurnID) && turn.State.Terminal() {
				if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
					return true, errors.Errorf("executor fix turn ended in state %s", turn.State)
				}
				return true, nil
			}
			return false, nil
		},
		func(probeCtx context.Context) harnessloop.LivenessProbeResult {
			token := mainTurnProgress(probeCtx, store, convID)
			activeChild := false
			if token == "" || token == prevToken {
				activeChild = harnessloop.HasActiveWorktreeProcessWithNames(probeCtx, worktreePath, pol.ActiveProcessNames)
			}
			prevToken = token
			return harnessloop.LivenessProbeResult{
				ProgressToken: token,
				ActiveChild:   activeChild,
			}
		},
		func(quietFor time.Duration) {
			if log != nil {
				log.Warn("harness liveness watchdog: executor quiet with no active child process",
					"sessionId", sid,
					"quietFor", quietFor.Round(time.Second).String(),
				)
			}
		},
	)
}

// waitForConversationTurnTerminal polls SQLite until the latest main conversation turn in convID (distinct from
// prevTurnID when non-empty) reaches a terminal state within maxWait, returning an error if the turn fails or times out.
//
// WARNING: Only app-dispatched main turns count toward completion; a provider helper sub-turn can finish before its
// parent or keep running after it, so reading non-main turns would unblock callers before the real turn ends.
func waitForConversationTurnTerminal(ctx context.Context, store *sqlite.Store, convID, prevTurnID string, maxWait time.Duration) error {
	waitCtx, cancel := context.WithTimeout(ctx, maxWait)
	defer cancel()

	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()

	for {
		turn, err := store.LatestMainConversationTurn(waitCtx, convID)
		if err == nil && (prevTurnID == "" || turn.ID != prevTurnID) && turn.State.Terminal() {
			if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
				return errors.Errorf("executor fix turn ended in state %s", turn.State)
			}
			return nil
		}
		select {
		case <-waitCtx.Done():
			return waitCtx.Err()
		case <-ticker.C:
		}
	}
}

type executorRoleTarget struct {
	provider string
	model    string
	effort   string
}

func resolveExecutorRoleTarget(ctx context.Context, store *sqlite.Store, sid domain.SessionID, grant sqlitestore.HarnessGrant, hasGrant bool, provider, model, effort string) executorRoleTarget {
	t := executorRoleTarget{
		provider: strings.TrimSpace(provider),
		model:    strings.TrimSpace(model),
		effort:   strings.TrimSpace(effort),
	}
	lockedExec := false
	if hasGrant {
		if locked, ok := grant.LockedRoleConfig("EXECUTOR"); ok {
			lockedExec = true
			if !isAuthorizedFallbackExecutorTarget(ctx, store, sid, grant, locked, t.provider, t.model) {
				if p := strings.TrimSpace(locked.Provider); p != "" {
					if t.provider != "" && !strings.EqualFold(p, t.provider) {
						t.model = ""
						t.effort = ""
					}
					t.provider = p
				}
				if m := strings.TrimSpace(locked.Model); m != "" {
					t.model = m
				}
				if e := strings.TrimSpace(locked.Effort); e != "" {
					t.effort = e
				}
			}
		}
	}
	if store != nil && !lockedExec && (t.provider == "" || t.model == "" || t.effort == "") {
		if cfg, err := store.ResolveRoleConfig(ctx, "", string(sid), "EXECUTOR"); err == nil {
			if t.provider == "" {
				t.provider = strings.TrimSpace(cfg.Provider)
			}
			if t.provider == "" || strings.EqualFold(strings.TrimSpace(cfg.Provider), t.provider) {
				if t.model == "" {
					t.model = strings.TrimSpace(cfg.Model)
				}
				if t.effort == "" {
					t.effort = strings.TrimSpace(cfg.Effort)
				}
			}
		}
	}
	return t
}

func executorSessionConfigMismatch(sess domain.Session, target executorRoleTarget) (providerMismatch, modelMismatch, effortMismatch bool) {
	if target.provider != "" && !strings.EqualFold(strings.TrimSpace(string(sess.Harness)), target.provider) {
		providerMismatch = true
	}
	if target.model != "" && strings.TrimSpace(sess.Metadata.Model) != target.model {
		modelMismatch = true
	}
	if target.effort != "" && strings.TrimSpace(sess.Metadata.Effort) != target.effort {
		effortMismatch = true
	}
	return providerMismatch, modelMismatch, effortMismatch
}

func ensureExecutorSessionConfig(ctx context.Context, sessionSvc controllers.SessionService, sid domain.SessionID, target executorRoleTarget, log *slog.Logger) error {
	if target == (executorRoleTarget{}) {
		return nil
	}
	sess, err := sessionSvc.Get(ctx, sid)
	if err != nil {
		return fmt.Errorf("read executor session %s: %w", sid, err)
	}
	provMismatch, modelMismatch, effortMismatch := executorSessionConfigMismatch(sess, target)
	if !provMismatch && !modelMismatch && !effortMismatch {
		return nil
	}
	if provMismatch {
		return fmt.Errorf("executor session provider %q does not match locked Grant config %q (model=%q effort=%q); manual switch required", sess.Harness, target.provider, target.model, target.effort)
	}
	if log != nil {
		log.Info("reconciling executor session config to locked Grant", "sessionId", sid, "haveModel", sess.Metadata.Model, "haveEffort", sess.Metadata.Effort, "wantModel", target.model, "wantEffort", target.effort)
	}
	if _, rErr := sessionSvc.RestoreWithSettings(ctx, sid, sessionmanager.RestoreSettings{
		Model:  target.model,
		Effort: target.effort,
	}); rErr != nil {
		if reconciler, ok := sessionSvc.(interface {
			ReconcileLiveSettings(context.Context, domain.SessionID, string, string) error
		}); ok && (errors.Is(rErr, sessionmanager.ErrNotRestorable) || strings.Contains(strings.ToLower(rErr.Error()), "not restorable")) {
			if recErr := reconciler.ReconcileLiveSettings(ctx, sid, target.model, target.effort); recErr != nil {
				return fmt.Errorf("executor session config mismatch (have provider=%q model=%q effort=%q, want provider=%q model=%q effort=%q): reconcile live settings failed: %w", sess.Harness, sess.Metadata.Model, sess.Metadata.Effort, target.provider, target.model, target.effort, recErr)
			}
		} else {
			return fmt.Errorf("executor session config mismatch (have provider=%q model=%q effort=%q, want provider=%q model=%q effort=%q): restore with settings failed: %w", sess.Harness, sess.Metadata.Model, sess.Metadata.Effort, target.provider, target.model, target.effort, rErr)
		}
	}
	updated, err := sessionSvc.Get(ctx, sid)
	if err != nil {
		return fmt.Errorf("re-read executor session %s after restore: %w", sid, err)
	}
	provMismatch, modelMismatch, effortMismatch = executorSessionConfigMismatch(updated, target)
	if provMismatch || modelMismatch || effortMismatch {
		return fmt.Errorf("executor session config mismatch after restore (have provider=%q model=%q effort=%q, want provider=%q model=%q effort=%q)", updated.Harness, updated.Metadata.Model, updated.Metadata.Effort, target.provider, target.model, target.effort)
	}
	return nil
}

func sendSessionPromptWithResume(ctx context.Context, sessionSvc controllers.SessionService, sid domain.SessionID, prompt string, target executorRoleTarget, log *slog.Logger) error {
	if err := ensureExecutorSessionConfig(ctx, sessionSvc, sid, target, log); err != nil {
		return err
	}
	checkError := renewWriteCheck(ctx, sessionSvc, sid)
	if checkError != nil {
		return checkError
	}
	err := sessionSvc.Send(ctx, sid, prompt, nil)
	if err == nil {
		return nil
	}
	lowErr := strings.ToLower(err.Error())
	if !strings.Contains(lowErr, "not running") && !strings.Contains(lowErr, "exited") {
		return err
	}
	if log != nil {
		log.Info("waking stopped session controller before harness send", "sessionId", sid)
	}
	if err := ensureExecutorSessionConfig(ctx, sessionSvc, sid, target, log); err != nil {
		return err
	}
	if _, resErr := sessionSvc.ResumeAgent(ctx, sid); resErr != nil {
		return fmt.Errorf("resume stopped session agent: %w (send err: %v)", resErr, err)
	}
	if waitErr := waitForSessionIdle(ctx, sessionSvc, sid, 1*time.Minute); waitErr != nil {
		return fmt.Errorf("wait for resumed session idle: %w", waitErr)
	}
	return sessionSvc.Send(ctx, sid, prompt, nil)
}

func waitForSessionIdle(ctx context.Context, sessionSvc controllers.SessionService, sid domain.SessionID, maxWait time.Duration) error {
	waitCtx, cancel := context.WithTimeout(ctx, maxWait)
	defer cancel()

	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()

	for {
		sess, err := sessionSvc.Get(waitCtx, sid)
		if err != nil {
			return err
		}
		if sess.Activity.State != domain.ActivityActive {
			return nil
		}
		select {
		case <-waitCtx.Done():
			return waitCtx.Err()
		case <-ticker.C:
		}
	}
}

// mainTurnAssistantReply confines a verdict or executor report to the turn being awaited.
// WARNING: A helper can write later in the same conversation. Its answer belongs to another task.
func mainTurnAssistantReply(messages []domain.ConversationMessage, turnID string) string {
	for index := len(messages) - 1; index >= 0; index-- {
		message := messages[index]
		if message.TurnID == turnID && message.Role == domain.MessageRoleAssistant && strings.TrimSpace(message.Text) != "" {
			return message.Text
		}
	}
	return ""
}

// mainTurnProgress tracks app-dispatched work, including streaming updates.
// WARNING: Conversation and session timestamps also advance when helpers are busy.
// Using them would keep a stalled parent alive indefinitely.
func mainTurnProgress(requestContext context.Context, store *sqlite.Store, conversationID string) string {
	turn, turnError := store.LatestMainConversationTurn(requestContext, conversationID)
	if turnError != nil {
		return ""
	}
	snapshot, snapshotError := store.LoadConversationSnapshot(requestContext, conversationID)
	if snapshotError != nil {
		return turn.ID + "|" + string(turn.State)
	}
	var revisions int64
	for _, message := range snapshot.Messages {
		if message.TurnID == turn.ID {
			revisions += message.Revision + 1
		}
	}
	for _, activity := range snapshot.Activities {
		if activity.TurnID == turn.ID {
			revisions += activity.Revision + 1
		}
	}
	return fmt.Sprintf("%s|%s|%d", turn.ID, turn.State, revisions)
}
