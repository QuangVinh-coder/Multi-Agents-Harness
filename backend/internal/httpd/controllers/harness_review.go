package controllers

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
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

type roleFallbackDTO struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Effort   string `json:"effort,omitempty"`
}

type roleConfigDTO struct {
	ScopeType string            `json:"scopeType"`
	ScopeID   string            `json:"scopeId"`
	Role      string            `json:"role"`
	Provider  string            `json:"provider"`
	Model     string            `json:"model"`
	Effort    string            `json:"effort"`
	Fallbacks []roleFallbackDTO `json:"fallbacks"`
	UpdatedAt time.Time         `json:"updatedAt"`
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

type runReviewRequest struct {
	ExecutorProvider string `json:"executorProvider"`
	ExecutorModel    string `json:"executorModel"`
	ReviewerProvider string `json:"reviewerProvider"`
	ReviewerModel    string `json:"reviewerModel"`
	Scope            string `json:"scope"`
	OwnerOLID        string `json:"ownerOlId"`
	ReadOnly         bool   `json:"readOnly"`
}

type reviewFindingDTO struct {
	ACID        string `json:"acId"`
	Evidence    string `json:"evidence"`
	Scope       string `json:"scope"`
	Severity    string `json:"severity,omitempty"`
	Message     string `json:"message,omitempty"`
	ID          string `json:"id,omitempty"`
	Tier        string `json:"tier,omitempty"`
	File        string `json:"file,omitempty"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
}

type submitQARequest struct {
	RunID            string             `json:"runId"`
	QARoundID        string             `json:"qaRoundId"`
	ExpectedRevision string             `json:"expectedRevision"`
	Status           string             `json:"status"`
	Summary          string             `json:"summary"`
	Findings         []reviewFindingDTO `json:"findings"`
}

type reviewStateDTO struct {
	SessionID          domain.SessionID `json:"sessionId"`
	ActiveRunID        string           `json:"activeRunId"`
	ActiveQARoundID    string           `json:"activeQaRoundId,omitempty"`
	ActivePID          int              `json:"activePid"`
	ActivePIDStartedAt *time.Time       `json:"activePidStartedAt,omitempty"`
	ActiveStage        string           `json:"activeStage"`
	ReviewStatus       string           `json:"reviewStatus,omitempty"`
	LintAttempts       int              `json:"lintAttempts"`
	QAFailCount        int              `json:"qaFailCount"`
	CurrentRevision    string           `json:"currentRevision"`
	LastLintDigest     string           `json:"lastLintDigest"`
	LintCmd            string           `json:"lintCmd"`
	TestCmd            string           `json:"testCmd"`
	EscalationLocked   bool             `json:"escalationLocked"`
	StaleReason        string           `json:"staleReason,omitempty"`
	StaleAt            *time.Time       `json:"staleAt,omitempty"`
	NeedsYouReason     string           `json:"needsYouReason,omitempty"`
	ViolatingFiles     []string         `json:"violatingFiles,omitempty"`
	UpdatedAt          time.Time        `json:"updatedAt"`
	ExecutorProvider   string           `json:"executorProvider,omitempty"`
	ExecutorModel      string           `json:"executorModel,omitempty"`
	ReviewerProvider   string           `json:"reviewerProvider,omitempty"`
	ReviewerModel      string           `json:"reviewerModel,omitempty"`
}

type reviewRoundDTO struct {
	ID               string             `json:"id"`
	SessionID        domain.SessionID   `json:"sessionId"`
	RunID            string             `json:"runId"`
	Stage            string             `json:"stage"`
	RoundNo          int                `json:"roundNo"`
	Revision         string             `json:"revision"`
	Status           string             `json:"status"`
	ExecutorProvider string             `json:"executorProvider"`
	ExecutorModel    string             `json:"executorModel"`
	ReviewerProvider string             `json:"reviewerProvider"`
	ReviewerModel    string             `json:"reviewerModel"`
	Summary          string             `json:"summary"`
	Findings         []reviewFindingDTO `json:"findings"`
	LintOutput       string             `json:"lintOutput,omitempty"`
	StartedAt        time.Time          `json:"startedAt"`
	FinishedAt       *time.Time         `json:"finishedAt,omitempty"`
}

type reviewSnapshotDTO struct {
	State  reviewStateDTO   `json:"state"`
	Rounds []reviewRoundDTO `json:"rounds"`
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
	dtos := make([]roleConfigDTO, 0, len(cfgs))
	for _, cfg := range cfgs {
		dtos = append(dtos, toRoleConfigDTO(cfg))
	}
	envelope.WriteJSON(w, http.StatusOK, map[string]any{"configs": dtos})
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
	reviews := make([]reviewSnapshotDTO, 0, len(grants))
	for _, g := range grants {
		snap, snapErr := c.Store.GetHarnessReviewSnapshot(r.Context(), g.SessionID)
		if snapErr != nil {
			continue
		}
		reviews = append(reviews, toReviewSnapshotDTO(snap))
	}
	envelope.WriteJSON(w, http.StatusOK, map[string]any{"reviews": reviews})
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
	envelope.WriteJSON(w, http.StatusOK, toReviewSnapshotDTO(snap))
}

func (c *HarnessReviewController) runReview(w http.ResponseWriter, r *http.Request) {
	if c.Coordinator == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-review/run")
		return
	}
	var in runReviewRequest
	if r.ContentLength > 0 {
		if err := decodeJSON(r, &in); err != nil {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
			return
		}
	}
	sid := sessionID(r)
	if c.Store != nil {
		grant, gErr := c.Store.GetHarnessGrant(r.Context(), sid)
		if gErr != nil {
			if stderrors.Is(gErr, store.ErrHarnessGrantNotFound) {
				if seeder, ok := c.Store.(interface {
					UpsertHarnessGrant(context.Context, store.UpsertHarnessGrantInput) (store.HarnessGrant, error)
				}); ok {
					execModel := ""
					if cfgs, lErr := c.Store.ListRoleConfigs(r.Context(), "", ""); lErr == nil {
						for _, cfg := range cfgs {
							if cfg.Role == "EXECUTOR" && strings.TrimSpace(cfg.Model) != "" {
								if cfg.ScopeType == "TASK" && cfg.ScopeID == string(sid) {
									execModel = cfg.Model
									break
								}
								if cfg.ScopeType == "PROJECT" || execModel == "" {
									execModel = cfg.Model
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
					if _, uErr := seeder.UpsertHarnessGrant(r.Context(), store.UpsertHarnessGrantInput{
						SessionID: sid,
						Scope:     scope,
						Role:      "EXECUTOR",
						Model:     execModel,
						OwnerOLID: strings.TrimSpace(in.OwnerOLID),
						Phase:     "PHASE_2",
					}); uErr == nil {
						writeHarnessReviewError(w, r, store.ErrHarnessGrantNotApproved)
						return
					}
				}
			}
			writeHarnessReviewError(w, r, gErr)
			return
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
							envelope.WriteJSON(w, http.StatusOK, toReviewSnapshotDTO(existingSnap))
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
		CoalesceDuplicate: fromAgent(r),
	})
	if err != nil {
		writeHarnessReviewError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, toReviewSnapshotDTO(snap))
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
		if caller.Grant == nil || caller.Grant.Harness == nil {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_QA_SCOPE_MISMATCH", "QA submission requires a scoped QA token bound to session, run, and revision", nil)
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
		id := strings.TrimSpace(f.ACID)
		if id == "" {
			id = strings.TrimSpace(f.ID)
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
		findings = append(findings, store.HarnessReviewFinding{
			ID:          id,
			Severity:    strings.TrimSpace(f.Severity),
			Tier:        strings.TrimSpace(f.Tier),
			File:        file,
			Title:       title,
			Description: desc,
		})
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
	envelope.WriteJSON(w, http.StatusOK, toReviewSnapshotDTO(snap))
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

func parseFallbacks(raw json.RawMessage) ([]string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil, nil
	}
	var asStrings []string
	if err := json.Unmarshal(raw, &asStrings); err == nil {
		return asStrings, nil
	}
	var asObjs []roleFallbackDTO
	if err := json.Unmarshal(raw, &asObjs); err == nil {
		out := make([]string, 0, len(asObjs))
		for _, o := range asObjs {
			entry := strings.TrimSpace(o.Provider)
			if m := strings.TrimSpace(o.Model); m != "" {
				if entry != "" {
					entry += "/" + m
				} else {
					entry = m
				}
			}
			if e := strings.TrimSpace(o.Effort); e != "" {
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

func toRoleConfigDTO(cfg store.HarnessRoleConfig) roleConfigDTO {
	fallbacks := make([]roleFallbackDTO, 0, len(cfg.Fallbacks))
	for _, raw := range cfg.Fallbacks {
		parts := strings.SplitN(raw, ":", 2)
		effort := ""
		if len(parts) == 2 {
			effort = parts[1]
		}
		pm := strings.SplitN(parts[0], "/", 2)
		if len(pm) == 2 {
			fallbacks = append(fallbacks, roleFallbackDTO{Provider: pm[0], Model: pm[1], Effort: effort})
		} else {
			fallbacks = append(fallbacks, roleFallbackDTO{Model: pm[0], Effort: effort})
		}
	}
	return roleConfigDTO{
		ScopeType: cfg.ScopeType,
		ScopeID:   cfg.ScopeID,
		Role:      cfg.Role,
		Provider:  cfg.Provider,
		Model:     cfg.Model,
		Effort:    cfg.Effort,
		Fallbacks: fallbacks,
		UpdatedAt: cfg.UpdatedAt,
	}
}

func toReviewSnapshotDTO(snap store.HarnessReviewSnapshot) reviewSnapshotDTO {
	rounds := make([]reviewRoundDTO, 0, len(snap.Rounds))
	for _, rnd := range snap.Rounds {
		findings := make([]reviewFindingDTO, 0, len(rnd.Findings))
		for _, f := range rnd.Findings {
			findings = append(findings, reviewFindingDTO{
				ACID:        f.ID,
				Evidence:    f.Description,
				Scope:       f.File,
				Severity:    f.Severity,
				Message:     f.Title,
				ID:          f.ID,
				Tier:        f.Tier,
				File:        f.File,
				Title:       f.Title,
				Description: f.Description,
			})
		}
		rounds = append(rounds, reviewRoundDTO{
			ID:               rnd.ID,
			SessionID:        rnd.SessionID,
			RunID:            rnd.RunID,
			Stage:            mapStageForUI(rnd.Stage, rnd.Status, "", false),
			RoundNo:          rnd.RoundNo,
			Revision:         rnd.Revision,
			Status:           rnd.Status,
			ExecutorProvider: rnd.ExecutorProvider,
			ExecutorModel:    rnd.ExecutorModel,
			ReviewerProvider: rnd.ReviewerProvider,
			ReviewerModel:    rnd.ReviewerModel,
			Summary:          rnd.Summary,
			Findings:         findings,
			LintOutput:       rnd.LintOutput,
			StartedAt:        rnd.StartedAt,
			FinishedAt:       rnd.FinishedAt,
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

	return reviewSnapshotDTO{
		State: reviewStateDTO{
			SessionID:          snap.State.SessionID,
			ActiveRunID:        snap.State.ActiveRunID,
			ActiveQARoundID:    snap.State.ActiveQARoundID,
			ActivePID:          snap.State.ActivePID,
			ActivePIDStartedAt: snap.State.ActivePIDStartedAt,
			ActiveStage:        mapStageForUI(snap.State.ActiveStage, latestStatus, snap.State.ReviewStatus, snap.State.EscalationLocked),
			ReviewStatus:       snap.State.ReviewStatus,
			LintAttempts:       snap.State.LintAttempts,
			QAFailCount:        snap.State.QAFailCount,
			CurrentRevision:    snap.State.CurrentRevision,
			LastLintDigest:     snap.State.LastLintDigest,
			LintCmd:            snap.State.LintCmd,
			TestCmd:            snap.State.TestCmd,
			EscalationLocked:   snap.State.EscalationLocked,
			StaleReason:        snap.State.StaleReason,
			StaleAt:            snap.State.StaleAt,
			NeedsYouReason:     snap.State.NeedsYouReason,
			ViolatingFiles:     snap.State.ViolatingFiles,
			UpdatedAt:          snap.State.UpdatedAt,
			ExecutorProvider:   execProv,
			ExecutorModel:      execMod,
			ReviewerProvider:   revProv,
			ReviewerModel:      revMod,
		},
		Rounds: rounds,
	}
}

func mapStageForUI(stage, latestStatus, reviewStatus string, escalationLocked bool) string {
	switch strings.ToUpper(strings.TrimSpace(stage)) {
	case store.HarnessStageLint:
		return "LINT_TEST"
	case store.HarnessStageQA:
		return "QA_REVIEW"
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
