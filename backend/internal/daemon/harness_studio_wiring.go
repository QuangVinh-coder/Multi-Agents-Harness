package daemon

import (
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

func resolveHarnessQualityContractSpec(
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	sessionID domain.SessionID,
	explicitContractID string,
	grant sqlitestore.HarnessGrant,
) *reviewcore.QualityContractSpec {
	if store == nil {
		return nil
	}
	var qc sqlitestore.HarnessQualityContract
	var found bool

	for _, cid := range []string{strings.TrimSpace(explicitContractID), strings.TrimSpace(grant.QualityContractID)} {
		if cid == "" {
			continue
		}
		if loaded, err := store.GetHarnessQualityContract(ctx, cid); err == nil {
			qc = loaded
			found = true
			break
		}
	}
	if !found && sessionID != "" {
		if snap, err := store.GetHarnessReviewSnapshot(ctx, sessionID); err == nil && strings.TrimSpace(snap.State.QualityContractID) != "" {
			if loaded, lErr := store.GetHarnessQualityContract(ctx, strings.TrimSpace(snap.State.QualityContractID)); lErr == nil {
				qc = loaded
				found = true
			}
		}
	}
	if !found && sessionID != "" && projectID != "" {
		if node, nErr := store.GetHarnessProductionDAGNodeBySession(ctx, sessionID); nErr == nil && strings.TrimSpace(node.BatchID) != "" {
			if loaded, lErr := store.GetLatestHarnessQualityContractForBatch(ctx, projectID, node.BatchID); lErr == nil {
				qc = loaded
				found = true
			}
		}
	}
	if !found && projectID != "" {
		if loaded, lErr := store.GetLatestHarnessQualityContractForProject(ctx, projectID); lErr == nil {
			qc = loaded
			found = true
		}
	}
	if !found {
		return nil
	}
	return toReviewQualityContractSpec(qc)
}

func toReviewQualityContractSpec(qc sqlitestore.HarnessQualityContract) *reviewcore.QualityContractSpec {
	criteria := make([]reviewcore.AcceptanceCriterionSpec, 0, len(qc.AcceptanceCriteria))
	for _, ac := range qc.AcceptanceCriteria {
		criteria = append(criteria, reviewcore.AcceptanceCriterionSpec{
			ID:                   ac.ID,
			ACID:                 ac.ID,
			GuildID:              ac.GuildID,
			Title:                ac.Title,
			Description:          ac.Description,
			VerificationMethod:   ac.VerificationMethod,
			AntiMockRule:         ac.AntiMockRule,
			RequiredEvidenceKind: ac.RequiredEvidenceKind,
			Mandatory:            ac.Mandatory,
		})
	}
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
