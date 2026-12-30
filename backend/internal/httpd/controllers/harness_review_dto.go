package controllers

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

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
	MissingEvidenceKinds []string                `json:"missingEvidenceKinds,omitempty"`
	RunID                string                  `json:"runId"`
	QARoundID            string                  `json:"qaRoundId"`
	ExpectedRevision     string                  `json:"expectedRevision"`
	Status               string                  `json:"status"`
	Summary              string                  `json:"summary"`
	Findings             []flexibleReviewFinding `json:"findings"`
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

	var latestStatus, execProv, execMod, revProv, revMod string
	if n := len(snap.Rounds); n > 0 {
		last := snap.Rounds[n-1]
		latestStatus = last.Status
		execProv, execMod = last.ExecutorProvider, last.ExecutorModel
		revProv, revMod = last.ReviewerProvider, last.ReviewerModel
	}

	return HarnessReviewSnapshotDTO{
		State: HarnessReviewStateDTO{
			SessionID:               snap.State.SessionID,
			ActiveRunID:             snap.State.RunAtWork(),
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
