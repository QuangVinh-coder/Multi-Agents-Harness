package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

const (
	HarnessRoleScopeApp     = "APP"
	HarnessRoleScopeProject = "PROJECT"
	HarnessRoleScopeSession = "SESSION"

	HarnessAppScopeDefaultID = "default"

	HarnessStageIdle    = "IDLE"
	HarnessStageInit    = "INIT"
	HarnessStageSpecQA  = "SPEC_QA"
	HarnessStageLint    = "LINT"
	HarnessStageReview  = "REVIEW"
	HarnessStageQA      = "QA"
	HarnessStageRedTeam = "RED_TEAM"
	HarnessStageFix     = "FIX"
	HarnessStageCTO     = "CTO"

	HarnessReviewerRoleSpecQA     = "SPEC_QA"
	HarnessReviewerRoleQAVerifier = "QA_VERIFIER"
	HarnessReviewerRoleRedTeam    = "RED_TEAM"
	HarnessReviewerRoleCTO        = "CTO"

	HarnessReviewStatusInitialExec    = "INITIAL_EXEC"
	HarnessReviewStatusLintTest       = "LINT_TEST"
	HarnessReviewStatusQAReview       = "QA_REVIEW"
	HarnessReviewStatusRedTeamReview  = "REDTEAM_REVIEW"
	HarnessReviewStatusExecutorFix    = "EXECUTOR_FIX"
	HarnessReviewStatusQAPass         = "QA_PASS"
	HarnessReviewStatusQAFail         = "QA_FAIL"
	HarnessReviewStatusRedTeamFail    = "REDTEAM_FAIL"
	HarnessReviewStatusCTORunning     = "CTO_RUNNING"
	HarnessReviewStatusCTOArbitration = "CTO_ARBITRATION"
	HarnessReviewStatusStale          = "STALE"
	HarnessReviewStatusNeedsYou       = "NEEDS_YOU"

	HarnessRoundStatusRunning     = "RUNNING"
	HarnessRoundStatusPass        = "PASS"
	HarnessRoundStatusFail        = "FAIL"
	HarnessRoundStatusLintFail    = "LINT_FAIL"
	HarnessRoundStatusQAFail      = "QA_FAIL"
	HarnessRoundStatusRedTeamFail = "REDTEAM_FAIL"
	HarnessRoundStatusQABlocked   = "QA_BLOCKED"
	// HarnessRoundStatusQAEvidenceMissing asks for daemon reports without charging a code defect.
	HarnessRoundStatusQAEvidenceMissing = "QA_EVIDENCE_MISSING"
	HarnessRoundStatusInterrupted       = "INTERRUPTED"
	HarnessRoundStatusCTORetry          = "CTO_RETRY"
	HarnessRoundStatusCTOApprove        = "CTO_APPROVE"
	HarnessRoundStatusCTOEscalate       = "CTO_ESCALATE"

	HarnessMaxLintAttempts    = 2
	HarnessEscalationCap      = 2
	HarnessMaxCTORetries      = 3
	HarnessMaxTotalCTORetries = 10
)

var (
	ErrHarnessRoleConfigNotFound = stderrors.New("harness role config not found")
	ErrHarnessRoleSameModel      = stderrors.New("reviewer must not share the same provider and model as author")
	ErrHarnessRunBusy            = stderrors.New("harness review run already active for session")
	ErrHarnessStaleRun           = stderrors.New("harness review run is stale or revision changed")
	ErrHarnessVerdictConflict    = stderrors.New("harness review QA verdict conflicts with an already completed round")
)

// HarnessRoleConfig stores role routing and fallback settings at APP, PROJECT, or SESSION scope.
type HarnessRoleConfig struct {
	ScopeType string    `json:"scopeType"`
	ScopeID   string    `json:"scopeId"`
	Role      string    `json:"role"`
	Provider  string    `json:"provider"`
	Model     string    `json:"model"`
	Effort    string    `json:"effort"`
	Fallbacks []string  `json:"fallbacks"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// UpsertRoleConfigInput supplies fields to create or update a scoped role configuration.
type UpsertRoleConfigInput struct {
	ScopeType string
	ScopeID   string
	Role      string
	Provider  string
	Model     string
	Effort    string
	Fallbacks []string
}

// HarnessReviewFinding represents a single structured finding produced during a review, QA, or Red-Team round.
type HarnessReviewFinding struct {
	ID                string   `json:"id,omitempty"`
	Severity          string   `json:"severity,omitempty"`
	Tier              string   `json:"tier,omitempty"`
	GuildID           string   `json:"guildId,omitempty"`
	ACID              string   `json:"acId,omitempty"`
	File              string   `json:"file,omitempty"`
	Line              int      `json:"line,omitempty"`
	Title             string   `json:"title,omitempty"`
	Description       string   `json:"description,omitempty"`
	Suggestion        string   `json:"suggestion,omitempty"`
	AttackVector      string   `json:"attackVector,omitempty"`
	PoCSteps          []string `json:"pocSteps,omitempty"`
	EvidenceArtifacts []string `json:"evidenceArtifacts,omitempty"`
}

// HarnessReviewState holds the persistent M2/Studio review loop lock and counters for one session.
type HarnessReviewState struct {
	SessionID             domain.SessionID `json:"sessionId"`
	ActiveRunID           string           `json:"activeRunId"`
	ActivePID             int              `json:"activePid"`
	ActivePIDStartedAt    *time.Time       `json:"activePidStartedAt,omitempty"`
	ActiveReviewerHandle  string           `json:"activeReviewerHandle,omitempty"`
	ActiveLaunchID        string           `json:"activeLaunchId,omitempty"`
	ActiveReviewSessionID string           `json:"activeReviewSessionId,omitempty"`
	ActiveQARoundID       string           `json:"activeQaRoundId,omitempty"`
	ActiveStage           string           `json:"activeStage"`
	ReviewStatus          string           `json:"reviewStatus"`
	LintAttempts          int              `json:"lintAttempts"`
	QAFailCount           int              `json:"qaFailCount"`
	RedteamFailCount      int              `json:"redteamFailCount"`
	CurrentPhase          int              `json:"currentPhase"`
	ActiveMutexKey        string           `json:"activeMutexKey,omitempty"`
	QualityContractID     string           `json:"qualityContractId,omitempty"`
	CurrentRevision       string           `json:"currentRevision"`
	LastLintDigest        string           `json:"lastLintDigest"`
	LintCmd               string           `json:"lintCmd"`
	TestCmd               string           `json:"testCmd"`
	EscalationLocked      bool             `json:"escalationLocked"`
	StaleReason           string           `json:"staleReason,omitempty"`
	StaleAt               *time.Time       `json:"staleAt,omitempty"`
	NeedsYouReason        string           `json:"needsYouReason,omitempty"`
	ViolatingFiles        []string         `json:"violatingFiles,omitempty"`
	InitialExecDone       bool             `json:"initialExecDone,omitempty"`
	UpdatedAt             time.Time        `json:"updatedAt"`

	// StopNotConfirmed marks a lock whose run is over although its worker may still be alive and writing. Nobody else may
	// work in the folder until the worker is confirmed as stopped. ActiveStage is the stage in which the run ended.
	StopNotConfirmed bool `json:"-"`
	// stopWasTried says that NeedsYouReason also holds why the worker could not be stopped.
	stopWasTried bool
}

// HarnessReviewRound records one execution/review/QA/Red-Team/CTO round for a session and revision.
type HarnessReviewRound struct {
	ID                      string                 `json:"id"`
	SessionID               domain.SessionID       `json:"sessionId"`
	RunID                   string                 `json:"runId"`
	Stage                   string                 `json:"stage"`
	RoundNo                 int                    `json:"roundNo"`
	Revision                string                 `json:"revision"`
	Status                  string                 `json:"status"`
	GuildID                 string                 `json:"guildId,omitempty"`
	ReviewerRole            string                 `json:"reviewerRole"`
	AntiMockPassed          bool                   `json:"antiMockPassed"`
	AttackSurfaceJSON       string                 `json:"attackSurfaceJson,omitempty"`
	ExecutorProvider        string                 `json:"executorProvider"`
	ExecutorModel           string                 `json:"executorModel"`
	ReviewerProvider        string                 `json:"reviewerProvider"`
	ReviewerModel           string                 `json:"reviewerModel"`
	Summary                 string                 `json:"summary"`
	Findings                []HarnessReviewFinding `json:"findings"`
	LintOutput              string                 `json:"lintOutput"`
	RealAppVerifiedRevision string                 `json:"realAppVerifiedRevision,omitempty"`
	StartedAt               time.Time              `json:"startedAt"`
	FinishedAt              *time.Time             `json:"finishedAt,omitempty"`
}

// HarnessReviewSnapshot bundles the current review state and round history for a session.
type HarnessReviewSnapshot struct {
	State  HarnessReviewState   `json:"state"`
	Rounds []HarnessReviewRound `json:"rounds"`
}

// AcquireHarnessRunInput specifies parameters to lock a session and start a new review round.
type AcquireHarnessRunInput struct {
	SessionID         domain.SessionID
	RunID             string
	Stage             string
	Revision          string
	PID               int
	PIDStartedAt      *time.Time
	CoalesceDuplicate bool
	LintCmd           string
	TestCmd           string
	GuildID           string
	ReviewerRole      string
	AntiMockPassed    *bool
	AttackSurfaceJSON string
	CurrentPhase      int
	ActiveMutexKey    string
	QualityContractID string
	ExecutorProvider  string
	ExecutorModel     string
	ReviewerProvider  string
	ReviewerModel     string
}

// TransitionHarnessStageInput advances an active locked run across LINT -> QA -> RED_TEAM -> FIX without releasing active_run_id.
type TransitionHarnessStageInput struct {
	SessionID              domain.SessionID
	RunID                  string
	QARoundID              string
	NextStage              string
	NextReviewerRole       string
	NextGuildID            string
	NextAttackSurfaceJSON  string
	ExpectedRevision       string
	NewRevision            string
	PID                    int
	PIDStartedAt           *time.Time
	PreviousRoundStatus    string
	PreviousRoundSummary   string
	PreviousFindings       []HarnessReviewFinding
	PreviousLintOutput     string
	PreviousLintDigest     string
	PreviousAntiMockPassed *bool
}

// CompleteHarnessRunInput specifies parameters to finalize an active review round.
type CompleteHarnessRunInput struct {
	SessionID         domain.SessionID
	RunID             string
	QARoundID         string
	ExpectedRevision  string
	Status            string
	Summary           string
	Findings          []HarnessReviewFinding
	LintOutput        string
	LintDigest        string
	AntiMockPassed    *bool
	AttackSurfaceJSON string
}

// MarkStaleIfMatchesInput specifies the fenced preconditions and stale update payload for MarkStaleIfMatches.
type MarkStaleIfMatchesInput struct {
	SessionID         domain.SessionID
	ExpectedRunID     string
	ExpectedQARoundID string
	ExpectedRevision  string
	CurrentRevision   string
	Reason            string
}

// MarkNeedsYouIfMatchesInput specifies the fenced preconditions and needs-you update payload for MarkNeedsYouIfMatches.
type MarkNeedsYouIfMatchesInput struct {
	SessionID         domain.SessionID
	ExpectedRunID     string
	ExpectedQARoundID string
	ExpectedRevision  string
	Reason            string
	ViolatingFiles    []string
}

// HarnessRoleEndpoint identifies one bound (Provider, Model) endpoint in the 4-polar Harness routing tuple.
type HarnessRoleEndpoint struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

// HarnessFourPolarRoles binds the 4 adversarial poles required for Studio production independence:
// (Executor, QAVerifier, BlackBoxHacker, CTO).
type HarnessFourPolarRoles struct {
	Executor       HarnessRoleEndpoint `json:"executor"`
	QAVerifier     HarnessRoleEndpoint `json:"qaVerifier"`
	BlackBoxHacker HarnessRoleEndpoint `json:"blackBoxHacker"`
	CTO            HarnessRoleEndpoint `json:"cto"`
}

// CheckRoleIndependence enforces TW-02/TW-11 role independence by rejecting identical provider and model pairs.
func CheckRoleIndependence(authorProvider, authorModel, reviewerProvider, reviewerModel string) error {
	ap := strings.ToLower(strings.TrimSpace(authorProvider))
	am := strings.ToLower(strings.TrimSpace(authorModel))
	rp := strings.ToLower(strings.TrimSpace(reviewerProvider))
	rm := strings.ToLower(strings.TrimSpace(reviewerModel))
	if am == "" || rm == "" {
		return nil
	}
	if ap == rp && am == rm {
		return fmt.Errorf("%w: %s/%s", ErrHarnessRoleSameModel, reviewerProvider, reviewerModel)
	}
	return nil
}

// CheckFourPolarRoleIndependence enforces Fix #9 pairwise provider+model independence across all configured
// poles of the 4-polar tuple (Executor, QAVerifier, BlackBoxHacker, CTO).
func CheckFourPolarRoleIndependence(roles HarnessFourPolarRoles) error {
	type namedPole struct {
		name string
		ep   HarnessRoleEndpoint
	}
	poles := []namedPole{
		{name: "EXECUTOR", ep: roles.Executor},
		{name: "QA_VERIFIER", ep: roles.QAVerifier},
		{name: "BLACKBOX_HACKER", ep: roles.BlackBoxHacker},
		{name: "CTO", ep: roles.CTO},
	}
	for i := 0; i < len(poles); i++ {
		for j := i + 1; j < len(poles); j++ {
			a, b := poles[i], poles[j]
			am := strings.ToLower(strings.TrimSpace(a.ep.Model))
			bm := strings.ToLower(strings.TrimSpace(b.ep.Model))
			if am == "" || bm == "" {
				continue
			}
			ap := strings.ToLower(strings.TrimSpace(a.ep.Provider))
			bp := strings.ToLower(strings.TrimSpace(b.ep.Provider))
			if ap == bp && am == bm {
				return fmt.Errorf("%w: %s and %s cannot share %s/%s",
					ErrHarnessRoleSameModel, a.name, b.name, strings.TrimSpace(b.ep.Provider), strings.TrimSpace(b.ep.Model))
			}
		}
	}
	return nil
}

// CheckStudioGuildFourPolarIndependence ensures a configured Studio Guild model override
// preserves 4-polar adversarial independence against QA, Black-Box Red-Team, CTO, and Executor.
func CheckStudioGuildFourPolarIndependence(guildID, provider, model string, roles HarnessFourPolarRoles) error {
	m := strings.TrimSpace(model)
	if m == "" {
		return nil
	}
	gid := strings.ToLower(strings.TrimSpace(guildID))
	p := strings.TrimSpace(provider)
	if gid == HarnessGuildQAPerfRedTeam {
		if err := CheckRoleIndependence(roles.Executor.Provider, roles.Executor.Model, p, m); err != nil {
			return fmt.Errorf("%w: %s cannot share %s/%s with EXECUTOR", ErrHarnessRoleSameModel, gid, p, m)
		}
		if err := CheckRoleIndependence(roles.CTO.Provider, roles.CTO.Model, p, m); err != nil {
			return fmt.Errorf("%w: %s cannot share %s/%s with CTO", ErrHarnessRoleSameModel, gid, p, m)
		}
		return nil
	}
	if err := CheckRoleIndependence(p, m, roles.QAVerifier.Provider, roles.QAVerifier.Model); err != nil {
		return fmt.Errorf("%w: %s cannot share %s/%s with QA_VERIFIER", ErrHarnessRoleSameModel, gid, p, m)
	}
	if err := CheckRoleIndependence(p, m, roles.BlackBoxHacker.Provider, roles.BlackBoxHacker.Model); err != nil {
		return fmt.Errorf("%w: %s cannot share %s/%s with BLACKBOX_HACKER", ErrHarnessRoleSameModel, gid, p, m)
	}
	if err := CheckRoleIndependence(p, m, roles.CTO.Provider, roles.CTO.Model); err != nil {
		return fmt.Errorf("%w: %s cannot share %s/%s with CTO", ErrHarnessRoleSameModel, gid, p, m)
	}
	return nil
}

// ValidateProjectFourPolarRoleIndependence resolves effective APP -> PROJECT -> SESSION role routing for
// (Executor, QAVerifier, BlackBoxHacker, CTO) and validates 4-polar independence across both the
// core roles and any configured Studio Guild model overrides.
func (s *Store) ValidateProjectFourPolarRoleIndependence(ctx context.Context, projectID, sessionID string) (HarnessFourPolarRoles, error) {
	resolveFirst := func(aliases ...string) HarnessRoleEndpoint {
		for _, r := range aliases {
			if cfg, err := s.ResolveRoleConfig(ctx, projectID, sessionID, r); err == nil && strings.TrimSpace(cfg.Model) != "" {
				return HarnessRoleEndpoint{
					Provider: strings.TrimSpace(cfg.Provider),
					Model:    strings.TrimSpace(cfg.Model),
				}
			}
		}
		return HarnessRoleEndpoint{}
	}
	tuple := HarnessFourPolarRoles{
		Executor:       resolveFirst("EXECUTOR"),
		QAVerifier:     resolveFirst("QA_VERIFIER", "TESTER", "REVIEWER"),
		BlackBoxHacker: resolveFirst("RED_TEAM", "BLACKBOX_HACKER", "REDTEAM"),
		CTO:            resolveFirst("CTO"),
	}
	if err := CheckFourPolarRoleIndependence(tuple); err != nil {
		return tuple, err
	}
	if guilds, gErr := s.ListEffectiveHarnessStudioGuilds(ctx, projectID, sessionID); gErr == nil {
		for _, g := range guilds {
			if strings.TrimSpace(g.Model) == "" {
				continue
			}
			if err := CheckStudioGuildFourPolarIndependence(g.GuildID, g.Provider, g.Model, tuple); err != nil {
				return tuple, err
			}
		}
	}
	return tuple, nil
}

// UpsertRoleConfig creates or updates a role configuration at APP, PROJECT, or SESSION scope.
func (s *Store) UpsertRoleConfig(ctx context.Context, in UpsertRoleConfigInput) (HarnessRoleConfig, error) {
	scopeType := normalizeRoleScopeType(in.ScopeType)
	scopeID := normalizeRoleScopeID(scopeType, in.ScopeID)
	role := strings.ToUpper(strings.TrimSpace(in.Role))
	if scopeType == "" || role == "" {
		return HarnessRoleConfig{}, errors.New("scopeType and role are required")
	}
	if scopeType != HarnessRoleScopeApp && scopeID == "" {
		return HarnessRoleConfig{}, errors.Errorf("scopeId is required for scopeType %s", scopeType)
	}

	fallbacks := normalizeStringSlice(in.Fallbacks)
	fallbacksBytes, err := json.Marshal(fallbacks)
	if err != nil {
		return HarnessRoleConfig{}, errors.Errorf("marshal fallbacks: %w", err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessRoleConfig{}, errors.Errorf("begin upsert role config tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_role_configs (
			scope_type, scope_id, role, provider, model, effort, fallbacks_json, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(scope_type, scope_id, role) DO UPDATE SET
			provider = excluded.provider,
			model = excluded.model,
			effort = excluded.effort,
			fallbacks_json = excluded.fallbacks_json,
			updated_at = excluded.updated_at
	`,
		scopeType,
		scopeID,
		role,
		strings.TrimSpace(in.Provider),
		strings.TrimSpace(in.Model),
		strings.TrimSpace(in.Effort),
		string(fallbacksBytes),
		now,
	)
	if err != nil {
		return HarnessRoleConfig{}, errors.Errorf("upsert role config %s/%s/%s: %w", scopeType, scopeID, role, err)
	}

	result := HarnessRoleConfig{
		ScopeType: scopeType,
		ScopeID:   scopeID,
		Role:      role,
		Provider:  strings.TrimSpace(in.Provider),
		Model:     strings.TrimSpace(in.Model),
		Effort:    strings.TrimSpace(in.Effort),
		Fallbacks: fallbacks,
		UpdatedAt: now,
	}

	cdcPayload := map[string]any{
		"kind":      "harness_role_config_updated",
		"scopeType": result.ScopeType,
		"scopeId":   result.ScopeID,
		"role":      result.Role,
		"config":    result,
	}
	if scopeType == HarnessRoleScopeSession {
		if _, err := insertSessionOrProjectHarnessChangeLogTx(ctx, tx, HarnessAppScopeDefaultID, scopeID, ChangeLogEventHarnessReviewUpdated, cdcPayload, now); err != nil {
			return HarnessRoleConfig{}, err
		}
	} else {
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, scopeID, ChangeLogEventHarnessReviewUpdated, cdcPayload, now); err != nil {
			return HarnessRoleConfig{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return HarnessRoleConfig{}, errors.Errorf("commit upsert role config %s/%s/%s: %w", scopeType, scopeID, role, err)
	}
	return result, nil
}

// ListRoleConfigs lists stored role configurations optionally filtered by scopeType and scopeID.
func (s *Store) ListRoleConfigs(ctx context.Context, scopeType, scopeID string) ([]HarnessRoleConfig, error) {
	normType := normalizeRoleScopeType(scopeType)
	normID := strings.TrimSpace(scopeID)

	var (
		query strings.Builder
		args  []any
	)
	query.WriteString(`
		SELECT scope_type, scope_id, role, provider, model, effort, fallbacks_json, updated_at
		FROM harness_role_configs
		WHERE 1=1
	`)
	if normType != "" {
		query.WriteString(" AND scope_type = ?")
		args = append(args, normType)
	}
	if normID != "" {
		query.WriteString(" AND scope_id = ?")
		args = append(args, normID)
	}
	query.WriteString(" ORDER BY scope_type ASC, scope_id ASC, role ASC")

	rows, err := s.readDB.QueryContext(ctx, query.String(), args...)
	if err != nil {
		return nil, errors.Errorf("list role configs: %w", err)
	}
	defer rows.Close()

	var out []HarnessRoleConfig
	for rows.Next() {
		cfg, scanErr := scanRoleConfig(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan role config: %w", scanErr)
		}
		out = append(out, cfg)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Errorf("iterate role configs: %w", err)
	}
	return out, nil
}

// ResolveRoleConfig resolves the effective role configuration using APP -> PROJECT -> SESSION inheritance.
func (s *Store) ResolveRoleConfig(ctx context.Context, projectID, sessionID, role string) (HarnessRoleConfig, error) {
	return resolveRoleConfigQuery(ctx, s.readDB, projectID, sessionID, role)
}

type roleConfigQuerier interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func resolveRoleConfigTx(ctx context.Context, tx *sql.Tx, projectID, sessionID, role string) (HarnessRoleConfig, error) {
	return resolveRoleConfigQuery(ctx, tx, projectID, sessionID, role)
}

func resolveRoleConfigQuery(ctx context.Context, q roleConfigQuerier, projectID, sessionID, role string) (HarnessRoleConfig, error) {
	normRole := strings.ToUpper(strings.TrimSpace(role))
	if normRole == "" {
		return HarnessRoleConfig{}, errors.New("role is required")
	}

	type scopeTarget struct {
		scopeType string
		scopeID   string
	}
	targets := []scopeTarget{
		{scopeType: HarnessRoleScopeApp, scopeID: HarnessAppScopeDefaultID},
	}
	if pid := strings.TrimSpace(projectID); pid != "" {
		targets = append(targets, scopeTarget{scopeType: HarnessRoleScopeProject, scopeID: pid})
	}
	if sid := strings.TrimSpace(sessionID); sid != "" {
		targets = append(targets, scopeTarget{scopeType: HarnessRoleScopeSession, scopeID: sid})
	}

	var (
		resolved HarnessRoleConfig
		found    bool
	)
	for _, target := range targets {
		row := q.QueryRowContext(ctx, `
			SELECT scope_type, scope_id, role, provider, model, effort, fallbacks_json, updated_at
			FROM harness_role_configs
			WHERE scope_type = ? AND scope_id = ? AND role = ?
		`, target.scopeType, target.scopeID, normRole)

		cfg, err := scanRoleConfig(row)
		if err != nil {
			if stderrors.Is(err, sql.ErrNoRows) {
				continue
			}
			return HarnessRoleConfig{}, errors.Errorf("resolve role config %s/%s/%s: %w", target.scopeType, target.scopeID, normRole, err)
		}

		if !found {
			resolved = cfg
			found = true
			continue
		}
		resolved.ScopeType = cfg.ScopeType
		resolved.ScopeID = cfg.ScopeID
		resolved.UpdatedAt = cfg.UpdatedAt
		if cfg.Provider != "" {
			if !strings.EqualFold(strings.TrimSpace(cfg.Provider), strings.TrimSpace(resolved.Provider)) {
				// Provider changed at this scope: drop inherited model/effort/fallbacks from the previous provider.
				resolved.Provider = cfg.Provider
				resolved.Model = cfg.Model
				resolved.Effort = cfg.Effort
				resolved.Fallbacks = cfg.Fallbacks
				continue
			}
			resolved.Provider = cfg.Provider
		}
		if cfg.Model != "" {
			resolved.Model = cfg.Model
		}
		if cfg.Effort != "" {
			resolved.Effort = cfg.Effort
		}
		if len(cfg.Fallbacks) > 0 {
			resolved.Fallbacks = cfg.Fallbacks
		}
	}

	if !found {
		return HarnessRoleConfig{}, ErrHarnessRoleConfigNotFound
	}
	return resolved, nil
}

// AcquireHarnessRun acquires the per-session review lock inside a write transaction and inserts a RUNNING round.
func (s *Store) AcquireHarnessRun(ctx context.Context, in AcquireHarnessRunInput) (HarnessReviewRound, error) {
	sessionID := strings.TrimSpace(string(in.SessionID))
	runID := strings.TrimSpace(in.RunID)
	stage := strings.ToUpper(strings.TrimSpace(in.Stage))
	revision := strings.TrimSpace(in.Revision)
	if sessionID == "" || runID == "" || stage == "" || revision == "" {
		return HarnessReviewRound{}, errors.New("sessionId, runId, stage, and revision are required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	var pidStartedAt sql.NullTime
	if in.PIDStartedAt != nil {
		pidStartedAt = sql.NullTime{Time: in.PIDStartedAt.UTC(), Valid: true}
	} else if in.PID > 0 {
		pidStartedAt = sql.NullTime{Time: now, Valid: true}
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewRound{}, errors.Errorf("begin acquire harness run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sessionID)
	if err != nil {
		return HarnessReviewRound{}, errors.Errorf("load harness review state %s: %w", sessionID, err)
	}
	// Atomically enforce shared worktree lock/blocker inside the same write tx so concurrent Executors cannot race.
	var wtPath string
	if wtErr := tx.QueryRowContext(ctx, `SELECT workspace_path FROM sessions WHERE id = ?`, sessionID).Scan(&wtPath); wtErr != nil && !stderrors.Is(wtErr, sql.ErrNoRows) {
		return HarnessReviewRound{}, errors.Errorf("read shared worktree path: %w", wtErr)
	}
	if wtErr := checkHarnessWorktreeAvailable(ctx, tx, wtPath, domain.SessionID(sessionID)); wtErr != nil {
		return HarnessReviewRound{}, wtErr
	}
	if found && state.ActiveRunID != "" {
		if in.CoalesceDuplicate {
			existingRound, loadErr := loadLatestRoundForRunTx(ctx, tx, sessionID, state.ActiveRunID)
			if loadErr == nil {
				return existingRound, nil
			}
			return HarnessReviewRound{
				SessionID: domain.SessionID(sessionID),
				RunID:     state.ActiveRunID,
				Stage:     state.ActiveStage,
				Revision:  state.CurrentRevision,
				Status:    HarnessRoundStatusRunning,
			}, nil
		}
		return HarnessReviewRound{}, ErrHarnessRunBusy
	}

	lintCmd := strings.TrimSpace(in.LintCmd)
	if lintCmd == "" && found {
		lintCmd = state.LintCmd
	}
	testCmd := strings.TrimSpace(in.TestCmd)
	if testCmd == "" && found {
		testCmd = state.TestCmd
	}
	reviewStatus := reviewStatusForStage(stage)

	var nextRoundNo int
	if err := tx.QueryRowContext(ctx, `
		SELECT COALESCE(MAX(round_no), 0) + 1
		FROM harness_review_rounds
		WHERE session_id = ? AND stage = ? AND revision = ?
	`, sessionID, stage, revision).Scan(&nextRoundNo); err != nil {
		return HarnessReviewRound{}, errors.Errorf("compute next round_no: %w", err)
	}

	currentPhase := in.CurrentPhase
	if currentPhase <= 0 {
		if found && state.CurrentPhase > 0 {
			currentPhase = state.CurrentPhase
		} else {
			currentPhase = defaultPhaseForStage(stage)
		}
	}
	activeMutexKey := strings.TrimSpace(in.ActiveMutexKey)
	if activeMutexKey == "" && found {
		activeMutexKey = state.ActiveMutexKey
	}
	qualityContractID := strings.TrimSpace(in.QualityContractID)
	if qualityContractID == "" && found {
		qualityContractID = state.QualityContractID
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_review_states (
			session_id, active_run_id, active_pid, active_pid_started_at, active_stage, review_status,
			lint_attempts, qa_fail_count, redteam_fail_count, current_phase, active_mutex_key, quality_contract_id,
			current_revision, last_lint_digest,
			lint_cmd, test_cmd, escalation_locked, stale_reason, stale_at, needs_you_reason, violating_files_json, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, '', ?, ?, 0, '', NULL, '', '[]', ?)
		ON CONFLICT(session_id) DO UPDATE SET
			active_run_id = excluded.active_run_id,
			active_pid = excluded.active_pid,
			active_pid_started_at = excluded.active_pid_started_at,
			active_reviewer_handle = '',
			active_launch_id = '',
			active_review_session_id = '',
			active_stage = excluded.active_stage,
			review_status = excluded.review_status,
			current_phase = excluded.current_phase,
			active_mutex_key = excluded.active_mutex_key,
			quality_contract_id = CASE
				WHEN excluded.quality_contract_id != '' THEN excluded.quality_contract_id
				ELSE harness_review_states.quality_contract_id
			END,
			lint_attempts = CASE
				WHEN current_revision != excluded.current_revision THEN 0
				ELSE lint_attempts
			END,
			last_lint_digest = CASE
				WHEN current_revision != excluded.current_revision THEN ''
				ELSE last_lint_digest
			END,
			current_revision = excluded.current_revision,
			lint_cmd = excluded.lint_cmd,
			test_cmd = excluded.test_cmd,
			stale_reason = '',
			stale_at = NULL,
			needs_you_reason = '',
			violating_files_json = '[]',
			updated_at = excluded.updated_at
	`, sessionID, runID, in.PID, pidStartedAt, stage, reviewStatus,
		currentPhase, activeMutexKey, qualityContractID, revision, lintCmd, testCmd, now); err != nil {
		return HarnessReviewRound{}, errors.Errorf("upsert harness review state %s: %w", sessionID, err)
	}

	reviewerRole := normalizeReviewerRole(in.ReviewerRole, stage)
	guildID := strings.ToLower(strings.TrimSpace(in.GuildID))
	antiMockPassed := true
	if in.AntiMockPassed != nil {
		antiMockPassed = *in.AntiMockPassed
	}
	antiMockInt := 0
	if antiMockPassed {
		antiMockInt = 1
	}
	attackSurfaceJSON := normalizeJSONObjectOrDefault(in.AttackSurfaceJSON)

	roundID := fmt.Sprintf("%s:%s:%s:%d", sessionID, stage, revision, nextRoundNo)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_review_rounds (
			id, session_id, run_id, stage, round_no, revision, status,
			guild_id, reviewer_role, anti_mock_passed, attack_surface_json,
			executor_provider, executor_model, reviewer_provider, reviewer_model,
			summary, findings_json, lint_output, started_at, finished_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '[]', '', ?, NULL)
	`,
		roundID,
		sessionID,
		runID,
		stage,
		nextRoundNo,
		revision,
		HarnessRoundStatusRunning,
		guildID,
		reviewerRole,
		antiMockInt,
		attackSurfaceJSON,
		strings.TrimSpace(in.ExecutorProvider),
		strings.TrimSpace(in.ExecutorModel),
		strings.TrimSpace(in.ReviewerProvider),
		strings.TrimSpace(in.ReviewerModel),
		now,
	); err != nil {
		return HarnessReviewRound{}, errors.Errorf("insert harness review round %s: %w", roundID, err)
	}

	if err := syncGrantOnStageTx(ctx, tx, sessionID, stage, now); err != nil {
		return HarnessReviewRound{}, err
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sessionID)
	if err != nil {
		return HarnessReviewRound{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sessionID, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewRound{}, err
	}

	if err := tx.Commit(); err != nil {
		return HarnessReviewRound{}, errors.Errorf("commit acquire harness run %s: %w", runID, err)
	}

	return HarnessReviewRound{
		ID:                roundID,
		SessionID:         domain.SessionID(sessionID),
		RunID:             runID,
		Stage:             stage,
		RoundNo:           nextRoundNo,
		Revision:          revision,
		Status:            HarnessRoundStatusRunning,
		GuildID:           guildID,
		ReviewerRole:      reviewerRole,
		AntiMockPassed:    antiMockPassed,
		AttackSurfaceJSON: attackSurfaceJSON,
		ExecutorProvider:  strings.TrimSpace(in.ExecutorProvider),
		ExecutorModel:     strings.TrimSpace(in.ExecutorModel),
		ReviewerProvider:  strings.TrimSpace(in.ReviewerProvider),
		ReviewerModel:     strings.TrimSpace(in.ReviewerModel),
		Findings:          []HarnessReviewFinding{},
		StartedAt:         now,
	}, nil
}

// UpdateActiveHarnessPID persists the child process PID and start timestamp immediately on spawn for an active run.
func (s *Store) UpdateActiveHarnessPID(ctx context.Context, sessionID domain.SessionID, runID string, pid int, startedAt time.Time) error {
	sid := strings.TrimSpace(string(sessionID))
	rid := strings.TrimSpace(runID)
	if sid == "" || rid == "" {
		return errors.New("sessionId and runId are required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	var pidStartedAt sql.NullTime
	if !startedAt.IsZero() {
		pidStartedAt = sql.NullTime{Time: startedAt.UTC(), Valid: true}
	} else if pid > 0 {
		pidStartedAt = sql.NullTime{Time: now, Valid: true}
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return errors.Errorf("begin update active harness pid tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_pid = ?, active_pid_started_at = ?, updated_at = ?
		WHERE session_id = ? AND active_run_id = ?
	`, pid, pidStartedAt, now, sid, rid)
	if err != nil {
		return errors.Errorf("update active harness pid %s: %w", sid, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrHarnessStaleRun
	}
	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return errors.Errorf("commit update active harness pid %s: %w", sid, err)
	}
	return nil
}

// UpdateActiveHarnessRuntime persists the active reviewer handle, launch ID, and review session ID for an active run.
func (s *Store) UpdateActiveHarnessRuntime(ctx context.Context, sessionID domain.SessionID, runID, handle, launchID, reviewSessionID string) error {
	sid := strings.TrimSpace(string(sessionID))
	rid := strings.TrimSpace(runID)
	if sid == "" || rid == "" {
		return errors.New("sessionId and runId are required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return errors.Errorf("begin update active harness runtime tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_reviewer_handle = ?,
			active_launch_id = ?,
			active_review_session_id = ?,
			updated_at = ?
		WHERE session_id = ? AND active_run_id = ?
	`, strings.TrimSpace(handle), strings.TrimSpace(launchID), strings.TrimSpace(reviewSessionID), now, sid, rid)
	if err != nil {
		return errors.Errorf("update active harness runtime %s: %w", sid, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrHarnessStaleRun
	}
	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return errors.Errorf("commit update active harness runtime %s: %w", sid, err)
	}
	return nil
}

// TransitionHarnessStage moves an active locked run across LINT -> QA -> FIX without releasing active_run_id.
func (s *Store) TransitionHarnessStage(ctx context.Context, in TransitionHarnessStageInput) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(in.SessionID))
	rid := strings.TrimSpace(in.RunID)
	qaRoundID := strings.TrimSpace(in.QARoundID)
	nextStage := strings.ToUpper(strings.TrimSpace(in.NextStage))
	if sid == "" || rid == "" || nextStage == "" {
		return HarnessReviewState{}, errors.New("sessionId, runId, and nextStage are required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin transition harness stage tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("load harness review state %s: %w", sid, err)
	}
	if !found || state.ActiveRunID == "" || state.ActiveRunID != rid || state.ReviewStatus == HarnessReviewStatusStale || state.StopNotConfirmed {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}
	if exp := strings.TrimSpace(in.ExpectedRevision); exp != "" && state.CurrentRevision != exp {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}

	prevStage := state.ActiveStage
	prevStatus := strings.ToUpper(strings.TrimSpace(in.PreviousRoundStatus))
	if qaRoundID != "" {
		prevFindings := in.PreviousFindings
		if prevFindings == nil {
			prevFindings = []HarnessReviewFinding{}
		}
		replayState, replayed, checkErr := checkQARoundVerdictTx(
			ctx, tx, state, sid, rid, qaRoundID, strings.TrimSpace(in.ExpectedRevision),
			prevStatus, in.PreviousRoundSummary, prevFindings, false,
		)
		if checkErr != nil {
			return HarnessReviewState{}, checkErr
		}
		if replayed {
			return replayState, nil
		}
	}
	if prevStatus != "" {
		findings := in.PreviousFindings
		if findings == nil {
			findings = []HarnessReviewFinding{}
		}
		findingsBytes, marshalErr := json.Marshal(findings)
		if marshalErr != nil {
			return HarnessReviewState{}, errors.Errorf("marshal previous findings: %w", marshalErr)
		}
		if in.PreviousAntiMockPassed != nil {
			antiMockInt := 0
			if *in.PreviousAntiMockPassed {
				antiMockInt = 1
			}
			if _, err := tx.ExecContext(ctx, `
				UPDATE harness_review_rounds
				SET status = ?,
					summary = ?,
					findings_json = ?,
					lint_output = ?,
					anti_mock_passed = ?,
					finished_at = ?
				WHERE session_id = ? AND run_id = ? AND status = ?
			`, prevStatus, strings.TrimSpace(in.PreviousRoundSummary), string(findingsBytes), in.PreviousLintOutput, antiMockInt, now, sid, rid, HarnessRoundStatusRunning); err != nil {
				return HarnessReviewState{}, errors.Errorf("finalize previous round %s: %w", rid, err)
			}
		} else {
			if _, err := tx.ExecContext(ctx, `
				UPDATE harness_review_rounds
				SET status = ?,
					summary = ?,
					findings_json = ?,
					lint_output = ?,
					finished_at = ?
				WHERE session_id = ? AND run_id = ? AND status = ?
			`, prevStatus, strings.TrimSpace(in.PreviousRoundSummary), string(findingsBytes), in.PreviousLintOutput, now, sid, rid, HarnessRoundStatusRunning); err != nil {
				return HarnessReviewState{}, errors.Errorf("finalize previous round %s: %w", rid, err)
			}
		}

		if digest := strings.TrimSpace(in.PreviousLintDigest); digest != "" {
			state.LastLintDigest = digest
		}
		switch {
		case strings.EqualFold(prevStage, HarnessStageLint) || prevStatus == HarnessRoundStatusLintFail:
			if isHarnessFailureStatus(prevStatus) && state.LintAttempts < HarnessMaxLintAttempts {
				state.LintAttempts++
			}
		case strings.EqualFold(prevStage, HarnessStageRedTeam) || prevStatus == HarnessRoundStatusRedTeamFail:
			if isHarnessFailureStatus(prevStatus) {
				state.RedteamFailCount++
			} else if isHarnessPassStatus(prevStatus) {
				state.RedteamFailCount = 0
			}
		case strings.EqualFold(prevStage, HarnessStageQA) || prevStatus == HarnessRoundStatusQAFail:
			if isHarnessFailureStatus(prevStatus) {
				state.QAFailCount++
				if state.QAFailCount >= HarnessEscalationCap {
					state.EscalationLocked = true
				}
			} else if isHarnessPassStatus(prevStatus) {
				state.QAFailCount = 0
			}
		}
	}

	nextRev := strings.TrimSpace(in.NewRevision)
	if nextRev == "" {
		nextRev = state.CurrentRevision
	}
	var pidStartedAt sql.NullTime
	if in.PIDStartedAt != nil {
		pidStartedAt = sql.NullTime{Time: in.PIDStartedAt.UTC(), Valid: true}
	} else if in.PID > 0 {
		pidStartedAt = sql.NullTime{Time: now, Valid: true}
	}
	reviewStatus := reviewStatusForStage(nextStage)
	lockedInt := 0
	if state.EscalationLocked {
		lockedInt = 1
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_stage = ?,
			review_status = ?,
			current_revision = ?,
			active_pid = ?,
			active_pid_started_at = ?,
			active_reviewer_handle = '',
			active_launch_id = '',
			active_review_session_id = '',
			lint_attempts = ?,
			qa_fail_count = ?,
			redteam_fail_count = ?,
			last_lint_digest = ?,
			escalation_locked = ?,
			updated_at = ?
		WHERE session_id = ? AND active_run_id = ?
	`, nextStage, reviewStatus, nextRev, in.PID, pidStartedAt, state.LintAttempts, state.QAFailCount, state.RedteamFailCount, state.LastLintDigest, lockedInt, now, sid, rid); err != nil {
		return HarnessReviewState{}, errors.Errorf("transition harness stage %s: %w", sid, err)
	}

	if nextStage == HarnessStageLint || nextStage == HarnessStageQA || nextStage == HarnessStageReview || nextStage == HarnessStageRedTeam || nextStage == HarnessStageSpecQA {
		var nextRoundNo int
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(MAX(round_no), 0) + 1
			FROM harness_review_rounds
			WHERE session_id = ? AND stage = ? AND revision = ?
		`, sid, nextStage, nextRev).Scan(&nextRoundNo); err != nil {
			return HarnessReviewState{}, errors.Errorf("compute next round_no: %w", err)
		}
		var execProv, execModel, revProv, revModel, prevGuild string
		if prevRound, prevErr := loadLatestRoundForRunTx(ctx, tx, sid, rid); prevErr == nil {
			execProv = prevRound.ExecutorProvider
			execModel = prevRound.ExecutorModel
			revProv = prevRound.ReviewerProvider
			revModel = prevRound.ReviewerModel
			prevGuild = prevRound.GuildID
		}
		nextGuild := strings.ToLower(strings.TrimSpace(in.NextGuildID))
		if nextGuild == "" {
			nextGuild = prevGuild
		}
		nextRole := normalizeReviewerRole(in.NextReviewerRole, nextStage)
		nextAttackJSON := normalizeJSONObjectOrDefault(in.NextAttackSurfaceJSON)
		roundID := fmt.Sprintf("%s:%s:%s:%d", sid, nextStage, nextRev, nextRoundNo)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO harness_review_rounds (
				id, session_id, run_id, stage, round_no, revision, status,
				guild_id, reviewer_role, anti_mock_passed, attack_surface_json,
				executor_provider, executor_model, reviewer_provider, reviewer_model,
				summary, findings_json, lint_output, started_at, finished_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, '', '[]', '', ?, NULL)
		`, roundID, sid, rid, nextStage, nextRoundNo, nextRev, HarnessRoundStatusRunning,
			nextGuild, nextRole, nextAttackJSON, execProv, execModel, revProv, revModel, now); err != nil {
			return HarnessReviewState{}, errors.Errorf("insert transitioned harness round %s: %w", roundID, err)
		}
	}

	if err := syncGrantOnStageTx(ctx, tx, sid, nextStage, now); err != nil {
		return HarnessReviewState{}, err
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit transition harness stage %s: %w", sid, err)
	}
	return updatedState, nil
}

// CompleteHarnessRun validates run identity and revision, clears the active lock, and updates lint/QA counters.
func (s *Store) CompleteHarnessRun(ctx context.Context, in CompleteHarnessRunInput) (HarnessReviewState, error) {
	sessionID := strings.TrimSpace(string(in.SessionID))
	runID := strings.TrimSpace(in.RunID)
	qaRoundID := strings.TrimSpace(in.QARoundID)
	expectedRev := strings.TrimSpace(in.ExpectedRevision)
	status := strings.ToUpper(strings.TrimSpace(in.Status))
	if sessionID == "" || runID == "" || expectedRev == "" || status == "" {
		return HarnessReviewState{}, errors.New("sessionId, runId, expectedRevision, and status are required")
	}

	findings := in.Findings
	if findings == nil {
		findings = []HarnessReviewFinding{}
	}
	findingsBytes, err := json.Marshal(findings)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("marshal findings: %w", err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin complete harness run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sessionID)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("load harness review state %s: %w", sessionID, err)
	}
	// WARNING: a verdict must not free the folder while the worker of the ended run may still write there.
	if !found || state.StopNotConfirmed {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}
	if qaRoundID != "" {
		replayState, replayed, checkErr := checkQARoundVerdictTx(
			ctx, tx, state, sessionID, runID, qaRoundID, expectedRev,
			status, in.Summary, findings, true,
		)
		if checkErr != nil {
			return HarnessReviewState{}, checkErr
		}
		if replayed {
			return replayState, nil
		}
	} else {
		if state.ActiveRunID == "" ||
			state.ActiveRunID != runID ||
			state.CurrentRevision != expectedRev ||
			state.ReviewStatus == HarnessReviewStatusStale ||
			state.ReviewStatus == HarnessReviewStatusNeedsYou {
			return HarnessReviewState{}, ErrHarnessStaleRun
		}
	}

	activeStage := state.ActiveStage
	state.ActiveRunID = ""
	state.ActivePID = 0
	state.ActivePIDStartedAt = nil
	state.ActiveReviewerHandle = ""
	state.ActiveLaunchID = ""
	state.ActiveReviewSessionID = ""
	state.ActiveQARoundID = ""
	state.ActiveStage = HarnessStageIdle
	state.UpdatedAt = now

	if digest := strings.TrimSpace(in.LintDigest); digest != "" {
		state.LastLintDigest = digest
	}

	switch {
	// WARNING: Handle missing evidence before ordinary QA to avoid approving unverified code.
	case status == HarnessRoundStatusQABlocked || status == HarnessRoundStatusQAEvidenceMissing:
		state.ReviewStatus = HarnessReviewStatusNeedsYou
		state.NeedsYouReason = strings.TrimSpace(in.Summary)
	case strings.EqualFold(activeStage, HarnessStageLint) || status == HarnessRoundStatusLintFail:
		if isHarnessFailureStatus(status) && state.LintAttempts < HarnessMaxLintAttempts {
			state.LintAttempts++
		}
		if isHarnessFailureStatus(status) {
			state.ReviewStatus = HarnessRoundStatusLintFail
		} else if isHarnessPassStatus(status) {
			state.ReviewStatus = HarnessRoundStatusPass
		}
	case strings.EqualFold(activeStage, HarnessStageRedTeam) || status == HarnessRoundStatusRedTeamFail:
		if isHarnessFailureStatus(status) {
			state.RedteamFailCount++
			state.ReviewStatus = HarnessReviewStatusRedTeamFail
		} else if isHarnessPassStatus(status) {
			state.RedteamFailCount = 0
			state.ReviewStatus = HarnessReviewStatusQAPass
		}
	case strings.EqualFold(activeStage, HarnessStageQA) || status == HarnessRoundStatusQAFail:
		if isHarnessFailureStatus(status) {
			state.QAFailCount++
			if state.QAFailCount >= HarnessEscalationCap {
				state.EscalationLocked = true
				state.ReviewStatus = HarnessReviewStatusCTOArbitration
			} else {
				state.ReviewStatus = HarnessReviewStatusQAFail
			}
		} else if isHarnessPassStatus(status) {
			state.QAFailCount = 0
			state.ReviewStatus = HarnessReviewStatusQAPass
		}
	default:
		if isHarnessPassStatus(status) {
			state.ReviewStatus = HarnessReviewStatusQAPass
		} else if isHarnessFailureStatus(status) {
			state.ReviewStatus = status
		}
	}

	lockedInt := 0
	if state.EscalationLocked {
		lockedInt = 1
	}
	if state.ReviewStatus == HarnessReviewStatusQAFail || state.ReviewStatus == HarnessReviewStatusRedTeamFail || state.ReviewStatus == HarnessReviewStatusCTOArbitration {
		if summary := strings.TrimSpace(in.Summary); summary != "" {
			state.NeedsYouReason = summary
		}
	} else if state.ReviewStatus == HarnessRoundStatusLintFail {
		state.NeedsYouReason = strings.TrimSpace(in.Summary)
		line, _, _ := strings.Cut(strings.TrimSpace(in.LintOutput), "\n")
		if line = strings.TrimSpace(line); line != "" {
			const maxReasonRunes = 160
			if chars := []rune(line); len(chars) > maxReasonRunes {
				line = string(chars[:maxReasonRunes]) + "…"
			}
			state.NeedsYouReason = line
		}
	} else if state.ReviewStatus == HarnessReviewStatusQAPass {
		state.NeedsYouReason = ""
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_run_id = '',
			active_pid = 0,
			active_pid_started_at = NULL,
			active_reviewer_handle = '',
			active_launch_id = '',
			active_review_session_id = '',
			active_stage = ?,
			review_status = ?,
			lint_attempts = ?,
			qa_fail_count = ?,
			redteam_fail_count = ?,
			last_lint_digest = ?,
			escalation_locked = ?,
			needs_you_reason = ?,
			updated_at = ?
		WHERE session_id = ?
	`, HarnessStageIdle, state.ReviewStatus, state.LintAttempts, state.QAFailCount, state.RedteamFailCount, state.LastLintDigest, lockedInt, state.NeedsYouReason, now, sessionID); err != nil {
		return HarnessReviewState{}, errors.Errorf("update harness review state %s: %w", sessionID, err)
	}

	if in.AntiMockPassed != nil || strings.TrimSpace(in.AttackSurfaceJSON) != "" {
		antiMockInt := 1
		if in.AntiMockPassed != nil && !*in.AntiMockPassed {
			antiMockInt = 0
		}
		attackJSON := normalizeJSONObjectOrDefault(in.AttackSurfaceJSON)
		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_review_rounds
			SET status = ?,
				summary = ?,
				findings_json = ?,
				lint_output = ?,
				anti_mock_passed = CASE WHEN ? >= 0 THEN ? ELSE anti_mock_passed END,
				attack_surface_json = CASE WHEN ? != '{}' THEN ? ELSE attack_surface_json END,
				finished_at = ?
			WHERE session_id = ? AND run_id = ? AND status = ?
		`, status, strings.TrimSpace(in.Summary), string(findingsBytes), in.LintOutput,
			func() int {
				if in.AntiMockPassed == nil {
					return -1
				}
				return antiMockInt
			}(), antiMockInt,
			attackJSON, attackJSON, now, sessionID, runID, HarnessRoundStatusRunning); err != nil {
			return HarnessReviewState{}, errors.Errorf("update harness review round %s: %w", runID, err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_review_rounds
			SET status = ?,
				summary = ?,
				findings_json = ?,
				lint_output = ?,
				finished_at = ?
			WHERE session_id = ? AND run_id = ? AND status = ?
		`, status, strings.TrimSpace(in.Summary), string(findingsBytes), in.LintOutput, now, sessionID, runID, HarnessRoundStatusRunning); err != nil {
			return HarnessReviewState{}, errors.Errorf("update harness review round %s: %w", runID, err)
		}
	}

	if _, err := insertHarnessChangeLogTx(ctx, tx, sessionID, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(state), now); err != nil {
		return HarnessReviewState{}, err
	}

	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit complete harness run %s: %w", runID, err)
	}

	return state, nil
}

// MarkStale clears Ready/QA_PASS state and records STALE with reason without incrementing qa_fail_count.
func (s *Store) MarkStale(ctx context.Context, sessionID domain.SessionID, currentRevision, reason string) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(sessionID))
	if sid == "" {
		return HarnessReviewState{}, errors.New("sessionId is required")
	}
	rev := strings.TrimSpace(currentRevision)
	cleanReason := strings.TrimSpace(reason)
	if cleanReason == "" {
		cleanReason = "workspace changed after review"
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin mark stale tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_review_states (
			session_id, active_run_id, active_pid, active_pid_started_at, active_stage, review_status,
			lint_attempts, qa_fail_count, current_revision, last_lint_digest,
			lint_cmd, test_cmd, escalation_locked, stale_reason, stale_at, needs_you_reason, violating_files_json, updated_at
		) VALUES (?, '', 0, NULL, ?, ?, 0, 0, ?, '', '', '', 0, ?, ?, '', '[]', ?)
		ON CONFLICT(session_id) DO UPDATE SET
			review_status = ?,
			current_revision = CASE
				WHEN excluded.current_revision != '' THEN excluded.current_revision
				ELSE harness_review_states.current_revision
			END,
			stale_reason = excluded.stale_reason,
			stale_at = excluded.stale_at,
			updated_at = excluded.updated_at
	`, sid, HarnessStageIdle, HarnessReviewStatusStale, rev, cleanReason, now, now, HarnessReviewStatusStale); err != nil {
		return HarnessReviewState{}, errors.Errorf("mark harness review stale %s: %w", sid, err)
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit mark stale %s: %w", sid, err)
	}
	return updatedState, nil
}

// MarkNeedsYou transitions a session to NEEDS_YOU with reason and optional violatingFiles without incrementing qa_fail_count.
func (s *Store) MarkNeedsYou(ctx context.Context, sessionID domain.SessionID, reason string, violatingFiles []string) (HarnessReviewState, error) {
	return s.markNeedsYou(ctx, sessionID, reason, violatingFiles, "")
}

// MarkGrantQADispatchBlocked records an early QA failure only while the same
// dispatch still owns the approval, before any review has picked it up.
func (s *Store) MarkGrantQADispatchBlocked(ctx context.Context, sessionID domain.SessionID, token, reason string) (HarnessReviewState, error) {
	if token == "" {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}
	return s.markNeedsYou(ctx, sessionID, reason, nil, token)
}

func (s *Store) markNeedsYou(ctx context.Context, sessionID domain.SessionID, reason string, violatingFiles []string, dispatchToken string) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(sessionID))
	if sid == "" {
		return HarnessReviewState{}, errors.New("sessionId is required")
	}
	cleanReason := strings.TrimSpace(reason)
	files := normalizeStringSlice(violatingFiles)
	filesBytes, err := json.Marshal(files)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("marshal violating files: %w", err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin mark needs you tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if dispatchToken != "" {
		grant, err := loadHarnessGrantTx(ctx, tx, sid)
		if err != nil {
			return HarnessReviewState{}, err
		}
		if grant.QADispatchToken != dispatchToken || grant.QADispatchStatus != HarnessQADispatchWaking {
			return HarnessReviewState{}, ErrHarnessStaleRun
		}
		state, err := inspectPostGrantReviewStateTx(ctx, tx, sid, grant)
		if err != nil {
			return HarnessReviewState{}, err
		}
		if state.hasActiveRun || state.hasQAStartedOrRan {
			return HarnessReviewState{}, ErrHarnessStaleRun
		}
		if _, err := tx.ExecContext(ctx, `UPDATE harness_session_grants
			SET qa_dispatch_status = ?, qa_dispatch_owner = '', updated_at = ? WHERE session_id = ?`,
			string(HarnessQADispatchFailed), now, sid); err != nil {
			return HarnessReviewState{}, err
		}
	}

	wroteUnderKeptLock, err := markNeedsYouUnderKeptLock(ctx, tx, sid, cleanReason, string(filesBytes), now)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if !wroteUnderKeptLock {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO harness_review_states (
				session_id, active_run_id, active_pid, active_pid_started_at, active_stage, review_status,
				lint_attempts, qa_fail_count, current_revision, last_lint_digest,
				lint_cmd, test_cmd, escalation_locked, stale_reason, stale_at, needs_you_reason, violating_files_json, updated_at
			) VALUES (?, '', 0, NULL, ?, ?, 0, 0, '', '', '', '', 0, '', NULL, ?, ?, ?)
			ON CONFLICT(session_id) DO UPDATE SET
				active_run_id = '',
				active_pid = 0,
				active_pid_started_at = NULL,
				active_reviewer_handle = '',
				active_launch_id = '',
				active_review_session_id = '',
				active_stage = ?,
				review_status = ?,
				needs_you_reason = excluded.needs_you_reason,
				violating_files_json = excluded.violating_files_json,
				updated_at = excluded.updated_at
		`, sid, HarnessStageIdle, HarnessReviewStatusNeedsYou, cleanReason, string(filesBytes), now, HarnessStageIdle, HarnessReviewStatusNeedsYou); err != nil {
			return HarnessReviewState{}, errors.Errorf("mark harness review needs you %s: %w", sid, err)
		}
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit mark needs you %s: %w", sid, err)
	}
	return updatedState, nil
}

// MarkStaleIfMatches marks a session STALE only when no new run is active, review_status is QA_PASS,
// current_revision matches ExpectedRevision, and (when provided) the latest finished QA/REVIEW round matches.
func (s *Store) MarkStaleIfMatches(ctx context.Context, in MarkStaleIfMatchesInput) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(in.SessionID))
	if sid == "" {
		return HarnessReviewState{}, errors.New("sessionId is required")
	}
	expRunID := strings.TrimSpace(in.ExpectedRunID)
	expRoundID := strings.TrimSpace(in.ExpectedQARoundID)
	expRev := strings.TrimSpace(in.ExpectedRevision)
	rev := strings.TrimSpace(in.CurrentRevision)
	cleanReason := strings.TrimSpace(in.Reason)
	if cleanReason == "" {
		cleanReason = "workspace changed after review"
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin mark stale if matches tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := verifyPostQAPassFenceTx(ctx, tx, sid, expRunID, expRoundID, expRev); err != nil {
		return HarnessReviewState{}, err
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET review_status = ?,
			current_revision = CASE
				WHEN ? != '' THEN ?
				ELSE current_revision
			END,
			stale_reason = ?,
			stale_at = ?,
			updated_at = ?
		WHERE session_id = ? AND active_run_id = '' AND review_status = ? AND current_revision = ?
	`, HarnessReviewStatusStale, rev, rev, cleanReason, now, now, sid, HarnessReviewStatusQAPass, expRev)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("mark harness review stale if matches %s: %w", sid, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit mark stale if matches %s: %w", sid, err)
	}
	return updatedState, nil
}

// MarkNeedsYouIfMatches transitions a session to NEEDS_YOU only when no new run is active, review_status is QA_PASS,
// current_revision matches ExpectedRevision, and (when provided) the latest finished QA/REVIEW round matches.
func (s *Store) MarkNeedsYouIfMatches(ctx context.Context, in MarkNeedsYouIfMatchesInput) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(in.SessionID))
	if sid == "" {
		return HarnessReviewState{}, errors.New("sessionId is required")
	}
	expRunID := strings.TrimSpace(in.ExpectedRunID)
	expRoundID := strings.TrimSpace(in.ExpectedQARoundID)
	expRev := strings.TrimSpace(in.ExpectedRevision)
	cleanReason := strings.TrimSpace(in.Reason)
	files := normalizeStringSlice(in.ViolatingFiles)
	filesBytes, err := json.Marshal(files)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("marshal violating files: %w", err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin mark needs you if matches tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := verifyPostQAPassFenceTx(ctx, tx, sid, expRunID, expRoundID, expRev); err != nil {
		return HarnessReviewState{}, err
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_stage = ?,
			review_status = ?,
			needs_you_reason = ?,
			violating_files_json = ?,
			updated_at = ?
		WHERE session_id = ? AND active_run_id = '' AND review_status = ? AND current_revision = ?
	`, HarnessStageIdle, HarnessReviewStatusNeedsYou, cleanReason, string(filesBytes), now, sid, HarnessReviewStatusQAPass, expRev)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("mark harness review needs you if matches %s: %w", sid, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit mark needs you if matches %s: %w", sid, err)
	}
	return updatedState, nil
}

func verifyPostQAPassFenceTx(ctx context.Context, tx *sql.Tx, sid, expRunID, expRoundID, expRev string) error {
	state, found, err := loadReviewStateTx(ctx, tx, sid)
	if err != nil {
		return errors.Errorf("load harness review state %s: %w", sid, err)
	}
	if !found {
		return ErrHarnessStaleRun
	}
	if state.ActiveRunID != "" ||
		state.ReviewStatus != HarnessReviewStatusQAPass ||
		state.CurrentRevision != expRev {
		return ErrHarnessStaleRun
	}
	if expRoundID != "" || expRunID != "" {
		var latestRoundID, latestRunID string
		qErr := tx.QueryRowContext(ctx, `
			SELECT id, run_id
			FROM harness_review_rounds
			WHERE session_id = ? AND UPPER(stage) IN (?, ?, ?, ?) AND finished_at IS NOT NULL
			ORDER BY finished_at DESC, rowid DESC
			LIMIT 1
		`, sid, HarnessStageQA, HarnessStageReview, HarnessStageRedTeam, HarnessStageSpecQA).Scan(&latestRoundID, &latestRunID)
		if qErr != nil {
			if stderrors.Is(qErr, sql.ErrNoRows) {
				return ErrHarnessStaleRun
			}
			return errors.Errorf("load latest finished qa round %s: %w", sid, qErr)
		}
		if expRoundID != "" && latestRoundID != expRoundID {
			return ErrHarnessStaleRun
		}
		if expRunID != "" && latestRunID != expRunID {
			return ErrHarnessStaleRun
		}
	}
	return nil
}

// ReleaseStaleHarnessRun clears active_run_id once a stale run's worker/QA process has exited,
// preserving review_status = "STALE", qa_fail_count, and existing round history.
func (s *Store) ReleaseStaleHarnessRun(ctx context.Context, sessionID domain.SessionID, runID string) (HarnessReviewState, error) {
	return s.ReleaseHarnessRunLock(ctx, sessionID, runID)
}

// ApplyCTOArbitrationInput records a read-only CTO arbitration outcome after EscalationLocked.
type ApplyCTOArbitrationInput struct {
	SessionID   domain.SessionID
	RunID       string
	RoundID     string
	Revision    string
	Status      string
	Summary     string
	CTOProvider string
	CTOModel    string
}

// CTOStagnationStats summarizes whether recent QA failures are progressing or repeating the same defect.
type CTOStagnationStats struct {
	ConsecutiveSameError int
	TotalCTORetries      int
	RepeatedSameError    bool
	RecentQASummaries    []string
}

// HarnessQAFingerprint computes a deterministic defect signature from structured findings (or normalized summary).
func HarnessQAFingerprint(findings []HarnessReviewFinding, summary string) string {
	if len(findings) > 0 {
		parts := make([]string, 0, len(findings))
		for _, f := range findings {
			id := strings.ToUpper(strings.TrimSpace(f.ID))
			file := strings.ToLower(strings.TrimSpace(f.File))
			title := strings.ToLower(strings.Join(strings.Fields(f.Title), " "))
			if id == "" && file == "" && title == "" {
				continue
			}
			parts = append(parts, id+"|"+file+"|"+title)
		}
		if len(parts) > 0 {
			sort.Strings(parts)
			return strings.Join(parts, ";")
		}
	}
	norm := strings.ToLower(strings.Join(strings.Fields(summary), " "))
	if len(norm) > 200 {
		norm = norm[:200]
	}
	return norm
}

// CTOStagnationStats inspects QA and CTO rounds since the latest QA_PASS to distinguish progress from repetition.
func (s *Store) CTOStagnationStats(ctx context.Context, sessionID domain.SessionID) (CTOStagnationStats, error) {
	sid := strings.TrimSpace(string(sessionID))
	if sid == "" {
		return CTOStagnationStats{}, errors.New("sessionId is required")
	}
	var lastPassRowID int64
	err := s.readDB.QueryRowContext(ctx, `
		SELECT COALESCE(MAX(rowid), 0)
		FROM harness_review_rounds
		WHERE session_id = ?
		  AND UPPER(stage) IN (?, ?, ?, ?)
		  AND status IN (?, ?, ?)
	`, sid, HarnessStageQA, HarnessStageReview, HarnessReviewStatusQAReview, HarnessStageCTO,
		HarnessRoundStatusPass, HarnessReviewStatusQAPass, HarnessRoundStatusCTOApprove).Scan(&lastPassRowID)
	if err != nil {
		return CTOStagnationStats{}, errors.Errorf("query latest pass round %s: %w", sid, err)
	}

	rows, err := s.readDB.QueryContext(ctx, `
		SELECT stage, status, summary, findings_json
		FROM harness_review_rounds
		WHERE session_id = ? AND rowid > ?
		ORDER BY rowid ASC
	`, sid, lastPassRowID)
	if err != nil {
		return CTOStagnationStats{}, errors.Errorf("query rounds for CTO stagnation %s: %w", sid, err)
	}
	defer rows.Close()

	var stats CTOStagnationStats
	var qaFingerprints []string
	var qaSummaries []string
	for rows.Next() {
		var stage, status, summary, findingsJSON string
		if scanErr := rows.Scan(&stage, &status, &summary, &findingsJSON); scanErr != nil {
			return CTOStagnationStats{}, errors.Errorf("scan round for CTO stagnation %s: %w", sid, scanErr)
		}
		upperStage := strings.ToUpper(strings.TrimSpace(stage))
		upperStatus := strings.ToUpper(strings.TrimSpace(status))
		if upperStage == HarnessStageCTO && upperStatus == HarnessRoundStatusCTORetry {
			stats.TotalCTORetries++
			continue
		}
		if (upperStage == HarnessStageQA || upperStage == HarnessStageReview || upperStage == HarnessReviewStatusQAReview) &&
			(upperStatus == HarnessRoundStatusQAFail || upperStatus == HarnessRoundStatusFail || upperStatus == HarnessReviewStatusCTOArbitration) {
			var findings []HarnessReviewFinding
			if strings.TrimSpace(findingsJSON) != "" {
				_ = json.Unmarshal([]byte(findingsJSON), &findings)
			}
			fp := HarnessQAFingerprint(findings, summary)
			qaFingerprints = append(qaFingerprints, fp)
			if sTrim := strings.TrimSpace(summary); sTrim != "" {
				qaSummaries = append(qaSummaries, sTrim)
			}
		}
	}
	if err := rows.Err(); err != nil {
		return CTOStagnationStats{}, errors.Errorf("iterate rounds for CTO stagnation %s: %w", sid, err)
	}

	if n := len(qaFingerprints); n >= 2 {
		latest := qaFingerprints[n-1]
		if latest != "" {
			for i := n - 2; i >= 0; i-- {
				if qaFingerprints[i] == latest {
					stats.ConsecutiveSameError++
				} else {
					break
				}
			}
		}
	}
	stats.RepeatedSameError = stats.ConsecutiveSameError > 0
	if len(qaSummaries) > 3 {
		qaSummaries = qaSummaries[len(qaSummaries)-3:]
	}
	stats.RecentQASummaries = qaSummaries
	return stats, nil
}

// CountCTORetriesSinceLastPass returns the effective stagnation count since the latest QA_PASS round.
// Different/progressing errors reset the consecutive streak, while repeated identical errors count toward HarnessMaxCTORetries.
func (s *Store) CountCTORetriesSinceLastPass(ctx context.Context, sessionID domain.SessionID) (int, error) {
	stats, err := s.CTOStagnationStats(ctx, sessionID)
	if err != nil {
		return 0, err
	}
	if stats.TotalCTORetries >= HarnessMaxTotalCTORetries {
		return HarnessMaxCTORetries, nil
	}
	return stats.ConsecutiveSameError, nil
}

// StartCTOArbitration marks the review state as actively running CTO arbitration so Board/Inspector show live progress.
func (s *Store) StartCTOArbitration(ctx context.Context, sessionID domain.SessionID) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(sessionID))
	if sid == "" {
		return HarnessReviewState{}, errors.New("sessionId is required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin tx start CTO arbitration %s: %w", sid, err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_stage = ?,
			review_status = ?,
			needs_you_reason = '',
			updated_at = ?
		WHERE session_id = ? AND active_run_id = ''
	`, HarnessStageCTO, HarnessReviewStatusCTORunning, now, sid); err != nil {
		return HarnessReviewState{}, errors.Errorf("mark CTO running %s: %w", sid, err)
	}
	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit start CTO arbitration %s: %w", sid, err)
	}
	return updatedState, nil
}

// ApplyCTOArbitrationDecision records a CTO arbitration round and updates escalation/review state atomically.
func (s *Store) ApplyCTOArbitrationDecision(ctx context.Context, in ApplyCTOArbitrationInput) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(in.SessionID))
	if sid == "" {
		return HarnessReviewState{}, errors.New("sessionId is required")
	}
	status := strings.ToUpper(strings.TrimSpace(in.Status))
	if status != HarnessRoundStatusCTORetry && status != HarnessRoundStatusCTOApprove && status != HarnessRoundStatusCTOEscalate {
		return HarnessReviewState{}, errors.Errorf("invalid CTO arbitration status %q", in.Status)
	}
	summary := strings.TrimSpace(in.Summary)
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin tx apply CTO arbitration %s: %w", sid, err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("load harness review state %s: %w", sid, err)
	}
	if !found {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}
	if strings.TrimSpace(state.ActiveRunID) != "" {
		return HarnessReviewState{}, ErrHarnessRunBusy
	}
	if !state.EscalationLocked {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}

	var maxRoundNo int
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(round_no), 0) FROM harness_review_rounds WHERE session_id = ?`, sid).Scan(&maxRoundNo); err != nil {
		return HarnessReviewState{}, errors.Errorf("query max round_no %s: %w", sid, err)
	}
	nextRoundNo := maxRoundNo + 1
	roundID := strings.TrimSpace(in.RoundID)
	if roundID == "" {
		roundID = fmt.Sprintf("cto-%s-%d-%d", sid, nextRoundNo, now.UnixNano())
	}
	rev := strings.TrimSpace(in.Revision)
	if rev == "" {
		rev = state.CurrentRevision
	}
	rid := strings.TrimSpace(in.RunID)
	if rid == "" {
		rid = fmt.Sprintf("cto-run-%d", now.UnixNano())
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_review_rounds (
			id, session_id, run_id, stage, round_no, revision, status,
			reviewer_role, executor_provider, executor_model, reviewer_provider, reviewer_model,
			summary, findings_json, lint_output, started_at, finished_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, '[]', '', ?, ?)
	`, roundID, sid, rid, HarnessStageCTO, nextRoundNo, rev, status, HarnessReviewerRoleCTO,
		strings.TrimSpace(in.CTOProvider), strings.TrimSpace(in.CTOModel), summary, now, now); err != nil {
		return HarnessReviewState{}, errors.Errorf("insert CTO arbitration round %s: %w", sid, err)
	}

	switch status {
	case HarnessRoundStatusCTORetry:
		state.EscalationLocked = false
		state.ReviewStatus = HarnessReviewStatusExecutorFix
		state.ActiveStage = HarnessStageIdle
		if state.QAFailCount >= HarnessEscalationCap {
			state.QAFailCount = HarnessEscalationCap - 1
		}
		state.NeedsYouReason = ""
	case HarnessRoundStatusCTOApprove:
		state.EscalationLocked = false
		state.ReviewStatus = HarnessReviewStatusQAPass
		state.ActiveStage = HarnessStageIdle
		state.QAFailCount = 0
		state.NeedsYouReason = ""
		if rev != "" {
			state.CurrentRevision = rev
		}
	case HarnessRoundStatusCTOEscalate:
		state.EscalationLocked = true
		state.ReviewStatus = HarnessReviewStatusCTOArbitration
		state.ActiveStage = HarnessStageIdle
		if summary != "" {
			state.NeedsYouReason = summary
		}
	}

	lockedInt := 0
	if state.EscalationLocked {
		lockedInt = 1
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_stage = ?,
			review_status = ?,
			qa_fail_count = ?,
			escalation_locked = ?,
			needs_you_reason = ?,
			current_revision = ?,
			updated_at = ?
		WHERE session_id = ?
	`, state.ActiveStage, state.ReviewStatus, state.QAFailCount, lockedInt, state.NeedsYouReason, state.CurrentRevision, now, sid); err != nil {
		return HarnessReviewState{}, errors.Errorf("update harness review state after CTO %s: %w", sid, err)
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit apply CTO arbitration %s: %w", sid, err)
	}
	return updatedState, nil
}

// MarkStaleKeepLock records STALE with reason without incrementing qa_fail_count while keeping the active run lock
// and runtime handles intact until cleanup finishes.
func (s *Store) MarkStaleKeepLock(ctx context.Context, sessionID domain.SessionID, runID, currentRevision, reason string) (HarnessReviewState, error) {
	return s.markStaleKeepLockWithFence(ctx, sessionID, runID, "", "", currentRevision, reason)
}

// MarkStaleKeepLockForRound records STALE only if the active run still matches (runID, expectedQARoundID, expectedRevision)
// inside the SQLite transaction, keeping the lock and runtime handles until cleanup finishes.
func (s *Store) MarkStaleKeepLockForRound(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID, expectedRevision, currentRevision, reason string) (HarnessReviewState, error) {
	return s.markStaleKeepLockWithFence(ctx, sessionID, runID, expectedQARoundID, expectedRevision, currentRevision, reason)
}

func (s *Store) markStaleKeepLockWithFence(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID, expectedRevision, currentRevision, reason string) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(sessionID))
	rid := strings.TrimSpace(runID)
	if sid == "" || rid == "" {
		return HarnessReviewState{}, errors.New("sessionId and runId are required")
	}
	fenceRound := strings.TrimSpace(expectedQARoundID)
	fenceRev := strings.TrimSpace(expectedRevision)
	rev := strings.TrimSpace(currentRevision)
	cleanReason := strings.TrimSpace(reason)
	if cleanReason == "" {
		cleanReason = "workspace changed after review"
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin mark stale keep lock tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("load harness review state %s: %w", sid, err)
	}
	if !found || state.ActiveRunID != rid {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}
	if fenceRound != "" || fenceRev != "" {
		if !isQAReviewStage(state.ActiveStage) ||
			(fenceRound != "" && state.ActiveQARoundID != fenceRound) ||
			(fenceRev != "" && state.CurrentRevision != fenceRev) {
			return HarnessReviewState{}, ErrHarnessStaleRun
		}
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET review_status = ?,
			current_revision = CASE
				WHEN ? != '' THEN ?
				ELSE current_revision
			END,
			stale_reason = ?,
			stale_at = ?,
			updated_at = ?
		WHERE session_id = ? AND active_run_id = ?
	`, HarnessReviewStatusStale, rev, rev, cleanReason, now, now, sid, rid)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("mark harness review stale keep lock %s: %w", sid, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit mark stale keep lock %s: %w", sid, err)
	}
	return updatedState, nil
}

// MarkNeedsYouKeepLock transitions an active run to NEEDS_YOU without incrementing qa_fail_count while keeping
// the active run lock and runtime handles intact until cleanup finishes.
func (s *Store) MarkNeedsYouKeepLock(ctx context.Context, sessionID domain.SessionID, runID, reason string, violatingFiles []string) (HarnessReviewState, error) {
	return s.markNeedsYouKeepLockWithFence(ctx, sessionID, runID, "", "", reason, violatingFiles)
}

// MarkNeedsYouKeepLockForRound transitions an active run to NEEDS_YOU only if (runID, expectedQARoundID, expectedRevision)
// still matches inside the SQLite transaction, keeping the lock and runtime handles until cleanup finishes.
func (s *Store) MarkNeedsYouKeepLockForRound(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID, expectedRevision, reason string, violatingFiles []string) (HarnessReviewState, error) {
	return s.markNeedsYouKeepLockWithFence(ctx, sessionID, runID, expectedQARoundID, expectedRevision, reason, violatingFiles)
}

func (s *Store) markNeedsYouKeepLockWithFence(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID, expectedRevision, reason string, violatingFiles []string) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(sessionID))
	rid := strings.TrimSpace(runID)
	if sid == "" || rid == "" {
		return HarnessReviewState{}, errors.New("sessionId and runId are required")
	}
	fenceRound := strings.TrimSpace(expectedQARoundID)
	fenceRev := strings.TrimSpace(expectedRevision)
	cleanReason := strings.TrimSpace(reason)
	files := normalizeStringSlice(violatingFiles)
	filesBytes, err := json.Marshal(files)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("marshal violating files: %w", err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin mark needs you keep lock tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("load harness review state %s: %w", sid, err)
	}
	if !found || state.ActiveRunID != rid {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}
	if fenceRound != "" || fenceRev != "" {
		if !isQAReviewStage(state.ActiveStage) ||
			(fenceRound != "" && state.ActiveQARoundID != fenceRound) ||
			(fenceRev != "" && state.CurrentRevision != fenceRev) {
			return HarnessReviewState{}, ErrHarnessStaleRun
		}
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET review_status = ?,
			needs_you_reason = ?,
			violating_files_json = ?,
			updated_at = ?
		WHERE session_id = ? AND active_run_id = ?
	`, HarnessReviewStatusNeedsYou, withStopReason(state, cleanReason), string(filesBytes), now, sid, rid)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("mark harness review needs you keep lock %s: %w", sid, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit mark needs you keep lock %s: %w", sid, err)
	}
	return updatedState, nil
}

// ReleaseHarnessRunLock clears active_run_id and runtime handles ONLY for the specified runID,
// preserving review_status, qa_fail_count, and existing round history.
//
// A lock that is kept because its worker could not be stopped is refused with ErrHarnessStopNotConfirmed. Only
// ReleaseStoppedHarnessRun ends such a lock.
func (s *Store) ReleaseHarnessRunLock(ctx context.Context, sessionID domain.SessionID, runID string) (HarnessReviewState, error) {
	return s.releaseHarnessRunLock(ctx, sessionID, runID, "", false)
}

// ReleaseHarnessRunLockForRound clears active_run_id and runtime handles ONLY when both runID and expectedQARoundID
// match inside the SQLite transaction, preventing an older round from unlocking a newer round.
func (s *Store) ReleaseHarnessRunLockForRound(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID string) (HarnessReviewState, error) {
	return s.releaseHarnessRunLock(ctx, sessionID, runID, expectedQARoundID, false)
}

// releaseHarnessRunLock gives the lock of one run free. workerStopped says that the caller has just confirmed the end of the
// worker; without it a kept lock stays.
func (s *Store) releaseHarnessRunLock(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID string, workerStopped bool) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(sessionID))
	rid := strings.TrimSpace(runID)
	if sid == "" || rid == "" {
		return HarnessReviewState{}, errors.New("sessionId and runId are required")
	}
	fenceRound := strings.TrimSpace(expectedQARoundID)
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin release stale harness run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("load harness review state %s: %w", sid, err)
	}
	if !found || state.ActiveRunID != rid {
		if fenceRound != "" {
			return HarnessReviewState{}, ErrHarnessStaleRun
		}
		return state, nil
	}
	if fenceRound != "" && state.ActiveQARoundID != fenceRound {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}
	if state.StopNotConfirmed && !workerStopped {
		return state, ErrHarnessStopNotConfirmed
	}
	reviewStatus, needsYouReason := reviewAfterStop(state)

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_run_id = '',
			active_pid = 0,
			active_pid_started_at = NULL,
			active_reviewer_handle = '',
			active_launch_id = '',
			active_review_session_id = '',
			active_stage = ?,
			review_status = ?,
			needs_you_reason = ?,
			updated_at = ?
		WHERE session_id = ? AND active_run_id = ?
	`, HarnessStageIdle, reviewStatus, needsYouReason, now, sid, rid); err != nil {
		return HarnessReviewState{}, errors.Errorf("release stale harness state %s: %w", sid, err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_rounds
		SET status = ?,
			summary = CASE WHEN summary = '' THEN 'stale: worktree modified before completion' ELSE summary END,
			finished_at = ?
		WHERE session_id = ? AND run_id = ? AND status = ?
	`, HarnessRoundStatusInterrupted, now, sid, rid, HarnessRoundStatusRunning); err != nil {
		return HarnessReviewState{}, errors.Errorf("mark stale harness round interrupted %s: %w", rid, err)
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit release stale harness run %s: %w", rid, err)
	}
	return updatedState, nil
}

// ReconcileInterruptedHarnessRuns checks active review runs and clears only those whose PID is confirmed stopped.
func (s *Store) ReconcileInterruptedHarnessRuns(ctx context.Context, confirmStopped func(pid int) bool) ([]domain.SessionID, error) {
	return s.ReconcileInterruptedHarnessRunsWithStartTime(ctx, func(state HarnessReviewState) (bool, string) {
		if confirmStopped == nil {
			return false, "no stop-checker configured"
		}
		if state.ActivePID <= 0 {
			return false, "missing active PID for interrupted run"
		}
		if confirmStopped(state.ActivePID) {
			return true, ""
		}
		return false, fmt.Sprintf("process %d is still running", state.ActivePID)
	})
}

// SnapshotActiveHarnessRuns reads all currently locked review runs via readDB without acquiring writeMu.
func (s *Store) SnapshotActiveHarnessRuns(ctx context.Context) ([]HarnessReviewState, error) {
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessReviewStateColumns+`
		FROM harness_review_states
		WHERE active_run_id != ''
	`)
	if err != nil {
		return nil, errors.Errorf("query active harness runs: %w", err)
	}

	var candidates []HarnessReviewState
	for rows.Next() {
		st, scanErr := scanReviewState(rows)
		if scanErr != nil {
			_ = rows.Close()
			return nil, errors.Errorf("scan active harness run: %w", scanErr)
		}
		candidates = append(candidates, st)
	}
	if err := rows.Close(); err != nil {
		return nil, errors.Errorf("close active harness run rows: %w", err)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Errorf("iterate active harness runs: %w", err)
	}
	for i := range candidates {
		if err := populateActiveQARoundID(ctx, s.readDB, &candidates[i]); err != nil {
			return nil, errors.Errorf("populate active qa round id %s: %w", candidates[i].SessionID, err)
		}
	}
	return candidates, nil
}

// ReconcileInterruptedHarnessRunsWithStartTime snapshots active review runs and clears only runs confirmed stopped.
func (s *Store) ReconcileInterruptedHarnessRunsWithStartTime(ctx context.Context, confirmStopped func(state HarnessReviewState) (bool, string)) ([]domain.SessionID, error) {
	candidates, err := s.SnapshotActiveHarnessRuns(ctx)
	if err != nil {
		return nil, err
	}
	return s.ReconcileHarnessRunsSnapshot(ctx, candidates, confirmStopped)
}

// ReconcileHarnessRunsSnapshot checks only the provided pre-API candidate runs outside SQLite locks,
// then verifies run_id + active_qa_round_id inside a short transaction before releasing each lock.
func (s *Store) ReconcileHarnessRunsSnapshot(ctx context.Context, candidates []HarnessReviewState, confirmStopped func(state HarnessReviewState) (bool, string)) ([]domain.SessionID, error) {
	if len(candidates) == 0 {
		return nil, nil
	}
	var reconciled []domain.SessionID
	for _, c := range candidates {
		var (
			stopped bool
			reason  string
		)
		if confirmStopped == nil {
			reason = "no stop-checker configured for interrupted run"
		} else {
			stopped, reason = confirmStopped(c)
		}
		didReconcile, err := s.applyReconcileCandidate(ctx, c, stopped, reason)
		if err != nil {
			return nil, err
		}
		if didReconcile {
			reconciled = append(reconciled, c.SessionID)
		}
	}
	return reconciled, nil
}

func (s *Store) applyReconcileCandidate(ctx context.Context, c HarnessReviewState, stopped bool, reason string) (bool, error) {
	sid := string(c.SessionID)
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return false, errors.Errorf("begin reconcile harness run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sid)
	if err != nil {
		return false, errors.Errorf("reload harness review state %s: %w", sid, err)
	}
	if !found ||
		state.ActiveRunID != c.ActiveRunID ||
		state.ActiveStage != c.ActiveStage ||
		state.ActiveQARoundID != c.ActiveQARoundID {
		return false, nil
	}

	if !stopped {
		cleanReason := strings.TrimSpace(reason)
		if cleanReason == "" {
			cleanReason = fmt.Sprintf("active %s run could not be confirmed stopped", c.ActiveStage)
		}
		if err := writeKeptLock(ctx, tx, state, c.ActiveRunID, cleanReason, now); err != nil {
			return false, err
		}
		updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
		if err != nil {
			return false, err
		}
		if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
			return false, err
		}
		if err := tx.Commit(); err != nil {
			return false, errors.Errorf("commit unconfirmed harness lock reason %s: %w", sid, err)
		}
		return false, nil
	}
	reviewStatus, needsYouReason := reviewAfterStop(state)
	if reviewStatus != HarnessReviewStatusNeedsYou {
		needsYouReason = ""
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_run_id = '',
			active_pid = 0,
			active_pid_started_at = NULL,
			active_reviewer_handle = '',
			active_launch_id = '',
			active_review_session_id = '',
			active_stage = ?,
			review_status = ?,
			needs_you_reason = ?,
			updated_at = ?
		WHERE session_id = ? AND active_run_id = ?
	`, HarnessStageIdle, reviewStatus, needsYouReason, now, sid, c.ActiveRunID); err != nil {
		return false, errors.Errorf("clear interrupted harness state %s: %w", sid, err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_rounds
		SET status = ?,
			summary = CASE WHEN summary = '' THEN 'interrupted before completion' ELSE summary END,
			finished_at = ?
		WHERE session_id = ? AND run_id = ? AND status = ?
	`, HarnessRoundStatusInterrupted, now, sid, c.ActiveRunID, HarnessRoundStatusRunning); err != nil {
		return false, errors.Errorf("mark interrupted harness round %s: %w", c.ActiveRunID, err)
	}

	if !isQAReviewStage(c.ActiveStage) {
		if grantRow, gErr := loadHarnessGrantTx(ctx, tx, sid); gErr == nil &&
			grantRow.QADispatchStatus == HarnessQADispatchReviewStarted &&
			(grantRow.ApprovalStatus == HarnessGrantApproved || grantRow.ApprovalStatus == HarnessGrantRunning) {
			ps, psErr := inspectPostGrantReviewStateTx(ctx, tx, sid, grantRow)
			if psErr != nil {
				return false, psErr
			}
			if !ps.hasQAStartedOrRan {
				if _, err := tx.ExecContext(ctx, `
					UPDATE harness_session_grants
					SET qa_dispatch_status = ?, qa_dispatch_owner = '', updated_at = ?
					WHERE session_id = ? AND qa_dispatch_status = ?
				`, string(HarnessQADispatchPending), now, sid, string(HarnessQADispatchReviewStarted)); err != nil {
					return false, errors.Errorf("restore pending qa dispatch for interrupted %s %s: %w", c.ActiveStage, sid, err)
				}
				if updatedGrant, uErr := loadHarnessGrantTx(ctx, tx, sid); uErr == nil {
					if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(updatedGrant), now); err != nil {
						return false, err
					}
				}
			}
		}
	}

	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return false, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return false, err
	}

	if err := tx.Commit(); err != nil {
		return false, errors.Errorf("commit reconcile harness run %s: %w", sid, err)
	}
	return true, nil
}

// GetProjectHarnessCommands returns Owner-configured lint_cmd and test_cmd for a project.
func (s *Store) GetProjectHarnessCommands(ctx context.Context, projectID domain.ProjectID) (string, string, error) {
	var lintCmd, testCmd string
	err := s.readDB.QueryRowContext(ctx, `
		SELECT lint_cmd, test_cmd
		FROM projects
		WHERE id = ? AND archived_at IS NULL
	`, string(projectID)).Scan(&lintCmd, &testCmd)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return "", "", errors.Errorf("project %s not found", projectID)
		}
		return "", "", errors.Errorf("get project harness commands %s: %w", projectID, err)
	}
	return strings.TrimSpace(lintCmd), strings.TrimSpace(testCmd), nil
}

// SetProjectHarnessCommands persists Owner-configured lint_cmd and test_cmd on a project.
func (s *Store) SetProjectHarnessCommands(ctx context.Context, projectID domain.ProjectID, lintCmd, testCmd string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.ExecContext(ctx, `
		UPDATE projects
		SET lint_cmd = ?, test_cmd = ?
		WHERE id = ? AND archived_at IS NULL
	`, strings.TrimSpace(lintCmd), strings.TrimSpace(testCmd), string(projectID))
	if err != nil {
		return errors.Errorf("set project harness commands %s: %w", projectID, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return errors.Errorf("project %s not found", projectID)
	}
	return nil
}

// GetProjectRealAppTestCommand returns Owner-configured real_app_test_cmd for a project.
func (s *Store) GetProjectRealAppTestCommand(ctx context.Context, projectID domain.ProjectID) (string, error) {
	var realAppTestCmd string
	err := s.readDB.QueryRowContext(ctx, `
		SELECT real_app_test_cmd
		FROM projects
		WHERE id = ? AND archived_at IS NULL
	`, string(projectID)).Scan(&realAppTestCmd)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return "", errors.Errorf("project %s not found", projectID)
		}
		return "", errors.Errorf("get project real-app test command %s: %w", projectID, err)
	}
	return strings.TrimSpace(realAppTestCmd), nil
}

// SetProjectRealAppTestCommand persists Owner-configured real_app_test_cmd on a project.
func (s *Store) SetProjectRealAppTestCommand(ctx context.Context, projectID domain.ProjectID, realAppTestCmd string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.ExecContext(ctx, `
		UPDATE projects
		SET real_app_test_cmd = ?
		WHERE id = ? AND archived_at IS NULL
	`, strings.TrimSpace(realAppTestCmd), string(projectID))
	if err != nil {
		return errors.Errorf("set project real-app test command %s: %w", projectID, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return errors.Errorf("project %s not found", projectID)
	}
	return nil
}

// RecordHarnessRealAppVerification persists daemon real-app verification bound to (qaRoundID, revision).
func (s *Store) RecordHarnessRealAppVerification(ctx context.Context, sessionID domain.SessionID, qaRoundID, revision string) error {
	sid := strings.TrimSpace(string(sessionID))
	rid := strings.TrimSpace(qaRoundID)
	rev := strings.TrimSpace(revision)
	if sid == "" || rid == "" || rev == "" {
		return errors.New("sessionId, qaRoundId, and revision are required")
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.ExecContext(ctx, `
		UPDATE harness_review_rounds
		SET real_app_verified_revision = ?
		WHERE session_id = ? AND id = ? AND revision = ?
	`, rev, sid, rid, rev)
	if err != nil {
		return errors.Errorf("record harness real-app verification %s: %w", rid, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrHarnessStaleRun
	}
	return nil
}

// UpdateHarnessReviewStudioMetadata atomically updates current_phase, active_mutex_key, and/or quality_contract_id
// on harness_review_states and emits harness_review_updated.
func (s *Store) UpdateHarnessReviewStudioMetadata(
	ctx context.Context,
	sessionID domain.SessionID,
	currentPhase *int,
	activeMutexKey *string,
	qualityContractID *string,
) (HarnessReviewState, error) {
	sid := strings.TrimSpace(string(sessionID))
	if sid == "" {
		return HarnessReviewState{}, errors.New("sessionId is required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin update review studio metadata tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	phaseVal := HarnessDAGPhaseNoSpecialistExec
	if found && state.CurrentPhase > 0 {
		phaseVal = state.CurrentPhase
	}
	if currentPhase != nil && *currentPhase >= 1 && *currentPhase <= 6 {
		phaseVal = *currentPhase
	}
	mutexVal := ""
	if found {
		mutexVal = state.ActiveMutexKey
	}
	if activeMutexKey != nil {
		mutexVal = strings.TrimSpace(*activeMutexKey)
	}
	contractVal := ""
	if found {
		contractVal = state.QualityContractID
	}
	if qualityContractID != nil {
		contractVal = strings.TrimSpace(*qualityContractID)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_review_states (
			session_id, active_stage, current_phase, active_mutex_key, quality_contract_id, updated_at
		) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(session_id) DO UPDATE SET
			current_phase = excluded.current_phase,
			active_mutex_key = excluded.active_mutex_key,
			quality_contract_id = excluded.quality_contract_id,
			updated_at = excluded.updated_at
	`, sid, HarnessStageIdle, phaseVal, mutexVal, contractVal, now); err != nil {
		return HarnessReviewState{}, errors.Errorf("update review studio metadata %s: %w", sid, err)
	}
	updatedState, err := loadReviewStateOrErrTx(ctx, tx, sid)
	if err != nil {
		return HarnessReviewState{}, err
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessReviewUpdated, reviewChangeLogPayload(updatedState), now); err != nil {
		return HarnessReviewState{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit update review studio metadata %s: %w", sid, err)
	}
	return updatedState, nil
}

const harnessReviewStateColumns = `session_id, active_run_id, active_pid, active_pid_started_at,
	active_reviewer_handle, active_launch_id, active_review_session_id,
	active_stage, review_status, lint_attempts, qa_fail_count, redteam_fail_count,
	current_phase, active_mutex_key, quality_contract_id, current_revision, last_lint_digest,
	lint_cmd, test_cmd, escalation_locked, stale_reason, stale_at, needs_you_reason, violating_files_json, initial_exec_done, updated_at`

const harnessReviewRoundColumns = `id, session_id, run_id, stage, round_no, revision, status,
	guild_id, reviewer_role, anti_mock_passed, attack_surface_json,
	executor_provider, executor_model, reviewer_provider, reviewer_model,
	summary, findings_json, lint_output, real_app_verified_revision, started_at, finished_at`

// GetHarnessReviewSnapshot returns the current review loop state and round history for one session.
func (s *Store) GetHarnessReviewSnapshot(ctx context.Context, sessionID domain.SessionID) (HarnessReviewSnapshot, error) {
	sid := strings.TrimSpace(string(sessionID))
	row := s.readDB.QueryRowContext(ctx, `
		SELECT `+harnessReviewStateColumns+`
		FROM harness_review_states
		WHERE session_id = ?
	`, sid)

	state, err := scanReviewState(row)
	if err != nil {
		if !stderrors.Is(err, sql.ErrNoRows) {
			return HarnessReviewSnapshot{}, errors.Errorf("get harness review state %s: %w", sid, err)
		}
		state = HarnessReviewState{
			SessionID:    domain.SessionID(sid),
			ActiveStage:  HarnessStageIdle,
			CurrentPhase: HarnessDAGPhaseNoSpecialistExec,
		}
	}

	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessReviewRoundColumns+`
		FROM harness_review_rounds
		WHERE session_id = ?
		ORDER BY started_at ASC, round_no ASC, rowid ASC
	`, sid)
	if err != nil {
		return HarnessReviewSnapshot{}, errors.Errorf("list harness review rounds %s: %w", sid, err)
	}
	defer rows.Close()

	rounds := []HarnessReviewRound{}
	for rows.Next() {
		r, scanErr := scanReviewRound(rows)
		if scanErr != nil {
			return HarnessReviewSnapshot{}, errors.Errorf("scan harness review round: %w", scanErr)
		}
		rounds = append(rounds, r)
	}
	if err := rows.Err(); err != nil {
		return HarnessReviewSnapshot{}, errors.Errorf("iterate harness review rounds: %w", err)
	}

	if state.ActiveRunID != "" && isQAReviewStage(state.ActiveStage) {
		for i := len(rounds) - 1; i >= 0; i-- {
			r := rounds[i]
			if r.RunID == state.ActiveRunID &&
				isQAReviewStage(r.Stage) &&
				r.Status == HarnessRoundStatusRunning {
				state.ActiveQARoundID = r.ID
				break
			}
		}
	}

	return HarnessReviewSnapshot{
		State:  state,
		Rounds: rounds,
	}, nil
}

func loadReviewStateTx(ctx context.Context, tx *sql.Tx, sessionID string) (HarnessReviewState, bool, error) {
	row := tx.QueryRowContext(ctx, `
		SELECT `+harnessReviewStateColumns+`
		FROM harness_review_states
		WHERE session_id = ?
	`, sessionID)
	state, err := scanReviewState(row)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessReviewState{}, false, nil
		}
		return HarnessReviewState{}, false, err
	}
	if err := populateActiveQARoundID(ctx, tx, &state); err != nil {
		return HarnessReviewState{}, false, err
	}
	return state, true, nil
}

type reviewQueryRower interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func populateActiveQARoundID(ctx context.Context, qr reviewQueryRower, state *HarnessReviewState) error {
	if state == nil || state.ActiveRunID == "" {
		return nil
	}
	if !isQAReviewStage(state.ActiveStage) {
		return nil
	}
	var roundID string
	err := qr.QueryRowContext(ctx, `
		SELECT id
		FROM harness_review_rounds
		WHERE session_id = ? AND run_id = ? AND stage IN (?, ?, ?, ?) AND status = ?
		ORDER BY started_at DESC, round_no DESC, rowid DESC
		LIMIT 1
	`, string(state.SessionID), state.ActiveRunID, HarnessStageQA, HarnessStageReview, HarnessStageRedTeam, HarnessStageSpecQA, HarnessRoundStatusRunning).Scan(&roundID)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	state.ActiveQARoundID = roundID
	return nil
}

func loadReviewRoundByIDTx(ctx context.Context, tx *sql.Tx, sessionID, roundID string) (HarnessReviewRound, error) {
	row := tx.QueryRowContext(ctx, `
		SELECT `+harnessReviewRoundColumns+`
		FROM harness_review_rounds
		WHERE session_id = ? AND id = ?
	`, sessionID, roundID)
	return scanReviewRound(row)
}

func checkQARoundVerdictTx(
	ctx context.Context,
	tx *sql.Tx,
	state HarnessReviewState,
	sessionID, runID, qaRoundID, expectedRev, status, summary string,
	findings []HarnessReviewFinding,
	allowInactiveRun bool,
) (HarnessReviewState, bool, error) {
	round, err := loadReviewRoundByIDTx(ctx, tx, sessionID, qaRoundID)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessReviewState{}, false, ErrHarnessStaleRun
		}
		return HarnessReviewState{}, false, errors.Errorf("load harness review round %s: %w", qaRoundID, err)
	}
	if round.RunID != runID {
		return HarnessReviewState{}, false, ErrHarnessStaleRun
	}
	if !isQAReviewStage(round.Stage) {
		return HarnessReviewState{}, false, ErrHarnessStaleRun
	}
	if expectedRev != "" && round.Revision != expectedRev {
		return HarnessReviewState{}, false, ErrHarnessStaleRun
	}
	if round.Status != HarnessRoundStatusRunning {
		if round.Status == HarnessRoundStatusInterrupted ||
			state.ReviewStatus == HarnessReviewStatusStale ||
			state.ReviewStatus == HarnessReviewStatusNeedsYou ||
			(expectedRev != "" && state.CurrentRevision != expectedRev) ||
			(!allowInactiveRun && state.ActiveRunID != runID) ||
			(state.ActiveRunID != "" && state.ActiveRunID != runID) ||
			(state.ActiveQARoundID != "" && state.ActiveQARoundID != qaRoundID) {
			return HarnessReviewState{}, false, ErrHarnessStaleRun
		}
		if strings.EqualFold(round.Status, status) &&
			strings.TrimSpace(round.Summary) == strings.TrimSpace(summary) &&
			reflect.DeepEqual(round.Findings, findings) {
			return state, true, nil
		}
		return HarnessReviewState{}, false, ErrHarnessVerdictConflict
	}
	if state.ActiveRunID == "" ||
		state.ActiveRunID != runID ||
		(expectedRev != "" && state.CurrentRevision != expectedRev) ||
		state.ReviewStatus == HarnessReviewStatusStale ||
		state.ReviewStatus == HarnessReviewStatusNeedsYou ||
		!isQAReviewStage(state.ActiveStage) ||
		(state.ActiveQARoundID != "" && state.ActiveQARoundID != qaRoundID) {
		return HarnessReviewState{}, false, ErrHarnessStaleRun
	}
	return HarnessReviewState{}, false, nil
}

func loadReviewStateOrErrTx(ctx context.Context, tx *sql.Tx, sessionID string) (HarnessReviewState, error) {
	state, found, err := loadReviewStateTx(ctx, tx, sessionID)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("reload harness review state %s: %w", sessionID, err)
	}
	if !found {
		return HarnessReviewState{}, errors.Errorf("harness review state %s not found", sessionID)
	}
	return state, nil
}

func loadLatestRoundForRunTx(ctx context.Context, tx *sql.Tx, sessionID, runID string) (HarnessReviewRound, error) {
	row := tx.QueryRowContext(ctx, `
		SELECT `+harnessReviewRoundColumns+`
		FROM harness_review_rounds
		WHERE session_id = ? AND run_id = ?
		ORDER BY started_at DESC, round_no DESC, rowid DESC
		LIMIT 1
	`, sessionID, runID)
	return scanReviewRound(row)
}

func isQAReviewStage(stage string) bool {
	norm := strings.ToUpper(strings.TrimSpace(stage))
	return norm == HarnessStageQA || norm == HarnessStageReview || norm == HarnessStageRedTeam || norm == HarnessStageSpecQA
}

func syncGrantOnStageTx(ctx context.Context, tx *sql.Tx, sessionID, stage string, now time.Time) error {
	grantRow, gErr := loadHarnessGrantTx(ctx, tx, sessionID)
	if gErr != nil {
		if stderrors.Is(gErr, sql.ErrNoRows) {
			return nil
		}
		return errors.Errorf("load harness grant %s: %w", sessionID, gErr)
	}
	qaOpens := isQAReviewStage(stage)
	statusChanged := grantRow.ApprovalStatus == HarnessGrantApproved
	dispatchChanged := qaOpens && (grantRow.QADispatchStatus != HarnessQADispatchReviewStarted || grantRow.QADispatchOwner != "")
	if !statusChanged && !dispatchChanged {
		return nil
	}
	if qaOpens {
		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_session_grants
			SET approval_status = CASE WHEN approval_status = ? THEN ? ELSE approval_status END,
			    qa_dispatch_status = ?,
			    qa_dispatch_owner = '',
			    updated_at = ?
			WHERE session_id = ?
		`, string(HarnessGrantApproved), string(HarnessGrantRunning), string(HarnessQADispatchReviewStarted), now, sessionID); err != nil {
			return errors.Errorf("mark harness grant qa started for %s: %w", sessionID, err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_session_grants
			SET approval_status = ?,
			    updated_at = ?
			WHERE session_id = ? AND approval_status = ?
		`, string(HarnessGrantRunning), now, sessionID, string(HarnessGrantApproved)); err != nil {
			return errors.Errorf("mark harness grant running for %s: %w", sessionID, err)
		}
	}
	if updatedGrant, uErr := loadHarnessGrantTx(ctx, tx, sessionID); uErr == nil {
		if _, err := insertHarnessChangeLogTx(ctx, tx, sessionID, ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(updatedGrant), now); err != nil {
			return err
		}
	}
	return nil
}

func reviewStatusForStage(stage string) string {
	switch strings.ToUpper(strings.TrimSpace(stage)) {
	case HarnessStageInit:
		return HarnessReviewStatusInitialExec
	case HarnessStageLint:
		return HarnessReviewStatusLintTest
	case HarnessStageQA, HarnessStageReview, HarnessStageSpecQA:
		return HarnessReviewStatusQAReview
	case HarnessStageRedTeam:
		return HarnessReviewStatusRedTeamReview
	case HarnessStageFix:
		return HarnessReviewStatusExecutorFix
	default:
		return strings.ToUpper(strings.TrimSpace(stage))
	}
}

func defaultPhaseForStage(stage string) int {
	switch strings.ToUpper(strings.TrimSpace(stage)) {
	case HarnessStageSpecQA:
		return HarnessDAGPhaseNoQualityContract
	case HarnessStageRedTeam:
		return HarnessDAGPhaseNoBlackboxRedTeam
	default:
		return HarnessDAGPhaseNoSpecialistExec
	}
}

func normalizeReviewerRole(role, stage string) string {
	r := strings.ToUpper(strings.TrimSpace(role))
	if r != "" {
		return r
	}
	switch strings.ToUpper(strings.TrimSpace(stage)) {
	case HarnessStageSpecQA:
		return HarnessReviewerRoleSpecQA
	case HarnessStageRedTeam:
		return HarnessReviewerRoleRedTeam
	case HarnessStageCTO:
		return HarnessReviewerRoleCTO
	default:
		return HarnessReviewerRoleQAVerifier
	}
}

func normalizeJSONObjectOrDefault(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "{}"
	}
	return trimmed
}

func reviewChangeLogPayload(state HarnessReviewState) map[string]any {
	return map[string]any{
		"sessionId":         string(state.SessionID),
		"runId":             state.RunAtWork(),
		"activeStage":       state.ActiveStage,
		"reviewStatus":      state.ReviewStatus,
		"currentPhase":      state.CurrentPhase,
		"activeMutexKey":    state.ActiveMutexKey,
		"qualityContractId": state.QualityContractID,
		"currentRevision":   state.CurrentRevision,
		"lintAttempts":      state.LintAttempts,
		"qaFailCount":       state.QAFailCount,
		"redteamFailCount":  state.RedteamFailCount,
		"escalationLocked":  state.EscalationLocked,
		"staleReason":       state.StaleReason,
		"needsYouReason":    state.NeedsYouReason,
		"violatingFiles":    state.ViolatingFiles,
		"updatedAt":         state.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
}

type reviewScanner interface {
	Scan(dest ...any) error
}

func scanRoleConfig(scanner reviewScanner) (HarnessRoleConfig, error) {
	var (
		cfg           HarnessRoleConfig
		fallbacksJSON string
	)
	if err := scanner.Scan(
		&cfg.ScopeType,
		&cfg.ScopeID,
		&cfg.Role,
		&cfg.Provider,
		&cfg.Model,
		&cfg.Effort,
		&fallbacksJSON,
		&cfg.UpdatedAt,
	); err != nil {
		return HarnessRoleConfig{}, err
	}
	if strings.TrimSpace(fallbacksJSON) != "" {
		if err := json.Unmarshal([]byte(fallbacksJSON), &cfg.Fallbacks); err != nil {
			return HarnessRoleConfig{}, fmt.Errorf("unmarshal fallbacks_json: %w", err)
		}
	}
	if cfg.Fallbacks == nil {
		cfg.Fallbacks = []string{}
	}
	return cfg, nil
}

func scanReviewState(scanner reviewScanner) (HarnessReviewState, error) {
	var (
		sessionID          string
		lockedInt          int
		initialExecDoneInt int
		pidStartedAt       sql.NullTime
		staleAt            sql.NullTime
		violatingFilesJSON string
		state              HarnessReviewState
	)
	if err := scanner.Scan(
		&sessionID,
		&state.ActiveRunID,
		&state.ActivePID,
		&pidStartedAt,
		&state.ActiveReviewerHandle,
		&state.ActiveLaunchID,
		&state.ActiveReviewSessionID,
		&state.ActiveStage,
		&state.ReviewStatus,
		&state.LintAttempts,
		&state.QAFailCount,
		&state.RedteamFailCount,
		&state.CurrentPhase,
		&state.ActiveMutexKey,
		&state.QualityContractID,
		&state.CurrentRevision,
		&state.LastLintDigest,
		&state.LintCmd,
		&state.TestCmd,
		&lockedInt,
		&state.StaleReason,
		&staleAt,
		&state.NeedsYouReason,
		&violatingFilesJSON,
		&initialExecDoneInt,
		&state.UpdatedAt,
	); err != nil {
		return HarnessReviewState{}, err
	}
	state.SessionID = domain.SessionID(sessionID)
	state.ActiveStage, state.StopNotConfirmed, state.stopWasTried = splitStoredStage(state.ActiveStage)
	state.EscalationLocked = lockedInt != 0
	state.InitialExecDone = initialExecDoneInt != 0
	if state.CurrentPhase <= 0 {
		state.CurrentPhase = HarnessDAGPhaseNoSpecialistExec
	}
	if pidStartedAt.Valid {
		t := pidStartedAt.Time
		state.ActivePIDStartedAt = &t
	}
	if staleAt.Valid {
		t := staleAt.Time
		state.StaleAt = &t
	}
	if strings.TrimSpace(violatingFilesJSON) != "" && strings.TrimSpace(violatingFilesJSON) != "[]" {
		if err := json.Unmarshal([]byte(violatingFilesJSON), &state.ViolatingFiles); err != nil {
			return HarnessReviewState{}, fmt.Errorf("unmarshal violating_files_json: %w", err)
		}
	}
	return state, nil
}

func scanReviewRound(scanner reviewScanner) (HarnessReviewRound, error) {
	var (
		sessionID    string
		antiMockInt  int
		findingsJSON string
		finishedAt   sql.NullTime
		round        HarnessReviewRound
	)
	if err := scanner.Scan(
		&round.ID,
		&sessionID,
		&round.RunID,
		&round.Stage,
		&round.RoundNo,
		&round.Revision,
		&round.Status,
		&round.GuildID,
		&round.ReviewerRole,
		&antiMockInt,
		&round.AttackSurfaceJSON,
		&round.ExecutorProvider,
		&round.ExecutorModel,
		&round.ReviewerProvider,
		&round.ReviewerModel,
		&round.Summary,
		&findingsJSON,
		&round.LintOutput,
		&round.RealAppVerifiedRevision,
		&round.StartedAt,
		&finishedAt,
	); err != nil {
		return HarnessReviewRound{}, err
	}
	round.SessionID = domain.SessionID(sessionID)
	round.AntiMockPassed = antiMockInt != 0
	if round.ReviewerRole == "" {
		round.ReviewerRole = normalizeReviewerRole("", round.Stage)
	}
	if strings.TrimSpace(findingsJSON) != "" {
		if err := json.Unmarshal([]byte(findingsJSON), &round.Findings); err != nil {
			return HarnessReviewRound{}, fmt.Errorf("unmarshal findings_json: %w", err)
		}
	}
	if round.Findings == nil {
		round.Findings = []HarnessReviewFinding{}
	}
	if finishedAt.Valid {
		t := finishedAt.Time
		round.FinishedAt = &t
	}
	return round, nil
}

func normalizeRoleScopeType(scopeType string) string {
	return strings.ToUpper(strings.TrimSpace(scopeType))
}

func normalizeRoleScopeID(scopeType, scopeID string) string {
	trimmed := strings.TrimSpace(scopeID)
	if scopeType == HarnessRoleScopeApp && trimmed == "" {
		return HarnessAppScopeDefaultID
	}
	return trimmed
}

func normalizeStringSlice(items []string) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		if trimmed := strings.TrimSpace(item); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func isHarnessFailureStatus(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case HarnessRoundStatusFail, HarnessRoundStatusLintFail, HarnessRoundStatusQAFail, HarnessRoundStatusRedTeamFail, "FAILED", "REJECTED", "ERROR":
		return true
	default:
		return false
	}
}

func isHarnessPassStatus(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case HarnessRoundStatusPass, "PASSED", "APPROVED":
		return true
	default:
		return false
	}
}
