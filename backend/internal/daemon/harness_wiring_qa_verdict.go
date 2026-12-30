package daemon

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// parseHarnessQAVerdict accepts a report-only gap only when QA lists no code defects.
func parseHarnessQAVerdict(text string) (harnessloop.QAResult, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return harnessloop.QAResult{}, errors.New("QA reviewer returned empty response")
	}
	type rawFinding struct {
		ACID              string   `json:"acId"`
		ID                string   `json:"id"`
		GuildID           string   `json:"guildId"`
		Severity          string   `json:"severity"`
		Tier              string   `json:"tier"`
		Scope             string   `json:"scope"`
		File              string   `json:"file"`
		Line              int      `json:"line"`
		Message           string   `json:"message"`
		Title             string   `json:"title"`
		Evidence          string   `json:"evidence"`
		Description       string   `json:"description"`
		Suggestion        string   `json:"suggestion"`
		AttackVector      string   `json:"attackVector"`
		PoCSteps          []string `json:"pocSteps"`
		EvidenceArtifacts []string `json:"evidenceArtifacts"`
	}
	type rawVerdict struct {
		MissingEvidenceKinds []string     `json:"missingEvidenceKinds,omitempty"`
		Status               string       `json:"status"`
		Summary              string       `json:"summary"`
		Findings             []rawFinding `json:"findings"`
	}
	candidates := extractJSONBlocks(trimmed)
	for i := len(candidates) - 1; i >= 0; i-- {
		var parsed rawVerdict
		if err := json.Unmarshal([]byte(candidates[i]), &parsed); err != nil {
			continue
		}
		status := strings.ToUpper(strings.TrimSpace(parsed.Status))
		summary := strings.TrimSpace(parsed.Summary)
		switch status {
		case sqlitestore.HarnessRoundStatusQAEvidenceMissing, "EVIDENCE_MISSING":
			if len(parsed.Findings) != 0 {
				continue
			}
			status = sqlitestore.HarnessRoundStatusQAEvidenceMissing
		case sqlitestore.HarnessRoundStatusQABlocked:
			if summary == "" || len(parsed.Findings) != 0 {
				continue
			}
		case "QA_PASS", "QA_FAIL", "PASS", "FAIL":
		default:
			continue
		}
		findings := make([]sqlitestore.HarnessReviewFinding, 0, len(parsed.Findings))
		for _, f := range parsed.Findings {
			id := cmp.Or(strings.TrimSpace(f.ACID), strings.TrimSpace(f.ID))
			acID := cmp.Or(strings.TrimSpace(f.ACID), id)
			findings = append(findings, sqlitestore.HarnessReviewFinding{
				ID:                id,
				ACID:              acID,
				GuildID:           strings.TrimSpace(f.GuildID),
				Severity:          strings.TrimSpace(f.Severity),
				Tier:              strings.TrimSpace(f.Tier),
				File:              cmp.Or(strings.TrimSpace(f.Scope), strings.TrimSpace(f.File)),
				Line:              f.Line,
				Title:             cmp.Or(strings.TrimSpace(f.Message), strings.TrimSpace(f.Title)),
				Description:       cmp.Or(strings.TrimSpace(f.Evidence), strings.TrimSpace(f.Description)),
				Suggestion:        strings.TrimSpace(f.Suggestion),
				AttackVector:      strings.TrimSpace(f.AttackVector),
				PoCSteps:          f.PoCSteps,
				EvidenceArtifacts: f.EvidenceArtifacts,
			})
		}
		return harnessloop.QAResult{
			Status:               status,
			MissingEvidenceKinds: parsed.MissingEvidenceKinds,
			Summary:              summary,
			Findings:             findings,
		}, nil
	}
	return harnessloop.QAResult{}, errors.New("QA reviewer response did not contain a valid JSON verdict")
}

func extractJSONBlocks(text string) []string {
	var out []string
	// Extract fenced ```json ... ``` or ``` ... ``` blocks first.
	rest := text
	for {
		idx := strings.Index(rest, "```")
		if idx < 0 {
			break
		}
		after := rest[idx+3:]
		if nl := strings.IndexByte(after, '\n'); nl >= 0 {
			after = after[nl+1:]
		}
		end := strings.Index(after, "```")
		if end < 0 {
			break
		}
		block := strings.TrimSpace(after[:end])
		if strings.HasPrefix(block, "{") {
			out = append(out, block)
		}
		rest = after[end+3:]
	}
	if first, last := strings.IndexByte(text, '{'), strings.LastIndexByte(text, '}'); first >= 0 && last > first {
		out = append(out, text[first:last+1])
	}
	return out
}

func submitHarnessQAVerdictHTTP(ctx context.Context, daemonURL, token string, sid domain.SessionID, runID, qaRoundID, revision string, verdict harnessloop.QAResult) error {
	type findingBody struct {
		ACID              string   `json:"acId"`
		ID                string   `json:"id,omitempty"`
		GuildID           string   `json:"guildId,omitempty"`
		Severity          string   `json:"severity,omitempty"`
		Tier              string   `json:"tier,omitempty"`
		Scope             string   `json:"scope"`
		Line              int      `json:"line,omitempty"`
		Message           string   `json:"message,omitempty"`
		Evidence          string   `json:"evidence"`
		Suggestion        string   `json:"suggestion,omitempty"`
		AttackVector      string   `json:"attackVector,omitempty"`
		PoCSteps          []string `json:"pocSteps,omitempty"`
		EvidenceArtifacts []string `json:"evidenceArtifacts,omitempty"`
	}
	findings := make([]findingBody, 0, len(verdict.Findings))
	for _, f := range verdict.Findings {
		findings = append(findings, findingBody{
			ACID:              cmp.Or(f.ACID, f.ID),
			ID:                f.ID,
			GuildID:           f.GuildID,
			Severity:          f.Severity,
			Tier:              f.Tier,
			Scope:             f.File,
			Line:              f.Line,
			Message:           f.Title,
			Evidence:          f.Description,
			Suggestion:        f.Suggestion,
			AttackVector:      f.AttackVector,
			PoCSteps:          f.PoCSteps,
			EvidenceArtifacts: f.EvidenceArtifacts,
		})
	}
	body := map[string]any{
		"runId":                runID,
		"expectedRevision":     revision,
		"status":               verdict.Status,
		"missingEvidenceKinds": verdict.MissingEvidenceKinds,
		"summary":              verdict.Summary,
		"findings":             findings,
	}
	if strings.TrimSpace(qaRoundID) != "" {
		body["qaRoundId"] = strings.TrimSpace(qaRoundID)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	url := strings.TrimRight(daemonURL, "/") + "/api/v1/sessions/" + string(sid) + "/harness-review/qa-submit"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+token)

	resp, err := (&http.Client{Timeout: 6 * time.Minute}).Do(httpReq)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return errors.Errorf("qa-submit returned %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}
