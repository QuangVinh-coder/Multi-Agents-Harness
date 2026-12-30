package daemon

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

var unity3DStudioRealAppExts = map[string]bool{
	".cs":          true,
	".shader":      true,
	".hlsl":        true,
	".cginc":       true,
	".compute":     true,
	".shadergraph": true,
	".unity":       true,
	".prefab":      true,
	".mat":         true,
	".fbx":         true,
	".glb":         true,
	".gltf":        true,
	".blend":       true,
	".wav":         true,
	".ogg":         true,
	".sql":         true,
}

func isUnity3DStudioLocalizationJSON(file string) bool {
	lf := strings.ToLower(filepath.ToSlash(strings.TrimSpace(file)))
	if !strings.HasSuffix(lf, ".json") {
		return false
	}
	base := filepath.Base(lf)
	switch base {
	case "package.json", "package-lock.json", "tsconfig.json", "manifest.json", "packages-lock.json":
		return false
	}
	for _, marker := range []string{
		"l10n",
		"localiz",
		"locale",
		"i18n",
		"/loc/",
		"loc_",
		"_loc.",
		"lang",
		"strings",
		"translation",
		"dialogue",
		"streamingassets/",
	} {
		if strings.Contains(lf, marker) {
			return true
		}
	}
	return false
}

func isUnity3DStudioRealAppFile(file string) bool {
	trimmed := strings.TrimSpace(file)
	if trimmed == "" {
		return false
	}
	ext := strings.ToLower(filepath.Ext(trimmed))
	if unity3DStudioRealAppExts[ext] {
		return true
	}
	return isUnity3DStudioLocalizationJSON(trimmed)
}

func needsRealAppForProfile(verificationProfile string, changedFiles []string) bool {
	profile := strings.ToLower(strings.TrimSpace(verificationProfile))
	switch profile {
	case sqlitestore.HarnessVerificationProfileUnity3DStudio:
		for _, f := range changedFiles {
			if isUnity3DStudioRealAppFile(f) {
				return true
			}
		}
		return false
	case sqlitestore.HarnessVerificationProfileWeb:
		for _, f := range changedFiles {
			lf := strings.ToLower(filepath.ToSlash(strings.TrimSpace(f)))
			ext := filepath.Ext(lf)
			if strings.Contains(lf, "frontend/") ||
				ext == ".tsx" || ext == ".ts" || ext == ".jsx" || ext == ".js" ||
				ext == ".vue" || ext == ".svelte" || ext == ".css" || ext == ".html" ||
				strings.HasPrefix(lf, "controllers/") || strings.Contains(lf, "/controllers/") ||
				strings.HasPrefix(lf, "service/") || strings.Contains(lf, "/service/") {
				return true
			}
		}
		return false
	case sqlitestore.HarnessVerificationProfileGoDaemon:
		for _, f := range changedFiles {
			lf := strings.ToLower(filepath.ToSlash(strings.TrimSpace(f)))
			ext := filepath.Ext(lf)
			if strings.Contains(lf, "frontend/") || ext == ".tsx" || ext == ".ts" ||
				strings.HasPrefix(lf, "controllers/") || strings.Contains(lf, "/controllers/") ||
				strings.HasPrefix(lf, "service/") || strings.Contains(lf, "/service/") ||
				strings.Contains(lf, "/daemon/") || strings.HasPrefix(lf, "daemon/") ||
				strings.Contains(lf, "/httpd/") || strings.HasPrefix(lf, "httpd/") ||
				strings.Contains(lf, "/harnessloop/") || strings.HasPrefix(lf, "harnessloop/") ||
				strings.Contains(lf, "/cmd/") || strings.HasPrefix(lf, "cmd/") {
				return true
			}
		}
		return false
	default:
		for _, f := range changedFiles {
			lf := strings.ToLower(filepath.ToSlash(strings.TrimSpace(f)))
			if strings.Contains(lf, "frontend/") || strings.HasSuffix(lf, ".tsx") || strings.HasSuffix(lf, ".ts") ||
				strings.HasPrefix(lf, "controllers/") || strings.Contains(lf, "/controllers/") ||
				strings.HasPrefix(lf, "service/") || strings.Contains(lf, "/service/") {
				return true
			}
		}
		return false
	}
}

// resolveProjectStudioPolicy loads a project's Harness studio policy (or defaults when unset), resolves its effective
// WorkspaceMode for single-repo projects, and expands EffectiveIgnoreGlobs so diffs, contract checks, stale watching,
// and live verification all evaluate the same set of workspace files.
//
// WARNING: Resolve WorkspaceMode before calling EffectiveIgnoreGlobs; the local lease file is ignored only for in-place
// runs, so swapping this order causes false worktree revision drift between phases.
func resolveProjectStudioPolicy(ctx context.Context, store *sqlite.Store, projectID domain.ProjectID) sqlitestore.HarnessProjectPolicy {
	pol := sqlitestore.DefaultHarnessProjectPolicy(projectID)
	if store == nil || strings.TrimSpace(string(projectID)) == "" {
		pol.IgnoreGlobs = effectiveStudioIgnoreGlobs(pol)
		return pol
	}
	loadedPolicy, policyError := store.GetHarnessProjectPolicy(ctx, projectID)
	if policyError == nil {
		pol = loadedPolicy
	}
	project, found, readError := store.GetProject(ctx, string(projectID))
	if readError == nil && found && project.Kind.WithDefault() == domain.ProjectKindSingleRepo {
		pol.WorkspaceMode = harnessloop.LeaseModeIn(ctx, project, project.Path, pol)
	}
	pol.IgnoreGlobs = harnessloop.EffectiveIgnoreGlobs(project.Path, pol, "")
	return pol
}

// resolveHarnessQualityContractSpecForGuild finds the session's locked contract
// for review or repair, including workers whose grant has not yet been stamped.
func resolveHarnessQualityContractSpecForGuild(
	requestContext context.Context, database *sqlite.Store, projectID domain.ProjectID,
	sessionID domain.SessionID, explicitContractID string, grant sqlitestore.HarnessGrant,
	worktreePath, guildID string,
) *reviewcore.QualityContractSpec {
	if database == nil {
		return nil
	}
	guildID = cmp.Or(strings.TrimSpace(guildID), strings.TrimSpace(grant.GuildID))
	var batchID string
	if sessionID != "" {
		node, nodeError := database.GetHarnessProductionDAGNodeBySession(requestContext, sessionID)
		if nodeError == nil && node.ProjectID == projectID {
			batchID = node.BatchID
			guildID = cmp.Or(guildID, node.GuildID)
		}
	}
	var qualityContract sqlitestore.HarnessQualityContract
	contractIDs := []string{explicitContractID, grant.QualityContractID}
	if sessionID != "" {
		snapshot, readError := database.GetHarnessReviewSnapshot(requestContext, sessionID)
		if readError == nil {
			contractIDs = append(contractIDs, snapshot.State.QualityContractID)
		}
	}
	for _, contractID := range contractIDs {
		if strings.TrimSpace(contractID) == "" {
			continue
		}
		loaded, readError := database.GetHarnessQualityContract(requestContext, strings.TrimSpace(contractID))
		if readError == nil && loaded.ProjectID == projectID {
			qualityContract = loaded
			break
		}
	}
	if qualityContract.ID == "" && projectID != "" {
		if batchID != "" {
			loadedContract, readError := database.GetLatestHarnessQualityContractForBatch(requestContext, projectID, batchID)
			if readError == nil {
				qualityContract = loadedContract
			}
		} else {
			loadedContract, readError := database.GetLatestHarnessQualityContractForProject(requestContext, projectID)
			if readError == nil {
				qualityContract = loadedContract
			}
		}
	}
	if qualityContract.ID == "" {
		return nil
	}
	policy := resolveProjectStudioPolicy(requestContext, database, projectID)
	workspaceRoot := strings.TrimSpace(worktreePath)
	if workspaceRoot == "" && projectID != "" {
		project, projectFound, projectError := database.GetProject(requestContext, string(projectID))
		if projectError == nil && projectFound {
			workspaceRoot = strings.TrimSpace(project.Path)
		}
	}
	var requestedPackID string
	if qualityContract.BatchID != "" {
		run, readError := database.GetHarnessUnifiedRun(requestContext, qualityContract.BatchID)
		if readError == nil && run.ProjectID == projectID {
			requestedPackID = run.PackID
		}
	}
	// WARNING: Keep activePack nil when resolution fails; an empty non-nil pack
	// would reject every guild lookup instead of falling back cleanly.
	var activePack *packs.DomainPack
	loadedPack, packFound := harnessloop.ResolveActiveDomainPack(workspaceRoot, policy, requestedPackID)
	if packFound {
		activePack = &loadedPack
	}
	return toReviewQualityContractSpecForGuild(qualityContract, activePack, guildID)
}

// repairCriteriaPrompt restores the original checks after a failed review,
// including when the replacement worker starts with no conversation history.
func repairCriteriaPrompt(contract *reviewcore.QualityContractSpec) string {
	if contract == nil || len(contract.Criteria) == 0 {
		return ""
	}
	return "### Shift-Left QualityContract Acceptance Criteria\n" + reviewcore.FormatAcceptanceCriteria(contract.Criteria)
}

// toReviewQualityContractSpecForGuild limits grading to the same criteria the worker received.
func toReviewQualityContractSpecForGuild(contract sqlitestore.HarnessQualityContract, activePack *packs.DomainPack, guildID string) *reviewcore.QualityContractSpec {
	contract.AcceptanceCriteria = harnessloop.FilterAcceptanceCriteriaForGuild(activePack, contract.AcceptanceCriteria, guildID)
	if strings.TrimSpace(guildID) != "" {
		// WARNING: An empty selection otherwise falls back to the raw JSON of every guild.
		contract.AcceptanceCriteriaJSON = ""
	}
	return toReviewQualityContractSpec(contract)
}

// toReviewQualityContractSpec preserves the supplied criteria and rubric.
// Integrated review passes the complete contract to grade the entire batch.
func toReviewQualityContractSpec(qc sqlitestore.HarnessQualityContract) *reviewcore.QualityContractSpec {
	criteria := harnessloop.ReviewAcceptanceCriteria(qc.AcceptanceCriteria)
	var rubricSpecs []reviewcore.RubricCriterionSpec
	for dim, rawVal := range qc.Rubric {
		spec := reviewcore.RubricCriterionSpec{Dimension: dim}
		switch v := rawVal.(type) {
		case string:
			spec.Description = v
		case float64:
			spec.Weight = v
		case map[string]any:
			if d, ok := v["description"].(string); ok {
				spec.Description = d
			}
			if w, ok := v["weight"].(float64); ok {
				spec.Weight = w
			}
			if p, ok := v["passThreshold"].(string); ok {
				spec.PassThreshold = p
			}
		}
		rubricSpecs = append(rubricSpecs, spec)
	}
	slices.SortFunc(rubricSpecs, func(a, b reviewcore.RubricCriterionSpec) int {
		return strings.Compare(a.Dimension, b.Dimension)
	})
	return &reviewcore.QualityContractSpec{
		ID:                     qc.ID,
		NormalizedBrief:        qc.NormalizedBrief,
		Criteria:               criteria,
		Rubric:                 rubricSpecs,
		AcceptanceCriteriaJSON: qc.AcceptanceCriteriaJSON,
		RubricJSON:             qc.RubricJSON,
		InterfaceContractsJSON: qc.InterfaceContractsJSON,
	}
}

func resolveHarnessEvidenceArtifactSpecs(
	ctx context.Context,
	store *sqlite.Store,
	sessionID domain.SessionID,
	runID, revision string,
) []reviewcore.EvidenceArtifactSpec {
	if store == nil || sessionID == "" {
		return nil
	}
	rev := strings.TrimSpace(revision)
	var collected []sqlitestore.HarnessEvidenceArtifact
	seen := map[string]bool{}
	addArts := func(list []sqlitestore.HarnessEvidenceArtifact, filterRev bool) {
		for _, a := range list {
			if filterRev && rev != "" && strings.TrimSpace(a.VerifiedRevision) != "" && a.VerifiedRevision != rev {
				continue
			}
			if seen[a.ID] {
				continue
			}
			seen[a.ID] = true
			collected = append(collected, a)
		}
	}
	if arts, err := store.ListHarnessEvidenceArtifactsForSession(ctx, sessionID, rev); err == nil {
		addArts(arts, false)
	}
	if strings.TrimSpace(runID) != "" {
		if arts, err := store.ListHarnessEvidenceArtifactsForRun(ctx, sessionID, strings.TrimSpace(runID)); err == nil {
			addArts(arts, true)
		}
	}
	if len(collected) == 0 {
		return nil
	}
	out := make([]reviewcore.EvidenceArtifactSpec, 0, len(collected))
	for _, a := range collected {
		metricsJSON := strings.TrimSpace(a.MetricsJSON)
		if metricsJSON == "" && len(a.Metrics) > 0 {
			if raw, err := json.Marshal(a.Metrics); err == nil {
				metricsJSON = string(raw)
			}
		}
		out = append(out, reviewcore.EvidenceArtifactSpec{
			ID:               a.ID,
			ACID:             a.ACID,
			GuildID:          a.GuildID,
			Kind:             a.Kind,
			Producer:         a.Producer,
			FilePath:         a.FilePath,
			SHA256:           a.SHA256,
			MIMEType:         a.MimeType,
			MetricsJSON:      metricsJSON,
			VerifiedRevision: a.VerifiedRevision,
		})
	}
	return out
}

func buildHarnessStructuredDiffForPrompt(
	ctx context.Context,
	worktreePath, baseRev string,
	ignoreGlobs []string,
) (string, []reviewcore.DiffFileSpec) {
	if strings.TrimSpace(worktreePath) == "" {
		return "", nil
	}
	baseRev, changed, err := harnessloop.ChangesForReview(ctx, worktreePath, baseRev, ignoreGlobs)
	if err != nil {
		return "", nil
	}
	if len(changed) == 0 {
		return "CLEAN (0 changed files vs base revision)", nil
	}
	return reviewcore.BuildWorktreeStructuredDiff(ctx, worktreePath, baseRev, changed)
}

func buildHarnessCheckInteractiveFn(
	store *sqlite.Store,
	sessionSvc controllers.SessionService,
) func(ctx context.Context, sessionID domain.SessionID) (bool, string) {
	return func(ctx context.Context, sid domain.SessionID) (bool, string) {
		if store == nil || sid == "" {
			return false, ""
		}
		var projectID domain.ProjectID
		var sess domain.SessionRecord
		var hasSess bool
		if s, found, err := store.GetSession(ctx, sid); err == nil && found {
			sess = s
			hasSess = true
			projectID = s.ProjectID
		}
		pol := resolveProjectStudioPolicy(ctx, store, projectID)
		isZeroTouch := strings.EqualFold(pol.AutonomyMode, sqlitestore.HarnessAutonomyZeroTouchDevLease)

		if conv, err := store.ConversationForSession(ctx, sid); err == nil && conv.ID != "" {
			if pending, pErr := store.HasPendingConversationInteractions(ctx, conv.ID); pErr == nil && pending && isZeroTouch {
				return true, fmt.Sprintf("session %s conversation %s has pending interactive approval/input under ZERO_TOUCH_DEV_LEASE", sid, conv.ID)
			}
		}
		if sessionSvc != nil {
			if live, err := sessionSvc.Get(ctx, sid); err == nil {
				if live.Activity.State == domain.ActivityBlocked {
					return true, fmt.Sprintf("session %s entered blocked state requiring input", sid)
				}
				if live.Activity.State.NeedsInput() && isZeroTouch {
					return true, fmt.Sprintf("session %s entered %s under ZERO_TOUCH_DEV_LEASE", sid, live.Activity.State)
				}
			}
		} else if hasSess {
			if sess.Activity.State == domain.ActivityBlocked {
				return true, fmt.Sprintf("session %s entered blocked state requiring input", sid)
			}
			if sess.Activity.State.NeedsInput() && isZeroTouch {
				return true, fmt.Sprintf("session %s entered %s under ZERO_TOUCH_DEV_LEASE", sid, sess.Activity.State)
			}
		}
		return false, ""
	}
}

// waitForReviewerTurnWithWatchdog polls a headless reviewer session under profile-aware wall-time and stall limits
// until checkVerdict produces a final verdict, the reviewer asks for interactive input (failing with ErrTurnNeedsInput),
// or the reviewer exits early without a verdict.
//
// WARNING: Liveness probes must track only app-dispatched main-turn progress and active child processes; a provider
// helper sub-turn can finish before its parent or keep running after it and must neither settle nor falsely keep alive
// a stalled reviewer.
func waitForReviewerTurnWithWatchdog[T any](
	ctx context.Context,
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	reviewSessionID string,
	res reviewcore.LaunchResult,
	workspacePath string,
	verificationProfile string,
	watchdogRole string,
	activeProcessNames []string,
	checkVerdict func(checkCtx context.Context) (T, bool, error),
) (T, error) {
	var zero T
	cfg := harnessloop.ProfileWatchdogConfig(verificationProfile, watchdogRole)
	if len(activeProcessNames) > 0 {
		cfg.ActiveProcessNames = harnessloop.NormalizeActiveProcessNames(activeProcessNames)
	}
	stageTimeout := harnessloop.ProfileStageTimeout(verificationProfile, watchdogRole)
	if stageTimeout > 0 && (cfg.MaxWallTime <= 0 || stageTimeout < cfg.MaxWallTime) {
		cfg.MaxWallTime = stageTimeout
	}
	watchCtx := ctx
	var cancel context.CancelFunc
	if stageTimeout > 0 {
		watchCtx, cancel = context.WithTimeout(ctx, stageTimeout)
		defer cancel()
	}

	var (
		finalVal  T
		prevToken string
	)
	err := harnessloop.WaitWithLivenessWatchdog(
		watchCtx,
		cfg,
		func(checkCtx context.Context) (bool, error) {
			if store != nil && reviewSessionID != "" {
				if conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID); convErr == nil && conv.ID != "" {
					if pending, pErr := store.HasPendingConversationInteractions(checkCtx, conv.ID); pErr == nil && pending {
						return true, fmt.Errorf("%w: headless %s reviewer (%s) requested interactive approval/input",
							harnessloop.ErrTurnNeedsInput, watchdogRole, reviewSessionID)
					}
				}
			}
			val, done, vErr := checkVerdict(checkCtx)
			if vErr != nil {
				return true, vErr
			}
			if done {
				finalVal = val
				return true, nil
			}
			if launcher != nil {
				alive, aliveErr := launcher.Alive(checkCtx, res.HandleID, res.LaunchID)
				if aliveErr == nil && !alive {
					// Re-check once after exit in case the verdict landed between polls.
					if val2, done2, vErr2 := checkVerdict(checkCtx); vErr2 != nil {
						return true, vErr2
					} else if done2 {
						finalVal = val2
						return true, nil
					}
					if watchdogRole == harnessloop.WatchdogRoleSpecQA {
						return true, errors.Errorf("%w: SPEC_QA reviewer exited before submitting verdict", harnessloop.ErrSpecQAContractMissing)
					}
					return true, errors.Errorf("%s reviewer exited before submitting verdict", watchdogRole)
				}
			}
			return false, nil
		},
		func(probeCtx context.Context) harnessloop.LivenessProbeResult {
			token := ""
			if store != nil {
				conversation, readError := store.ConversationForReview(probeCtx, reviewSessionID)
				if readError == nil && conversation.ID != "" {
					token = mainTurnProgress(probeCtx, store, conversation.ID)
				}
			}
			activeChild := false
			if (token == "" || token == prevToken) && strings.TrimSpace(workspacePath) != "" {
				activeChild = harnessloop.HasActiveWorktreeProcessWithNames(probeCtx, workspacePath, activeProcessNames)
			}
			prevToken = token
			return harnessloop.LivenessProbeResult{
				ProgressToken: token,
				ActiveChild:   activeChild,
			}
		},
		func(quietFor time.Duration) {
			slog.Warn("harness reviewer liveness watchdog warning",
				"reviewSessionId", reviewSessionID,
				"role", watchdogRole,
				"quietFor", quietFor.Round(time.Second).String(),
			)
		},
	)
	if err != nil {
		return zero, err
	}
	return finalVal, nil
}
