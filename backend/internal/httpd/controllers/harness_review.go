package controllers

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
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
}

type upsertRoleConfigRequest struct {
	ScopeType string          `json:"scopeType"`
	ScopeID   string          `json:"scopeId"`
	Role      string          `json:"role"`
	Provider  string          `json:"provider"`
	Model     string          `json:"model"`
	Effort    string          `json:"effort"`
	Fallbacks json.RawMessage `json:"fallbacks"`
}

type submitQARequest struct {
	RunID            string                  `json:"runId"`
	QARoundID        string                  `json:"qaRoundId"`
	ExpectedRevision string                  `json:"expectedRevision"`
	Status           string                  `json:"status"`
	Summary          string                  `json:"summary"`
	Findings         []flexibleReviewFinding `json:"findings"`
}

type flexibleReviewFinding struct {
	ACID              string          `json:"acId"`
	Evidence          string          `json:"evidence"`
	Scope             string          `json:"scope"`
	Line              int             `json:"line,omitempty"`
	Suggestion        string          `json:"suggestion,omitempty"`
	Severity          string          `json:"severity,omitempty"`
	Message           string          `json:"message,omitempty"`
	ID                string          `json:"id,omitempty"`
	Tier              string          `json:"tier,omitempty"`
	GuildID           string          `json:"guildId,omitempty"`
	File              string          `json:"file,omitempty"`
	Title             string          `json:"title,omitempty"`
	Description       string          `json:"description,omitempty"`
	AttackVector      string          `json:"attackVector,omitempty"`
	PoCSteps          json.RawMessage `json:"pocSteps,omitempty"`
	EvidenceArtifacts []string        `json:"evidenceArtifacts,omitempty"`
}

func (f flexibleReviewFinding) toStoreFinding() store.HarnessReviewFinding {
	acID := strings.TrimSpace(f.ACID)
	id := strings.TrimSpace(f.ID)
	if id == "" {
		id = acID
	}
	if acID == "" {
		acID = id
	}
	file := strings.TrimSpace(f.Scope)
	if file == "" {
		file = strings.TrimSpace(f.File)
	}
	desc := strings.TrimSpace(f.Evidence)
	if desc == "" {
		desc = strings.TrimSpace(f.Description)
	}
	title := strings.TrimSpace(f.Message)
	if title == "" {
		title = strings.TrimSpace(f.Title)
	}
	return store.HarnessReviewFinding{
		ID:                id,
		ACID:              acID,
		GuildID:           strings.TrimSpace(f.GuildID),
		Severity:          strings.TrimSpace(f.Severity),
		Tier:              strings.TrimSpace(f.Tier),
		File:              file,
		Line:              f.Line,
		Title:             title,
		Description:       desc,
		Suggestion:        strings.TrimSpace(f.Suggestion),
		AttackVector:      strings.TrimSpace(f.AttackVector),
		PoCSteps:          parseFlexibleStringList(f.PoCSteps),
		EvidenceArtifacts: normalizeTrimmedSlice(f.EvidenceArtifacts),
	}
}

func parseFlexibleStringList(raw json.RawMessage) []string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	var list []string
	if err := json.Unmarshal(raw, &list); err == nil {
		return normalizeTrimmedSlice(list)
	}
	var single string
	if err := json.Unmarshal(raw, &single); err == nil {
		if clean := strings.TrimSpace(single); clean != "" {
			return []string{clean}
		}
	}
	return nil
}

func normalizeTrimmedSlice(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if clean := strings.TrimSpace(s); clean != "" {
			out = append(out, clean)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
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
			if checker, ok := c.Store.(interface {
				HasPostApprovalRoundOnRevision(context.Context, domain.SessionID, string) (bool, error)
			}); ok {
				if existingSnap, snapErr := c.Store.GetHarnessReviewSnapshot(r.Context(), sid); snapErr == nil {
					checkRev := strings.TrimSpace(existingSnap.State.CurrentRevision)
					if checkRev == "" {
						checkRev = strings.TrimSpace(grant.BaseRevision)
					}
					if strings.TrimSpace(existingSnap.State.ActiveRunID) == "" && checkRev != "" {
						if ran, err := checker.HasPostApprovalRoundOnRevision(r.Context(), sid, checkRev); err == nil && ran {
							envelope.WriteJSON(w, http.StatusOK, c.snapshotDTOWithEvidence(r.Context(), existingSnap))
							return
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
	caller := access.CallerFrom(r.Context())
	if caller.Kind == access.CallerSession {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_QA_FORBIDDEN", "Executor sessions cannot submit QA verdicts", nil)
		return
	}
	if caller.Kind == access.CallerToken {
		if caller.Grant == nil || caller.Grant.Harness == nil || caller.Grant.Harness.EffectiveRole() != access.HarnessRoleQAVerifier {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_QA_SCOPE_MISMATCH", "QA submission requires a QA_VERIFIER scoped token bound to session, run, and revision", nil)
			return
		}
		if caller.Grant.Harness.SessionID == "" || caller.Grant.Harness.SessionID != string(sid) ||
			caller.Grant.Harness.RunID == "" || strings.TrimSpace(in.RunID) == "" || caller.Grant.Harness.RunID != strings.TrimSpace(in.RunID) ||
			caller.Grant.Harness.Revision == "" || strings.TrimSpace(in.ExpectedRevision) == "" || caller.Grant.Harness.Revision != strings.TrimSpace(in.ExpectedRevision) {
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
		SessionID:        sessionID(r),
		RunID:            in.RunID,
		QARoundID:        in.QARoundID,
		ExpectedRevision: in.ExpectedRevision,
		Status:           in.Status,
		Summary:          in.Summary,
		Findings:         findings,
	})
	if err != nil {
		writeHarnessReviewError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, c.snapshotDTOWithEvidence(r.Context(), snap))
}

func writeHarnessReviewError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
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

func isKnownHarnessProvider(s string) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "agy", "codex", "claude-code", "claude", "openai", "anthropic", "gemini":
		return true
	default:
		return false
	}
}

func isKnownHarnessEffort(s string) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "low", "medium", "high", "max", "xhigh", "minimal", "none":
		return true
	default:
		return false
	}
}

func parseFallbacks(raw json.RawMessage) ([]string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil, nil
	}
	var asStrings []string
	if err := json.Unmarshal(raw, &asStrings); err == nil {
		out := make([]string, 0, len(asStrings))
		for _, item := range asStrings {
			clean := strings.TrimSpace(item)
			if clean == "" {
				continue
			}
			if !strings.Contains(clean, "/") && !strings.Contains(clean, ":") && isKnownHarnessProvider(clean) {
				out = append(out, clean+"/")
				continue
			}
			out = append(out, clean)
		}
		return out, nil
	}
	var asObjs []HarnessRoleFallbackDTO
	if err := json.Unmarshal(raw, &asObjs); err == nil {
		out := make([]string, 0, len(asObjs))
		for _, o := range asObjs {
			p := strings.TrimSpace(o.Provider)
			m := strings.TrimSpace(o.Model)
			e := strings.TrimSpace(o.Effort)
			var entry string
			switch {
			case p != "":
				// Preserve the slash even when model is empty so provider-only entries
				// ("agy/") round-trip as {provider: "agy", model: ""} instead of being
				// misclassified as a bare model name.
				entry = p + "/" + m
			case m != "" && isKnownHarnessProvider(m):
				entry = m + "/"
			case m != "":
				entry = m
			}
			if e != "" && entry != "" {
				entry += ":" + e
			}
			if entry != "" {
				out = append(out, entry)
			}
		}
		return out, nil
	}
	return nil, stderrors.New("fallbacks must be a string array or role fallback array")
}

func formatRoleFallbacksDTO(rawFallbacks []string) []HarnessRoleFallbackDTO {
	fallbacks := make([]HarnessRoleFallbackDTO, 0, len(rawFallbacks))
	for _, raw := range rawFallbacks {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		if strings.Contains(trimmed, "/") {
			parts := strings.SplitN(trimmed, ":", 2)
			effort := ""
			if len(parts) == 2 {
				effort = strings.TrimSpace(parts[1])
			}
			pm := strings.SplitN(parts[0], "/", 2)
			fallbacks = append(fallbacks, HarnessRoleFallbackDTO{
				Provider: strings.TrimSpace(pm[0]),
				Model:    strings.TrimSpace(pm[1]),
				Effort:   effort,
			})
			continue
		}
		if strings.Contains(trimmed, ":") {
			parts := strings.SplitN(trimmed, ":", 2)
			left := strings.TrimSpace(parts[0])
			right := strings.TrimSpace(parts[1])
			if isKnownHarnessProvider(left) {
				if right == "" || isKnownHarnessEffort(right) {
					fallbacks = append(fallbacks, HarnessRoleFallbackDTO{Provider: left, Effort: right})
				} else {
					// Legacy "provider:model" format (e.g. "codex:gpt-5.4").
					fallbacks = append(fallbacks, HarnessRoleFallbackDTO{Provider: left, Model: right})
				}
			} else {
				fallbacks = append(fallbacks, HarnessRoleFallbackDTO{Model: left, Effort: right})
			}
			continue
		}
		if isKnownHarnessProvider(trimmed) {
			fallbacks = append(fallbacks, HarnessRoleFallbackDTO{Provider: trimmed})
		} else {
			fallbacks = append(fallbacks, HarnessRoleFallbackDTO{Model: trimmed})
		}
	}
	return fallbacks
}

func toRoleConfigDTO(cfg store.HarnessRoleConfig) HarnessRoleConfigDTO {
	return HarnessRoleConfigDTO{
		ScopeType: cfg.ScopeType,
		ScopeID:   cfg.ScopeID,
		Role:      cfg.Role,
		Provider:  cfg.Provider,
		Model:     cfg.Model,
		Effort:    cfg.Effort,
		Fallbacks: formatRoleFallbacksDTO(cfg.Fallbacks),
		UpdatedAt: cfg.UpdatedAt,
	}
}

func (c *HarnessReviewController) snapshotDTOWithEvidence(ctx context.Context, snap store.HarnessReviewSnapshot) HarnessReviewSnapshotDTO {
	dto := toReviewSnapshotDTO(snap)
	if c != nil && c.Store != nil && snap.State.SessionID != "" {
		if studioSt, ok := c.Store.(harnessloop.StudioReviewStore); ok {
			if arts, err := studioSt.ListHarnessEvidenceArtifactsForSession(ctx, snap.State.SessionID, ""); err == nil && len(arts) > 0 {
				dto.State.EvidenceArtifacts = arts
			}
		}
	}
	return dto
}

func toReviewFindingDTO(f store.HarnessReviewFinding) HarnessReviewFindingDTO {
	acID := strings.TrimSpace(f.ACID)
	if acID == "" {
		acID = strings.TrimSpace(f.ID)
	}
	id := strings.TrimSpace(f.ID)
	if id == "" {
		id = acID
	}
	return HarnessReviewFindingDTO{
		ACID:              acID,
		Evidence:          f.Description,
		Scope:             f.File,
		Line:              f.Line,
		Suggestion:        f.Suggestion,
		Severity:          f.Severity,
		Message:           f.Title,
		ID:                id,
		Tier:              f.Tier,
		GuildID:           f.GuildID,
		File:              f.File,
		Title:             f.Title,
		Description:       f.Description,
		AttackVector:      f.AttackVector,
		PoCSteps:          f.PoCSteps,
		EvidenceArtifacts: f.EvidenceArtifacts,
	}
}

func toReviewSnapshotDTO(snap store.HarnessReviewSnapshot) HarnessReviewSnapshotDTO {
	rounds := make([]HarnessReviewRoundDTO, 0, len(snap.Rounds))
	var latestRealAppVerifiedRevision string
	for _, rnd := range snap.Rounds {
		if v := strings.TrimSpace(rnd.RealAppVerifiedRevision); v != "" {
			latestRealAppVerifiedRevision = v
		}
		findings := make([]HarnessReviewFindingDTO, 0, len(rnd.Findings))
		for _, f := range rnd.Findings {
			findings = append(findings, toReviewFindingDTO(f))
		}
		rounds = append(rounds, HarnessReviewRoundDTO{
			ID:                      rnd.ID,
			SessionID:               rnd.SessionID,
			RunID:                   rnd.RunID,
			Stage:                   mapStageForUI(rnd.Stage, rnd.Status, "", false),
			RoundNo:                 rnd.RoundNo,
			Revision:                rnd.Revision,
			RealAppVerifiedRevision: rnd.RealAppVerifiedRevision,
			Status:                  rnd.Status,
			GuildID:                 rnd.GuildID,
			ReviewerRole:            rnd.ReviewerRole,
			AntiMockPassed:          rnd.AntiMockPassed,
			AttackSurfaceJSON:       rnd.AttackSurfaceJSON,
			ExecutorProvider:        rnd.ExecutorProvider,
			ExecutorModel:           rnd.ExecutorModel,
			ReviewerProvider:        rnd.ReviewerProvider,
			ReviewerModel:           rnd.ReviewerModel,
			Summary:                 rnd.Summary,
			Findings:                findings,
			LintOutput:              rnd.LintOutput,
			StartedAt:               rnd.StartedAt,
			FinishedAt:              rnd.FinishedAt,
		})
	}

	var latestStatus string
	var execProv, execMod, revProv, revMod string
	if n := len(snap.Rounds); n > 0 {
		last := snap.Rounds[n-1]
		latestStatus = last.Status
		execProv = last.ExecutorProvider
		execMod = last.ExecutorModel
		revProv = last.ReviewerProvider
		revMod = last.ReviewerModel
	}

	return HarnessReviewSnapshotDTO{
		State: HarnessReviewStateDTO{
			SessionID:               snap.State.SessionID,
			ActiveRunID:             snap.State.ActiveRunID,
			ActiveQARoundID:         snap.State.ActiveQARoundID,
			ActivePID:               snap.State.ActivePID,
			ActivePIDStartedAt:      snap.State.ActivePIDStartedAt,
			ActiveStage:             mapStageForUI(snap.State.ActiveStage, latestStatus, snap.State.ReviewStatus, snap.State.EscalationLocked),
			ReviewStatus:            snap.State.ReviewStatus,
			CurrentPhase:            snap.State.CurrentPhase,
			RedteamFailCount:        snap.State.RedteamFailCount,
			ActiveMutexKey:          snap.State.ActiveMutexKey,
			QualityContractID:       snap.State.QualityContractID,
			RealAppVerifiedRevision: latestRealAppVerifiedRevision,
			LintAttempts:            snap.State.LintAttempts,
			QAFailCount:             snap.State.QAFailCount,
			CurrentRevision:         snap.State.CurrentRevision,
			LastLintDigest:          snap.State.LastLintDigest,
			LintCmd:                 snap.State.LintCmd,
			TestCmd:                 snap.State.TestCmd,
			EscalationLocked:        snap.State.EscalationLocked,
			StaleReason:             snap.State.StaleReason,
			StaleAt:                 snap.State.StaleAt,
			NeedsYouReason:          snap.State.NeedsYouReason,
			ViolatingFiles:          snap.State.ViolatingFiles,
			UpdatedAt:               snap.State.UpdatedAt,
			ExecutorProvider:        execProv,
			ExecutorModel:           execMod,
			ReviewerProvider:        revProv,
			ReviewerModel:           revMod,
		},
		Rounds: rounds,
	}
}

func mapStageForUI(stage, latestStatus, reviewStatus string, escalationLocked bool) string {
	switch strings.ToUpper(strings.TrimSpace(stage)) {
	case store.HarnessStageSpecQA:
		return "SPEC_QA"
	case store.HarnessStageLint:
		return "LINT_TEST"
	case store.HarnessStageQA, store.HarnessStageReview:
		return "QA_REVIEW"
	case store.HarnessStageRedTeam:
		return "BLACKBOX_REDTEAM"
	case store.HarnessStageCTO:
		return "CTO_RUNNING"
	case store.HarnessStageFix:
		return "EXECUTOR_FIX"
	case store.HarnessStageIdle, "":
		if rs := strings.ToUpper(strings.TrimSpace(reviewStatus)); rs != "" {
			return rs
		}
		if escalationLocked {
			return "CTO_ARBITRATION"
		}
		switch strings.ToUpper(strings.TrimSpace(latestStatus)) {
		case store.HarnessRoundStatusPass:
			return "QA_PASS"
		case store.HarnessRoundStatusQAFail:
			return "QA_FAIL"
		case store.HarnessRoundStatusRedTeamFail:
			return "REDTEAM_FAIL"
		case store.HarnessRoundStatusLintFail:
			return "EXECUTOR_FIX"
		case store.HarnessRoundStatusInterrupted:
			return "INTERRUPTED"
		default:
			return "IDLE"
		}
	default:
		return stage
	}
}

func firstNonEmptyTrimmed(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func isZeroTouchProjectOrchestrator(
	ctx context.Context,
	r *http.Request,
	sessionLookup interface {
		GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	},
	projectID domain.ProjectID,
) bool {
	if r == nil || sessionLookup == nil || strings.TrimSpace(string(projectID)) == "" {
		return false
	}
	if requestscope.IsLAN(r.Context()) {
		return false
	}
	callerSessionID := strings.TrimSpace(caller.From(r.Context()))
	if callerSessionID == "" {
		callerSessionID = strings.TrimSpace(r.Header.Get(caller.Header))
	}
	if callerSessionID == "" {
		return false
	}
	callerSess, found, err := sessionLookup.GetSession(ctx, domain.SessionID(callerSessionID))
	if err != nil || !found || callerSess.IsTerminated {
		return false
	}
	if callerSess.Kind != domain.KindOrchestrator || callerSess.ProjectID != projectID {
		return false
	}
	policyReader, ok := sessionLookup.(interface {
		GetHarnessProjectPolicy(ctx context.Context, projectID domain.ProjectID) (store.HarnessProjectPolicy, error)
	})
	if !ok {
		return false
	}
	pol, err := policyReader.GetHarnessProjectPolicy(ctx, projectID)
	if err != nil {
		return false
	}
	return strings.EqualFold(pol.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease)
}
