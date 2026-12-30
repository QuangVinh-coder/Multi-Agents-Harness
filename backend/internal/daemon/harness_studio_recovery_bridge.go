package daemon

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// buildHarnessFreshSessionFixPrompt gives the replacement worker the arbitration
// decision, its guild's original criteria and the boundaries of the failed task.
func buildHarnessFreshSessionFixPrompt(
	ctx context.Context,
	store *sqlite.Store,
	pol sqlitestore.HarnessProjectPolicy,
	projectID domain.ProjectID,
	worktreePath string,
	grant sqlitestore.HarnessGrant,
	req harnessloop.FreshSessionFixRequest,
	targetExec sqlitestore.HarnessRoleEndpoint,
	switched bool,
) string {
	var b strings.Builder
	if switched {
		fmt.Fprintf(&b, "[CTO CLEAN-SESSION RECOVERY — Attempt #%d · Switched Executor to %s/%s]\n",
			max(req.Attempt, 1), targetExec.Provider, targetExec.Model)
	} else {
		fmt.Fprintf(&b, "[CTO CLEAN-SESSION RECOVERY — Attempt #%d]\n", max(req.Attempt, 1))
	}
	scope := cmp.Or(strings.TrimSpace(req.AllowedScope), strings.TrimSpace(grant.Scope))
	if scope != "" {
		fmt.Fprintf(&b, "AllowedFiles Scope: %s\n", scope)
	}
	if gID := cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID)); gID != "" {
		fmt.Fprintf(&b, "Studio Guild: %s\n", gID)
	}

	b.WriteString("\n### 1. CTO Arbitration Directive\n")
	b.WriteString(cmp.Or(strings.TrimSpace(req.CTODirective), "Resolve the repeated verification failure cleanly within AllowedFiles scope."))
	b.WriteString("\n")

	if rep := strings.TrimSpace(req.RepeatedErrorSummary); rep != "" {
		b.WriteString("\n### 2. Repeated Error Summary\n")
		if req.StagnationStats.ConsecutiveSameError > 0 {
			fmt.Fprintf(&b, "Consecutive identical failure streak: %d\n", req.StagnationStats.ConsecutiveSameError+1)
		}
		b.WriteString(rep)
		b.WriteString("\n")
	}

	diffSummary, diffFiles := buildHarnessStructuredDiffForPrompt(ctx, worktreePath, grant.BaseRevision, pol.IgnoreGlobs)
	if diffSummary != "" || len(diffFiles) > 0 || len(req.Findings) > 0 {
		b.WriteString("\n### 3. Structured Workspace Diff & Findings\n")
		if diffSummary != "" {
			fmt.Fprintf(&b, "Workspace Diff Summary: %s\n", diffSummary)
		}
		for i, df := range diffFiles {
			if i >= 25 {
				fmt.Fprintf(&b, "- ... (%d additional changed file(s))\n", len(diffFiles)-i)
				break
			}
			fmt.Fprintf(&b, "- [%s] %s (+%d/-%d)%s\n",
				cmp.Or(df.ChangeType, "M"),
				df.Path,
				df.AddedLines,
				df.DeletedLines,
				func() string {
					if s := strings.TrimSpace(df.AssetSummary); s != "" {
						return ": " + s
					}
					return ""
				}(),
			)
		}
		if len(req.Findings) > 0 {
			b.WriteString("\nActive Findings to Resolve:\n")
			for _, f := range req.Findings {
				loc := strings.TrimSpace(f.File)
				if f.Line > 0 && loc != "" {
					loc = fmt.Sprintf("%s:%d", loc, f.Line)
				}
				fmt.Fprintf(&b, "- [%s/%s] %s (%s): %s\n",
					cmp.Or(f.ID, f.ACID, "FINDING"),
					cmp.Or(f.Severity, f.Tier, "HIGH"),
					cmp.Or(f.Title, "Defect"),
					cmp.Or(loc, scope, "workspace"),
					strings.TrimSpace(f.Description),
				)
				if sug := strings.TrimSpace(f.Suggestion); sug != "" {
					fmt.Fprintf(&b, "  Suggestion: %s\n", sug)
				}
				if av := strings.TrimSpace(f.AttackVector); av != "" {
					fmt.Fprintf(&b, "  AttackVector: %s\n", av)
				}
				if len(f.PoCSteps) > 0 {
					fmt.Fprintf(&b, "  PoCSteps: %s\n", strings.Join(f.PoCSteps, " -> "))
				}
			}
		}
	}

	expBlock := strings.TrimSpace(req.ExperiencePromptBlock)
	if expBlock == "" && store != nil && projectID != "" {
		if gID := cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID)); gID != "" {
			eng := &harnessloop.ExperienceEngine{Store: store}
			if formatted, _, fErr := eng.FormatTopGuildExperiencePromptBlock(ctx, projectID, gID, harnessloop.DefaultExperienceTopK); fErr == nil {
				expBlock = strings.TrimSpace(formatted)
			}
		}
	}
	if expBlock != "" {
		b.WriteString("\n### 4. Guild Experience Rules\n")
		b.WriteString(expBlock)
		b.WriteString("\n")
	}

	contract := resolveHarnessQualityContractSpecForGuild(ctx, store, projectID, req.SessionID, req.QualityContractID, grant, worktreePath, req.GuildID)
	appendExecutorLayer1AndLeaseContext(
		&b, ctx, store, projectID, req.SessionID, worktreePath,
		cmp.Or(strings.TrimSpace(req.GuildID), strings.TrimSpace(grant.GuildID)),
		req.AllowedMCPServers, nil, req.LeaseEnvVars, repairCriteriaPrompt(contract), false,
	)

	b.WriteString("\nApply the root-cause fix strictly within AllowedFiles scope, run local build, lint and tests. Do not register or fabricate evidence. The daemon collects it before QA. Record completion via `ao report --done --note \"<summary>\"`, and stop for independent re-verification.")
	return strings.TrimSpace(b.String())
}

func buildHarnessScopedRollbackFn(store *sqlite.Store, log *slog.Logger) func(ctx context.Context, req harnessloop.NodeRollbackRequest) error {
	return func(ctx context.Context, req harnessloop.NodeRollbackRequest) error {
		if store != nil && req.ProjectID != "" && (len(req.ProtectedBranches) == 0 && len(req.IgnoreGlobs) == 0) {
			pol := resolveProjectStudioPolicy(ctx, store, req.ProjectID)
			if len(req.ProtectedBranches) == 0 {
				req.ProtectedBranches = pol.ProtectedBranches
			}
			if len(req.IgnoreGlobs) == 0 {
				req.IgnoreGlobs = pol.IgnoreGlobs
			}
			if len(req.AutoPairSidecarExts) == 0 {
				req.AutoPairSidecarExts = pol.AutoPairSidecarExts
			}
		}
		undo, err := harnessloop.UndoNodeChanges(ctx, store, req)
		if undo != nil && log != nil {
			log.Info("harness undid a rejected task",
				"projectId", req.ProjectID,
				"batchId", req.BatchID,
				"nodeId", req.NodeID,
				"sessionId", req.SessionID,
				"filesRemoved", len(undo.Removed),
				"filesPutBack", len(undo.PutBack),
				"filesUnfinished", len(undo.Unfinished),
			)
		}
		return err
	}
}

// =========================================================================
// Enhancement #1: 6-Phase Studio DAG Batch Runner Service & Phase Callbacks
// =========================================================================

// buildHarnessGuildQAFn returns the Phase 3 GuildQA callback that verifies read-only adapter support, mints a short-
// lived scoped QA token, persists the SQLite review anchor, launches an independent read-only reviewer with the node's
// diff, QualityContract, and evidence artifacts, and parses its JSON verdict. It returns nil when store or launcher is nil.
//
// WARNING: Only app-dispatched main turns count toward completion of this step; a provider helper sub-turn can finish
// before its parent or keep running after it, so reading helper messages could accept a non-verdict reply.
func buildHarnessGuildQAFn(
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	roChecker reviewcore.ReadOnlyChecker,
	agentTokens *access.Registry,
	baseURLFn func() string,
) func(ctx context.Context, inv harnessloop.GuildQAInvocation) (harnessloop.QAResult, error) {
	if store == nil || launcher == nil {
		return nil
	}
	return func(ctx context.Context, inv harnessloop.GuildQAInvocation) (harnessloop.QAResult, error) {
		provider := strings.TrimSpace(inv.ReviewerProvider)
		model := strings.TrimSpace(inv.ReviewerModel)
		effort := ""
		if provider == "" || model == "" {
			if cfg, err := store.ResolveRoleConfig(ctx, string(inv.ProjectID), string(inv.Node.SessionID), "TESTER"); err == nil {
				provider = cmp.Or(provider, strings.TrimSpace(cfg.Provider))
				model = cmp.Or(model, strings.TrimSpace(cfg.Model))
				effort = strings.TrimSpace(cfg.Effort)
			}
		}
		if provider == "" {
			return harnessloop.QAResult{}, errors.New("GuildQA reviewer provider is not configured")
		}
		rHarness := domain.ReviewerHarness(provider)
		if roChecker != nil {
			if err := roChecker.CheckReadOnly(rHarness); err != nil {
				return harnessloop.QAResult{}, err
			}
		}

		pol := resolveProjectStudioPolicy(ctx, store, inv.ProjectID)
		pol.IgnoreGlobs = harnessloop.EffectiveIgnoreGlobs(inv.WorkspaceRoot, pol, inv.PackID)
		baseRev := cmp.Or(strings.TrimSpace(inv.Node.CheckpointRevision), "HEAD")
		diffSummary, diffFiles := buildHarnessStructuredDiffForPrompt(ctx, inv.WorkspaceRoot, baseRev, pol.IgnoreGlobs)
		guildID := cmp.Or(inv.Guild.GuildID, inv.Node.GuildID)
		var activePack *packs.DomainPack
		loadedPack, packFound := harnessloop.ResolveActiveDomainPack(inv.WorkspaceRoot, pol, inv.PackID)
		if packFound {
			activePack = &loadedPack
		}
		guildContract := toReviewQualityContractSpecForGuild(inv.Contract, activePack, guildID)
		evSpecs := make([]reviewcore.EvidenceArtifactSpec, 0, len(inv.EvidenceArtifacts))
		for _, a := range inv.EvidenceArtifacts {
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
		tokID, tokSecret := mintHarnessRoleSubmitToken(
			agentTokens,
			inv.ProjectID,
			inv.Node.SessionID,
			inv.RunID,
			inv.Revision,
			access.HarnessRoleQAVerifier,
			harnessloop.ProfileStageTimeout(pol.VerificationProfile, harnessloop.WatchdogRoleQA)+5*time.Minute,
		)
		if tokID != "" {
			defer func() { _, _, _ = agentTokens.Revoke(tokID) }()
		}

		launchID := uuid.NewString()
		roundTag := launchID[:8]
		reviewAnchorSID, anchorErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, inv.Node.SessionID, "", provider+"-guildqa-"+roundTag)
		if anchorErr != nil {
			return harnessloop.QAResult{}, fmt.Errorf("prepare GuildQA review session: %w", anchorErr)
		}
		reviewSessionID := "harness-guildqa-" + cmp.Or(string(inv.Node.SessionID), inv.Node.ID) + "-" + roundTag
		if _, recErr := ensureStudioReviewRecord(ctx, store, inv.ProjectID, reviewAnchorSID, reviewSessionID, provider+"-guildqa-"+roundTag); recErr != nil {
			return harnessloop.QAResult{}, fmt.Errorf("persist GuildQA review record: %w", recErr)
		}

		packContext := resolveDaemonPackPromptContext(ctx, store, inv.ProjectID, inv.WorkspaceRoot, guildID, inv.PackID)
		spec := reviewcore.LaunchSpec{
			RunID:             inv.RunID,
			BatchID:           cmp.Or(inv.BatchID, inv.RunID),
			ReviewSessionID:   reviewSessionID,
			LaunchID:          launchID,
			WorkerID:          reviewAnchorSID,
			ProjectID:         inv.ProjectID,
			Harness:           rHarness,
			AgentConfig:       domain.AgentConfig{Model: model, Effort: effort},
			WorkspacePath:     inv.WorkspaceRoot,
			TargetSHA:         inv.Revision,
			ReviewerRole:      reviewcore.ReviewerRoleQAVerifier,
			QualityContract:   guildContract,
			EvidenceArtifacts: evSpecs,
			DiffFiles:         diffFiles,
			PackContext:       packContext,
			ProjectEnv:        buildReviewerGitAndTokenEnv(tokSecret),
			HarnessQA: &reviewcore.HarnessQASpec{
				SessionID:           inv.Node.SessionID,
				RunID:               inv.RunID,
				GuildID:             guildID,
				VerificationProfile: pol.VerificationProfile,
				ReviewerRole:        reviewcore.ReviewerRoleQAVerifier,
				ExpectedRevision:    inv.Revision,
				BaseRevision:        baseRev,
				AllowedFiles:        inv.Node.AllowedFilesScope,
				TaskTitle:           inv.Node.Title,
				TaskPrompt:          inv.Node.TaskPrompt,
				TaskSummary:         inv.Node.Title,
				ReportSummary:       realAppReportOutput(ctx, store, inv.Node.SessionID, inv.RunID, inv.Revision),
				DiffSummary:         diffSummary,
				DiffFiles:           diffFiles,
				QualityContract:     guildContract,
				EvidenceArtifacts:   evSpecs,
				PackContext:         packContext,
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
			pol.VerificationProfile,
			harnessloop.WatchdogRoleQA,
			pol.ActiveProcessNames,
			func(checkCtx context.Context) (harnessloop.QAResult, bool, error) {
				conv, convErr := store.ConversationForReview(checkCtx, reviewSessionID)
				if convErr != nil {
					return harnessloop.QAResult{}, false, nil
				}
				turn, turnErr := store.LatestMainConversationTurn(checkCtx, conv.ID)
				if turnErr != nil || !turn.State.Terminal() {
					return harnessloop.QAResult{}, false, nil
				}
				if turn.State != domain.TurnStateCompleted && turn.State != domain.TurnStateRecovered {
					return harnessloop.QAResult{}, false, errors.Errorf("GuildQA turn ended in state %s", turn.State)
				}
				snap, loadErr := store.LoadConversationSnapshot(checkCtx, conv.ID)
				if loadErr != nil {
					return harnessloop.QAResult{}, false, loadErr
				}
				assistantText := mainTurnAssistantReply(snap.Messages, turn.ID)
				verdict, pErr := parseHarnessQAVerdict(assistantText)
				if pErr != nil {
					return harnessloop.QAResult{}, false, pErr
				}
				return verdict, true, nil
			},
		)
	}
}

func buildHarnessIntegratedUATFn(store *sqlite.Store) func(ctx context.Context, inv harnessloop.IntegratedUATInvocation) (harnessloop.IntegratedUATOutput, error) {
	return buildHarnessIntegratedUATFnWithReviewer(store, nil, nil, nil, nil)
}

// buildHarnessIntegratedUATFnWithReviewer returns the Phase 4 Integrated UAT callback that checks mandatory on-disk
// SHA-256 evidence from Phase 3, executes the project's real-app test command in an isolated data directory, and runs
// an independent read-only UAT reviewer when a launcher is wired. It returns nil when store is nil, and fails closed
// whenever required evidence, a real-app command, or independent verification is missing or the worktree drifts.
//
// WARNING: Always mask secrets in the evidence directory before hashing artifacts or returning command output, and
// never auto-pass when real_app_test_cmd is unset and no verified on-disk UAT evidence exists for changed runtime files.
func buildHarnessIntegratedUATFnWithReviewer(
	store *sqlite.Store,
	launcher reviewcore.Launcher,
	roChecker reviewcore.ReadOnlyChecker,
	agentTokens *access.Registry,
	baseURLFn func() string,
	dataDir ...string,
) func(ctx context.Context, inv harnessloop.IntegratedUATInvocation) (harnessloop.IntegratedUATOutput, error) {
	if store == nil {
		return nil
	}
	configuredDataDir := ""
	if len(dataDir) > 0 {
		configuredDataDir = strings.TrimSpace(dataDir[0])
	}
	return func(ctx context.Context, inv harnessloop.IntegratedUATInvocation) (harnessloop.IntegratedUATOutput, error) {
		if strings.TrimSpace(inv.WorkspaceRoot) == "" {
			return harnessloop.IntegratedUATOutput{}, harnessloop.ErrWorktreeMissing
		}
		pol := resolveProjectStudioPolicy(ctx, store, inv.ProjectID)
		pol.IgnoreGlobs = harnessloop.EffectiveIgnoreGlobs(inv.WorkspaceRoot, pol, inv.PackID)
		profile := cmp.Or(strings.TrimSpace(inv.VerificationProfile), pol.VerificationProfile)
		commands := resolveEffectiveProjectHarnessCommands(ctx, store, inv.ProjectID, inv.WorkspaceRoot, cmp.Or(inv.PackID, pol.PackID))
		realAppCmd := strings.TrimSpace(commands.RealAppTestCmd)

		// Collect batch sessions & verified on-disk SHA-256 evidence artifacts from Phase 3.
		batchEvidence, batchSessionID := collectBatchVerifiedEvidence(ctx, store, inv.ProjectID, inv.BatchID, inv.WorkspaceRoot)

		selectedPack, _ := harnessloop.ResolveActiveDomainPack(inv.WorkspaceRoot, pol, inv.PackID)
		filterReports := func(artifacts []sqlitestore.HarnessEvidenceArtifact) []sqlitestore.HarnessEvidenceArtifact {
			var verified []sqlitestore.HarnessEvidenceArtifact
			for _, artifact := range artifacts {
				specification, found := selectedPack.EvidenceKindByID(artifact.Kind)
				if found && specification.Command != "" && (artifact.VerifiedRevision != inv.Revision || artifact.Producer != sqlitestore.HarnessEvidenceProducerHarnessRunner) {
					continue
				}
				verified = append(verified, artifact)
			}
			return verified
		}
		batchEvidence = filterReports(batchEvidence)
		// Layer 2A: Execute resolved realAppTestCmd when present, stamping captured artifacts with producer=harness_runner.
		ranCmdPassed := false
		var cmdOutputTail string
		if realAppCmd != "" {
			tmpDataDir, mkErr := os.MkdirTemp("", "ao-studio-uat-*")
			if mkErr != nil {
				return harnessloop.IntegratedUATOutput{}, fmt.Errorf("create isolated temp data dir for Integrated UAT: %w", mkErr)
			}
			defer os.RemoveAll(tmpDataDir)

			uatRunKey := cmp.Or(strings.TrimSpace(inv.RunID), strings.TrimSpace(inv.BatchID), "uat-"+uuid.NewString()[:8])
			evidenceDir, directoryError := prepareHarnessRunnerEvidenceDir(configuredDataDir, inv.ProjectID, uatRunKey)
			if directoryError != nil {
				return harnessloop.IntegratedUATOutput{}, directoryError
			}

			isoEnv := make([]string, 0, len(inv.LeaseEnvVars)+5)
			isoEnv = append(isoEnv, inv.LeaseEnvVars...)
			isoEnv = append(isoEnv,
				"AO_DATA_DIR="+tmpDataDir,
				"AO_RUN_FILE="+filepath.Join(tmpDataDir, "running.json"),
				"HARNESS_DATA_DIR="+tmpDataDir,
				envHarnessRevision+"="+strings.TrimSpace(inv.Revision),
			)
			if evidenceDir != "" {
				isoEnv = append(isoEnv, envHarnessEvidenceDir+"="+evidenceDir)
			}
			runEnv, releaseEnv, envErr := harnessloop.ProjectVerificationEnv(ctx, store, inv.ProjectID, isoEnv)
			defer releaseEnv()
			if envErr != nil {
				return harnessloop.IntegratedUATOutput{}, envErr
			}
			var cleanupDevVars func()
			if proj, found, pErr := store.GetProject(ctx, string(inv.ProjectID)); pErr == nil && found && strings.TrimSpace(proj.Path) != "" {
				cleanupDevVars = hydrateGitignoredDevVars(ctx, proj.Path, inv.WorkspaceRoot)
			}
			timeout := harnessloop.ProfileStageTimeout(profile, harnessloop.WatchdogRoleRealAppUAT)
			if timeout <= 0 {
				timeout = 5 * time.Minute
			}
			runStart := time.Now()
			releaseVerification, lockError := acquireProjectVerificationLock(ctx, inv.ProjectID)
			if lockError != nil {
				return harnessloop.IntegratedUATOutput{}, lockError
			}
			res, runErr := harnessloop.RunLintTestWithShell(ctx, inv.WorkspaceRoot, commands.Shell, "", realAppCmd, runEnv, timeout, nil)
			releaseVerification()
			elapsed := time.Since(runStart)
			if cleanupDevVars != nil {
				cleanupDevVars()
			}
			// Mask what is on disk first: a failed start or a batch without a session
			// registers nothing, but the files stay.
			if evidenceDir != "" {
				if redactErr := secretredact.EvidenceDir(evidenceDir); redactErr != nil {
					return harnessloop.IntegratedUATOutput{
						Passed:  false,
						Summary: fmt.Sprintf("Phase 4 Integrated UAT failed closed: %v", redactErr),
					}, runErr
				}
			}
			if runErr != nil {
				return harnessloop.IntegratedUATOutput{}, runErr
			}
			if evidenceDir != "" && batchSessionID != "" {
				if captured, capErr := captureHarnessRunnerEvidenceArtifacts(
					ctx, store, inv.ProjectID, batchSessionID, uatRunKey, "",
					sqlitestore.HarnessGuildQAPerfRedTeam, cmp.Or(strings.TrimSpace(inv.Revision), "HEAD"),
					profile, evidenceDir, realAppCmd, res, elapsed,
				); errors.Is(capErr, secretredact.ErrEvidenceNotRedacted) {
					return harnessloop.IntegratedUATOutput{
						Passed:  false,
						Summary: fmt.Sprintf("Phase 4 Integrated UAT failed closed: %v", capErr),
					}, nil
				} else if capErr == nil && len(captured) > 0 {
					batchEvidence = append(batchEvidence, captured...)
				}
			}
			cmdOutputTail = strings.TrimSpace(secretredact.String(res.Output))
			if len(cmdOutputTail) > 2500 {
				cmdOutputTail = cmdOutputTail[len(cmdOutputTail)-2500:]
			}
			if !res.Passed {
				tail := cmdOutputTail
				if len(tail) > 500 {
					tail = tail[len(tail)-500:]
				}
				return harnessloop.IntegratedUATOutput{
					Passed:  false,
					Summary: cmp.Or(tail, fmt.Sprintf("Phase 4 Integrated UAT command %q failed", secretredact.String(realAppCmd))),
				}, nil
			}
			if strings.TrimSpace(inv.Revision) != "" {
				if _, drifted, rErr := harnessloop.VerifyWorktreeRevisionWithOptions(ctx, inv.WorkspaceRoot, inv.Revision, pol.IgnoreGlobs); rErr == nil && drifted {
					return harnessloop.IntegratedUATOutput{
						Passed:  false,
						Summary: "workspace revision drifted during Phase 4 Integrated UAT command execution",
					}, nil
				}
			}
			ranCmdPassed = true
		}

		// Layer 2B: Independent Read-Only ReviewerRoleIntegratedUAT verification when launcher is wired.
		reviewerPassed := false
		// Verify all mandatory QualityContract evidence kinds have valid on-disk SHA-256 artifacts.
		if missingKinds := findMissingContractEvidenceKinds(inv.Contract, batchEvidence); len(missingKinds) > 0 {
			return harnessloop.IntegratedUATOutput{
				Passed:  false,
				Summary: fmt.Sprintf("Phase 4 Integrated UAT failed closed: missing verified on-disk sha256 evidence for mandatory contract kind(s): %s", strings.Join(missingKinds, ", ")),
			}, nil
		}

		var reviewerSummary string
		if launcher != nil {
			verdict, rErr := runIndependentIntegratedUATReviewer(
				ctx, store, launcher, roChecker, agentTokens, baseURLFn,
				inv, pol, profile, secretredact.String(realAppCmd), cmdOutputTail, batchSessionID, batchEvidence,
			)
			// WARNING: Refresh at most once, and only when the daemon actually added a report.
			if rErr == nil && verdict.Status == sqlitestore.HarnessRoundStatusQAEvidenceMissing && inv.CollectMissing != nil {
				created, collectionError := inv.CollectMissing(ctx, verdict.MissingEvidenceKinds)
				if collectionError != nil {
					verdict.Summary = collectionError.Error()
				} else if created {
					batchEvidence, batchSessionID = collectBatchVerifiedEvidence(ctx, store, inv.ProjectID, inv.BatchID, inv.WorkspaceRoot)
					batchEvidence = filterReports(batchEvidence)
					verdict, rErr = runIndependentIntegratedUATReviewer(
						ctx, store, launcher, roChecker, agentTokens, baseURLFn,
						inv, pol, profile, secretredact.String(realAppCmd), cmdOutputTail, batchSessionID, batchEvidence,
					)
				}
			}
			if rErr == nil && verdict.Status == sqlitestore.HarnessRoundStatusQAEvidenceMissing {
				reason := harnessloop.FormatStructuredBlocker(harnessloop.BlockerStepQA, verdict.Status+": "+verdict.Summary, "Configure verification.evidenceKinds[].command for "+strings.Join(verdict.MissingEvidenceKinds, ", "), harnessloop.BlockerActorOwner)
				return harnessloop.IntegratedUATOutput{Summary: reason}, nil
			}
			if rErr != nil {
				return harnessloop.IntegratedUATOutput{
					Passed:  false,
					Summary: fmt.Sprintf("Phase 4 Integrated UAT independent reviewer failed: %v", rErr),
				}, nil
			}
			norm := strings.ToUpper(strings.TrimSpace(verdict.Status))
			if norm != sqlitestore.HarnessRoundStatusPass && norm != "QA_PASS" {
				return harnessloop.IntegratedUATOutput{
					Passed:   false,
					Summary:  cmp.Or(strings.TrimSpace(verdict.Summary), "Phase 4 Integrated UAT independent reviewer rejected batch"),
					Findings: verdict.Findings,
				}, nil
			}
			if strings.TrimSpace(inv.Revision) != "" {
				if _, drifted, dErr := harnessloop.VerifyWorktreeRevisionWithOptions(ctx, inv.WorkspaceRoot, inv.Revision, pol.IgnoreGlobs); dErr == nil && drifted {
					return harnessloop.IntegratedUATOutput{
						Passed:  false,
						Summary: "workspace revision drifted during Phase 4 Integrated UAT reviewer inspection",
					}, nil
				}
			}
			reviewerPassed = true
			reviewerSummary = strings.TrimSpace(verdict.Summary)
		}

		// Fail-closed: NEVER auto-pass ("skipped") when real_app_test_cmd is empty and no independent verification ran.
		if !ranCmdPassed && !reviewerPassed {
			return harnessloop.IntegratedUATOutput{
				Passed: false,
				Summary: fmt.Sprintf(
					"Phase 4 Integrated UAT failed closed (profile=%s): no project real_app_test_cmd configured/detected and no independent read-only UAT reviewer available; configure realAppTestCmd in Settings or add a repo UAT/verify script",
					profile,
				),
			}, nil
		}

		// Even with reviewer PASS, fail closed if real_app_test_cmd was unset AND no verified on-disk UAT evidence exists
		// on profiles that require real runtime verification when runtime files changed.
		if !ranCmdPassed && len(batchEvidence) == 0 {
			changed, _ := harnessloop.ListWorktreeChangedFilesWithOptions(ctx, inv.WorkspaceRoot, "HEAD", pol.IgnoreGlobs)
			if strings.EqualFold(profile, sqlitestore.HarnessVerificationProfileUnity3DStudio) ||
				needsRealAppForProfile(profile, changed) {
				return harnessloop.IntegratedUATOutput{
					Passed: false,
					Summary: fmt.Sprintf(
						"Phase 4 Integrated UAT failed closed (profile=%s): real_app_test_cmd is missing and zero verified on-disk sha256 UAT evidence artifacts exist; configure realAppTestCmd or register real UAT evidence",
						profile,
					),
				}, nil
			}
		}

		summaryParts := make([]string, 0, 2)
		if ranCmdPassed {
			summaryParts = append(summaryParts, fmt.Sprintf("real_app_test_cmd (%s) passed", secretredact.String(realAppCmd)))
		}
		if reviewerPassed {
			summaryParts = append(summaryParts, cmp.Or(reviewerSummary, "independent ReviewerRoleIntegratedUAT verified evidence & live state"))
		}
		return harnessloop.IntegratedUATOutput{
			Passed:  true,
			Summary: "Phase 4 Integrated UAT passed: " + strings.Join(summaryParts, "; "),
		}, nil
	}
}
