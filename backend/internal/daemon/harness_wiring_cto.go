package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func buildHarnessAutoCTOFn(store *sqlite.Store, launcher reviewcore.Launcher, roChecker reviewcore.ReadOnlyChecker, catalogs ...controllers.AgentCatalog) func(ctx context.Context, req harnessloop.CTORequest) (harnessloop.CTOResult, error) {
	if store == nil || launcher == nil {
		return nil
	}
	var agentCatalog controllers.AgentCatalog
	if len(catalogs) > 0 {
		agentCatalog = catalogs[0]
	}
	return func(ctx context.Context, req harnessloop.CTORequest) (harnessloop.CTOResult, error) {
		sess, found, err := store.GetSession(ctx, req.SessionID)
		if err != nil {
			return harnessloop.CTOResult{}, err
		}
		if !found {
			return harnessloop.CTOResult{}, errors.Errorf("session %s not found", req.SessionID)
		}
		grant, gErr := store.GetHarnessGrant(ctx, req.SessionID)
		if gErr != nil {
			return harnessloop.CTOResult{}, gErr
		}
		candidates := buildHarnessCTOCandidates(ctx, store, sess, req, grant, roChecker, agentCatalog)
		if len(candidates) == 0 {
			return harnessloop.CTOResult{}, errors.New("no independent read-only CTO adapter/model available")
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		diffSummary, diffFiles := buildHarnessStructuredDiffForPrompt(ctx, req.WorktreePath, grant.BaseRevision, pol.IgnoreGlobs)
		qualityContract := resolveHarnessQualityContractSpecForGuild(ctx, store, sess.ProjectID, req.SessionID, "", grant, req.WorktreePath, grant.GuildID)
		evidenceArtifacts := resolveHarnessEvidenceArtifactSpecs(ctx, store, req.SessionID, req.RunID, req.Revision)

		var failureReport strings.Builder
		if req.RepeatedSameError {
			fmt.Fprintf(&failureReport, "[REPEATED_SAME_ERROR] Same QA defect fingerprint repeated %d consecutive time(s) after prior attempt.\n\n", req.ConsecutiveSameError+1)
		}
		if len(req.PriorQASummaries) > 1 {
			failureReport.WriteString("Prior QA Round Summaries (oldest -> newest):\n")
			for idx, s := range req.PriorQASummaries {
				fmt.Fprintf(&failureReport, "%d. %s\n", idx+1, s)
			}
			failureReport.WriteString("\n")
		}
		if strings.TrimSpace(req.LastSummary) != "" {
			fmt.Fprintf(&failureReport, "Latest Summary:\n%s\n", strings.TrimSpace(req.LastSummary))
		}
		if len(req.LastFindings) > 0 {
			failureReport.WriteString("\nFindings:\n")
			for _, f := range req.LastFindings {
				title := strings.TrimSpace(f.Title)
				if title == "" {
					title = strings.TrimSpace(f.ID)
				}
				desc := strings.TrimSpace(f.Description)
				fmt.Fprintf(&failureReport, "- [%s/%s] %s (%s): %s\n", f.ID, f.Tier, title, f.File, desc)
			}
		}

		var lastErr error
		for _, cand := range candidates {
			res, runErr := runHarnessCTOCandidate(ctx, store, launcher, sess, req, grant, cand, pol, diffSummary, diffFiles, qualityContract, evidenceArtifacts, failureReport.String())
			if runErr == nil {
				return res, nil
			}
			lastErr = runErr
			if ctx.Err() != nil {
				return harnessloop.CTOResult{}, runErr
			}
		}
		return harnessloop.CTOResult{}, lastErr
	}
}

func buildHarnessCTOCandidates(
	ctx context.Context,
	store *sqlite.Store,
	sess domain.SessionRecord,
	req harnessloop.CTORequest,
	grant sqlitestore.HarnessGrant,
	roChecker reviewcore.ReadOnlyChecker,
	catalogs ...controllers.AgentCatalog,
) []harnessQACandidate {
	var agentCatalog controllers.AgentCatalog
	if len(catalogs) > 0 {
		agentCatalog = catalogs[0]
	}
	var out []harnessQACandidate
	seen := make(map[string]struct{})
	add := func(provider, model, effort string) {
		p := strings.ToLower(strings.TrimSpace(provider))
		m := strings.TrimSpace(model)
		if p == "" || m == "" {
			return
		}
		if roChecker != nil {
			if err := roChecker.CheckReadOnly(domain.ReviewerHarness(p)); err != nil {
				return
			}
		}
		// Enforce 4-polar independence: CTO must never share (provider, model) with Executor OR the failing QA Verifier.
		if sqlitestore.CheckRoleIndependence(req.ExecutorProvider, req.ExecutorModel, p, m) != nil {
			return
		}
		if sqlitestore.CheckRoleIndependence(req.ReviewerProvider, req.ReviewerModel, p, m) != nil {
			return
		}
		key := p + "\x00" + m + "\x00" + strings.TrimSpace(effort)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		out = append(out, harnessQACandidate{
			harness: domain.ReviewerHarness(p),
			model:   m,
			effort:  strings.TrimSpace(effort),
		})
	}

	if lockedCTO, ok := grant.LockedRoleConfig("CTO"); ok {
		add(lockedCTO.Provider, lockedCTO.Model, lockedCTO.Effort)
		for _, rawFB := range lockedCTO.Fallbacks {
			if fb, fbOK := parseHarnessQAFallback(rawFB, domain.ReviewerHarness(lockedCTO.Provider)); fbOK {
				add(string(fb.harness), fb.model, fb.effort)
			}
		}
	}
	if store != nil {
		if resolved, err := store.ResolveRoleConfig(ctx, string(sess.ProjectID), string(sess.ID), "CTO"); err == nil {
			add(resolved.Provider, resolved.Model, resolved.Effort)
			for _, rawFB := range resolved.Fallbacks {
				if fb, fbOK := parseHarnessQAFallback(rawFB, domain.ReviewerHarness(resolved.Provider)); fbOK {
					add(string(fb.harness), fb.model, fb.effort)
				}
			}
		}
	}
	appendLiveCatalogCTOCandidates(ctx, agentCatalog, sess.ProjectID, add)
	return out
}

// runHarnessCTOCandidate launches one independent read-only CTO arbitration candidate with the escalated session's
// structured diff, QualityContract, evidence artifacts, and failure history, waits under the CTO watchdog, and parses
// its JSON decision (RETRY_FIX, CTO_APPROVE, or ESCALATE_OWNER).
//
// WARNING: Only app-dispatched main turns count toward completion of this step; a provider helper sub-turn can finish
// before its parent or keep running after it, so helper messages must never supply the CTO decision.
func runHarnessCTOCandidate(
	ctx context.Context,
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	sess domain.SessionRecord,
	req harnessloop.CTORequest,
	grant sqlitestore.HarnessGrant,
	cand harnessQACandidate,
	pol sqlitestore.HarnessProjectPolicy,
	diffSummary string,
	diffFiles []reviewcore.DiffFileSpec,
	qualityContract *reviewcore.QualityContractSpec,
	evidenceArtifacts []reviewcore.EvidenceArtifactSpec,
	failureReport string,
) (harnessloop.CTOResult, error) {
	launchID := uuid.NewString()
	roundTag := launchID[:8]
	reviewSessionID := "harness-cto-" + string(req.SessionID) + "-" + roundTag
	reviewHarnessKey := domain.ReviewerHarness(string(cand.harness) + "-cto-" + roundTag)
	now := time.Now().UTC()
	if err := store.UpsertReview(ctx, domain.Review{
		ID:        reviewSessionID,
		SessionID: req.SessionID,
		ProjectID: sess.ProjectID,
		Harness:   reviewHarnessKey,
		CreatedAt: now,
		UpdatedAt: now,
	}); err != nil {
		return harnessloop.CTOResult{}, errors.Errorf("create harness CTO review record: %w", err)
	}
	stageTimeout := harnessloop.ProfileStageTimeout(pol.VerificationProfile, harnessloop.WatchdogRoleCTO)
	if stageTimeout <= 0 {
		stageTimeout = 3 * time.Minute
	}
	ctoCtx, cancelCTO := context.WithTimeout(ctx, stageTimeout)
	defer cancelCTO()

	ctoRunID := strings.TrimSpace(req.RunID)
	if ctoRunID == "" {
		ctoRunID = "cto-" + roundTag
	}
	taskTitle := strings.TrimSpace(sess.DisplayName)
	spec := reviewcore.LaunchSpec{
		RunID:             ctoRunID,
		BatchID:           "cto-" + roundTag,
		ReviewSessionID:   reviewSessionID,
		LaunchID:          launchID,
		WorkerID:          req.SessionID,
		ProjectID:         sess.ProjectID,
		Harness:           cand.harness,
		AgentConfig:       domain.AgentConfig{Model: cand.model, Effort: cand.effort},
		WorkspacePath:     req.WorktreePath,
		TargetSHA:         req.Revision,
		ReviewerRole:      reviewcore.ReviewerRoleCTO,
		QualityContract:   qualityContract,
		EvidenceArtifacts: evidenceArtifacts,
		DiffFiles:         diffFiles,
		HarnessCTO: &reviewcore.HarnessCTOSpec{
			SessionID:         req.SessionID,
			Revision:          req.Revision,
			BaseRevision:      grant.BaseRevision,
			AllowedFiles:      grant.Scope,
			TaskTitle:         taskTitle,
			TaskPrompt:        sess.Metadata.Prompt,
			TaskSummary:       taskTitle,
			DiffSummary:       diffSummary,
			DiffFiles:         diffFiles,
			QualityContract:   qualityContract,
			EvidenceArtifacts: evidenceArtifacts,
			FailureReport:     failureReport,
		},
	}
	res, err := launcher.Spawn(ctoCtx, spec)
	if err != nil {
		return harnessloop.CTOResult{}, err
	}
	defer func() {
		_ = launcher.Destroy(context.Background(), res.HandleID)
	}()

	return waitForReviewerTurnWithWatchdog(
		ctoCtx,
		store,
		launcher,
		reviewSessionID,
		res,
		req.WorktreePath,
		pol.VerificationProfile,
		harnessloop.WatchdogRoleCTO,
		pol.ActiveProcessNames,
		func(checkCtx context.Context) (harnessloop.CTOResult, bool, error) {
			if conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID); convErr == nil {
				if turn, turnErr := store.LatestMainConversationTurn(checkCtx, conv.ID); turnErr == nil && turn.State.Terminal() {
					if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
						return harnessloop.CTOResult{}, false, errors.Errorf("CTO arbitrator turn ended in state %s", turn.State)
					}
					convSnap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
					if loadErr != nil {
						return harnessloop.CTOResult{}, false, loadErr
					}
					assistantText := mainTurnAssistantReply(convSnap.Messages, turn.ID)
					parsed, parseErr := parseHarnessCTODecision(assistantText)
					if parseErr != nil {
						return harnessloop.CTOResult{}, false, parseErr
					}
					parsed.Provider = string(cand.harness)
					parsed.Model = cand.model
					return parsed, true, nil
				}
			}
			return harnessloop.CTOResult{}, false, nil
		},
	)
}

func parseHarnessCTODecision(text string) (harnessloop.CTOResult, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return harnessloop.CTOResult{}, errors.New("CTO arbitrator returned empty response")
	}
	type rawCTO struct {
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
		Guidance string `json:"guidance"`
	}
	candidates := extractJSONBlocks(trimmed)
	for i := len(candidates) - 1; i >= 0; i-- {
		var parsed rawCTO
		if err := json.Unmarshal([]byte(candidates[i]), &parsed); err != nil {
			continue
		}
		dec := strings.ToUpper(strings.TrimSpace(parsed.Decision))
		if dec == harnessloop.CTODecisionRetryFix || dec == harnessloop.CTODecisionApprove || dec == harnessloop.CTODecisionEscalateOwner {
			return harnessloop.CTOResult{
				Decision: dec,
				Reason:   strings.TrimSpace(parsed.Reason),
				Guidance: strings.TrimSpace(parsed.Guidance),
			}, nil
		}
	}
	return harnessloop.CTOResult{}, errors.New("CTO arbitrator response did not contain a valid JSON decision")
}
