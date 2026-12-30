package harnessloop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	EscapeCodeEnvBlocked            = "ENV_BLOCKED"
	EscapeCodeSpecAmbiguous         = "SPEC_AMBIGUOUS"
	EscapeCodeNeedsClarification    = "NEEDS_CLARIFICATION"
	ReviewStatusBlockedWithEvidence = "BLOCKED_WITH_EVIDENCE"
)

// EscapeHatchReport captures a structured Hinge 4 honorable escape report submitted
// when an Executor encounters an external environment prerequisite, ambiguous spec,
// or product clarification boundary outside its control.
type EscapeHatchReport struct {
	Code                string   `json:"code"`
	Summary             string   `json:"summary"`
	AttemptedSteps      []string `json:"attemptedSteps,omitempty"`
	MissingPrerequisite string   `json:"missingPrerequisite,omitempty"`
	EvidencePaths       []string `json:"evidencePaths,omitempty"`
}

// ReportBlockedWithEvidenceInput configures Coordinator.ReportBlockedWithEvidence.
type ReportBlockedWithEvidenceInput struct {
	SessionID    domain.SessionID
	RunID        string
	BatchID      string
	NodeID       string
	PhaseNo      int
	ActorRole    string
	WorktreePath string
	Report       EscapeHatchReport
}

// IsValidEscapeHatchCode reports whether code is one of the 3 sanctioned V2 Hinge 4 escape codes.
func IsValidEscapeHatchCode(code string) bool {
	switch strings.ToUpper(strings.TrimSpace(code)) {
	case EscapeCodeEnvBlocked, EscapeCodeSpecAmbiguous, EscapeCodeNeedsClarification:
		return true
	default:
		return false
	}
}

// FormatEscapeHatchReason renders a consistent structured blocker message for Board/Inspector.
func FormatEscapeHatchReason(report EscapeHatchReport) string {
	code := strings.ToUpper(strings.TrimSpace(report.Code))
	summary := strings.TrimSpace(report.Summary)
	if summary == "" {
		summary = "blocked with evidence"
	}
	missing := strings.TrimSpace(report.MissingPrerequisite)
	if missing != "" {
		return fmt.Sprintf("[%s] %s (missing: %s) · Xử lý: %s", code, summary, missing, BlockerActorOwner)
	}
	return fmt.Sprintf("[%s] %s · Xử lý: %s", code, summary, BlockerActorOwner)
}

var reJSONFenceBlock = regexp.MustCompile("(?s)```(?:json)?\\s*(\\{.*?\\})\\s*```")

// ParseEscapeHatchReport extracts a valid Hinge 4 EscapeHatchReport JSON block from agent output text.
func ParseEscapeHatchReport(text string) (*EscapeHatchReport, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return nil, false
	}
	if rep, ok := decodeEscapeHatchJSON(trimmed); ok {
		return rep, true
	}
	matches := reJSONFenceBlock.FindAllStringSubmatch(trimmed, -1)
	for i := len(matches) - 1; i >= 0; i-- {
		if len(matches[i]) >= 2 {
			if rep, ok := decodeEscapeHatchJSON(matches[i][1]); ok {
				return rep, true
			}
		}
	}
	for _, candidate := range extractBalancedJSONObjects(trimmed) {
		if rep, ok := decodeEscapeHatchJSON(candidate); ok {
			return rep, true
		}
	}
	return nil, false
}

func decodeEscapeHatchJSON(raw string) (*EscapeHatchReport, bool) {
	var rep EscapeHatchReport
	if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &rep); err != nil {
		return nil, false
	}
	code := strings.ToUpper(strings.TrimSpace(rep.Code))
	if !IsValidEscapeHatchCode(code) {
		return nil, false
	}
	summary := strings.TrimSpace(rep.Summary)
	if summary == "" {
		return nil, false
	}
	rep.Code = code
	rep.Summary = summary
	rep.MissingPrerequisite = strings.TrimSpace(rep.MissingPrerequisite)
	rep.AttemptedSteps = cleanNonEmptyStrings(rep.AttemptedSteps)
	rep.EvidencePaths = cleanNonEmptyStrings(rep.EvidencePaths)
	return &rep, true
}

func extractBalancedJSONObjects(text string) []string {
	var objects []string
	depth := 0
	start := -1
	inStr := false
	escaped := false
	for i := 0; i < len(text); i++ {
		ch := text[i]
		if inStr {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inStr = false
			}
			continue
		}
		switch ch {
		case '"':
			inStr = true
		case '{':
			if depth == 0 {
				start = i
			}
			depth++
		case '}':
			if depth > 0 {
				depth--
				if depth == 0 && start >= 0 {
					objects = append(objects, text[start:i+1])
					start = -1
				}
			}
		}
	}
	for i, j := 0, len(objects)-1; i < j; i, j = i+1, j-1 {
		objects[i], objects[j] = objects[j], objects[i]
	}
	return objects
}

// ReportBlockedWithEvidence validates a Hinge 4 escape hatch report, verifies any cited on-disk
// evidence paths, appends a TraceStepEscapeHatch event, releases any active review lock, and
// transitions the session to BLOCKED_WITH_EVIDENCE WITHOUT incrementing lint_attempts,
// qa_fail_count, or redteam_fail_count.
// Exclude the evidence just written when recording the blocked revision.
func (c *Coordinator) ReportBlockedWithEvidence(ctx context.Context, in ReportBlockedWithEvidenceInput) (store.HarnessReviewSnapshot, error) {
	if c == nil || c.Store == nil {
		return store.HarnessReviewSnapshot{}, errors.New("review store is required")
	}
	sid := domain.SessionID(strings.TrimSpace(string(in.SessionID)))
	if sid == "" {
		return store.HarnessReviewSnapshot{}, errors.New("sessionId is required")
	}
	code := strings.ToUpper(strings.TrimSpace(in.Report.Code))
	if !IsValidEscapeHatchCode(code) {
		return store.HarnessReviewSnapshot{}, fmt.Errorf("invalid escape hatch code %q (must be ENV_BLOCKED, SPEC_AMBIGUOUS, or NEEDS_CLARIFICATION)", in.Report.Code)
	}
	summary := strings.TrimSpace(in.Report.Summary)
	if summary == "" {
		return store.HarnessReviewSnapshot{}, errors.New("escape hatch summary is required")
	}
	report := EscapeHatchReport{
		Code:                code,
		Summary:             summary,
		AttemptedSteps:      cleanNonEmptyStrings(in.Report.AttemptedSteps),
		MissingPrerequisite: strings.TrimSpace(in.Report.MissingPrerequisite),
		EvidencePaths:       cleanNonEmptyStrings(in.Report.EvidencePaths),
	}

	var projectID domain.ProjectID
	worktreePath := strings.TrimSpace(in.WorktreePath)
	if sess, found, sErr := c.Store.GetSession(ctx, sid); sErr == nil && found {
		projectID = sess.ProjectID
		if worktreePath == "" {
			worktreePath = strings.TrimSpace(sess.Metadata.WorkspacePath)
		}
	}

	verifiedPaths, err := verifyEscapeHatchEvidencePaths(worktreePath, report.EvidencePaths)
	if err != nil {
		return store.HarnessReviewSnapshot{}, err
	}
	report.EvidencePaths = verifiedPaths

	snapBefore, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, err
	}
	reqRunID := strings.TrimSpace(in.RunID)
	if reqRunID != "" && snapBefore.State.ActiveRunID != "" && snapBefore.State.ActiveRunID != reqRunID {
		return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
	}

	var guildID, dagNodeID, batchID string
	dagNodeID = strings.TrimSpace(in.NodeID)
	batchID = strings.TrimSpace(in.BatchID)
	if g, gErr := c.Store.GetHarnessGrant(ctx, sid); gErr == nil {
		guildID = g.GuildID
		if dagNodeID == "" {
			dagNodeID = g.DAGNodeID
		}
	}
	if studioSt, ok := c.Store.(StudioReviewStore); ok {
		if dagNodeID != "" {
			if n, nErr := studioSt.GetHarnessProductionDAGNode(ctx, dagNodeID); nErr == nil {
				if batchID == "" {
					batchID = n.BatchID
				}
				if guildID == "" {
					guildID = n.GuildID
				}
				if projectID == "" {
					projectID = n.ProjectID
				}
			}
		} else if n, nErr := studioSt.GetHarnessProductionDAGNodeBySession(ctx, sid); nErr == nil {
			dagNodeID = n.ID
			if batchID == "" {
				batchID = n.BatchID
			}
			if guildID == "" {
				guildID = n.GuildID
			}
			if projectID == "" {
				projectID = n.ProjectID
			}
		}
	}

	// Preserve existing revision so AcquireHarnessRun never resets lint_attempts or counters.
	rev := strings.TrimSpace(snapBefore.State.CurrentRevision)
	if rev == "" && worktreePath != "" {
		policy := store.DefaultHarnessProjectPolicy(projectID)
		policyStore, available := c.Store.(StudioReviewStore)
		if available {
			loaded, readError := policyStore.GetHarnessProjectPolicy(ctx, projectID)
			if readError == nil {
				policy = loaded
			}
		}
		exclusions := EffectiveIgnoreGlobs(worktreePath, policy, "")
		computed, _, revisionError := ComputeWorktreeRevisionWithOptions(ctx, worktreePath, exclusions)
		if revisionError == nil && computed != "" {
			rev = computed
		}
	}
	if rev == "" {
		rev = "HEAD"
	}

	cleanCtx := context.WithoutCancel(ctx)
	// WARNING: the lock goes free while the worker that reports is still in its turn. It is not stopped here, or it would never
	// hear the answer. The turn of the folder keeps every other task out until then, and the review that had called the worker
	// stops it as soon as it sees the report; see exitAfterWorkersReport. A lock whose worker could not be stopped is refused.
	if snapBefore.State.ActiveRunID != "" {
		if _, relErr := c.Store.ReleaseHarnessRunLock(cleanCtx, sid, snapBefore.State.ActiveRunID); relErr != nil {
			return store.HarnessReviewSnapshot{}, relErr
		}
	}

	formattedReason := FormatEscapeHatchReason(report)
	escapeRunID := "escape-" + uuid.NewString()
	if _, acqErr := c.Store.AcquireHarnessRun(cleanCtx, store.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     escapeRunID,
		Stage:     ReviewStatusBlockedWithEvidence,
		Revision:  rev,
		GuildID:   guildID,
	}); acqErr != nil {
		return store.HarnessReviewSnapshot{}, acqErr
	}
	if _, compErr := c.Store.CompleteHarnessRun(cleanCtx, store.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            escapeRunID,
		ExpectedRevision: rev,
		Status:           ReviewStatusBlockedWithEvidence,
		Summary:          formattedReason,
	}); compErr != nil {
		return store.HarnessReviewSnapshot{}, compErr
	}

	phaseNo := in.PhaseNo
	if phaseNo <= 0 {
		phaseNo = snapBefore.State.CurrentPhase
	}
	actorRole := firstNonEmptyStr(in.ActorRole, "EXECUTOR")
	recordBatchTrace(cleanCtx, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: projectID,
		BatchID:   batchID,
		NodeID:    dagNodeID,
		SessionID: sid,
		RunID:     firstNonEmptyStr(reqRunID, escapeRunID),
		PhaseNo:   phaseNo,
		StepKind:  TraceStepEscapeHatch,
		Status:    TraceStatusBlocked,
		ActorRole: actorRole,
		Revision:  rev,
		Payload: map[string]any{
			"code":                report.Code,
			"summary":             report.Summary,
			"attemptedSteps":      report.AttemptedSteps,
			"missingPrerequisite": report.MissingPrerequisite,
			"evidencePaths":       report.EvidencePaths,
			"formattedReason":     formattedReason,
		},
	})

	finalSnap, finalErr := c.Store.GetHarnessReviewSnapshot(cleanCtx, sid)
	if finalErr == nil && dagNodeID != "" {
		c.syncStudioDAGNodeStatus(cleanCtx, dagNodeID, finalSnap)
	}
	return finalSnap, finalErr
}

func verifyEscapeHatchEvidencePaths(worktreePath string, paths []string) ([]string, error) {
	if len(paths) == 0 {
		return nil, nil
	}
	wt := strings.TrimSpace(worktreePath)
	var absWT string
	if wt != "" {
		if a, err := filepath.Abs(wt); err == nil {
			absWT = filepath.Clean(a)
		}
	}
	verified := make([]string, 0, len(paths))
	for _, raw := range paths {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		resolved := p
		if !filepath.IsAbs(resolved) {
			if absWT == "" {
				return nil, fmt.Errorf("escape hatch evidence path %q requires a valid workspace root", raw)
			}
			resolved = filepath.Clean(filepath.Join(absWT, filepath.FromSlash(p)))
			if !isSubpathOrEqual(resolved, absWT) {
				return nil, fmt.Errorf("escape hatch evidence path %q escapes workspace root", raw)
			}
		} else {
			resolved = filepath.Clean(resolved)
		}
		info, err := os.Stat(resolved)
		if err != nil || info.IsDir() || info.Size() == 0 {
			return nil, fmt.Errorf("escape hatch evidence file %q is missing, a directory, or empty", raw)
		}
		verified = append(verified, filepath.ToSlash(p))
	}
	return verified, nil
}
