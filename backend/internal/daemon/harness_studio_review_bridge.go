package daemon

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func buildHarnessSpecQAFn(
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	roChecker reviewcore.ReadOnlyChecker,
	agentTokens *access.Registry,
	baseURLFn func() string,
) func(ctx context.Context, inv harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
	if store == nil || launcher == nil {
		return nil
	}
	return func(ctx context.Context, inv harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
		provider := strings.TrimSpace(inv.ArchitectProvider)
		model := strings.TrimSpace(inv.ArchitectModel)
		effort := ""
		if provider == "" || model == "" {
			if cfg, err := store.ResolveRoleConfig(ctx, string(inv.ProjectID), string(inv.RootSessionID), "TESTER"); err == nil {
				provider = cmp.Or(provider, strings.TrimSpace(cfg.Provider))
				model = cmp.Or(model, strings.TrimSpace(cfg.Model))
				effort = strings.TrimSpace(cfg.Effort)
			}
		}
		if provider == "" {
			return harnessloop.SpecQAOutput{}, errors.New("SPEC_QA provider is not configured")
		}
		rHarness := domain.ReviewerHarness(provider)
		if roChecker != nil {
			if err := roChecker.CheckReadOnly(rHarness); err != nil {
				return harnessloop.SpecQAOutput{}, err
			}
		}

		var workspacePath string
		if inv.RootSessionID != "" {
			if sess, found, err := store.GetSession(ctx, inv.RootSessionID); err == nil && found {
				workspacePath = strings.TrimSpace(sess.Metadata.WorkspacePath)
			}
		}
		if workspacePath == "" {
			if proj, found, err := store.GetProject(ctx, string(inv.ProjectID)); err == nil && found {
				workspacePath = strings.TrimSpace(proj.Path)
			}
		}
		pol := resolveProjectStudioPolicy(ctx, store, inv.ProjectID)
		baseRev := "HEAD"
		if workspacePath != "" {
			if rev, _, rErr := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, workspacePath, pol.IgnoreGlobs); rErr == nil && rev != "" {
				baseRev = rev
			}
		}
		runID := "specqa-" + uuid.NewString()[:8]
		var daemonURL string
		if baseURLFn != nil {
			daemonURL = baseURLFn()
		}
		tokID, tokSecret := mintHarnessRoleSubmitToken(
			agentTokens,
			inv.ProjectID,
			inv.RootSessionID,
			runID,
			baseRev,
			access.HarnessRoleSpecQA,
			harnessloop.ProfileStageTimeout(pol.VerificationProfile, harnessloop.WatchdogRoleSpecQA)+5*time.Minute,
		)
		if tokID != "" {
			defer func() { _, _, _ = agentTokens.Revoke(tokID) }()
		}

		var expMems []string
		if mems, err := store.ListHarnessExperienceMemories(ctx, inv.ProjectID, ""); err == nil {
			for i := 0; i < len(mems) && i < harnessloop.DefaultExperienceTopK; i++ {
				expMems = append(expMems, fmt.Sprintf("[%s] %s", mems[i].GuildID, mems[i].GuardrailRule))
			}
		}

		launchID := uuid.NewString()
		roundTag := launchID[:8]
		reviewSessionID := "harness-specqa-" + string(cmp.Or(inv.RootSessionID, domain.SessionID(inv.ProjectID))) + "-" + roundTag
		now := time.Now().UTC()
		if inv.RootSessionID != "" {
			_ = store.UpsertReview(ctx, domain.Review{
				ID:        reviewSessionID,
				SessionID: inv.RootSessionID,
				ProjectID: inv.ProjectID,
				Harness:   domain.ReviewerHarness(provider + "-specqa-" + roundTag),
				CreatedAt: now,
				UpdatedAt: now,
			})
		}

		spec := reviewcore.LaunchSpec{
			RunID:           runID,
			BatchID:         cmp.Or(inv.BatchID, runID),
			ReviewSessionID: reviewSessionID,
			LaunchID:        launchID,
			WorkerID:        inv.RootSessionID,
			ProjectID:       inv.ProjectID,
			Harness:         rHarness,
			AgentConfig:     domain.AgentConfig{Model: model, Effort: effort},
			WorkspacePath:   workspacePath,
			TargetSHA:       baseRev,
			ReviewerRole:    reviewcore.ReviewerRoleSpecQA,
			ProjectEnv:      buildReviewerGitAndTokenEnv(tokSecret),
			HarnessSpecQA: &reviewcore.HarnessSpecQASpec{
				SessionID:           inv.RootSessionID,
				ProjectID:           inv.ProjectID,
				BatchID:             inv.BatchID,
				RunID:               runID,
				VerificationProfile: pol.VerificationProfile,
				TaskTitle:           "Phase 2 Shift-Left Quality Contract",
				TaskPrompt:          inv.Brief,
				ExperienceMemories:  expMems,
				DaemonURL:           daemonURL,
				AccessToken:         tokSecret,
			},
		}
		res, err := launcher.Spawn(ctx, spec)
		if err != nil {
			return harnessloop.SpecQAOutput{}, err
		}
		defer func() { _ = launcher.Destroy(context.Background(), res.HandleID) }()

		return waitForReviewerTurnWithWatchdog(
			ctx,
			store,
			launcher,
			reviewSessionID,
			res,
			workspacePath,
			pol.VerificationProfile,
			harnessloop.WatchdogRoleSpecQA,
			pol.ActiveProcessNames,
			func(checkCtx context.Context) (harnessloop.SpecQAOutput, bool, error) {
				if inv.BatchID != "" {
					if locked, lErr := store.GetLatestHarnessQualityContractForBatch(checkCtx, inv.ProjectID, inv.BatchID); lErr == nil && locked.ID != "" {
						return harnessloop.SpecQAOutput{
							ContractID:         locked.ID,
							NormalizedBrief:    locked.NormalizedBrief,
							AcceptanceCriteria: locked.AcceptanceCriteria,
							Rubric:             locked.Rubric,
							InterfaceContracts: locked.InterfaceContracts,
							ArchitectProvider:  cmp.Or(locked.ArchitectProvider, provider),
							ArchitectModel:     cmp.Or(locked.ArchitectModel, model),
						}, true, nil
					}
				}
				conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID)
				if convErr != nil {
					return harnessloop.SpecQAOutput{}, false, nil
				}
				turn, turnErr := store.LatestConversationTurn(checkCtx, conv.ID)
				if turnErr != nil || !turn.State.Terminal() {
					return harnessloop.SpecQAOutput{}, false, nil
				}
				if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
					return harnessloop.SpecQAOutput{}, false, errors.Errorf("SPEC_QA turn ended in state %s", turn.State)
				}
				snap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
				if loadErr != nil {
					return harnessloop.SpecQAOutput{}, false, loadErr
				}
				var assistantText string
				for i := len(snap.Messages) - 1; i >= 0; i-- {
					if snap.Messages[i].Role == domain.MessageRoleAssistant && strings.TrimSpace(snap.Messages[i].Text) != "" {
						assistantText = snap.Messages[i].Text
						break
					}
				}
				parsed, pErr := parseHarnessSpecQAContract(assistantText, provider, model)
				if pErr != nil {
					return harnessloop.SpecQAOutput{}, false, pErr
				}
				return parsed, true, nil
			},
		)
	}
}

func parseHarnessSpecQAContract(text, provider, model string) (harnessloop.SpecQAOutput, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return harnessloop.SpecQAOutput{}, errors.New("SPEC_QA returned empty response")
	}
	type rawContract struct {
		ID                 string                                  `json:"id"`
		NormalizedBrief    string                                  `json:"normalizedBrief"`
		AcceptanceCriteria []sqlitestore.HarnessAcceptanceCriterion `json:"acceptanceCriteria"`
		Rubric             map[string]any                          `json:"rubric"`
		InterfaceContracts map[string]any                          `json:"interfaceContracts"`
	}
	for _, block := range slices.Backward(extractJSONBlocks(trimmed)) {
		var parsed rawContract
		if err := json.Unmarshal([]byte(block), &parsed); err != nil {
			continue
		}
		if len(parsed.AcceptanceCriteria) == 0 {
			continue
		}
		return harnessloop.SpecQAOutput{
			ContractID:         strings.TrimSpace(parsed.ID),
			NormalizedBrief:    strings.TrimSpace(parsed.NormalizedBrief),
			AcceptanceCriteria: parsed.AcceptanceCriteria,
			Rubric:             parsed.Rubric,
			InterfaceContracts: parsed.InterfaceContracts,
			ArchitectProvider:  provider,
			ArchitectModel:     model,
		}, nil
	}
	return harnessloop.SpecQAOutput{}, errors.New("SPEC_QA response did not contain a valid QualityContract JSON object")
}

func buildHarnessRedTeamHackerFn(
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	roChecker reviewcore.ReadOnlyChecker,
	agentTokens *access.Registry,
	baseURLFn func() string,
) func(ctx context.Context, inv harnessloop.RedTeamTurnInvocation) (harnessloop.RedTeamTurnOutput, error) {
	if store == nil || launcher == nil {
		return nil
	}
	return func(ctx context.Context, inv harnessloop.RedTeamTurnInvocation) (harnessloop.RedTeamTurnOutput, error) {
		var projectWorkspaceRoot string
		if proj, found, err := store.GetProject(ctx, string(inv.ProjectID)); err == nil && found {
			projectWorkspaceRoot = strings.TrimSpace(proj.Path)
		}
		if err := harnessloop.ValidateRedTeamLaunchIsolation(harnessloop.RedTeamIsolationCheckInput{
			WorkingDir:           inv.SandboxDir,
			ProjectWorkspaceRoot: projectWorkspaceRoot,
			AttachedPaths:        []string{inv.ManifestPath},
		}); err != nil {
			return harnessloop.RedTeamTurnOutput{}, err
		}

		rHarness := domain.ReviewerHarness(strings.TrimSpace(inv.HackerProvider))
		if roChecker != nil {
			if err := roChecker.CheckReadOnly(rHarness); err != nil {
				return harnessloop.RedTeamTurnOutput{}, err
			}
		}

		pol := resolveProjectStudioPolicy(ctx, store, inv.ProjectID)
		runID := cmp.Or(strings.TrimSpace(inv.RunID), "redteam-"+uuid.NewString()[:8])
		var daemonURL string
		if baseURLFn != nil {
			daemonURL = baseURLFn()
		}
		tokID, tokSecret := mintHarnessRoleSubmitToken(
			agentTokens,
			inv.ProjectID,
			inv.SessionID,
			runID,
			inv.TargetRevision,
			access.HarnessRoleRedTeam,
			harnessloop.ProfileStageTimeout(pol.VerificationProfile, harnessloop.WatchdogRoleRedTeam)+5*time.Minute,
		)
		if tokID != "" {
			defer func() { _, _, _ = agentTokens.Revoke(tokID) }()
		}

		var inputControls []string
		for _, ic := range inv.Manifest.InputControls {
			inputControls = append(inputControls, cmp.Or(strings.TrimSpace(ic.Name), strings.TrimSpace(ic.Binding)))
		}
		rawManifestBytes, _ := json.Marshal(inv.Manifest)
		surfaceSpec := &reviewcore.SurfaceManifestSpec{
			ManifestPath:  inv.ManifestPath,
			BuildPath:     inv.Manifest.BuildOrServerPath,
			Endpoints:     inv.Manifest.ServerEndpoints,
			Ports:         inv.Manifest.Ports,
			InputControls: inputControls,
			PoCOutputDir:  inv.PoCOutputDir,
			RawJSON:       string(rawManifestBytes),
		}

		launchID := uuid.NewString()
		roundTag := launchID[:8]
		reviewSessionID := "harness-redteam-" + string(cmp.Or(inv.SessionID, domain.SessionID(inv.ProjectID))) + "-" + roundTag
		now := time.Now().UTC()
		if inv.SessionID != "" {
			_ = store.UpsertReview(ctx, domain.Review{
				ID:        reviewSessionID,
				SessionID: inv.SessionID,
				ProjectID: inv.ProjectID,
				Harness:   domain.ReviewerHarness(string(rHarness) + "-redteam-" + roundTag),
				CreatedAt: now,
				UpdatedAt: now,
			})
		}

		// Strictly isolated LaunchSpec: WorkingDir is inv.SandboxDir (SurfaceManifest.json ONLY);
		// QualityContract, DiffFiles, and EvidenceArtifacts are explicitly nil!
		spec := reviewcore.LaunchSpec{
			RunID:           runID,
			BatchID:         cmp.Or(inv.BatchID, runID+"-"+strconv.Itoa(inv.RoundNo)),
			ReviewSessionID: reviewSessionID,
			LaunchID:        launchID,
			WorkerID:        inv.SessionID,
			ProjectID:       inv.ProjectID,
			Harness:         rHarness,
			AgentConfig:     domain.AgentConfig{Model: strings.TrimSpace(inv.HackerModel)},
			WorkspacePath:   inv.SandboxDir,
			TargetSHA:       inv.TargetRevision,
			ReviewerRole:    reviewcore.ReviewerRoleRedTeam,
			SurfaceManifest: surfaceSpec,
			ProjectEnv:      buildReviewerGitAndTokenEnv(tokSecret),
			HarnessRedTeam: &reviewcore.HarnessRedTeamSpec{
				SessionID:        inv.SessionID,
				ProjectID:        inv.ProjectID,
				BatchID:          inv.BatchID,
				RunID:            runID,
				RoundNo:          inv.RoundNo,
				ExpectedRevision: inv.TargetRevision,
				SurfaceManifest:  surfaceSpec,
				DaemonURL:        daemonURL,
				AccessToken:      tokSecret,
			},
		}
		res, err := launcher.Spawn(ctx, spec)
		if err != nil {
			return harnessloop.RedTeamTurnOutput{}, err
		}
		defer func() { _ = launcher.Destroy(context.Background(), res.HandleID) }()

		return waitForReviewerTurnWithWatchdog(
			ctx,
			store,
			launcher,
			reviewSessionID,
			res,
			inv.SandboxDir,
			pol.VerificationProfile,
			harnessloop.WatchdogRoleRedTeam,
			pol.ActiveProcessNames,
			func(checkCtx context.Context) (harnessloop.RedTeamTurnOutput, bool, error) {
				conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID)
				if convErr != nil {
					return harnessloop.RedTeamTurnOutput{}, false, nil
				}
				turn, turnErr := store.LatestConversationTurn(checkCtx, conv.ID)
				if turnErr != nil || !turn.State.Terminal() {
					return harnessloop.RedTeamTurnOutput{}, false, nil
				}
				if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
					return harnessloop.RedTeamTurnOutput{}, false, errors.Errorf("RED_TEAM turn ended in state %s", turn.State)
				}
				snap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
				if loadErr != nil {
					return harnessloop.RedTeamTurnOutput{}, false, loadErr
				}
				var assistantText string
				for i := len(snap.Messages) - 1; i >= 0; i-- {
					if snap.Messages[i].Role == domain.MessageRoleAssistant && strings.TrimSpace(snap.Messages[i].Text) != "" {
						assistantText = snap.Messages[i].Text
						break
					}
				}
				out, pErr := parseHarnessRedTeamVerdict(assistantText)
				if pErr != nil {
					return harnessloop.RedTeamTurnOutput{}, false, pErr
				}
				if inv.SessionID != "" && daemonURL != "" && tokSecret != "" {
					_ = submitHarnessRedTeamVerdictHTTP(ctx, daemonURL, tokSecret, inv.SessionID, runID, inv.TargetRevision, string(rawManifestBytes), out)
				}
				return out, true, nil
			},
		)
	}
}

func parseHarnessRedTeamVerdict(text string) (harnessloop.RedTeamTurnOutput, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return harnessloop.RedTeamTurnOutput{}, errors.New("RED_TEAM hacker returned empty response")
	}
	for _, block := range slices.Backward(extractJSONBlocks(trimmed)) {
		var parsed harnessloop.RedTeamTurnOutput
		if err := json.Unmarshal([]byte(block), &parsed); err != nil {
			continue
		}
		st := strings.ToUpper(strings.TrimSpace(parsed.Status))
		switch st {
		case harnessloop.RedTeamStatusPass, "PASS", "QA_PASS":
			parsed.Status = harnessloop.RedTeamStatusPass
			return parsed, nil
		case harnessloop.RedTeamStatusFail, "FAIL", "QA_FAIL":
			parsed.Status = harnessloop.RedTeamStatusFail
			return parsed, nil
		}
	}
	return harnessloop.RedTeamTurnOutput{}, errors.New("RED_TEAM hacker response did not contain a valid JSON verdict")
}

func submitHarnessRedTeamVerdictHTTP(
	ctx context.Context,
	daemonURL, token string,
	sid domain.SessionID,
	runID, revision, attackSurfaceJSON string,
	verdict harnessloop.RedTeamTurnOutput,
) error {
	findings := make([]map[string]any, 0, len(verdict.Findings))
	for _, f := range verdict.Findings {
		findings = append(findings, map[string]any{
			"id":           f.ID,
			"acId":         cmp.Or(f.ID, "REDTEAM"),
			"guildId":      f.GuildID,
			"severity":     f.Severity,
			"scope":        f.Surface,
			"message":      f.Title,
			"evidence":     f.Description,
			"suggestion":   f.Suggestion,
			"attackVector": f.AttackVector,
			"pocSteps":     f.PoCSteps,
		})
	}
	body, err := json.Marshal(map[string]any{
		"runId":             runID,
		"expectedRevision":  revision,
		"status":            verdict.Status,
		"summary":           verdict.Summary,
		"attackSurfaceJson": attackSurfaceJSON,
		"findings":          findings,
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		strings.TrimRight(daemonURL, "/")+"/api/v1/sessions/"+string(sid)+"/harness-review/redteam-submit",
		bytes.NewReader(body),
	)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := (&http.Client{Timeout: 2 * time.Minute}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return stderrors.New(strings.TrimSpace(string(raw)))
	}
	return nil
}
