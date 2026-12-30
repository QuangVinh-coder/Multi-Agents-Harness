package daemon

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

func syncHarnessBlockerFromReport(store *sqlite.Store, rec domain.ReportRecord, log *slog.Logger) {
	if store == nil {
		return
	}
	if rec.State != domain.ReportNeedsInput && rec.State != domain.ReportStuck {
		return
	}
	reason := strings.TrimSpace(rec.Note)
	if reason == "" {
		reason = strings.TrimSpace(rec.Message)
	}
	if reason == "" {
		reason = "Task needs input (" + string(rec.State) + ")"
	}
	rctx := context.Background()
	snap, err := store.GetHarnessReviewSnapshot(rctx, rec.SessionID)
	if err == nil && snap.State.ReviewStatus == sqlitestore.HarnessReviewStatusNeedsYou && strings.TrimSpace(snap.State.NeedsYouReason) == reason {
		return
	}
	if err == nil && strings.TrimSpace(snap.State.ActiveRunID) != "" {
		if _, mErr := store.MarkNeedsYouKeepLock(rctx, rec.SessionID, snap.State.ActiveRunID, reason, snap.State.ViolatingFiles); mErr != nil && log != nil {
			log.Warn("mark harness needs_you keep lock from report failed", "sessionId", rec.SessionID, "err", mErr)
		}
		return
	}
	if _, mErr := store.MarkNeedsYou(rctx, rec.SessionID, reason, nil); mErr != nil && log != nil {
		log.Warn("mark harness needs_you from report failed", "sessionId", rec.SessionID, "err", mErr)
	}
}

type readOnlyAuditSessionEnforcer interface {
	EnforceReadOnly(ctx context.Context, id domain.SessionID) error
}

type harnessReadOnlyAuditStore struct {
	store *sqlite.Store
	log   *slog.Logger
}

func (s *harnessReadOnlyAuditStore) AttachReadOnlyAuditGrant(ctx context.Context, sessionID domain.SessionID, scope, model, baseRevision string) error {
	if s == nil || s.store == nil {
		return nil
	}
	scope = strings.TrimSpace(scope)
	if scope == "" {
		scope = "READ_ONLY"
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = "default"
	}
	_, err := s.store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sessionID,
		Scope:        scope,
		Role:         "EXECUTOR",
		Model:        model,
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: strings.TrimSpace(baseRevision),
	})
	return err
}

func (s *harnessReadOnlyAuditStore) MarkReadOnlyUnsupportedNeedsYou(ctx context.Context, sessionID domain.SessionID, reason string) error {
	if s == nil || s.store == nil {
		return nil
	}
	_, err := s.store.MarkNeedsYou(ctx, sessionID, strings.TrimSpace(reason), nil)
	return err
}

func (s *harnessReadOnlyAuditStore) IsReadOnlyAuditSession(ctx context.Context, sessionID domain.SessionID) bool {
	if s == nil || s.store == nil {
		return false
	}
	grant, err := s.store.GetHarnessGrant(ctx, sessionID)
	if err != nil {
		return false
	}
	return harnessloop.IsReadOnlyAuditScope(grant.Scope)
}

type harnessExecutorReadOnlyChecker struct {
	store   *sqlite.Store
	chatSvc *chatsvc.Service
}

func buildHarnessExecutorReadOnlyChecker(store *sqlite.Store, chatSvc *chatsvc.Service) harnessloop.ExecutorReadOnlyChecker {
	if chatSvc == nil {
		return nil
	}
	return &harnessExecutorReadOnlyChecker{store: store, chatSvc: chatSvc}
}

func (c *harnessExecutorReadOnlyChecker) CheckExecutorReadOnly(ctx context.Context, sessionID domain.SessionID, provider string) error {
	if c == nil || c.chatSvc == nil {
		return fmt.Errorf("chat service unavailable; cannot enforce read-only mode")
	}
	harnessName := strings.TrimSpace(provider)
	if c.store != nil {
		if sess, ok, err := c.store.GetSession(ctx, sessionID); err == nil && ok {
			if harnessName == "" {
				harnessName = string(sess.Harness)
			}
			mode := domain.NormalizeSessionMode(sess.Mode)
			if mode != domain.SessionModeChat {
				return fmt.Errorf("session mode %q does not enforce adapter-level read-only confinement; use Chat mode with a read-only-capable adapter", mode)
			}
		}
	}
	if harnessName == "" {
		return fmt.Errorf("executor provider is empty; cannot verify read-only adapter support")
	}
	return c.chatSvc.PreflightReadOnlyChat(ctx, domain.AgentHarness(harnessName))
}

// buildHarnessInitialExecFn returns the function that gives a worker its first message about a task and comes back when the
// worker's turn has ended. It refuses without an approved Grant, waits for a turn that is still open, and wakes a stopped
// session. The message opens with the files of an earlier attempt that the Harness took back, if there was one, and with the
// folder and branch the worker stands in now; then follow the scope, the task's own instructions, and what the checks will
// look for. The same function asks a worker to inspect a project without writing. Without a session service there is nobody
// to tell: it returns nil.
// Only app-dispatched turns count toward completion of this Harness step.
// WARNING: A provider helper can finish before its parent or continue after it.
func buildHarnessInitialExecFn(dataDir string, store *sqlite.Store, sessionSvc controllers.SessionService, chatSvc *chatsvc.Service, log *slog.Logger) func(ctx context.Context, req harnessloop.InitialExecRequest) error {
	if sessionSvc == nil {
		return nil
	}
	return func(ctx context.Context, req harnessloop.InitialExecRequest) error {
		var grant sqlitestore.HarnessGrant
		var hasGrant bool
		if store != nil {
			var gErr error
			grant, gErr = store.GetHarnessGrant(ctx, req.SessionID)
			if gErr != nil {
				return gErr
			}
			if err := grant.ValidateApprovedForRun(); err != nil {
				return err
			}
			hasGrant = true
		}
		target := resolveExecutorRoleTarget(ctx, store, req.SessionID, grant, hasGrant, req.ExecutorProvider, req.ExecutorModel, req.ExecutorEffort)
		readOnlyAudit := harnessloop.IsReadOnlyAuditScope(req.Scope)
		if !readOnlyAudit && hasGrant {
			readOnlyAudit = harnessloop.IsReadOnlyAuditScope(grant.Scope)
		}
		if readOnlyAudit {
			if chatSvc != nil {
				roHarness := target.provider
				if roHarness == "" {
					if sess, getErr := sessionSvc.Get(ctx, req.SessionID); getErr == nil {
						roHarness = string(sess.Harness)
					}
				}
				if roErr := (&harnessExecutorReadOnlyChecker{store: store, chatSvc: chatSvc}).CheckExecutorReadOnly(ctx, req.SessionID, roHarness); roErr != nil {
					return fmt.Errorf("adapter read-only enforcement unavailable: %w", roErr)
				}
			}
			if enforcer, ok := sessionSvc.(readOnlyAuditSessionEnforcer); ok {
				if roErr := enforcer.EnforceReadOnly(ctx, req.SessionID); roErr != nil {
					return fmt.Errorf("enforce read-only executor mode: %w", roErr)
				}
			}
		}
		if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 30*time.Minute); err != nil {
			return fmt.Errorf("wait for executor idle before initial exec: %w", err)
		}
		var taskPrompt, taskTitle string
		if sess, getErr := sessionSvc.Get(ctx, req.SessionID); getErr == nil {
			taskTitle = strings.TrimSpace(sess.DisplayName)
			taskPrompt = strings.TrimSpace(sess.Metadata.Prompt)
		}
		var convID, prevTurnID string
		if store != nil {
			if conv, err := store.ConversationForSession(ctx, req.SessionID); err == nil {
				convID = conv.ID
				if turn, turnErr := store.LatestMainConversationTurn(ctx, convID); turnErr == nil {
					prevTurnID = turn.ID
				}
			}
		}
		var b strings.Builder
		writeUndoNotice(&b, req.UndoneAttempt)
		audience := workplace.NewWorker
		if readOnlyAudit {
			audience = workplace.Reader
		}
		writeWorkerWorkplace(ctx, &b, store, req.SessionID, req.WorktreePath, audience)
		if readOnlyAudit {
			b.WriteString("Run this task in READ-ONLY audit mode (scope: READ_ONLY, adapter-enforced read-only sandbox).\n")
			b.WriteString("The adapter sandbox blocks all workspace file writes. Follow the task instructions literally and report the actual command/tool results.\n")
		} else {
			b.WriteString("Begin implementing the assigned task within your approved Grant scope.\n")
			if strings.TrimSpace(req.Scope) != "" {
				fmt.Fprintf(&b, "AllowedFiles scope: %s\n", req.Scope)
			}
		}
		if strings.TrimSpace(req.BaseRevision) != "" {
			fmt.Fprintf(&b, "Base revision: %s\n", req.BaseRevision)
		}
		if taskTitle != "" {
			fmt.Fprintf(&b, "Task: %s\n", taskTitle)
		}
		if taskPrompt != "" {
			fmt.Fprintf(&b, "Task instructions:\n%s\n", taskPrompt)
		}
		if strings.TrimSpace(req.ExperiencePromptBlock) != "" {
			fmt.Fprintf(&b, "\n%s\n", strings.TrimSpace(req.ExperiencePromptBlock))
		}
		appendExecutorLayer1AndLeaseContext(
			&b, ctx, store, req.ProjectID, req.SessionID, req.WorktreePath,
			cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID)),
			req.AllowedMCPServers, req.RequiredEvidenceKinds, req.LeaseEnvVars,
			req.StudioInjectedPrompt, readOnlyAudit,
		)
		if readOnlyAudit {
			b.WriteString("Complete the read-only inspection/verification, report findings via `ao report --done --note \"<summary>\"` (or `ao report --needs-input --note \"<reason>\"` if blocked), and stop.")
		} else {
			b.WriteString("Verify required connectors are available in this session before editing; if any required connector is missing or unauthenticated, report it via `ao report --needs-input --note \"<reason>\"` and stop.\n")
			b.WriteString("Implement and run local build, lint and tests within scope. Do not register or fabricate evidence. The daemon runs the evidence and real-app commands before independent QA.")
		}
		if log != nil {
			log.Info("harness initial executor starting", "sessionId", req.SessionID, "provider", req.ExecutorProvider, "model", req.ExecutorModel, "readOnly", readOnlyAudit)
		}
		if err := sendSessionPromptWithResume(ctx, sessionSvc, req.SessionID, b.String(), target, log); err != nil {
			return fmt.Errorf("session send initial exec: %w", err)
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
		if convID != "" {
			return waitForConversationTurnWithWatchdog(ctx, store, sessionSvc, req.SessionID, convID, prevTurnID, req.WorktreePath, log)
		}
		if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 60*time.Minute); err != nil {
			if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
				return fmt.Errorf("executor turn still running after 60m: %w", err)
			}
			return err
		}
		return nil
	}
}

// buildHarnessAutoFixFn returns the automated Executor repair callback that validates the approved writable Grant,
// waits for the session to become idle, sends a scoped fix prompt containing the failing stage output, findings, or
// out-of-scope file list, and waits for the worker's repair turn to finish. It returns nil when sessionSvc is nil.
//
// WARNING: Only app-dispatched main turns count toward completion of this step; a provider helper sub-turn can finish
// before its parent or keep running after it, so waiting on helper turns would trigger re-verification while the worker
// is still editing files.
func buildHarnessAutoFixFn(store *sqlite.Store, sessionSvc controllers.SessionService, log *slog.Logger) func(ctx context.Context, req harnessloop.FixRequest) error {
	if sessionSvc == nil {
		return nil
	}
	return func(ctx context.Context, req harnessloop.FixRequest) error {
		var grant sqlitestore.HarnessGrant
		var hasGrant bool
		if store != nil {
			var gErr error
			grant, gErr = store.GetHarnessGrant(ctx, req.SessionID)
			if gErr != nil {
				return gErr
			}
			if err := grant.ValidateApprovedForRun(); err != nil {
				return err
			}
			if harnessloop.IsReadOnlyAuditScope(grant.Scope) {
				return fmt.Errorf("auto-fix is disabled for READ_ONLY audit grant on session %s", req.SessionID)
			}
			hasGrant = true
		}
		target := resolveExecutorRoleTarget(ctx, store, req.SessionID, grant, hasGrant, req.ExecutorProvider, req.ExecutorModel, req.ExecutorEffort)
		if log != nil {
			log.Info("harness auto-fix starting", "sessionId", req.SessionID, "stage", req.Stage, "revision", req.Revision)
		}
		if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 30*time.Minute); err != nil {
			return fmt.Errorf("wait for executor idle before send: %w", err)
		}
		var convID string
		var prevTurnID string
		if store != nil {
			if conv, err := store.ConversationForSession(ctx, req.SessionID); err == nil {
				convID = conv.ID
				if turn, turnErr := store.LatestMainConversationTurn(ctx, convID); turnErr == nil {
					prevTurnID = turn.ID
					if !turn.State.Terminal() {
						if err := waitForConversationTurnTerminal(ctx, store, convID, "", 30*time.Minute); err != nil {
							return fmt.Errorf("wait for prior executor turn: %w", err)
						}
					}
				}
			}
		}

		var b strings.Builder
		fmt.Fprintf(&b, "Harness %s failed on revision %s.\n", req.Stage, req.Revision)
		writeWorkerWorkplace(ctx, &b, store, req.SessionID, req.WorktreePath, workplace.ReturningWorker)
		if req.Summary != "" {
			fmt.Fprintf(&b, "Summary: %s\n", req.Summary)
		}
		if req.Output != "" {
			fmt.Fprintf(&b, "\nLint/Test Output:\n```\n%s\n```\n", req.Output)
		}
		if len(req.Findings) > 0 {
			b.WriteString("\nFindings:\n")
			for _, f := range req.Findings {
				fmt.Fprintf(&b, "- [%s %s] %s (%s): %s\n", f.ID, f.Tier, f.Title, f.File, f.Description)
			}
		}
		if len(req.ViolatingFiles) > 0 {
			b.WriteString("\nOut-of-scope files (MUST revert/remove these changes to stay within Grant scope):\n")
			for _, f := range req.ViolatingFiles {
				fmt.Fprintf(&b, "- %s\n", f)
			}
			if req.AllowedScope != "" {
				fmt.Fprintf(&b, "\nAllowed Grant Scope: %s\n", req.AllowedScope)
			}
			b.WriteString("\nRevert or remove all out-of-scope files listed above and keep your changes strictly within Grant scope.")
		} else {
			b.WriteString("\nFix all issues within your Grant scope, wait for all required verification tests to finish, update your report (`ao report --done --note \"<exact pass counts and summary>\"`), and stop when ready for re-verification.")
		}
		if strings.TrimSpace(req.ExperiencePromptBlock) != "" {
			fmt.Fprintf(&b, "\n%s\n", strings.TrimSpace(req.ExperiencePromptBlock))
		}
		var fixProjectID domain.ProjectID
		if store != nil {
			if sessRec, ok, sErr := store.GetSession(ctx, req.SessionID); sErr == nil && ok {
				fixProjectID = sessRec.ProjectID
			}
		}
		contract := resolveHarnessQualityContractSpecForGuild(ctx, store, fixProjectID, req.SessionID, req.QualityContractID, grant, req.WorktreePath, req.GuildID)
		appendExecutorLayer1AndLeaseContext(
			&b, ctx, store, fixProjectID, req.SessionID, req.WorktreePath,
			cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID)),
			req.AllowedMCPServers, req.RequiredEvidenceKinds, req.LeaseEnvVars,
			repairCriteriaPrompt(contract), false,
		)
		if log != nil {
			log.Info("harness auto-fix sending prompt", "sessionId", req.SessionID, "convId", convID, "prevTurnId", prevTurnID)
		}
		if err := sendSessionPromptWithResume(ctx, sessionSvc, req.SessionID, b.String(), target, log); err != nil {
			return fmt.Errorf("session send: %w", err)
		}
		if convID != "" {
			if log != nil {
				log.Info("harness auto-fix waiting for chat turn", "sessionId", req.SessionID, "convId", convID, "prevTurnId", prevTurnID)
			}
			if err := waitForConversationTurnWithWatchdog(ctx, store, sessionSvc, req.SessionID, convID, prevTurnID, req.WorktreePath, log); err != nil {
				return err
			}
			if log != nil {
				log.Info("harness auto-fix completed", "sessionId", req.SessionID, "stage", req.Stage)
			}
			return nil
		}
		// TUI fallback: allow turn startup, then wait for idle.
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
		if err := waitForSessionIdle(ctx, sessionSvc, req.SessionID, 60*time.Minute); err != nil {
			if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
				return fmt.Errorf("executor turn still running after 60m: %w", err)
			}
			return err
		}
		if log != nil {
			log.Info("harness auto-fix completed (tui)", "sessionId", req.SessionID, "stage", req.Stage)
		}
		return nil
	}
}
