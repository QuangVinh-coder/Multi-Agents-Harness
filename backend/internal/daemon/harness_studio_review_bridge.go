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

		pol := resolveProjectStudioPolicy(ctx, store, inv.ProjectID)
		var workspacePath string
		if strings.EqualFold(strings.TrimSpace(pol.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease) {
			if proj, found, err := store.GetProject(ctx, string(inv.ProjectID)); err == nil && found {
				workspacePath = strings.TrimSpace(proj.Path)
			}
		}
		if workspacePath == "" && inv.RootSessionID != "" {
			if sess, found, err := store.GetSession(ctx, inv.RootSessionID); err == nil && found {
				workspacePath = strings.TrimSpace(sess.Metadata.WorkspacePath)
			}
		}
		if workspacePath == "" {
			if proj, found, err := store.GetProject(ctx, string(inv.ProjectID)); err == nil && found {
				workspacePath = strings.TrimSpace(proj.Path)
			}
		}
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
		reviewAnchorSID, anchorErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, inv.RootSessionID, "", provider+"-specqa-"+roundTag)
		if anchorErr != nil {
			return harnessloop.SpecQAOutput{}, fmt.Errorf("prepare SPEC_QA review session: %w", anchorErr)
		}
		reviewSessionID := "harness-specqa-" + string(reviewAnchorSID) + "-" + roundTag
		if _, recErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, reviewAnchorSID, reviewSessionID, provider+"-specqa-"+roundTag); recErr != nil {
			return harnessloop.SpecQAOutput{}, fmt.Errorf("persist SPEC_QA review record: %w", recErr)
		}

		packCtx := resolveDaemonPackPromptContext(ctx, store, inv.ProjectID, workspacePath, "", "")
		spec := reviewcore.LaunchSpec{
			RunID:           runID,
			BatchID:         cmp.Or(inv.BatchID, runID),
			ReviewSessionID: reviewSessionID,
			LaunchID:        launchID,
			WorkerID:        reviewAnchorSID,
			ProjectID:       inv.ProjectID,
			Harness:         rHarness,
			AgentConfig:     domain.AgentConfig{Model: model, Effort: effort},
			WorkspacePath:   workspacePath,
			TargetSHA:       baseRev,
			ReviewerRole:    reviewcore.ReviewerRoleSpecQA,
			PackContext:     packCtx,
			ProjectEnv:      buildReviewerGitAndTokenEnv(tokSecret),
			HarnessSpecQA: &reviewcore.HarnessSpecQASpec{
				SessionID:           inv.RootSessionID,
				ProjectID:           inv.ProjectID,
				BatchID:             inv.BatchID,
				RunID:               runID,
				VerificationProfile: pol.VerificationProfile,
				TaskTitle:           "Phase 2 Shift-Left Quality Contract",
				TaskPrompt:          inv.Brief,
				AllowedFiles:        summarizeSpecQAAllowedFiles(inv.DAGNodes),
				ExperienceMemories:  expMems,
				PackContext:         packCtx,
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

func summarizeSpecQAAllowedFiles(nodes []sqlitestore.HarnessProductionDAGNode) string {
	collect := func(phase3Only bool) []string {
		seen := make(map[string]struct{}, len(nodes))
		out := make([]string, 0, len(nodes))
		for _, n := range nodes {
			if phase3Only && n.PhaseNo != sqlitestore.HarnessDAGPhaseNoSpecialistExec {
				continue
			}
			scope := strings.TrimSpace(strings.ReplaceAll(n.AllowedFilesScope, "`", ""))
			if scope == "" || strings.EqualFold(scope, "READ_ONLY") {
				continue
			}
			entry := scope
			if title := strings.TrimSpace(strings.ReplaceAll(n.Title, "`", "")); title != "" {
				entry = fmt.Sprintf("%s (%s)", scope, title)
			}
			if _, dup := seen[entry]; dup {
				continue
			}
			seen[entry] = struct{}{}
			out = append(out, entry)
		}
		return out
	}
	entries := collect(true)
	if len(entries) == 0 {
		entries = collect(false)
	}
	return strings.Join(entries, "; ")
}

func parseHarnessSpecQAContract(text, provider, model string) (harnessloop.SpecQAOutput, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return harnessloop.SpecQAOutput{}, errors.New("SPEC_QA returned empty response")
	}
	type rawContract struct {
		ID                 string                                   `json:"id"`
		NormalizedBrief    string                                   `json:"normalizedBrief"`
		AcceptanceCriteria []sqlitestore.HarnessAcceptanceCriterion `json:"acceptanceCriteria"`
		Criteria           []sqlitestore.HarnessAcceptanceCriterion `json:"criteria"`
		Rubric             json.RawMessage                          `json:"rubric"`
		InterfaceContracts json.RawMessage                          `json:"interfaceContracts"`
		ImpactAudit        json.RawMessage                          `json:"impactAudit"`
	}
	for _, block := range slices.Backward(extractJSONBlocks(trimmed)) {
		var parsed rawContract
		if err := json.Unmarshal([]byte(block), &parsed); err != nil {
			continue
		}
		criteria := parsed.AcceptanceCriteria
		if len(criteria) == 0 {
			criteria = parsed.Criteria
		}
		if len(criteria) == 0 {
			continue
		}
		iface := mergeSpecQAImpactAudit(
			normalizeSpecQAObjectOrArrayJSON(parsed.InterfaceContracts, "contracts"),
			parsed.ImpactAudit,
		)
		return harnessloop.SpecQAOutput{
			ContractID:         strings.TrimSpace(parsed.ID),
			NormalizedBrief:    strings.TrimSpace(parsed.NormalizedBrief),
			AcceptanceCriteria: criteria,
			Rubric:             normalizeSpecQARubricJSON(parsed.Rubric),
			InterfaceContracts: iface,
			ArchitectProvider:  provider,
			ArchitectModel:     model,
		}, nil
	}
	return harnessloop.SpecQAOutput{}, errors.New("SPEC_QA response did not contain a valid QualityContract JSON object")
}

func mergeSpecQAImpactAudit(iface map[string]any, topLevelRaw json.RawMessage) map[string]any {
	if iface == nil {
		iface = map[string]any{}
	}
	nestedAudit := harnessloop.NormalizeContractImpactAudit(iface["impactAudit"])
	var topAudit *harnessloop.ContractImpactAudit
	if trimmed := bytes.TrimSpace(topLevelRaw); len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null")) {
		var rawObj any
		if err := json.Unmarshal(trimmed, &rawObj); err == nil {
			topAudit = harnessloop.NormalizeContractImpactAudit(rawObj)
		}
	}
	merged := mergeContractImpactAudits(nestedAudit, topAudit)
	if merged != nil {
		iface["impactAudit"] = merged.ToMap()
	}
	return iface
}

func mergeContractImpactAudits(base, extra *harnessloop.ContractImpactAudit) *harnessloop.ContractImpactAudit {
	if base == nil {
		return extra
	}
	if extra == nil {
		return base
	}
	mergeList := func(a, b []string) []string {
		seen := make(map[string]struct{}, len(a)+len(b))
		out := make([]string, 0, len(a)+len(b))
		for _, list := range [][]string{a, b} {
			for _, item := range list {
				if s := strings.TrimSpace(item); s != "" {
					if _, dup := seen[s]; !dup {
						seen[s] = struct{}{}
						out = append(out, s)
					}
				}
			}
		}
		return out
	}
	merged := &harnessloop.ContractImpactAudit{
		BlastRadiusCallers:    mergeList(base.BlastRadiusCallers, extra.BlastRadiusCallers),
		Hazards:               mergeList(base.Hazards, extra.Hazards),
		ForbiddenTouches:      mergeList(base.ForbiddenTouches, extra.ForbiddenTouches),
		RegressionTests:       mergeList(base.RegressionTests, extra.RegressionTests),
		HarnessPrecedenceNote: cmp.Or(strings.TrimSpace(extra.HarnessPrecedenceNote), strings.TrimSpace(base.HarnessPrecedenceNote)),
	}
	if !merged.HasEntries() {
		return nil
	}
	return merged
}

func normalizeSpecQARubricJSON(raw json.RawMessage) map[string]any {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return map[string]any{}
	}
	var obj map[string]any
	if err := json.Unmarshal(trimmed, &obj); err == nil && obj != nil {
		return obj
	}
	var arr []any
	if err := json.Unmarshal(trimmed, &arr); err == nil {
		out := make(map[string]any, len(arr))
		for i, item := range arr {
			if m, ok := item.(map[string]any); ok {
				dim, _ := m["dimension"].(string)
				if strings.TrimSpace(dim) == "" {
					dim, _ = m["name"].(string)
				}
				if strings.TrimSpace(dim) == "" {
					dim, _ = m["id"].(string)
				}
				key := strings.TrimSpace(dim)
				if key == "" {
					key = fmt.Sprintf("dimension_%d", i+1)
				}
				out[key] = m
			} else {
				out[fmt.Sprintf("criterion_%d", i+1)] = item
			}
		}
		return out
	}
	return map[string]any{}
}

func normalizeSpecQAObjectOrArrayJSON(raw json.RawMessage, arrayKey string) map[string]any {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return map[string]any{}
	}
	var obj map[string]any
	if err := json.Unmarshal(trimmed, &obj); err == nil && obj != nil {
		return obj
	}
	var arr []any
	if err := json.Unmarshal(trimmed, &arr); err == nil {
		return map[string]any{arrayKey: arr}
	}
	return map[string]any{}
}

func ensureStudioReviewRecord(
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	preferredSessionID domain.SessionID,
	reviewSessionID string,
	harnessLabel string,
) (domain.SessionID, error) {
	if store == nil {
		return preferredSessionID, nil
	}
	anchorSID := domain.SessionID(strings.TrimSpace(string(preferredSessionID)))
	if anchorSID != "" {
		if _, found, err := store.GetSession(ctx, anchorSID); err != nil || !found {
			anchorSID = ""
		}
	}
	if anchorSID == "" && projectID != "" {
		if sessions, err := store.ListSessions(ctx, projectID); err == nil {
			for _, sess := range sessions {
				if !sess.IsTerminated && sess.Kind == domain.KindOrchestrator {
					anchorSID = sess.ID
					break
				}
			}
			if anchorSID == "" {
				for _, sess := range sessions {
					if !sess.IsTerminated {
						anchorSID = sess.ID
						break
					}
				}
			}
			if anchorSID == "" && len(sessions) > 0 {
				anchorSID = sessions[0].ID
			}
		}
	}
	if anchorSID == "" {
		return "", fmt.Errorf("no registered session found in project %s to anchor reviewer conversation", projectID)
	}
	if strings.TrimSpace(reviewSessionID) != "" {
		now := time.Now().UTC()
		if err := store.UpsertReview(ctx, domain.Review{
			ID:        strings.TrimSpace(reviewSessionID),
			SessionID: anchorSID,
			ProjectID: projectID,
			Harness:   domain.ReviewerHarness(strings.TrimSpace(harnessLabel)),
			CreatedAt: now,
			UpdatedAt: now,
		}); err != nil {
			return "", fmt.Errorf("upsert review %s for session %s: %w", reviewSessionID, anchorSID, err)
		}
	}
	return anchorSID, nil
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
		reviewAnchorSID, anchorErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, inv.SessionID, "", string(rHarness)+"-redteam-"+roundTag)
		if anchorErr != nil {
			return harnessloop.RedTeamTurnOutput{}, fmt.Errorf("prepare RED_TEAM review session: %w", anchorErr)
		}
		reviewSessionID := "harness-redteam-" + string(reviewAnchorSID) + "-" + roundTag
		if _, recErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, reviewAnchorSID, reviewSessionID, string(rHarness)+"-redteam-"+roundTag); recErr != nil {
			return harnessloop.RedTeamTurnOutput{}, fmt.Errorf("persist RED_TEAM review record: %w", recErr)
		}

		packCtx := resolveDaemonPackPromptContext(ctx, store, inv.ProjectID, projectWorkspaceRoot, sqlitestore.HarnessGuildQAPerfRedTeam, "")
		// Strictly isolated LaunchSpec: WorkingDir is inv.SandboxDir (SurfaceManifest.json ONLY);
		// QualityContract, DiffFiles, and EvidenceArtifacts are explicitly nil!
		spec := reviewcore.LaunchSpec{
			RunID:           runID,
			BatchID:         cmp.Or(inv.BatchID, runID+"-"+strconv.Itoa(inv.RoundNo)),
			ReviewSessionID: reviewSessionID,
			LaunchID:        launchID,
			WorkerID:        reviewAnchorSID,
			ProjectID:       inv.ProjectID,
			Harness:         rHarness,
			AgentConfig:     domain.AgentConfig{Model: strings.TrimSpace(inv.HackerModel)},
			WorkspacePath:   inv.SandboxDir,
			TargetSHA:       inv.TargetRevision,
			ReviewerRole:    reviewcore.ReviewerRoleRedTeam,
			SurfaceManifest: surfaceSpec,
			PackContext:     packCtx,
			ProjectEnv:      buildReviewerGitAndTokenEnv(tokSecret),
			HarnessRedTeam: &reviewcore.HarnessRedTeamSpec{
				SessionID:           inv.SessionID,
				ProjectID:           inv.ProjectID,
				BatchID:             inv.BatchID,
				RunID:               runID,
				RoundNo:             inv.RoundNo,
				VerificationProfile: pol.VerificationProfile,
				ExpectedRevision:    inv.TargetRevision,
				SurfaceManifest:     surfaceSpec,
				PackContext:         packCtx,
				DaemonURL:           daemonURL,
				AccessToken:         tokSecret,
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
	type rawFinding struct {
		ID              string   `json:"id,omitempty"`
		GuildID         string   `json:"guildId,omitempty"`
		Severity        string   `json:"severity,omitempty"`
		Surface         string   `json:"surface,omitempty"`
		Title           string   `json:"title,omitempty"`
		Message         string   `json:"message,omitempty"`
		Description     string   `json:"description,omitempty"`
		Evidence        string   `json:"evidence,omitempty"`
		Suggestion      string   `json:"suggestion,omitempty"`
		AttackVector    string   `json:"attackVector,omitempty"`
		PoCSteps        []string `json:"pocSteps,omitempty"`
		PoCArtifactPath string   `json:"pocArtifactPath,omitempty"`
		PoCSHA256       string   `json:"pocSha256,omitempty"`
		Reproducible    *bool    `json:"reproducible,omitempty"`
	}
	type rawVerdict struct {
		Status   string       `json:"status"`
		Summary  string       `json:"summary"`
		Findings []rawFinding `json:"findings,omitempty"`
	}
	for _, block := range slices.Backward(extractJSONBlocks(trimmed)) {
		var raw rawVerdict
		if err := json.Unmarshal([]byte(block), &raw); err != nil {
			continue
		}
		st := strings.ToUpper(strings.TrimSpace(raw.Status))
		var normStatus string
		switch st {
		case harnessloop.RedTeamStatusPass, "PASS", "QA_PASS":
			normStatus = harnessloop.RedTeamStatusPass
		case harnessloop.RedTeamStatusFail, "FAIL", "QA_FAIL":
			normStatus = harnessloop.RedTeamStatusFail
		case "REDTEAM_BLOCKED", "BLOCKED":
			reason := strings.TrimSpace(raw.Summary)
			if reason == "" {
				reason = "black-box red-team probes could not execute"
			}
			return harnessloop.RedTeamTurnOutput{}, errors.Errorf("RED_TEAM blocked: %s", reason)
		default:
			continue
		}
		findings := make([]harnessloop.RedTeamRawFinding, 0, len(raw.Findings))
		for _, rf := range raw.Findings {
			findings = append(findings, harnessloop.RedTeamRawFinding{
				ID:              rf.ID,
				GuildID:         rf.GuildID,
				Severity:        rf.Severity,
				Surface:         rf.Surface,
				Title:           cmp.Or(strings.TrimSpace(rf.Title), strings.TrimSpace(rf.Message)),
				Description:     cmp.Or(strings.TrimSpace(rf.Description), strings.TrimSpace(rf.Evidence)),
				Suggestion:      rf.Suggestion,
				AttackVector:    rf.AttackVector,
				PoCSteps:        rf.PoCSteps,
				PoCArtifactPath: rf.PoCArtifactPath,
				PoCSHA256:       rf.PoCSHA256,
				Reproducible:    rf.Reproducible,
			})
		}
		return harnessloop.RedTeamTurnOutput{
			Status:   normStatus,
			Summary:  raw.Summary,
			Findings: findings,
		}, nil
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
