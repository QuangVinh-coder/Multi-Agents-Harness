package daemon

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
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

// buildHarnessSpecQAFn launches one read-only reviewer for the batch and accepts
// a submitted contract or a complete reply from that reviewer's main turn.
// WARNING: Each attempt gets a separate session and submit credential. The phase owns retries.
// WARNING: A provider helper can finish before its parent or continue after it.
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
		configuration, configurationError := store.ResolveRoleConfig(ctx, string(inv.ProjectID), string(inv.RootSessionID), "TESTER")
		if configurationError == nil {
			provider = cmp.Or(provider, strings.TrimSpace(configuration.Provider))
			if strings.EqualFold(provider, configuration.Provider) {
				model = cmp.Or(model, strings.TrimSpace(configuration.Model))
				if model == configuration.Model {
					effort = strings.TrimSpace(configuration.Effort)
				}
			} else {
				for _, fallback := range configuration.Fallbacks {
					endpoint, fallbackEffort, valid := harnessloop.ParseFallbackRoleEndpoint(fallback, configuration.Provider)
					if valid && strings.EqualFold(provider, endpoint.Provider) && model == endpoint.Model {
						effort = fallbackEffort
						break
					}
				}
			}
		}
		if provider == "" {
			return harnessloop.SpecQAOutput{}, errors.New("SPEC_QA provider is not configured")
		}
		rHarness := domain.ReviewerHarness(provider)
		if roChecker == nil {
			return harnessloop.SpecQAOutput{}, errors.New("SPEC_QA read-only enforcement unavailable")
		}
		permissionError := roChecker.CheckReadOnly(rHarness)
		if permissionError != nil {
			return harnessloop.SpecQAOutput{}, permissionError
		}

		pol := resolveProjectStudioPolicy(ctx, store, inv.ProjectID)
		// The contract is written for the project folder: the tasks work there and the later phases test it. An orchestrator
		// from an older version may still live in a copy, where the uncommitted files of the project are missing.
		workspacePath := strings.TrimSpace(inv.WorkspaceRoot)
		if workspacePath == "" {
			project, found, readError := store.GetProject(ctx, string(inv.ProjectID))
			if readError == nil && found {
				workspacePath = strings.TrimSpace(project.Path)
			}
		}
		if workspacePath == "" && inv.RootSessionID != "" {
			if sess, found, err := store.GetSession(ctx, inv.RootSessionID); err == nil && found {
				workspacePath = strings.TrimSpace(sess.Metadata.WorkspacePath)
			}
		}
		baseRev := "HEAD"
		if workspacePath != "" {
			ignoreGlobs := harnessloop.EffectiveIgnoreGlobs(workspacePath, pol, inv.PackID)
			if rev, _, rErr := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, workspacePath, ignoreGlobs); rErr == nil && rev != "" {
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
			return harnessloop.SpecQAOutput{}, errors.Errorf("prepare SPEC_QA review session: %w", anchorErr)
		}
		reviewSessionID := "harness-specqa-" + string(reviewAnchorSID) + "-" + roundTag
		if _, recErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, reviewAnchorSID, reviewSessionID, provider+"-specqa-"+roundTag); recErr != nil {
			return harnessloop.SpecQAOutput{}, errors.Errorf("persist SPEC_QA review record: %w", recErr)
		}

		contractScope := harnessloop.ResolveContractScope(workspacePath, pol, inv.PackID, inv.DAGNodes, true)
		if contractScope.ActivePack == nil {
			return harnessloop.SpecQAOutput{}, errors.New("the selected contract pack is unavailable")
		}
		packContext := resolveDaemonPackPromptContext(ctx, store, inv.ProjectID, workspacePath, "", inv.PackID)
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
			PackContext:     packContext,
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
				PlannedTasks:        contractScope.PlannedTasks(),
				ExperienceMemories:  expMems,
				PackContext:         packContext,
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
					if locked, lErr := store.GetLatestHarnessQualityContractForBatch(checkCtx, inv.ProjectID, inv.BatchID); lErr == nil && locked.ID != "" && !locked.LockedAt.IsZero() {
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
					return harnessloop.SpecQAOutput{}, false, nil //nolint:nilerr // polling retries until the review conversation is created
				}
				turn, turnErr := store.LatestMainConversationTurn(checkCtx, conv.ID)
				if turnErr != nil || !turn.State.Terminal() {
					return harnessloop.SpecQAOutput{}, false, nil //nolint:nilerr // polling retries until the main turn settles
				}
				if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
					if strings.Contains(turn.ErrorMessage, "HARNESS_PRE_CONTRACT_WORKSPACE_MUTATED") {
						return harnessloop.SpecQAOutput{}, false, harnessloop.ErrPreContractWorkspaceMutated
					}
					if turn.State == domain.TurnStateFailed && harnessloop.IsTransientHarnessError(errors.New(turn.ErrorMessage)) {
						return harnessloop.SpecQAOutput{}, false, errors.Errorf("%w: transient reviewer failure", harnessloop.ErrSpecQAContractMissing)
					}
					return harnessloop.SpecQAOutput{}, false, errors.Errorf("SPEC_QA turn ended in state %s", turn.State)
				}
				snap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
				if loadErr != nil {
					return harnessloop.SpecQAOutput{}, false, loadErr
				}
				assistantText := mainTurnAssistantReply(snap.Messages, turn.ID)
				parsed, pErr := parseHarnessSpecQAContract(assistantText, provider, model)
				if pErr != nil {
					return harnessloop.SpecQAOutput{}, false, pErr
				}
				return parsed, true, nil
			},
		)
	}
}

// summarizeSpecQAAllowedFiles lists writable scopes for scheduled specialists.
// Read-only phases and skipped tasks cannot own implementation work.
func summarizeSpecQAAllowedFiles(nodes []sqlitestore.HarnessProductionDAGNode) string {
	seen := make(map[string]bool, len(nodes))
	entries := make([]string, 0, len(nodes))
	for _, node := range nodes {
		if node.PhaseNo != sqlitestore.HarnessDAGPhaseNoSpecialistExec || strings.EqualFold(strings.TrimSpace(node.Status), sqlitestore.HarnessDAGNodeSkipped) {
			continue
		}
		scope := strings.TrimSpace(strings.ReplaceAll(node.AllowedFilesScope, "`", ""))
		if scope == "" || strings.EqualFold(scope, "READ_ONLY") {
			continue
		}
		entry := scope
		title := strings.TrimSpace(strings.ReplaceAll(node.Title, "`", ""))
		if title != "" {
			entry = fmt.Sprintf("%s (%s)", scope, title)
		}
		if !seen[entry] {
			seen[entry] = true
			entries = append(entries, entry)
		}
	}
	return strings.Join(entries, "; ")
}

// parseHarnessSpecQAContract accepts a complete inline contract when no submission arrived.
// WARNING: A refused submission due to workspace changes must stop the phase even if
// the explanation also contains JSON or the provider calls the failure temporary.
func parseHarnessSpecQAContract(text, provider, model string) (harnessloop.SpecQAOutput, error) {
	trimmed := strings.TrimSpace(text)
	if strings.Contains(trimmed, "HARNESS_PRE_CONTRACT_WORKSPACE_MUTATED") {
		return harnessloop.SpecQAOutput{}, harnessloop.ErrPreContractWorkspaceMutated
	}
	if trimmed == "" {
		return harnessloop.SpecQAOutput{}, errors.Errorf("%w: SPEC_QA returned empty response", harnessloop.ErrSpecQAContractMissing)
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
	return harnessloop.SpecQAOutput{}, errors.Errorf("%w: SPEC_QA response did not contain a valid QualityContract JSON object", harnessloop.ErrSpecQAContractMissing)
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
