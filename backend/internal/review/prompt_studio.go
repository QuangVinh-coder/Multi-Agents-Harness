package review

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessguidance"
)

func resolveQualityContract(primary, fallback *QualityContractSpec) *QualityContractSpec {
	if primary != nil {
		return primary
	}
	return fallback
}

func resolveEvidenceArtifacts(primary, fallback []EvidenceArtifactSpec) []EvidenceArtifactSpec {
	if len(primary) > 0 {
		return primary
	}
	return fallback
}

func resolveDiffFiles(primary, fallback []DiffFileSpec) []DiffFileSpec {
	if len(primary) > 0 {
		return primary
	}
	return fallback
}

func parseContractCriteria(contract *QualityContractSpec) []AcceptanceCriterionSpec {
	if contract == nil {
		return nil
	}
	if len(contract.Criteria) > 0 {
		return contract.Criteria
	}
	raw := strings.TrimSpace(contract.AcceptanceCriteriaJSON)
	if raw == "" {
		return nil
	}
	var direct []AcceptanceCriterionSpec
	if json.Unmarshal([]byte(raw), &direct) == nil && len(direct) > 0 {
		return direct
	}
	var wrapped struct {
		Criteria           []AcceptanceCriterionSpec `json:"criteria"`
		AcceptanceCriteria []AcceptanceCriterionSpec `json:"acceptanceCriteria"`
	}
	if json.Unmarshal([]byte(raw), &wrapped) == nil {
		if len(wrapped.Criteria) > 0 {
			return wrapped.Criteria
		}
		if len(wrapped.AcceptanceCriteria) > 0 {
			return wrapped.AcceptanceCriteria
		}
	}
	return nil
}

func parseContractRubric(contract *QualityContractSpec) []RubricCriterionSpec {
	if contract == nil {
		return nil
	}
	if len(contract.Rubric) > 0 {
		return contract.Rubric
	}
	raw := strings.TrimSpace(contract.RubricJSON)
	if raw == "" {
		return nil
	}
	var direct []RubricCriterionSpec
	if json.Unmarshal([]byte(raw), &direct) == nil && len(direct) > 0 {
		return direct
	}
	var wrapped struct {
		Rubric     []RubricCriterionSpec `json:"rubric"`
		Dimensions []RubricCriterionSpec `json:"dimensions"`
	}
	if json.Unmarshal([]byte(raw), &wrapped) == nil {
		if len(wrapped.Rubric) > 0 {
			return wrapped.Rubric
		}
		if len(wrapped.Dimensions) > 0 {
			return wrapped.Dimensions
		}
	}
	return nil
}

func formatQualityContractSection(contract *QualityContractSpec) string {
	if contract == nil {
		return ""
	}
	criteria := parseContractCriteria(contract)
	rubric := parseContractRubric(contract)
	var b strings.Builder
	b.WriteString("\nLocked Quality Contract (Shift-Left Phase 2 — Grade EVERY AC-1..N strictly):\n")
	if strings.TrimSpace(contract.ID) != "" {
		fmt.Fprintf(&b, "- Contract ID: `%s`\n", strings.TrimSpace(contract.ID))
	}
	if strings.TrimSpace(contract.NormalizedBrief) != "" {
		fmt.Fprintf(&b, "- Normalized Brief: %s\n", strings.TrimSpace(contract.NormalizedBrief))
	}
	if len(criteria) > 0 {
		b.WriteString("\nAcceptance Criteria (`AC-1..N`):\n")
		for idx, ac := range criteria {
			acID := strings.TrimSpace(ac.ID)
			if acID == "" {
				acID = strings.TrimSpace(ac.ACID)
			}
			if acID == "" {
				acID = fmt.Sprintf("AC-%d", idx+1)
			}
			badge := "MANDATORY"
			if !ac.Mandatory {
				badge = "ADVISORY"
			}
			guildTag := ""
			if strings.TrimSpace(ac.GuildID) != "" {
				guildTag = fmt.Sprintf(" [guild=%s]", strings.TrimSpace(ac.GuildID))
			}
			headline := strings.TrimSpace(ac.Title)
			desc := strings.TrimSpace(ac.Description)
			if headline == "" {
				headline = desc
				desc = ""
			}
			fmt.Fprintf(&b, "- **%s** (`%s`%s): %s\n", acID, badge, guildTag, headline)
			if desc != "" {
				fmt.Fprintf(&b, "  - Requirement: %s\n", desc)
			}
			if strings.TrimSpace(ac.VerificationMethod) != "" {
				fmt.Fprintf(&b, "  - `verificationMethod`: %s\n", strings.TrimSpace(ac.VerificationMethod))
			}
			if strings.TrimSpace(ac.AntiMockRule) != "" {
				fmt.Fprintf(&b, "  - `antiMockRule`: %s\n", strings.TrimSpace(ac.AntiMockRule))
			}
			if strings.TrimSpace(ac.RequiredEvidenceKind) != "" {
				fmt.Fprintf(&b, "  - `requiredEvidenceKind`: `%s`\n", strings.TrimSpace(ac.RequiredEvidenceKind))
			}
		}
	} else if strings.TrimSpace(contract.AcceptanceCriteriaJSON) != "" {
		fmt.Fprintf(&b, "\nAcceptance Criteria JSON:\n```json\n%s\n```\n", strings.TrimSpace(contract.AcceptanceCriteriaJSON))
	}

	if len(rubric) > 0 {
		b.WriteString("\nGrading Rubric:\n")
		for _, r := range rubric {
			weightText := ""
			if r.Weight > 0 {
				weightText = fmt.Sprintf(" (weight=%.2f)", r.Weight)
			}
			thresholdText := ""
			if strings.TrimSpace(r.PassThreshold) != "" {
				thresholdText = fmt.Sprintf(" [passThreshold: %s]", strings.TrimSpace(r.PassThreshold))
			}
			fmt.Fprintf(&b, "- **%s**%s%s: %s\n", strings.TrimSpace(r.Dimension), weightText, thresholdText, strings.TrimSpace(r.Description))
		}
	} else if strings.TrimSpace(contract.RubricSummary) != "" {
		fmt.Fprintf(&b, "\nGrading Rubric:\n%s\n", strings.TrimSpace(contract.RubricSummary))
	} else if strings.TrimSpace(contract.RubricJSON) != "" {
		fmt.Fprintf(&b, "\nGrading Rubric JSON:\n```json\n%s\n```\n", strings.TrimSpace(contract.RubricJSON))
	}

	if rawIface := strings.TrimSpace(contract.InterfaceContractsJSON); rawIface != "" && rawIface != "{}" {
		if formattedImpact, remainingJSON, ok := splitContractImpactAuditJSON(rawIface); ok {
			if formattedImpact != "" {
				b.WriteString(formattedImpact)
			}
			if remainingJSON != "" {
				fmt.Fprintf(&b, "\nInterface Contracts:\n```json\n%s\n```\n", remainingJSON)
			}
		} else {
			fmt.Fprintf(&b, "\nInterface Contracts:\n```json\n%s\n```\n", rawIface)
		}
	}
	return b.String()
}

func splitContractImpactAuditJSON(rawJSON string) (impactSection string, remainingJSON string, parsedObj bool) {
	var obj map[string]any
	if err := json.Unmarshal([]byte(rawJSON), &obj); err != nil || obj == nil {
		return "", "", false
	}
	rawImpact, hasImpact := obj["impactAudit"]
	if !hasImpact {
		return "", rawJSON, true
	}
	if m, ok := rawImpact.(map[string]any); ok && len(m) > 0 {
		callers := extractPromptAuditList(m["blastRadiusCallers"])
		hazards := extractPromptAuditList(m["hazards"])
		forbidden := extractPromptAuditList(m["forbiddenTouches"])
		tests := extractPromptAuditList(m["regressionTests"])
		note := extractPromptAuditItem(m["harnessPrecedenceNote"])
		if len(callers) > 0 || len(hazards) > 0 || len(forbidden) > 0 || len(tests) > 0 || note != "" {
			var sb strings.Builder
			sb.WriteString("\nPre-Execution Impact & Hazard Audit (Audit every hazard, forbidden touch & regression check):\n")
			writeList := func(label string, items []string) {
				if len(items) == 0 {
					return
				}
				fmt.Fprintf(&sb, "- **%s:**\n", label)
				for _, item := range items {
					fmt.Fprintf(&sb, "  - %s\n", item)
				}
			}
			writeList("Blast Radius (1-hop Callers/Callees)", callers)
			writeList("Hazards (MUST PREVENT)", hazards)
			writeList("Forbidden Touches (DO NOT MODIFY)", forbidden)
			writeList("Required Regression Tests", tests)
			if note != "" {
				fmt.Fprintf(&sb, "- **Precedence Note:** %s\n", note)
			}
			impactSection = sb.String()
		}
	}
	delete(obj, "impactAudit")
	if len(obj) > 0 {
		if b, err := json.Marshal(obj); err == nil {
			remainingJSON = string(b)
		}
	}
	return impactSection, remainingJSON, true
}

func extractPromptAuditList(v any) []string {
	var items []any
	switch typed := v.(type) {
	case []any:
		items = typed
	case []string:
		for _, s := range typed {
			items = append(items, s)
		}
	case string:
		if s := strings.TrimSpace(typed); s != "" {
			return []string{s}
		}
		return nil
	default:
		return nil
	}
	var out []string
	for _, item := range items {
		if s := extractPromptAuditItem(item); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func extractPromptAuditItem(v any) string {
	switch typed := v.(type) {
	case string:
		return strings.TrimSpace(typed)
	case map[string]any:
		pick := func(keys ...string) string {
			for _, k := range keys {
				if s, ok := typed[k].(string); ok && strings.TrimSpace(s) != "" {
					return strings.TrimSpace(s)
				}
			}
			return ""
		}
		loc := pick("path", "file", "symbol", "target", "scope")
		detail := pick("summary", "title", "description", "command", "rule", "reason", "message")
		if loc != "" && detail != "" && loc != detail {
			return loc + " — " + detail
		}
		if detail != "" {
			return detail
		}
		if loc != "" {
			return loc
		}
	}
	return ""
}

func formatEvidenceArtifactsSection(artifacts []EvidenceArtifactSpec, expectedRevision string, harness domain.ReviewerHarness, packCtx *PackPromptContext) string {
	if len(artifacts) == 0 {
		return ""
	}
	expected := strings.TrimSpace(expectedRevision)
	visualTool := "multimodal `read_file`"
	if harness == domain.ReviewerCodex {
		visualTool = "read-only file inspection & allowed verification MCP tools"
	}
	hasVisual := false
	for _, a := range artifacts {
		if IsVisualEvidenceArtifact(a) || (packCtx != nil && packCtx.IsVisualKind(a.Kind)) {
			hasVisual = true
			break
		}
	}
	var b strings.Builder
	if packCtx != nil && !packCtx.HasVisualEvidence() && !hasVisual {
		fmt.Fprintf(&b, "\nRegistered Evidence Artifacts (%d artifact(s) — verify `sha256`, `verifiedRevision == %s`, and `Producer` provenance; distrust `executor`-only artifacts for Layer 2 and require `harness_runner` or `independent_qa`):\n", len(artifacts), expected)
	} else {
		fmt.Fprintf(&b, "\nRegistered Evidence Artifacts (%d artifact(s) — verify `sha256`, `verifiedRevision == %s`, and `Producer` provenance (distrust `executor`-only artifacts for Layer 2), and inspect EVERY visual image via %s):\n", len(artifacts), expected, visualTool)
	}
	b.WriteString("| # | AC | Kind | Producer | Real File Path | SHA-256 | Verified Revision | Fence Status | Inspection Mode | Metrics JSON |\n")
	b.WriteString("|---|----|------|----------|----------------|---------|-------------------|--------------|-----------------|--------------|\n")
	for i, a := range artifacts {
		acID := strings.TrimSpace(a.ACID)
		if acID == "" {
			acID = "-"
		}
		producer := strings.ToLower(strings.TrimSpace(a.Producer))
		if producer == "" {
			producer = "executor"
		}
		rev := strings.TrimSpace(a.VerifiedRevision)
		fence := "MATCH"
		if expected != "" && rev != expected {
			fence = fmt.Sprintf("STALE_MISMATCH (expected %s)", expected)
		} else if strings.TrimSpace(a.SHA256) == "" {
			fence = "MISSING_SHA256"
		}
		mode := "Telemetry / JSON audit"
		if IsVisualEvidenceArtifact(a) || (packCtx != nil && packCtx.IsVisualKind(a.Kind)) {
			mode = "MULTIMODAL_VISUAL_INSPECTION_REQUIRED"
		}
		metrics := strings.TrimSpace(a.MetricsJSON)
		if metrics == "" {
			metrics = "{}"
		}
		fmt.Fprintf(&b, "| %d | `%s` | `%s` | `%s` | `%s` | `%s` | `%s` | **%s** | **%s** | `%s` |\n",
			i+1, acID, strings.TrimSpace(a.Kind), producer, strings.TrimSpace(a.FilePath),
			strings.TrimSpace(a.SHA256), rev, fence, mode, metrics)
	}
	return b.String()
}

func formatFullTaskSection(title, fullPrompt, legacySummary string) string {
	cleanTitle := strings.TrimSpace(title)
	cleanPrompt := strings.TrimSpace(fullPrompt)
	cleanSummary := strings.TrimSpace(legacySummary)
	if cleanTitle == "" && cleanSummary != "" && cleanPrompt != "" {
		cleanTitle = cleanSummary
	}
	if cleanTitle == "" && cleanPrompt == "" && cleanSummary == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("\nAssigned Task Specification (Full Context — Zero Truncation):\n")
	if cleanTitle != "" {
		fmt.Fprintf(&b, "- Task Title: %s\n", cleanTitle)
	} else if cleanSummary != "" && cleanPrompt == "" {
		fmt.Fprintf(&b, "%s\n", cleanSummary)
	}
	if cleanPrompt != "" {
		fmt.Fprintf(&b, "\nFull Original Task Prompt:\n%s\n", cleanPrompt)
	} else if cleanTitle != "" && cleanSummary != "" && cleanSummary != cleanTitle {
		fmt.Fprintf(&b, "\nTask Summary:\n%s\n", cleanSummary)
	}
	return b.String()
}

// BuildHarnessQAPrompt constructs the proactive multimodal & read-only QA
// verifier user prompt and system prompt (Phase 3 Guild QA & Phase 4 Integrated UAT).
func BuildHarnessQAPrompt(spec LaunchSpec) (prompt, systemPrompt string) {
	qa := spec.HarnessQA
	if qa == nil {
		qa = &HarnessQASpec{SessionID: spec.WorkerID, RunID: spec.RunID, ExpectedRevision: spec.TargetSHA}
	}
	return harnessQATextsWithSpec(spec, qa)
}

func harnessQATexts(spec LaunchSpec) (prompt, systemPrompt string) {
	return BuildHarnessQAPrompt(spec)
}

func harnessQATextsWithSpec(spec LaunchSpec, qa *HarnessQASpec) (prompt, systemPrompt string) {
	baseRev := strings.TrimSpace(qa.BaseRevision)
	if baseRev == "" {
		baseRev = "HEAD"
	}

	systemPrompt = `## Harness Proactive Multimodal QA Verifier (Strictly Read-Only)

You are an independent, adversarial-minded, strictly read-only Harness QA Verifier.
- NEVER trust Executor self-reports, summaries, or claimed test passes without independent verification against disk files, visual image artifacts, cryptographic hashes, and live verification MCP tools.
- Visually inspect every registered image evidence artifact (6-view/8-view contact sheets, wireframe/UV checker renders, Blender 8-view viewport renders, URP 8-frame filmstrips, and 1920x1080 PlayMode/GUI screenshots).
- Verify artifact sha256 integrity, verifiedRevision == expectedRevision fencing, Anti-Mock compliance, and every Acceptance Criterion (AC-1..N) in the locked Quality Contract.
- Never edit, create, delete, rename, format, stage, or commit any files in the workspace.
- Do not make arbitrary outbound HTTP requests; Orchestrator reads your final structured JSON verdict directly from your response.`

	var metaLines strings.Builder
	if strings.TrimSpace(qa.AllowedFiles) != "" {
		fmt.Fprintf(&metaLines, "- AllowedFiles scope: `%s`\n", strings.TrimSpace(qa.AllowedFiles))
	}
	if strings.TrimSpace(qa.GuildID) != "" {
		fmt.Fprintf(&metaLines, "- Guild ID: `%s`\n", strings.TrimSpace(qa.GuildID))
	}
	if strings.TrimSpace(qa.VerificationProfile) != "" {
		fmt.Fprintf(&metaLines, "- Verification Profile: `%s`\n", strings.TrimSpace(qa.VerificationProfile))
	}

	contract := resolveQualityContract(qa.QualityContract, spec.QualityContract)
	artifacts := resolveEvidenceArtifacts(qa.EvidenceArtifacts, spec.EvidenceArtifacts)
	diffFiles := resolveDiffFiles(qa.DiffFiles, spec.DiffFiles)
	packCtx := resolvePackPromptContext(qa.PackContext, spec.PackContext)

	diffBlock := FormatStructuredDiffSection(baseRev, qa.DiffSummary, diffFiles)
	taskBlock := formatFullTaskSection(qa.TaskTitle, qa.TaskPrompt, qa.TaskSummary)
	contractBlock := formatQualityContractSection(contract)
	evidenceBlock := formatEvidenceArtifactsSection(artifacts, qa.ExpectedRevision, spec.Harness, packCtx)

	reportBlock := ""
	if strings.TrimSpace(qa.ReportSummary) != "" {
		reportBlock = fmt.Sprintf("\nUntrusted Executor Self-Report (DO NOT TRUST WITHOUT INDEPENDENT VERIFICATION):\n%s\n", strings.TrimSpace(qa.ReportSummary))
	}
	guidanceBlock := formatReviewerHarnessGuidance(spec, qaGuidanceRole(spec))
	if packCtx != nil {
		return buildPackAwareHarnessQAPrompt(spec, qa, packCtx, baseRev, guidanceBlock, taskBlock, contractBlock, evidenceBlock, diffBlock, reportBlock)
	}

	inspectStep := fmt.Sprintf(`1. Inspect the structured worktree diff summary below (against base revision `+"`%[1]s`"+`) and read the relevant workspace files and visual evidence images in full context using ONLY built-in file read/search tools (such as multimodal `+"`read_file`"+`) and your allowlisted read-only verification MCP tools (`+"`3d-qa-inspector`"+`, `+"`unity-antigravity-v2`"+` read/capture tools, `+"`cua`"+` window/screenshot inspection, and `+"`ao`"+` read-only inspection tools).
   CRITICAL: Do NOT invoke shell commands (`+"`run_command`"+`, PowerShell, bash, `+"`git`"+`, `+"`cargo`"+`, `+"`node`"+`, `+"`npm`"+`, `+"`python`"+`, `+"`pytest`"+`, or `+"`go test`"+`) during read-only QA — the read-only sandbox denies shell commands and a denied command aborts your turn before you can output a verdict.`, baseRev)
	visualHow := "multimodal `read_file` AND your allowlisted read-only verification MCP tools"
	if spec.Harness == domain.ReviewerCodex {
		inspectStep = fmt.Sprintf(`1. Inspect the structured worktree diff summary below (against base revision `+"`%[1]s`"+`) and read the relevant workspace files in full context using read-only inspection commands (such as `+"`Get-Content`"+`, `+"`cat`"+`, `+"`rg`"+`, `+"`git status`"+`, or `+"`git diff`"+`) and your allowlisted read-only verification MCP tools (`+"`3d-qa-inspector`"+`, `+"`unity-antigravity-v2`"+` read/capture tools, `+"`cua`"+` window/screenshot inspection, and `+"`ao`"+` read-only inspection tools).
   Do NOT modify files or run compilers/test runners (`+"`cargo`"+`, `+"`node`"+`, `+"`npm`"+`, `+"`python`"+`, `+"`pytest`"+`, or `+"`go test`"+`) during read-only QA — your sandbox is strictly read-only.`, baseRev)
		visualHow = "read-only inspection commands, multimodal image inspection, AND your allowlisted read-only verification MCP tools"
	}

	prompt = fmt.Sprintf(`Perform independent, proactive multimodal read-only QA on worker session %[1]s (runId=%[2]s, expectedRevision=%[3]s).

Steps:
%[4]s
%[12]s%[5]s%[6]s%[7]s%[8]s%[9]s%[10]s2. ZERO TRUST ON EXECUTOR SELF-REPORTS: Treat any Worker/Executor report strictly as an unverified claim, never as proof. Cross-check every claim directly against actual workspace source/asset files, live engine state, and cryptographic evidence on revision `+"`%[3]s`"+`.
3. MULTIMODAL VISUAL & CRYPTOGRAPHIC EVIDENCE AUDIT:
   - Use %[11]s to open and visually inspect EVERY registered image artifact (`+"`contact_sheet_6view`"+`, `+"`wireframe`"+`, `+"`uv_checker`"+`, `+"`blender_viewport_8view`"+`, `+"`urp_filmstrip_8frame`"+`, `+"`playmode_screenshot`"+`). Look for broken silhouettes, inverted normals, UV stretching, pink/magenta missing-shader errors, clipping, blank/black renders, or broken UI layout/contrast.
   - Verify every required evidence artifact exists at its real file path, has a non-empty `+"`sha256`"+`, and has `+"`verifiedRevision == %[3]s`"+`. Immediately fail (`+"`QA_FAIL`"+`) any missing, zero-byte, stale-revision, or hash-mismatched artifact.
   - Proactively invoke your allowlisted verification MCP tools (`+"`3d-qa-inspector`"+` mesh/texture/manifest inspectors, `+"`unity-antigravity-v2`"+` `+"`unity_capture_playmode`"+` / `+"`unity_get_console_logs_live`"+` / `+"`unity_get_editor_status`"+` / `+"`unity_get_hierarchy`"+` / `+"`unity_inspect_object_deep`"+`, and `+"`cua`"+` window inspection) when available to confirm zero live Console errors and valid asset/scene contracts.
4. ANTI-MOCK & GRADE EVERY `+"`AC-1..N`"+`:
   - Audit for Anti-Mock compliance: reject any skipped or focused tests (`+"`[Ignore]`"+`, `+"`t.Skip`"+`, `+"`.skip`"+`, `+"`.only`"+`), zero-test runs, fake/mock/stub shortcuts in PlayMode/Live/UAT paths, hardcoded dummy return values, or placeholder assets.
   - Grade EVERY criterion (`+"`AC-1..N`"+`) in the Quality Contract against its `+"`verificationMethod`"+`, `+"`requiredEvidenceKind`"+`, `+"`antiMockRule`"+`, and `+"`Rubric`"+`. Even if the worktree is clean (such as a read-only audit), you MUST return `+"`QA_FAIL`"+` if any requirement is unmet or any defect is evidenced.
5. If a prerequisite outside the task's approved scope prevents a verdict for a required check, and no defect was evidenced, return {"status":"QA_BLOCKED","summary":"<check reached, evidence already collected, missing prerequisite, and who needs to provide it>","findings":[]}. An evidenced defect or missing mandatory evidence inside scope still requires `+"`QA_FAIL`"+`.
6. End your response with a single `+"`json`"+` code block containing your exact verdict:
`+"```json"+`
{
  "status": "QA_PASS",
  "summary": "<concise independent verification summary covering AC-1..N, visual artifacts, and anti-mock checks>",
  "findings": []
}
`+"```"+`
   If any defect, anti-mock violation, stale/missing evidence, or unmet `+"`AC-1..N`"+` is found, set `+"`\"status\": \"QA_FAIL\"`"+` and list structured findings:
`+"```json"+`
{
  "status": "QA_FAIL",
  "summary": "<concise failure summary>",
  "findings": [
    {
      "acId": "AC-1",
      "severity": "major",
      "tier": "TIER_B",
      "scope": "<relative file path>",
      "line": 0,
      "message": "<short defect title>",
      "evidence": "<concrete visual/MCP/code observation and trigger>",
      "suggestion": "<smallest actionable correction>"
    }
  ]
}
`+"```"+``,
		qa.SessionID,
		qa.RunID,
		qa.ExpectedRevision,
		inspectStep,
		metaLines.String(),
		taskBlock,
		contractBlock,
		evidenceBlock,
		diffBlock,
		reportBlock,
		visualHow,
		guidanceBlock,
	)
	return prompt, systemPrompt
}

// BuildHarnessSpecQAPrompt constructs the Phase 2 Shift-Left Quality Contract
// builder prompt (`SPEC_QA`), locking `AC-1..N`, `Rubric`, and `Anti-Mock` rules
// before any specialist Executor modifies workspace files.
func BuildHarnessSpecQAPrompt(spec LaunchSpec) (prompt, systemPrompt string) {
	sq := spec.HarnessSpecQA
	if sq == nil {
		sq = &HarnessSpecQASpec{
			SessionID:        spec.WorkerID,
			ProjectID:        spec.ProjectID,
			BatchID:          spec.BatchID,
			RunID:            spec.RunID,
			ExistingContract: spec.QualityContract,
		}
	}

	systemPrompt = `## Harness Phase 2 Shift-Left SpecQA Architect (Strictly Read-Only)

You are the independent Phase 2 Shift-Left SpecQA Architect for Multi-Agents-Harness.
- You run BEFORE any specialist Executor writes files. Your mission is to lock an unambiguous, machine- and multimodal-verifiable Quality Contract (AC-1..N + Rubric + Anti-Mock rules + Required Evidence Kinds).
- Never edit, create, delete, rename, stage, or commit any files in the workspace.
- Do not make arbitrary outbound HTTP requests; Orchestrator reads your locked Quality Contract JSON directly from your response.`

	inspectStep := `1. Inspect existing project conventions, interfaces, contracts, and directory structure using ONLY built-in file read/search tools (such as ` + "`read_file`" + `) and your allowlisted read-only verification MCP tools (` + "`3d-qa-inspector`" + `, ` + "`unity-antigravity-v2`" + ` read tools, ` + "`ao`" + ` read-only tools).
   CRITICAL: Do NOT invoke shell commands (` + "`run_command`" + `, PowerShell, bash, compilers, or test runners) — the read-only sandbox denies shell commands.`
	if spec.Harness == domain.ReviewerCodex {
		inspectStep = `1. Inspect existing project conventions, interfaces, contracts, and directory structure using read-only inspection commands (such as ` + "`Get-Content`" + `, ` + "`cat`" + `, ` + "`rg`" + `, or ` + "`git status`" + `) and your allowlisted read-only verification MCP tools.
   Do NOT modify files or run compilers/test runners — your sandbox is strictly read-only.`
	}

	var contextLines strings.Builder
	if strings.TrimSpace(sq.GuildID) != "" {
		fmt.Fprintf(&contextLines, "- Primary Guild ID: `%s`\n", strings.TrimSpace(sq.GuildID))
	}
	if strings.TrimSpace(sq.VerificationProfile) != "" {
		fmt.Fprintf(&contextLines, "- Verification Profile: `%s`\n", strings.TrimSpace(sq.VerificationProfile))
	}
	if strings.TrimSpace(sq.AllowedFiles) != "" {
		fmt.Fprintf(&contextLines, "- Planned AllowedFiles Scope: `%s`\n", strings.TrimSpace(sq.AllowedFiles))
	}

	taskBlock := formatFullTaskSection(sq.TaskTitle, sq.TaskPrompt, "")
	existingBlock := formatQualityContractSection(resolveQualityContract(sq.ExistingContract, spec.QualityContract))

	memoriesBlock := ""
	if len(sq.ExperienceMemories) > 0 {
		var mb strings.Builder
		mb.WriteString("\nLearned Guild Experience Memories & Pitfalls (bake guardrails into AC-1..N & Anti-Mock rules):\n")
		for i, mem := range sq.ExperienceMemories {
			if strings.TrimSpace(mem) != "" {
				fmt.Fprintf(&mb, "%d. %s\n", i+1, strings.TrimSpace(mem))
			}
		}
		memoriesBlock = mb.String()
	}
	guidanceBlock := formatReviewerHarnessGuidance(spec, harnessguidance.RoleSpecQA)
	if packCtx := resolvePackPromptContext(sq.PackContext, spec.PackContext); packCtx != nil {
		return buildPackAwareHarnessSpecQAPrompt(spec, sq, packCtx, guidanceBlock, taskBlock, memoriesBlock, existingBlock)
	}

	sessionLabel := sq.SessionID
	if sessionLabel == "" {
		sessionLabel = spec.WorkerID
	}

	prompt = fmt.Sprintf(`Author and lock the Phase 2 Shift-Left Quality Contract for session %[1]s (batchId=%[2]s, runId=%[3]s) BEFORE execution starts.

%[9]s%[4]s%[5]s%[6]s%[7]s
Instructions:
%[8]s
2. Decompose the full original prompt into concrete, testable Acceptance Criteria (`+"`AC-1..AC-N`"+`). Every criterion MUST define:
   - `+"`id`"+`: sequential identifier (`+"`\"AC-1\"`"+`, `+"`\"AC-2\"`"+`, ...)
   - `+"`guildId`"+`: owning studio guild (e.g. `+"`\"guild.3d_techart\"`"+`, `+"`\"guild.vfx_rendering\"`"+`, `+"`\"guild.gameplay_ui\"`"+`, `+"`\"guild.netcode_backend\"`"+`)
   - `+"`title`"+` & `+"`description`"+`: exact behavioral/visual/technical invariant
   - `+"`verificationMethod`"+`: objective machine, MCP, or multimodal visual verification procedure QA will execute
   - `+"`antiMockRule`"+`: explicit prohibition against mocks/stubs/fakes in live/PlayMode/UAT paths, skipped tests (`+"`[Ignore]`"+`/`+"`t.Skip`"+`/`+"`.skip`"+`), hardcoded outputs, or placeholder geometry/materials/audio
   - `+"`requiredEvidenceKind`"+`: exact artifact kind required when applicable (`+"`contact_sheet_6view`"+`, `+"`wireframe`"+`, `+"`uv_checker`"+`, `+"`blender_viewport_8view`"+`, `+"`urp_filmstrip_8frame`"+`, `+"`playmode_screenshot`"+`, `+"`audio_sync_report`"+`, `+"`acid_race_report`"+`, `+"`vram_fps_profile`"+`, or `+"`\"\"`"+` for pure unit/code checks)
   - `+"`mandatory`"+`: `+"`true`"+` for blocking release/guild gates, `+"`false`"+` for non-blocking polish advisories
3. Perform a **Pre-Execution Impact & Hazard Audit** BEFORE locking the JSON contract:
   - Scan 1-hop callers/callees, shared interfaces, configs, schemas, metadata sidecars (`+"`.meta`"+`/`+"`.asmdef`"+`), and tests connected to `+"`Planned AllowedFiles Scope`"+` and the task brief -> populate `+"`impactAudit.blastRadiusCallers[]`"+`.
   - Identify concrete cross-cutting traps (destructive/lifecycle/teardown bugs, Git hazards, sidecar `+"`.meta`"+`/`+"`.asmdef`"+` drift, shader/asset or OpenAPI/schema parity, CSS/DOM contrast, or test-mock shortcuts) and how to prevent them -> populate `+"`impactAudit.hazards[]`"+`.
   - Lock files, globs, or invariants the Executor MUST NOT edit or delete -> populate `+"`impactAudit.forbiddenTouches[]`"+`. `+workplaceIsNeverForbidden+`
   - List exact targeted regression test commands the Executor/QA must run after edits -> populate `+"`impactAudit.regressionTests[]`"+`.
   - **Harness V2 Precedence:** In a Harness V2 run, machine-enforced Harness gates (`+"`ZERO_TOUCH_DEV_LEASE`"+`, `+"`IN_PLACE_BRANCH_LEASE`"+`, `+"`ProtectedVerificationGlobs`"+`, `+"`BLOCKED_WITH_EVIDENCE`"+`, locked `+"`QualityContract`"+`) supersede legacy manual workflow/approval rituals in project `+"`AGENTS.md`"+` / `+"`*_RULES.md`"+` (never instruct the Executor to pause for manual approval during an active automated lease), while preserving 100%% of the repository's technical/domain engineering standards -> record a 1-line confirmation in `+"`impactAudit.harnessPrecedenceNote`"+`.
4. Define a clear `+"`rubric`"+` (scoring dimensions, weights summing to 1.0, and concrete pass thresholds) plus `+"`interfaceContracts`"+` locking cross-guild file/asset/API boundaries.
5. End your response with a single `+"`json`"+` code block locking the contract:
`+"```json"+`
{
  "status": "CONTRACT_LOCKED",
  "normalizedBrief": "<crisp normalized engineering & artistic specification>",
  "acceptanceCriteria": [
    {
      "id": "AC-1",
      "guildId": "guild.gameplay_ui",
      "title": "<short criterion title>",
      "description": "<measurable acceptance requirement>",
      "verificationMethod": "<independent verification steps + MCP/multimodal check>",
      "antiMockRule": "<strict anti-mock & real-runtime requirement>",
      "requiredEvidenceKind": "playmode_screenshot",
      "mandatory": true
    }
  ],
  "rubric": {
    "Functional & Visual Fidelity": {
      "description": "<grading standard>",
      "weight": 1.0,
      "passThreshold": "All mandatory AC-1..N pass with revision-fenced SHA-256 evidence and zero Console errors"
    }
  },
  "interfaceContracts": {},
  "impactAudit": {
    "blastRadiusCallers": ["<1-hop caller/callee file:symbol or module impacted>"],
    "hazards": ["<destructive/lifecycle/Git/sidecar/schema/CSS/mock trap + prevention>"],
    "forbiddenTouches": ["<path/glob/invariant Executor MUST NOT modify or delete>"],
    "regressionTests": ["<targeted regression test command to run after changes>"],
    "harnessPrecedenceNote": "Harness V2 machine gates supersede legacy manual workflow rituals while preserving all repository technical standards."
  }
}
`+"```"+``,
		sessionLabel,
		sq.BatchID,
		sq.RunID,
		contextLines.String(),
		taskBlock,
		memoriesBlock,
		existingBlock,
		inspectStep,
		guidanceBlock,
	)
	return prompt, systemPrompt
}
