package daemon

import (
	"cmp"
	"context"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// buildHarnessAutoQAFn returns the automated QA review callback that validates the session's approved Grant, assembles
// the structured diff, QualityContract, evidence artifacts, executor reply, and LINT_TEST output, and tries each
// independent read-only QA reviewer candidate in order until one produces a verdict. It returns nil when store or
// launcher is unavailable.
//
// WARNING: Only app-dispatched main turns may supply the executor chat excerpt, and every fallback candidate must
// pass read-only and role-independence checks before spawning so an author model can never review its own work.
func buildHarnessAutoQAFn(store *sqlite.Store, launcher reviewcore.Launcher, roChecker reviewcore.ReadOnlyChecker, baseURLFn func() string) func(ctx context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
	if store == nil || launcher == nil {
		return nil
	}
	return func(ctx context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
		sess, found, err := store.GetSession(ctx, req.SessionID)
		if err != nil {
			return harnessloop.QAResult{}, err
		}
		if !found {
			return harnessloop.QAResult{}, errors.Errorf("session %s not found", req.SessionID)
		}
		grant, gErr := store.GetHarnessGrant(ctx, req.SessionID)
		if gErr != nil {
			return harnessloop.QAResult{}, gErr
		}
		if err := grant.ValidateApprovedForRun(); err != nil {
			return harnessloop.QAResult{}, err
		}
		candidates, candErr := buildHarnessQACandidates(req, grant, roChecker)
		if candErr != nil {
			return harnessloop.QAResult{}, candErr
		}

		var daemonURL string
		if baseURLFn != nil {
			daemonURL = baseURLFn()
		}
		projEnv := map[string]string{}
		if req.AccessToken != "" {
			projEnv["AO_ACCESS_TOKEN"] = req.AccessToken
		}
		if gitPath, gitErr := exec.LookPath("git"); gitErr == nil {
			gitDir := filepath.Dir(gitPath)
			curPath := os.Getenv("PATH")
			if curPath != "" {
				projEnv["PATH"] = gitDir + string(os.PathListSeparator) + curPath
			} else {
				projEnv["PATH"] = gitDir
			}
		}
		if len(projEnv) == 0 {
			projEnv = nil
		}
		pol := resolveProjectStudioPolicy(ctx, store, sess.ProjectID)
		pol.IgnoreGlobs = harnessloop.EffectiveIgnoreGlobs(req.WorktreePath, pol, req.PackID)
		diffSummary, diffFiles := buildHarnessStructuredDiffForPrompt(ctx, req.WorktreePath, grant.BaseRevision, pol.IgnoreGlobs)
		qualityContract := resolveHarnessQualityContractSpecForGuild(ctx, store, sess.ProjectID, req.SessionID, req.QualityContractID, grant, req.WorktreePath, req.GuildID)
		evidenceArtifacts := resolveHarnessEvidenceArtifactSpecs(ctx, store, req.SessionID, req.RunID, req.Revision)
		reportSummary := ""
		if reports, rErr := store.ListReportsBySession(ctx, req.SessionID); rErr == nil && len(reports) > 0 {
			latest := reports[len(reports)-1]
			reportSummary = strings.TrimSpace(latest.Note)
			if reportSummary == "" {
				reportSummary = strings.TrimSpace(latest.Message)
			}
		}
		if conv, convErr := store.ConversationForSession(ctx, req.SessionID); convErr == nil {
			mainTurn, turnError := store.LatestMainConversationTurn(ctx, conv.ID)
			if turnError == nil {
				snapshot, snapshotError := store.LoadConversationSnapshot(ctx, conv.ID)
				if snapshotError == nil {
					latestChat := strings.TrimSpace(mainTurnAssistantReply(snapshot.Messages, mainTurn.ID))
					if latestChat != "" {
						// Limit the executor excerpt in the review prompt to its most recent bytes.
						const maximumChatBytes = 2500
						if len(latestChat) > maximumChatBytes {
							latestChat = latestChat[len(latestChat)-maximumChatBytes:]
						}
						if reportSummary != "" {
							reportSummary += "\n\n"
						}
						reportSummary += "Latest Executor Chat Update:\n" + latestChat
					}
				}
			}
		}
		if revSnap, revErr := store.GetHarnessReviewSnapshot(ctx, req.SessionID); revErr == nil {
			for i := len(revSnap.Rounds) - 1; i >= 0; i-- {
				rd := revSnap.Rounds[i]
				if rd.RunID == req.RunID && rd.Stage == sqlitestore.HarnessStageLint {
					lintOut := strings.TrimSpace(rd.LintOutput)
					if len(lintOut) > 3500 {
						lintOut = lintOut[len(lintOut)-3500:]
					}
					if lintOut != "" {
						if reportSummary != "" {
							reportSummary += "\n\n"
						}
						reportSummary += "Latest LINT_TEST Gate Output (" + string(rd.Status) + "):\n" + lintOut
					}
					break
				}
			}
		}

		reportSummary += realAppReportOutput(ctx, store, req.SessionID, req.RunID, req.Revision)
		var lastErr error
		for idx, cand := range candidates {
			res, runErr := runHarnessQACandidate(ctx, store, launcher, sess, req, grant, cand, daemonURL, projEnv, pol, diffSummary, diffFiles, qualityContract, evidenceArtifacts, reportSummary)
			if runErr == nil {
				return res, nil
			}
			lastErr = runErr
			if ctx.Err() != nil {
				return harnessloop.QAResult{}, runErr
			}
			if idx+1 < len(candidates) {
				next := candidates[idx+1]
				slog.Warn("harness QA candidate failed; trying fallback",
					"sessionId", req.SessionID,
					"runId", req.RunID,
					"failedProvider", cand.harness,
					"failedModel", cand.model,
					"nextProvider", next.harness,
					"nextModel", next.model,
					"error", runErr,
				)
			}
		}
		return harnessloop.QAResult{}, lastErr
	}
}

type harnessQACandidate struct {
	harness domain.ReviewerHarness
	model   string
	effort  string
}

func buildHarnessQACandidates(
	req harnessloop.QARequest,
	grant sqlitestore.HarnessGrant,
	roChecker reviewcore.ReadOnlyChecker,
) ([]harnessQACandidate, error) {
	primaryHarness := domain.ReviewerHarness(strings.TrimSpace(req.ReviewerProvider))
	primaryModel := strings.TrimSpace(req.ReviewerModel)
	primaryEffort := ""
	var rawFallbacks []string
	if locked, ok := grant.LockedRoleConfig("TESTER"); ok {
		if p := strings.TrimSpace(locked.Provider); p != "" {
			primaryHarness = domain.ReviewerHarness(p)
		}
		if m := strings.TrimSpace(locked.Model); m != "" {
			primaryModel = m
		}
		primaryEffort = strings.TrimSpace(locked.Effort)
		rawFallbacks = locked.Fallbacks
	}

	candidates := make([]harnessQACandidate, 0, 1+len(rawFallbacks))
	seen := make(map[string]struct{}, 1+len(rawFallbacks))
	var firstErr error
	addCandidate := func(c harnessQACandidate, checkIndependence bool) {
		c.harness = domain.ReviewerHarness(strings.TrimSpace(string(c.harness)))
		c.model = strings.TrimSpace(c.model)
		c.effort = strings.TrimSpace(c.effort)
		if c.harness == "" {
			return
		}
		if roChecker != nil {
			if err := roChecker.CheckReadOnly(c.harness); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				return
			}
		}
		if checkIndependence {
			if err := sqlitestore.CheckRoleIndependence(req.ExecutorProvider, req.ExecutorModel, string(c.harness), c.model); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				return
			}
		}
		key := strings.ToLower(string(c.harness)) + "\x00" + strings.ToLower(c.model) + "\x00" + strings.ToLower(c.effort)
		if _, exists := seen[key]; exists {
			return
		}
		seen[key] = struct{}{}
		candidates = append(candidates, c)
	}

	addCandidate(harnessQACandidate{
		harness: primaryHarness,
		model:   primaryModel,
		effort:  primaryEffort,
	}, false)

	for _, raw := range rawFallbacks {
		fb, ok := parseHarnessQAFallback(raw, primaryHarness)
		if !ok {
			continue
		}
		addCandidate(fb, true)
	}

	if len(candidates) == 0 {
		if firstErr != nil {
			return nil, firstErr
		}
		return nil, errors.New("no valid QA candidate available")
	}
	return candidates, nil
}

func parseHarnessQAFallback(raw string, defaultHarness domain.ReviewerHarness) (harnessQACandidate, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return harnessQACandidate{}, false
	}
	parts := strings.SplitN(raw, ":", 2)
	effort := ""
	if len(parts) == 2 {
		effort = strings.TrimSpace(parts[1])
	}
	pm := strings.SplitN(strings.TrimSpace(parts[0]), "/", 2)
	var provider, model string
	if len(pm) == 2 {
		provider = strings.TrimSpace(pm[0])
		model = strings.TrimSpace(pm[1])
	} else {
		provider = string(defaultHarness)
		model = strings.TrimSpace(pm[0])
	}
	if provider == "" || model == "" {
		return harnessQACandidate{}, false
	}
	return harnessQACandidate{
		harness: domain.ReviewerHarness(provider),
		model:   model,
		effort:  effort,
	}, true
}

// runHarnessQACandidate spawns one independent read-only QA reviewer candidate with the session's diff, QualityContract,
// evidence artifacts, and scoped submit token, persists its runtime handle for crash recovery, waits under the QA
// watchdog, and submits any inline JSON verdict through the daemon's QA endpoint.
//
// WARNING: Persist the active reviewer handle before waiting so startup recovery can stop orphaned reviewers, and count
// only app-dispatched main turns toward completion because a provider helper can finish before or continue after its parent.
func runHarnessQACandidate(
	ctx context.Context,
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	sess domain.SessionRecord,
	req harnessloop.QARequest,
	grant sqlitestore.HarnessGrant,
	cand harnessQACandidate,
	daemonURL string,
	projEnv map[string]string,
	pol sqlitestore.HarnessProjectPolicy,
	diffSummary string,
	diffFiles []reviewcore.DiffFileSpec,
	qualityContract *reviewcore.QualityContractSpec,
	evidenceArtifacts []reviewcore.EvidenceArtifactSpec,
	reportSummary string,
) (harnessloop.QAResult, error) {
	launchID := uuid.NewString()
	roundTag := launchID[:8]
	reviewSessionID := "harness-qa-" + string(req.SessionID) + "-" + roundTag
	reviewHarnessKey := domain.ReviewerHarness(string(cand.harness) + "-qa-" + roundTag)
	now := time.Now().UTC()
	if err := store.UpsertReview(ctx, domain.Review{
		ID:        reviewSessionID,
		SessionID: req.SessionID,
		ProjectID: sess.ProjectID,
		Harness:   reviewHarnessKey,
		CreatedAt: now,
		UpdatedAt: now,
	}); err != nil {
		return harnessloop.QAResult{}, errors.Errorf("create harness QA review record: %w", err)
	}
	profile := cmp.Or(strings.TrimSpace(req.VerificationProfile), pol.VerificationProfile)
	stageTimeout := harnessloop.ProfileStageTimeout(profile, harnessloop.WatchdogRoleQA)
	if stageTimeout <= 0 {
		stageTimeout = 4 * time.Minute
	}
	qaCtx, cancelQA := context.WithTimeout(ctx, stageTimeout)
	defer cancelQA()

	guildID := cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID))
	taskTitle := strings.TrimSpace(sess.DisplayName)
	taskPrompt := sess.Metadata.Prompt
	packContext := resolveDaemonPackPromptContext(ctx, store, sess.ProjectID, req.WorktreePath, guildID, req.PackID)

	spec := reviewcore.LaunchSpec{
		RunID:             req.RunID,
		BatchID:           req.RunID + "-" + roundTag,
		ReviewSessionID:   reviewSessionID,
		LaunchID:          launchID,
		WorkerID:          req.SessionID,
		ProjectID:         sess.ProjectID,
		Harness:           cand.harness,
		AgentConfig:       domain.AgentConfig{Model: cand.model, Effort: cand.effort},
		WorkspacePath:     req.WorktreePath,
		TargetSHA:         req.Revision,
		ProjectEnv:        projEnv,
		ReviewerRole:      reviewcore.ReviewerRoleQAVerifier,
		QualityContract:   qualityContract,
		EvidenceArtifacts: evidenceArtifacts,
		DiffFiles:         diffFiles,
		PackContext:       packContext,
		HarnessQA: &reviewcore.HarnessQASpec{
			SessionID:           req.SessionID,
			RunID:               req.RunID,
			GuildID:             guildID,
			VerificationProfile: profile,
			ReviewerRole:        reviewcore.ReviewerRoleQAVerifier,
			ExpectedRevision:    req.Revision,
			BaseRevision:        grant.BaseRevision,
			AllowedFiles:        grant.Scope,
			TaskTitle:           taskTitle,
			TaskPrompt:          taskPrompt,
			TaskSummary:         taskTitle,
			DiffSummary:         diffSummary,
			DiffFiles:           diffFiles,
			QualityContract:     qualityContract,
			EvidenceArtifacts:   evidenceArtifacts,
			PackContext:         packContext,
			ReportSummary:       reportSummary,
			DaemonURL:           daemonURL,
			AccessToken:         req.AccessToken,
		},
	}
	res, err := launcher.Spawn(qaCtx, spec)
	if err != nil {
		return harnessloop.QAResult{}, err
	}
	defer func() {
		_ = launcher.Destroy(context.Background(), res.HandleID)
	}()
	if err := store.UpdateActiveHarnessRuntime(qaCtx, req.SessionID, req.RunID, res.HandleID, res.LaunchID, reviewSessionID); err != nil {
		return harnessloop.QAResult{}, errors.Errorf("persist active harness reviewer runtime: %w", err)
	}

	return waitForReviewerTurnWithWatchdog(
		qaCtx,
		store,
		launcher,
		reviewSessionID,
		res,
		req.WorktreePath,
		profile,
		harnessloop.WatchdogRoleQA,
		pol.ActiveProcessNames,
		func(checkCtx context.Context) (harnessloop.QAResult, bool, error) {
			snap, snapErr := store.GetHarnessReviewSnapshot(checkCtx, req.SessionID)
			if snapErr == nil && snap.State.ActiveRunID != req.RunID {
				for i := len(snap.Rounds) - 1; i >= 0; i-- {
					if snap.Rounds[i].RunID == req.RunID {
						return harnessloop.QAResult{
							Status:   snap.Rounds[i].Status,
							Summary:  snap.Rounds[i].Summary,
							Findings: snap.Rounds[i].Findings,
						}, true, nil
					}
				}
				return harnessloop.QAResult{}, false, errors.New("QA run finished without round record")
			}
			if conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID); convErr == nil {
				if turn, turnErr := store.LatestMainConversationTurn(checkCtx, conv.ID); turnErr == nil && turn.State.Terminal() {
					if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
						return harnessloop.QAResult{}, false, errors.Errorf("QA reviewer turn ended in state %s", turn.State)
					}
					convSnap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
					if loadErr != nil {
						return harnessloop.QAResult{}, false, loadErr
					}
					assistantText := mainTurnAssistantReply(convSnap.Messages, turn.ID)
					verdict, parseErr := parseHarnessQAVerdict(assistantText)
					if parseErr != nil {
						return harnessloop.QAResult{}, false, parseErr
					}
					if verdict.Status != sqlitestore.HarnessRoundStatusQABlocked && verdict.Status != sqlitestore.HarnessRoundStatusQAEvidenceMissing && daemonURL != "" && req.AccessToken != "" {
						if subErr := submitHarnessQAVerdictHTTP(ctx, daemonURL, req.AccessToken, req.SessionID, req.RunID, req.QARoundID, req.Revision, verdict); subErr != nil {
							return harnessloop.QAResult{}, false, subErr
						}
					}
					return verdict, true, nil
				}
			}
			return harnessloop.QAResult{}, false, nil
		},
	)
}
