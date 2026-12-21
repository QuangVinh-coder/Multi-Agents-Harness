package daemon

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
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

func runIndependentIntegratedUATReviewer(
	ctx context.Context,
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	roChecker reviewcore.ReadOnlyChecker,
	agentTokens *access.Registry,
	baseURLFn func() string,
	inv harnessloop.IntegratedUATInvocation,
	pol sqlitestore.HarnessProjectPolicy,
	profile string,
	realAppCmd string,
	cmdOutputTail string,
	preferredSID domain.SessionID,
	verifiedEvidence []sqlitestore.HarnessEvidenceArtifact,
) (harnessloop.QAResult, error) {
	var provider, model, effort string
	if cfg, err := store.ResolveRoleConfig(ctx, string(inv.ProjectID), string(preferredSID), "TESTER"); err == nil {
		provider = strings.TrimSpace(cfg.Provider)
		model = strings.TrimSpace(cfg.Model)
		effort = strings.TrimSpace(cfg.Effort)
	}
	if provider == "" {
		return harnessloop.QAResult{}, errors.New("Integrated UAT reviewer provider (TESTER/QA_VERIFIER) is not configured")
	}
	rHarness := domain.ReviewerHarness(provider)
	if roChecker != nil {
		if err := roChecker.CheckReadOnly(rHarness); err != nil {
			return harnessloop.QAResult{}, err
		}
	}

	diffSummary, diffFiles := buildHarnessStructuredDiffForPrompt(ctx, inv.WorkspaceRoot, "HEAD", pol.IgnoreGlobs)
	qcSpec := toReviewQualityContractSpec(inv.Contract)
	evSpecs := make([]reviewcore.EvidenceArtifactSpec, 0, len(verifiedEvidence))
	for _, a := range verifiedEvidence {
		evSpecs = append(evSpecs, reviewcore.EvidenceArtifactSpec{
			ID:               a.ID,
			ACID:             a.ACID,
			GuildID:          a.GuildID,
			Kind:             a.Kind,
			Producer:         a.Producer,
			FilePath:         a.FilePath,
			SHA256:           a.SHA256,
			MIMEType:         a.MimeType,
			MetricsJSON:      a.MetricsJSON,
			VerifiedRevision: a.VerifiedRevision,
		})
	}

	var daemonURL string
	if baseURLFn != nil {
		daemonURL = baseURLFn()
	}
	launchID := uuid.NewString()
	roundTag := launchID[:8]
	anchorSID, anchorErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, preferredSID, "", provider+"-uat-"+roundTag)
	if anchorErr != nil {
		return harnessloop.QAResult{}, fmt.Errorf("prepare Integrated UAT review session: %w", anchorErr)
	}
	reviewSessionID := "harness-uat-" + string(anchorSID) + "-" + roundTag
	if _, recErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, anchorSID, reviewSessionID, provider+"-uat-"+roundTag); recErr != nil {
		return harnessloop.QAResult{}, fmt.Errorf("persist Integrated UAT review record: %w", recErr)
	}

	tokID, tokSecret := mintHarnessRoleSubmitToken(
		agentTokens,
		inv.ProjectID,
		anchorSID,
		cmp.Or(inv.RunID, "uat-"+roundTag),
		cmp.Or(inv.Revision, "HEAD"),
		access.HarnessRoleQAVerifier,
		harnessloop.ProfileStageTimeout(profile, harnessloop.WatchdogRoleRealAppUAT)+5*time.Minute,
	)
	if tokID != "" {
		defer func() { _, _, _ = agentTokens.Revoke(tokID) }()
	}

	var uatPrompt strings.Builder
	fmt.Fprintf(&uatPrompt, "Layer 2 Independent Phase 4 Integrated UAT Audit (profile=%s, batchId=%s).\n", profile, inv.BatchID)
	if realAppCmd != "" {
		fmt.Fprintf(&uatPrompt, "Daemon executed real_app_test_cmd (`%s`) with exit code 0.\n", realAppCmd)
	} else {
		uatPrompt.WriteString("No project real_app_test_cmd was configured; you MUST strictly verify all on-disk SHA-256 evidence artifacts and live tooling (unity_capture_playmode / unity_get_console_logs_live / Cua) and return QA_FAIL if real runtime verification is missing.\n")
	}
	uatPrompt.WriteString("Cross-check every registered SHA-256 artifact, visually inspect screenshots/renders, confirm zero live Console/runtime errors, and reject any mock/placeholder implementation.")

	reportBlock := ""
	if cmdOutputTail != "" {
		reportBlock = "Phase 4 real_app_test_cmd Output (exit 0):\n" + cmdOutputTail
	}

	packCtx := resolveDaemonPackPromptContext(ctx, store, inv.ProjectID, inv.WorkspaceRoot, sqlitestore.HarnessGuildQAPerfRedTeam, "")
	spec := reviewcore.LaunchSpec{
		RunID:             cmp.Or(inv.RunID, "uat-"+roundTag),
		BatchID:           cmp.Or(inv.BatchID, "uat-"+roundTag),
		ReviewSessionID:   reviewSessionID,
		LaunchID:          launchID,
		WorkerID:          anchorSID,
		ProjectID:         inv.ProjectID,
		Harness:           rHarness,
		AgentConfig:       domain.AgentConfig{Model: model, Effort: effort},
		WorkspacePath:     inv.WorkspaceRoot,
		TargetSHA:         cmp.Or(inv.Revision, "HEAD"),
		ReviewerRole:      reviewcore.ReviewerRoleIntegratedUAT,
		QualityContract:   qcSpec,
		EvidenceArtifacts: evSpecs,
		DiffFiles:         diffFiles,
		PackContext:       packCtx,
		ProjectEnv:        buildReviewerGitAndTokenEnv(tokSecret),
		HarnessQA: &reviewcore.HarnessQASpec{
			SessionID:           anchorSID,
			RunID:               cmp.Or(inv.RunID, "uat-"+roundTag),
			GuildID:             sqlitestore.HarnessGuildQAPerfRedTeam,
			VerificationProfile: profile,
			ReviewerRole:        reviewcore.ReviewerRoleIntegratedUAT,
			ExpectedRevision:    cmp.Or(inv.Revision, "HEAD"),
			BaseRevision:        "HEAD",
			TaskTitle:           "Phase 4 Independent Integrated UAT Verification",
			TaskPrompt:          uatPrompt.String(),
			TaskSummary:         "Phase 4 Integrated UAT",
			DiffSummary:         diffSummary,
			DiffFiles:           diffFiles,
			QualityContract:     qcSpec,
			EvidenceArtifacts:   evSpecs,
			PackContext:         packCtx,
			ReportSummary:       reportBlock,
			DaemonURL:           daemonURL,
			AccessToken:         tokSecret,
		},
	}
	res, err := launcher.Spawn(ctx, spec)
	if err != nil {
		return harnessloop.QAResult{}, err
	}
	defer func() { _ = launcher.Destroy(context.Background(), res.HandleID) }()

	return waitForReviewerTurnWithWatchdog(
		ctx,
		store,
		launcher,
		reviewSessionID,
		res,
		inv.WorkspaceRoot,
		profile,
		harnessloop.WatchdogRoleRealAppUAT,
		pol.ActiveProcessNames,
		func(checkCtx context.Context) (harnessloop.QAResult, bool, error) {
			conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID)
			if convErr != nil {
				return harnessloop.QAResult{}, false, nil
			}
			turn, turnErr := store.LatestConversationTurn(checkCtx, conv.ID)
			if turnErr != nil || !turn.State.Terminal() {
				return harnessloop.QAResult{}, false, nil
			}
			if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
				return harnessloop.QAResult{}, false, errors.Errorf("Integrated UAT reviewer turn ended in state %s", turn.State)
			}
			snap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
			if loadErr != nil {
				return harnessloop.QAResult{}, false, loadErr
			}
			var assistantText string
			for i := len(snap.Messages) - 1; i >= 0; i-- {
				if snap.Messages[i].Role == domain.MessageRoleAssistant && strings.TrimSpace(snap.Messages[i].Text) != "" {
					assistantText = snap.Messages[i].Text
					break
				}
			}
			verdict, pErr := parseHarnessQAVerdict(assistantText)
			if pErr != nil {
				return harnessloop.QAResult{}, false, pErr
			}
			return verdict, true, nil
		},
	)
}

func collectBatchVerifiedEvidence(
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	batchID string,
	workspaceRoot string,
) ([]sqlitestore.HarnessEvidenceArtifact, domain.SessionID) {
	if store == nil {
		return nil, ""
	}
	var (
		seenSIDs = map[domain.SessionID]bool{}
		seenArts = map[string]bool{}
		firstSID domain.SessionID
		verified []sqlitestore.HarnessEvidenceArtifact
	)
	if snap, err := store.GetHarnessProductionDAGSnapshot(ctx, projectID, batchID); err == nil {
		for _, n := range snap.Nodes {
			if n.SessionID == "" {
				continue
			}
			if firstSID == "" {
				firstSID = n.SessionID
			}
			seenSIDs[n.SessionID] = true
		}
	}
	for sid := range seenSIDs {
		arts, err := store.ListHarnessEvidenceArtifactsForSession(ctx, sid, "")
		if err != nil {
			continue
		}
		for _, a := range arts {
			if seenArts[a.ID] {
				continue
			}
			if !verifyDaemonEvidenceArtifactOnDisk(workspaceRoot, a) {
				continue
			}
			seenArts[a.ID] = true
			verified = append(verified, a)
		}
	}
	return verified, firstSID
}

func verifyDaemonEvidenceArtifactOnDisk(workspaceRoot string, art sqlitestore.HarnessEvidenceArtifact) bool {
	p := strings.TrimSpace(art.FilePath)
	expected := strings.ToLower(strings.TrimSpace(art.SHA256))
	if p == "" || expected == "" {
		return false
	}
	resolved := p
	if !filepath.IsAbs(resolved) {
		resolved = filepath.Join(workspaceRoot, filepath.FromSlash(resolved))
	}
	info, err := os.Stat(resolved)
	if err != nil || info.IsDir() || info.Size() == 0 {
		return false
	}
	f, err := os.Open(resolved)
	if err != nil {
		return false
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return false
	}
	return hex.EncodeToString(h.Sum(nil)) == expected
}

func findMissingContractEvidenceKinds(contract sqlitestore.HarnessQualityContract, verified []sqlitestore.HarnessEvidenceArtifact) []string {
	have := make(map[string]bool, len(verified))
	for _, a := range verified {
		if k := strings.ToLower(strings.TrimSpace(a.Kind)); k != "" {
			have[k] = true
		}
	}
	seenMissing := map[string]bool{}
	var missing []string
	for _, ac := range contract.AcceptanceCriteria {
		if !ac.Mandatory {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(ac.RequiredEvidenceKind))
		if k == "" || have[k] || seenMissing[k] {
			continue
		}
		seenMissing[k] = true
		missing = append(missing, k)
	}
	return missing
}
