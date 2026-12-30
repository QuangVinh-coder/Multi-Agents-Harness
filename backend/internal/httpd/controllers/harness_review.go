package controllers

import (
	"context"
	stderrors "errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HarnessReviewCoordinator is the review-loop execution contract used by HarnessReviewController.
type HarnessReviewCoordinator interface {
	TriggerReview(ctx context.Context, in harnessloop.TriggerReviewInput) (store.HarnessReviewSnapshot, error)
	SubmitQA(ctx context.Context, in harnessloop.SubmitQAInput) (store.HarnessReviewSnapshot, error)
}

// undoAwareReviews tells whether an undo or a Restore came after a session's last check results.
type undoAwareReviews interface {
	ConcernedByUndo(ctx context.Context, sessionID domain.SessionID) (bool, error)
}

// oldResultsCount reports whether earlier check results of the session may answer a new review request. After an undo or a
// Restore they may not: they are about other files than those in the folder now.
func (c *HarnessReviewController) oldResultsCount(ctx context.Context, sessionID domain.SessionID) bool {
	reviews, ok := c.Coordinator.(undoAwareReviews)
	if !ok {
		return true
	}
	concerned, err := reviews.ConcernedByUndo(ctx, sessionID)
	return err == nil && !concerned
}

// HarnessReviewController exposes M2 role config and review loop endpoints.
type HarnessReviewController struct {
	Store       harnessloop.ReviewStore
	Coordinator HarnessReviewCoordinator
	Events      HarnessEventPublisher
	CDCSource   cdc.Source
}

// Register mounts the M2 Harness role config and review loop routes on /api/v1.
func (c *HarnessReviewController) Register(r chi.Router) {
	r.Get("/harness/role-configs", c.listRoleConfigs)
	r.Put("/harness/role-configs", c.upsertRoleConfig)
	r.Get("/harness/reviews", c.listReviews)
	r.Get("/sessions/{sessionId}/harness-review", c.getReview)
	r.Post("/sessions/{sessionId}/harness-review/run", c.runReview)
	r.Post("/sessions/{sessionId}/harness-review/qa-submit", c.submitQA)
	r.Post("/sessions/{sessionId}/harness-review/report-blocked", c.reportBlocked)
}

func (c *HarnessReviewController) listRoleConfigs(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/harness/role-configs")
		return
	}
	scopeType := r.URL.Query().Get("scopeType")
	scopeID := r.URL.Query().Get("scopeId")
	cfgs, err := c.Store.ListRoleConfigs(r.Context(), scopeType, scopeID)
	if err != nil {
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_ROLE_CONFIGS_UNREADABLE", err.Error(), nil)
		return
	}
	dtos := make([]HarnessRoleConfigDTO, 0, len(cfgs))
	for _, cfg := range cfgs {
		dtos = append(dtos, toRoleConfigDTO(cfg))
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessRoleConfigsResponse{Configs: dtos})
}

func (c *HarnessReviewController) upsertRoleConfig(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPut, "/api/v1/harness/role-configs")
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	var in upsertRoleConfigRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	fallbacks, err := parseFallbacks(in.Fallbacks)
	if err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_FALLBACKS", err.Error(), nil)
		return
	}
	cfg, err := c.Store.UpsertRoleConfig(r.Context(), store.UpsertRoleConfigInput{
		ScopeType: in.ScopeType,
		ScopeID:   in.ScopeID,
		Role:      in.Role,
		Provider:  in.Provider,
		Model:     in.Model,
		Effort:    in.Effort,
		Fallbacks: fallbacks,
	})
	if err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_ROLE_CONFIG_INVALID", err.Error(), nil)
		return
	}
	dto := toRoleConfigDTO(cfg)
	envelope.WriteJSON(w, http.StatusOK, dto)
}

func (c *HarnessReviewController) listReviews(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/harness/reviews")
		return
	}
	grants, err := c.Store.ListHarnessGrants(r.Context())
	if err != nil {
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_REVIEWS_UNREADABLE", err.Error(), nil)
		return
	}
	reviews := make([]HarnessReviewSnapshotDTO, 0, len(grants))
	for _, g := range grants {
		snap, snapErr := c.Store.GetHarnessReviewSnapshot(r.Context(), g.SessionID)
		if snapErr != nil {
			continue
		}
		reviews = append(reviews, c.snapshotDTOWithEvidence(r.Context(), snap))
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessReviewsResponse{Reviews: reviews})
}

func (c *HarnessReviewController) getReview(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/sessions/{sessionId}/harness-review")
		return
	}
	snap, err := c.Store.GetHarnessReviewSnapshot(r.Context(), sessionID(r))
	if err != nil {
		writeHarnessReviewError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, c.snapshotDTOWithEvidence(r.Context(), snap))
}

// runReview answers "check this worker's task" from the app, the orchestrator's tool, and the "ao" command, on this computer
// only. The review goes on when the caller hangs up, and the answer comes when it has ended.
//
// It needs an approved Grant. A missing one is created from the request. Under the Zero-Touch policy a start by the Owner or
// by the project's orchestrator also approves it, and that approval belongs to this very start: when the start is refused,
// the daemon does not try again by itself after a restart. In every other case the Owner has to approve first (409). The
// models locked in the Grant count more than the ones in the request.
//
// An AI that asks again while a live review is already running, or for files that were already checked without an undo
// or Restore since, gets the current snapshot immediately instead of waiting on workspace locks.
//
// WARNING: Never coalesce a kept lock (StopNotConfirmed) before TriggerReview; kept locks must still reach FreeKeptFolder
// so a stubborn worker is retried and surfaced to the caller.
func (c *HarnessReviewController) runReview(w http.ResponseWriter, r *http.Request) {
	if c.Coordinator == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-review/run")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Harness review control routes are loopback-only", nil)
		return
	}
	var in RunHarnessReviewRequest
	if r.ContentLength > 0 {
		if err := decodeJSON(r, &in); err != nil {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
			return
		}
	}
	sid := sessionID(r)
	if c.Store != nil {
		var sessProjectID domain.ProjectID
		if sess, found, sErr := c.Store.GetSession(r.Context(), sid); sErr == nil && found {
			sessProjectID = sess.ProjectID
		}
		zeroTouchAllowed := !fromAgent(r) || isZeroTouchProjectOrchestrator(r.Context(), r, c.Store, sessProjectID)
		var zeroTouchPolicy store.HarnessProjectPolicy
		var hasZeroTouchPolicy bool
		if studioSt, ok := c.Store.(harnessloop.StudioReviewStore); ok && sessProjectID != "" {
			if pol, pErr := studioSt.GetHarnessProjectPolicy(r.Context(), sessProjectID); pErr == nil &&
				strings.EqualFold(pol.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease) && zeroTouchAllowed {
				zeroTouchPolicy = pol
				hasZeroTouchPolicy = true
			}
		}

		grant, gErr := c.Store.GetHarnessGrant(r.Context(), sid)
		if gErr != nil {
			if stderrors.Is(gErr, store.ErrHarnessGrantNotFound) {
				if seeder, ok := c.Store.(interface {
					UpsertHarnessGrant(context.Context, store.UpsertHarnessGrantInput) (store.HarnessGrant, error)
				}); ok {
					execModel := ""
					if sessProjectID != "" {
						if resolvedCfg, rErr := c.Store.ResolveRoleConfig(r.Context(), string(sessProjectID), string(sid), "EXECUTOR"); rErr == nil && strings.TrimSpace(resolvedCfg.Model) != "" {
							execModel = strings.TrimSpace(resolvedCfg.Model)
						}
					}
					if execModel == "" {
						if cfgs, lErr := c.Store.ListRoleConfigs(r.Context(), "", ""); lErr == nil {
							for _, cfg := range cfgs {
								if cfg.Role == "EXECUTOR" && strings.TrimSpace(cfg.Model) != "" {
									if cfg.ScopeType == store.HarnessRoleScopeSession && cfg.ScopeID == string(sid) {
										execModel = cfg.Model
										break
									}
									if (cfg.ScopeType == store.HarnessRoleScopeProject && cfg.ScopeID == string(sessProjectID)) || execModel == "" {
										execModel = cfg.Model
									}
								}
							}
						}
					}
					if execModel == "" {
						execModel = "default"
					}
					scope := strings.TrimSpace(in.Scope)
					if scope == "" && in.ReadOnly {
						scope = "READ_ONLY"
					}
					seededGrant, uErr := seeder.UpsertHarnessGrant(r.Context(), store.UpsertHarnessGrantInput{
						SessionID:         sid,
						Scope:             scope,
						Role:              "EXECUTOR",
						Model:             execModel,
						OwnerOLID:         strings.TrimSpace(in.OwnerOLID),
						Phase:             "PHASE_2",
						GuildID:           strings.TrimSpace(in.GuildID),
						DAGNodeID:         strings.TrimSpace(in.DAGNodeID),
						QualityContractID: strings.TrimSpace(in.QualityContractID),
					})
					if uErr == nil {
						if hasZeroTouchPolicy {
							if autoApprover, aOK := c.Store.(interface {
								AutoApproveGrantForZeroTouchLease(ctx context.Context, sessionID domain.SessionID, dagNodeID, guildID, qualityContractID, workspaceMode, autonomyLeaseID string) (store.HarnessGrant, bool, error)
							}); aOK {
								approvedGrant, _, autoErr := autoApprover.AutoApproveGrantForZeroTouchLease(
									r.Context(),
									sid,
									firstNonEmptyTrimmed(in.DAGNodeID, seededGrant.DAGNodeID),
									firstNonEmptyTrimmed(in.GuildID, seededGrant.GuildID),
									firstNonEmptyTrimmed(in.QualityContractID, seededGrant.QualityContractID),
									zeroTouchPolicy.WorkspaceMode,
									"OL-AUTO-ZERO-TOUCH-"+string(sessProjectID),
								)
								if autoErr != nil {
									writeHarnessReviewError(w, r, autoErr)
									return
								}
								grant = approvedGrant
								gErr = nil
							}
						}
						if gErr != nil {
							writeHarnessReviewError(w, r, store.ErrHarnessGrantNotApproved)
							return
						}
					}
				}
			}
			if gErr != nil {
				writeHarnessReviewError(w, r, gErr)
				return
			}
		}
		if grant.ApprovalStatus == store.HarnessGrantPending && hasZeroTouchPolicy {
			if autoApprover, aOK := c.Store.(interface {
				AutoApproveGrantForZeroTouchLease(ctx context.Context, sessionID domain.SessionID, dagNodeID, guildID, qualityContractID, workspaceMode, autonomyLeaseID string) (store.HarnessGrant, bool, error)
			}); aOK {
				approvedGrant, _, autoErr := autoApprover.AutoApproveGrantForZeroTouchLease(
					r.Context(),
					sid,
					firstNonEmptyTrimmed(in.DAGNodeID, grant.DAGNodeID),
					firstNonEmptyTrimmed(in.GuildID, grant.GuildID),
					firstNonEmptyTrimmed(in.QualityContractID, grant.QualityContractID),
					zeroTouchPolicy.WorkspaceMode,
					"OL-AUTO-ZERO-TOUCH-"+string(sessProjectID),
				)
				if autoErr != nil {
					writeHarnessReviewError(w, r, autoErr)
					return
				}
				grant = approvedGrant
			}
		}
		if err := grant.ValidateApprovedForRun(); err != nil {
			writeHarnessReviewError(w, r, err)
			return
		}
		if execCfg, ok := grant.LockedRoleConfig("EXECUTOR"); ok {
			if strings.TrimSpace(execCfg.Provider) != "" {
				in.ExecutorProvider = execCfg.Provider
			}
			if strings.TrimSpace(execCfg.Model) != "" {
				in.ExecutorModel = execCfg.Model
			}
		}
		if qaCfg, ok := grant.LockedRoleConfig("TESTER"); ok {
			if strings.TrimSpace(qaCfg.Provider) != "" {
				in.ReviewerProvider = qaCfg.Provider
			}
			if strings.TrimSpace(qaCfg.Model) != "" {
				in.ReviewerModel = qaCfg.Model
			}
		}
		if fromAgent(r) {
			existingSnapshot, snapshotError := c.Store.GetHarnessReviewSnapshot(r.Context(), sid)
			if snapshotError == nil {
				if strings.TrimSpace(existingSnapshot.State.ActiveRunID) != "" && !existingSnapshot.State.StopNotConfirmed {
					envelope.WriteJSON(w, http.StatusOK, c.snapshotDTOWithEvidence(r.Context(), existingSnapshot))
					return
				}
				if c.oldResultsCount(r.Context(), sid) {
					checker, hasChecker := c.Store.(interface {
						HasPostApprovalRoundOnRevision(context.Context, domain.SessionID, string) (bool, error)
					})
					if hasChecker {
						checkRevision := strings.TrimSpace(existingSnapshot.State.CurrentRevision)
						if checkRevision == "" {
							checkRevision = strings.TrimSpace(grant.BaseRevision)
						}
						if strings.TrimSpace(existingSnapshot.State.ActiveRunID) == "" && checkRevision != "" {
							alreadyReviewed, checkError := checker.HasPostApprovalRoundOnRevision(r.Context(), sid, checkRevision)
							if checkError == nil && alreadyReviewed {
								envelope.WriteJSON(w, http.StatusOK, c.snapshotDTOWithEvidence(r.Context(), existingSnapshot))
								return
							}
						}
					}
				}
			}
		}
	}
	snap, err := c.Coordinator.TriggerReview(context.WithoutCancel(r.Context()), harnessloop.TriggerReviewInput{
		SessionID:         sid,
		ExecutorProvider:  in.ExecutorProvider,
		ExecutorModel:     in.ExecutorModel,
		ReviewerProvider:  in.ReviewerProvider,
		ReviewerModel:     in.ReviewerModel,
		GuildID:           strings.TrimSpace(in.GuildID),
		DAGNodeID:         strings.TrimSpace(in.DAGNodeID),
		QualityContractID: strings.TrimSpace(in.QualityContractID),
		CoalesceDuplicate: fromAgent(r),
	})
	if err != nil {
		writeHarnessReviewError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, c.snapshotDTOWithEvidence(r.Context(), snap))
}

func (c *HarnessReviewController) submitQA(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil || c.Coordinator == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-review/qa-submit")
		return
	}
	var in submitQARequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	sid := sessionID(r)
	callerInfo := access.CallerFrom(r.Context())
	if callerInfo.Kind == access.CallerSession {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_QA_FORBIDDEN", "Executor sessions cannot submit QA verdicts", nil)
		return
	}
	if callerInfo.Kind == access.CallerToken {
		if callerInfo.Grant == nil || callerInfo.Grant.Harness == nil || callerInfo.Grant.Harness.EffectiveRole() != access.HarnessRoleQAVerifier {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_QA_SCOPE_MISMATCH", "QA submission requires a QA_VERIFIER scoped token bound to session, run, and revision", nil)
			return
		}
		if callerInfo.Grant.Harness.SessionID == "" || callerInfo.Grant.Harness.SessionID != string(sid) ||
			callerInfo.Grant.Harness.RunID == "" || strings.TrimSpace(in.RunID) == "" || callerInfo.Grant.Harness.RunID != strings.TrimSpace(in.RunID) ||
			callerInfo.Grant.Harness.Revision == "" || strings.TrimSpace(in.ExpectedRevision) == "" || callerInfo.Grant.Harness.Revision != strings.TrimSpace(in.ExpectedRevision) {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_QA_SCOPE_MISMATCH", "QA token scope does not match session, runId, or expectedRevision", nil)
			return
		}
	}
	curSnap, snapErr := c.Store.GetHarnessReviewSnapshot(r.Context(), sid)
	if snapErr != nil {
		writeHarnessReviewError(w, r, snapErr)
		return
	}
	expectedRev := strings.TrimSpace(in.ExpectedRevision)
	if expectedRev == "" {
		expectedRev = strings.TrimSpace(curSnap.State.CurrentRevision)
	}
	if expectedRev == "" {
		runID := strings.TrimSpace(in.RunID)
		if runID == "" {
			runID = curSnap.State.ActiveRunID
		}
		if runID != "" {
			_, _ = c.Store.MarkNeedsYouKeepLockForRound(r.Context(), sid, runID, strings.TrimSpace(in.QARoundID), "", "Expected revision is missing before QA verdict acceptance", nil)
		} else {
			_, _ = c.Store.MarkNeedsYou(r.Context(), sid, "Expected revision is missing before QA verdict acceptance", nil)
		}
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_REVISION_MISSING", "Expected revision is missing before QA verdict acceptance", nil)
		return
	}
	findings := make([]store.HarnessReviewFinding, 0, len(in.Findings))
	for _, f := range in.Findings {
		findings = append(findings, f.toStoreFinding())
	}
	snap, err := c.Coordinator.SubmitQA(r.Context(), harnessloop.SubmitQAInput{
		SessionID:            sessionID(r),
		RunID:                in.RunID,
		QARoundID:            in.QARoundID,
		ExpectedRevision:     in.ExpectedRevision,
		Status:               in.Status,
		MissingEvidenceKinds: in.MissingEvidenceKinds,
		Summary:              in.Summary,
		Findings:             findings,
	})
	if err != nil {
		writeHarnessReviewError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, c.snapshotDTOWithEvidence(r.Context(), snap))
}

// writeHarnessReviewError answers a refused or failed review request. The code tells the app, the "ao" command, and the AI
// tools what stands in the way; the message says it in words, and locked or changed files are named.
func writeHarnessReviewError(w http.ResponseWriter, r *http.Request, err error) {
	if writeWorkplaceRefusal(w, r, err) {
		return
	}
	switch {
	case stderrors.Is(err, harnessloop.ErrWorkerTurnFirst):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_WORKER_TURN_FIRST", err.Error(), nil)
	case isTaskUndoError(err):
		writeTaskUndoError(w, r, err)
	case stderrors.Is(err, store.ErrHarnessRunBusy):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_RUN_BUSY", err.Error(), nil)
	case stderrors.Is(err, store.ErrWorktreeBlockedOrBusy):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_WORKTREE_BUSY", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessStaleRun):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_STALE_RUN", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessVerdictConflict):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_VERDICT_CONFLICT", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrEscalationLocked):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_ESCALATION_LOCKED", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessRoleSameModel):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_ROLE_INDEPENDENCE_VIOLATION", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessGrantScopeUnbounded):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_GRANT_SCOPE_UNBOUNDED", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessProtectedBranchLease):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_PROTECTED_BRANCH_LEASE", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessResourceLeaseBusy):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_RESOURCE_LEASE_BUSY", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrAntimockRejected):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_ANTIMOCK_REJECTED", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrQualityContractRequired):
		envelope.WriteAPIError(w, r, http.StatusPreconditionFailed, "validation", "HARNESS_QUALITY_CONTRACT_REQUIRED", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrSessionNotFound):
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "SESSION_NOT_FOUND", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrWorktreeMissing):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_WORKTREE_MISSING", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrScopeViolation):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_SCOPE_VIOLATION", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrMissingVerificationConfig):
		envelope.WriteAPIError(w, r, http.StatusPreconditionFailed, "validation", "HARNESS_MISSING_VERIFICATION_CONFIG", err.Error(), nil)
	case stderrors.Is(err, review.ErrReviewerReadOnlyUnsupported):
		envelope.WriteAPIError(w, r, http.StatusPreconditionFailed, "validation", "HARNESS_REVIEWER_NOT_READ_ONLY", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessGrantNotFound), stderrors.Is(err, store.ErrHarnessGrantNotApproved), stderrors.Is(err, store.ErrHarnessGrantIncomplete):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_GRANT_REQUIRED", err.Error(), nil)
	default:
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_REVIEW_FAILED", err.Error(), nil)
	}
}
