package harnessloop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/appfiles"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// ExperiencePromotionHitThreshold is the defect hit_count (>= 2) at which a recurring lesson
	// auto-enqueues a guild.pipeline_tooling (09) gate-promotion DAG node/task.
	ExperiencePromotionHitThreshold = 2
	// DefaultExperienceTopK is the default number of top guild ExperienceMemories injected into Phase 3 prompts.
	DefaultExperienceTopK = 6
)

// ExperienceEngineStore is the subset of sqlite store.Store methods required by ExperienceEngine.
type ExperienceEngineStore interface {
	UpsertHarnessExperienceMemory(ctx context.Context, in store.UpsertHarnessExperienceMemoryInput) (store.HarnessExperienceMemory, error)
	PromoteHarnessExperienceMemory(ctx context.Context, id, promotedGateCmd string) (store.HarnessExperienceMemory, error)
	ListHarnessExperienceMemories(ctx context.Context, projectID domain.ProjectID, guildID string) ([]store.HarnessExperienceMemory, error)
	ListTopHarnessExperienceMemories(ctx context.Context, projectID domain.ProjectID, guildID string, topK int) ([]store.HarnessExperienceMemory, error)
	ListHarnessProductionDAGNodes(ctx context.Context, projectID domain.ProjectID, batchID string) ([]store.HarnessProductionDAGNode, error)
	UpsertHarnessProductionDAGNode(ctx context.Context, in store.UpsertHarnessProductionDAGNodeInput) (store.HarnessProductionDAGNode, error)
	ResolveHarnessStudioGuild(ctx context.Context, projectID, sessionID, guildID string) (store.HarnessStudioGuild, error)
}

// ResolvedDefectInput describes one QA or Red-Team finding that was resolved before Phase 6 RELEASE_DISTILL.
type ResolvedDefectInput struct {
	GuildID           string
	SourceSessionID   domain.SessionID
	SourceRoundID     string
	Finding           store.HarnessReviewFinding
	DefectFingerprint string
	RootCause         string
	GuardrailRule     string
	ReproCheck        string
	PromotedGateCmd   string
}

// DistillBatchDefectsRequest configures Phase 6 Defect-to-Experience distillation, markdown card mirroring,
// and automatic guild.pipeline_tooling (09) gate-promotion DAG task creation when hit_count >= 2.
type DistillBatchDefectsRequest struct {
	ProjectID     domain.ProjectID
	BatchID       string
	WorkspaceRoot string
	Defects       []ResolvedDefectInput
}

// DistillBatchDefectsResult reports distilled memories, written .harness/experience/<guild_id>.md cards,
// and any auto-enqueued guild.pipeline_tooling (09) gate-promotion DAG nodes.
type DistillBatchDefectsResult struct {
	Memories          []store.HarnessExperienceMemory  `json:"memories"`
	MirroredCardFiles []string                         `json:"mirroredCardFiles"`
	PromotedDAGNodes  []store.HarnessProductionDAGNode `json:"promotedDagNodes,omitempty"`
}

// ExperienceEngine distills resolved QA/Red-Team defects into durable guild memories, mirrors
// <workspace>/.harness/experience/<guild_id>.md cards, injects top-6 lessons into Phase 3 prompts,
// and auto-enqueues guild.pipeline_tooling (09) gate-promotion tasks when hit_count >= 2.
type ExperienceEngine struct {
	Store ExperienceEngineStore
}

var reNonSlugChars = regexp.MustCompile(`[^a-z0-9]+`)

// ComputeDefectFingerprint produces a stable, deduplicating defect_fingerprint for (guildID, finding)
// so recurring occurrences of the same underlying pitfall increment hit_count deterministically.
func ComputeDefectFingerprint(guildID string, f store.HarnessReviewFinding) string {
	gid := strings.ToLower(strings.TrimSpace(guildID))
	if gid == "" {
		gid = strings.ToLower(strings.TrimSpace(f.GuildID))
	}
	title := normalizeFingerprintBasis(f.Title)
	vector := normalizeFingerprintBasis(f.AttackVector)
	acID := strings.ToLower(strings.TrimSpace(f.ACID))
	basis := strings.Join([]string{gid, acID, title, vector}, "|")
	sum := sha256.Sum256([]byte(basis))
	slug := slugifyShort(firstNonEmptyStr(f.Title, f.AttackVector, f.ID, "defect"), 36)
	return fmt.Sprintf("%s:%s:%s", gid, slug, hex.EncodeToString(sum[:6]))
}

func normalizeFingerprintBasis(s string) string {
	lower := strings.ToLower(strings.TrimSpace(s))
	return strings.Trim(reNonSlugChars.ReplaceAllString(lower, " "), " ")
}

func slugifyShort(s string, maxLen int) string {
	slug := strings.Trim(reNonSlugChars.ReplaceAllString(strings.ToLower(strings.TrimSpace(s)), "-"), "-")
	if slug == "" {
		slug = "defect"
	}
	if maxLen > 0 && len(slug) > maxLen {
		slug = strings.Trim(slug[:maxLen], "-")
	}
	return slug
}

// ExtractResolvedDefectsFromSnapshot collects QA_FAIL / REDTEAM_FAIL findings from earlier rounds
// of a session that subsequently reached QA_PASS, pairing them with guildID for Phase 6 distillation.
func ExtractResolvedDefectsFromSnapshot(sessionID domain.SessionID, defaultGuildID string, snap store.HarnessReviewSnapshot) []ResolvedDefectInput {
	if snap.State.ReviewStatus != store.HarnessReviewStatusQAPass {
		return nil
	}
	var out []ResolvedDefectInput
	for _, rd := range snap.Rounds {
		st := strings.ToUpper(strings.TrimSpace(rd.Status))
		if st != store.HarnessRoundStatusQAFail && st != store.HarnessRoundStatusRedTeamFail && st != store.HarnessRoundStatusFail {
			continue
		}
		for _, f := range rd.Findings {
			gid := firstNonEmptyStr(f.GuildID, rd.GuildID, defaultGuildID, store.HarnessGuildGameplayUI)
			out = append(out, ResolvedDefectInput{
				GuildID:         gid,
				SourceSessionID: sessionID,
				SourceRoundID:   rd.ID,
				Finding:         f,
			})
		}
	}
	return out
}

// DistillBatchDefects records resolved QA and Black-Box Red-Team defects into harness_experience_memories,
// mirrors updated markdown cards to <workspace>/.harness/experience/<guild_id>.md, and when hit_count >= 2,
// auto-enqueues a guild.pipeline_tooling (09) gate-promotion DAG node/task.
func (e *ExperienceEngine) DistillBatchDefects(ctx context.Context, req DistillBatchDefectsRequest) (DistillBatchDefectsResult, error) {
	if e == nil || e.Store == nil {
		return DistillBatchDefectsResult{}, errors.New("experience engine store is required")
	}
	pid := domain.ProjectID(strings.TrimSpace(string(req.ProjectID)))
	if pid == "" {
		return DistillBatchDefectsResult{}, errors.New("projectId is required for experience distillation")
	}

	var res DistillBatchDefectsResult
	affectedGuilds := make(map[string]struct{})
	seenFingerprintsInCall := make(map[string]struct{})

	for _, d := range req.Defects {
		gid := strings.ToLower(strings.TrimSpace(firstNonEmptyStr(d.GuildID, d.Finding.GuildID, store.HarnessGuildGameplayUI)))
		fp := strings.TrimSpace(d.DefectFingerprint)
		if fp == "" {
			fp = ComputeDefectFingerprint(gid, d.Finding)
		}
		// Deduplicate identical findings within the exact same round/session burst while allowing distinct rounds/sessions to increment hit_count.
		dedupKey := fmt.Sprintf("%s|%s|%s", d.SourceSessionID, d.SourceRoundID, fp)
		if d.SourceRoundID != "" {
			if _, dup := seenFingerprintsInCall[dedupKey]; dup {
				continue
			}
			seenFingerprintsInCall[dedupKey] = struct{}{}
		}

		symptom := firstNonEmptyStr(
			strings.TrimSpace(d.Finding.Title),
			strings.TrimSpace(d.Finding.Description),
			"Resolved Studio QA/Red-Team defect",
		)
		if desc := strings.TrimSpace(d.Finding.Description); desc != "" && desc != symptom && !strings.Contains(symptom, desc) {
			symptom = symptom + " — " + truncateLine(desc, 220)
		}
		rootCause := firstNonEmptyStr(
			d.RootCause,
			d.Finding.AttackVector,
			d.Finding.Description,
			symptom,
		)
		guardrail := firstNonEmptyStr(
			d.GuardrailRule,
			d.Finding.Suggestion,
			fmt.Sprintf("Verify and enforce non-mock regression guardrail against %q before requesting QA.", firstNonEmptyStr(d.Finding.Title, fp)),
		)
		reproCheck := strings.TrimSpace(d.ReproCheck)
		if reproCheck == "" && len(d.Finding.PoCSteps) > 0 {
			reproCheck = strings.Join(d.Finding.PoCSteps, " -> ")
		}

		sev := strings.ToUpper(strings.TrimSpace(d.Finding.Severity))
		if sev == "" {
			sev = "MAJOR"
		}

		mem, err := e.Store.UpsertHarnessExperienceMemory(ctx, store.UpsertHarnessExperienceMemoryInput{
			ProjectID:         pid,
			GuildID:           gid,
			SourceSessionID:   d.SourceSessionID,
			SourceRoundID:     d.SourceRoundID,
			DefectFingerprint: fp,
			Severity:          sev,
			Symptom:           symptom,
			RootCause:         rootCause,
			GuardrailRule:     guardrail,
			ReproCheck:        reproCheck,
			PromotedGateCmd:   strings.TrimSpace(d.PromotedGateCmd),
		})
		if err != nil {
			return res, err
		}

		affectedGuilds[gid] = struct{}{}

		// When hit_count >= 2, auto-enqueue a guild.pipeline_tooling (09) gate-promotion DAG node/task!
		if mem.HitCount >= ExperiencePromotionHitThreshold {
			node, enqueued, promErr := e.ensurePipelineToolingGatePromotionTask(ctx, pid, req.BatchID, mem)
			if promErr != nil {
				return res, promErr
			}
			if enqueued {
				res.PromotedDAGNodes = append(res.PromotedDAGNodes, node)
			}
			if mem.Status != store.HarnessExperienceStatusPromoted {
				gateCmd := firstNonEmptyStr(mem.PromotedGateCmd, fmt.Sprintf("dag-gate-promotion:%s", node.ID))
				if promotedMem, pErr := e.Store.PromoteHarnessExperienceMemory(ctx, mem.ID, gateCmd); pErr == nil {
					mem = promotedMem
				}
			}
		}

		res.Memories = append(res.Memories, mem)
	}

	if wsRoot := strings.TrimSpace(req.WorkspaceRoot); wsRoot != "" && len(affectedGuilds) > 0 {
		guildList := make([]string, 0, len(affectedGuilds))
		for gid := range affectedGuilds {
			guildList = append(guildList, gid)
		}
		sort.Strings(guildList)

		for _, gid := range guildList {
			cardPath, err := e.MirrorGuildMarkdownCard(ctx, pid, wsRoot, gid)
			if err != nil {
				return res, err
			}
			res.MirroredCardFiles = append(res.MirroredCardFiles, cardPath)
		}
	}

	return res, nil
}

func (e *ExperienceEngine) ensurePipelineToolingGatePromotionTask(
	ctx context.Context,
	projectID domain.ProjectID,
	batchID string,
	mem store.HarnessExperienceMemory,
) (store.HarnessProductionDAGNode, bool, error) {
	sourceBatchID := strings.TrimSpace(batchID)
	backlogBatchID := "experience-promotion-" + string(projectID)
	nodeID := fmt.Sprintf("promote-gate-%s-%s", backlogBatchID, slugifyShort(mem.ID, 24))

	existingNodes, err := e.Store.ListHarnessProductionDAGNodes(ctx, projectID, backlogBatchID)
	if err == nil {
		for _, n := range existingNodes {
			if n.ID == nodeID || (n.GuildID == store.HarnessGuildPipelineTooling && strings.Contains(n.TaskPrompt, mem.DefectFingerprint)) {
				return n, false, nil
			}
		}
	}

	scope := "Assets/Editor/**, Tools/**, scripts/**, .harness/gates/**, Packages/**"
	if guildCfg, gErr := e.Store.ResolveHarnessStudioGuild(ctx, string(projectID), "", store.HarnessGuildPipelineTooling); gErr == nil && len(guildCfg.AllowedWriteGlobs) > 0 {
		scope = strings.Join(guildCfg.AllowedWriteGlobs, ", ")
	}

	title := fmt.Sprintf("[Gate Promotion x%d] Codify automated verifier for %s (%s)", mem.HitCount, mem.GuildID, truncateLine(mem.Symptom, 64))
	prompt := fmt.Sprintf(
		"Recurring defect reached hit_count=%d in guild %s (fingerprint=%s).\n"+
			"Symptom: %s\nRoot Cause: %s\nGuardrail Rule: %s\nRepro Check: %s\n\n"+
			"Task for guild.pipeline_tooling (09): Codify this guardrail into an automated deterministic machine check / CI verifier script under AllowedFiles (%s) so future regressions fail automatically before human/LLM review.",
		mem.HitCount, mem.GuildID, mem.DefectFingerprint, mem.Symptom, mem.RootCause, mem.GuardrailRule, firstNonEmptyStr(mem.ReproCheck, "N/A"), scope,
	)

	handoffPayload := map[string]any{
		"sourceMemoryId":    mem.ID,
		"sourceGuildId":     mem.GuildID,
		"defectFingerprint": mem.DefectFingerprint,
		"hitCount":          mem.HitCount,
	}
	if sourceBatchID != "" {
		handoffPayload["sourceBatchId"] = sourceBatchID
	}

	node, err := e.Store.UpsertHarnessProductionDAGNode(ctx, store.UpsertHarnessProductionDAGNodeInput{
		ID:                nodeID,
		BatchID:           backlogBatchID,
		ProjectID:         projectID,
		PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
		PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
		GuildID:           store.HarnessGuildPipelineTooling,
		Title:             title,
		TaskPrompt:        prompt,
		AllowedFilesScope: scope,
		Status:            store.HarnessDAGNodePending,
		HandoffPayload:    handoffPayload,
		SeqOrder:          len(existingNodes) + 100,
	})
	if err != nil {
		return store.HarnessProductionDAGNode{}, false, err
	}
	return node, true, nil
}

// MirrorGuildMarkdownCard renders all active/promoted ExperienceMemories for (projectID, guildID)
// to <workspaceRoot>/.harness/experience/<guild_id>.md atomically.
func (e *ExperienceEngine) MirrorGuildMarkdownCard(ctx context.Context, projectID domain.ProjectID, workspaceRoot, guildID string) (string, error) {
	if e == nil || e.Store == nil {
		return "", errors.New("experience engine store is required")
	}
	ws := strings.TrimSpace(workspaceRoot)
	gid := strings.ToLower(strings.TrimSpace(guildID))
	if ws == "" || gid == "" {
		return "", errors.New("workspaceRoot and guildId are required to mirror experience markdown card")
	}

	memories, err := e.Store.ListHarnessExperienceMemories(ctx, projectID, gid)
	if err != nil {
		return "", err
	}

	displayName := gid
	if canonical, ok := store.CanonicalHarnessStudioGuildByID(gid); ok {
		displayName = fmt.Sprintf("%s (%s)", canonical.DisplayName, gid)
	}

	var sb strings.Builder
	fmt.Fprintf(&sb, "# Experience Memory Card — %s\n\n", displayName)
	fmt.Fprintf(&sb, "> Auto-distilled by Multi-Agents-Harness Phase 6 (`RELEASE_DISTILL`). Top lessons are injected into `%s` Specialist prompts; recurring defects (`hit_count >= %d`) are promoted to `guild.pipeline_tooling` (`09`) machine gates.\n\n", gid, ExperiencePromotionHitThreshold)

	for i, m := range memories {
		if strings.EqualFold(m.Status, store.HarnessExperienceStatusArchived) {
			continue
		}
		fmt.Fprintf(&sb, "## %d. [%s · %s · hits=%d] %s\n", i+1, m.Severity, m.Status, m.HitCount, m.Symptom)
		fmt.Fprintf(&sb, "- **Fingerprint:** `%s`\n", m.DefectFingerprint)
		fmt.Fprintf(&sb, "- **Root Cause:** %s\n", m.RootCause)
		fmt.Fprintf(&sb, "- **Guardrail Rule:** %s\n", m.GuardrailRule)
		if strings.TrimSpace(m.ReproCheck) != "" {
			fmt.Fprintf(&sb, "- **Repro Check:** %s\n", m.ReproCheck)
		}
		if strings.TrimSpace(m.PromotedGateCmd) != "" {
			fmt.Fprintf(&sb, "- **Promoted Gate:** `%s`\n", m.PromotedGateCmd)
		}
		sb.WriteString("\n")
	}

	expDir := filepath.Join(filepath.Clean(ws), ".harness", "experience")
	if err := os.MkdirAll(expDir, 0o755); err != nil {
		return "", fmt.Errorf("create experience directory %s: %w", expDir, err)
	}
	cardPath := filepath.Join(expDir, gid+".md")
	hideError := appfiles.HideFile(ctx, filepath.Clean(ws), cardPath)
	if hideError != nil {
		return "", hideError
	}
	tmpFile, err := os.CreateTemp(expDir, gid+".*.tmp")
	if err != nil {
		return "", fmt.Errorf("create temp experience card: %w", err)
	}
	tmpPath := tmpFile.Name()
	if _, err := tmpFile.WriteString(sb.String()); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := os.Rename(tmpPath, cardPath); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	return cardPath, nil
}

// FormatTopGuildExperiencePromptBlock retrieves the top-K (default 6) ExperienceMemories for (projectID, guildID)
// and formats a crisp guardrail block for Phase 3 Specialist prompt injection.
func (e *ExperienceEngine) FormatTopGuildExperiencePromptBlock(ctx context.Context, projectID domain.ProjectID, guildID string, topK int) (string, []store.HarnessExperienceMemory, error) {
	if e == nil || e.Store == nil {
		return "", nil, nil
	}
	if topK <= 0 {
		topK = DefaultExperienceTopK
	}
	memories, err := e.Store.ListTopHarnessExperienceMemories(ctx, projectID, strings.ToLower(strings.TrimSpace(guildID)), topK)
	if err != nil {
		return "", nil, err
	}
	if len(memories) == 0 {
		return "", nil, nil
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "## Guild Experience Guardrails (%s — Top %d Verified Lessons)\n", guildID, len(memories))
	for i, m := range memories {
		fmt.Fprintf(&sb, "%d. [%s · hits=%d] **%s** -> Guardrail: %s\n", i+1, m.Severity, m.HitCount, m.Symptom, m.GuardrailRule)
	}
	return strings.TrimSpace(sb.String()), memories, nil
}
