package review

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

func buildPackAwareHarnessQAPrompt(
	spec LaunchSpec,
	qa *HarnessQASpec,
	packCtx *PackPromptContext,
	baseRev, guidanceBlock, taskBlock, contractBlock, evidenceBlock, diffBlock, reportBlock string,
) (prompt, systemPrompt string) {
	visualKinds := cleanPromptList(packCtx.VisualEvidenceKinds)
	requiredKinds := cleanPromptList(packCtx.RequiredEvidenceKinds)
	allowedMCP := cleanPromptList(packCtx.AllowedMCPServers)
	antiMockRules := cleanPromptList(packCtx.AntiMockRules)

	var sys strings.Builder
	if len(visualKinds) > 0 {
		sys.WriteString("## Harness Proactive Multimodal QA Verifier (Strictly Read-Only)\n\n")
	} else {
		sys.WriteString("## Harness Proactive QA Verifier (Strictly Read-Only)\n\n")
	}
	sys.WriteString("You are an independent, adversarial-minded, strictly read-only Harness QA Verifier.\n")
	if label := packCtx.EffectivePackLabel(); label != "" {
		fmt.Fprintf(&sys, "- Active Domain Pack: %s", label)
		if gLabel := packCtx.EffectiveGuildLabel(); gLabel != "" {
			fmt.Fprintf(&sys, " · Guild: %s", gLabel)
		}
		sys.WriteByte('\n')
	}
	sys.WriteString("- NEVER trust Executor self-reports, summaries, or claimed test passes without independent verification against disk files, cryptographic hashes, Producer provenance, and allowlisted read-only tools.\n")
	if len(visualKinds) > 0 {
		fmt.Fprintf(&sys, "- Visually inspect every registered visual evidence artifact (%s) before passing.\n", formatBacktickList(visualKinds))
	}
	sys.WriteString("- Audit the `Producer` column on every evidence artifact: Layer 2 trusted gates require `harness_runner` or `independent_qa` provenance; never treat `executor`-only artifacts as trusted Layer 2 proof.\n")
	sys.WriteString("- Verify artifact `sha256` integrity, `verifiedRevision == expectedRevision` fencing, guild Anti-Mock compliance, and every Acceptance Criterion (AC-1..N) in the locked Quality Contract.\n")
	sys.WriteString("- Never edit, create, delete, rename, format, stage, or commit any files in the workspace.\n")
	sys.WriteString("- Do not make arbitrary outbound HTTP requests; Orchestrator reads your final structured JSON verdict directly from your response.")
	systemPrompt = sys.String()

	var metaLines strings.Builder
	if strings.TrimSpace(qa.AllowedFiles) != "" {
		fmt.Fprintf(&metaLines, "- AllowedFiles scope: `%s`\n", strings.TrimSpace(qa.AllowedFiles))
	}
	metaLines.WriteString(packCtx.FormatPackMetadataLines())

	mcpClause := ""
	if len(allowedMCP) > 0 {
		mcpClause = fmt.Sprintf(" and your allowlisted read-only verification MCP tools (%s)", formatBacktickList(allowedMCP))
	}

	var inspectStep string
	var visualHow string
	if spec.Harness == domain.ReviewerCodex {
		inspectStep = fmt.Sprintf(`1. Inspect the structured worktree diff summary below (against base revision `+"`%[1]s`"+`) and read the relevant workspace files in full context using read-only inspection commands (such as `+"`Get-Content`"+`, `+"`cat`"+`, `+"`rg`"+`, `+"`git status`"+`, or `+"`git diff`"+`)%[2]s.
   Do NOT modify files or run compilers/test runners (`+"`cargo`"+`, `+"`node`"+`, `+"`npm`"+`, `+"`python`"+`, `+"`pytest`"+`, or `+"`go test`"+`) during read-only QA — your sandbox is strictly read-only.`, baseRev, mcpClause)
		visualHow = "read-only inspection commands"
		if len(allowedMCP) > 0 {
			visualHow += " and your allowlisted read-only verification MCP tools (" + formatBacktickList(allowedMCP) + ")"
		}
	} else {
		readLabel := "built-in `read_file`"
		if len(visualKinds) > 0 {
			readLabel = "multimodal `read_file`"
		}
		inspectStep = fmt.Sprintf(`1. Inspect the structured worktree diff summary below (against base revision `+"`%[1]s`"+`) and read the relevant workspace files in full context using ONLY built-in file read/search tools (such as %[2]s)%[3]s.
   CRITICAL: Do NOT invoke shell commands (`+"`run_command`"+`, PowerShell, bash, `+"`git`"+`, `+"`cargo`"+`, `+"`node`"+`, `+"`npm`"+`, `+"`python`"+`, `+"`pytest`"+`, or `+"`go test`"+`) during read-only QA — the read-only sandbox denies shell commands and a denied command aborts your turn before you can output a verdict.`, baseRev, readLabel, mcpClause)
		visualHow = readLabel
		if len(allowedMCP) > 0 {
			visualHow += " and your allowlisted read-only verification MCP tools (" + formatBacktickList(allowedMCP) + ")"
		}
	}

	var evidenceStep strings.Builder
	evidenceStep.WriteString("3. CRYPTOGRAPHIC EVIDENCE & PROVENANCE AUDIT:\n")
	if len(visualKinds) > 0 {
		fmt.Fprintf(&evidenceStep, "   - Use %s to open and visually inspect EVERY registered visual artifact (%s). Fail (`QA_FAIL`) any blank, corrupted, or broken visual capture.\n", visualHow, formatBacktickList(visualKinds))
	}
	if len(requiredKinds) > 0 {
		fmt.Fprintf(&evidenceStep, "   - Verify every required guild evidence artifact (%s) exists at its real file path, has a non-empty `sha256`, has `verifiedRevision == %s`, and carries trusted Layer 2 `Producer` (`harness_runner` or `independent_qa`) where required. Immediately fail (`QA_FAIL`) any registered but missing, zero-byte, stale-revision, hash-mismatched, or untrusted `executor`-only Layer 2 artifact.\n", formatBacktickList(requiredKinds), qa.ExpectedRevision)
	} else {
		fmt.Fprintf(&evidenceStep, "   - Verify any registered evidence artifacts exist at their real file paths, have a non-empty `sha256`, have `verifiedRevision == %s`, and carry trustworthy `Producer` provenance (`harness_runner` or `independent_qa` for Layer 2 verification). Immediately fail (`QA_FAIL`) any registered but missing, zero-byte, stale-revision, or hash-mismatched artifact.\n", qa.ExpectedRevision)
	}
	if len(allowedMCP) > 0 {
		fmt.Fprintf(&evidenceStep, "   - Proactively invoke ONLY your allowlisted read-only verification MCP servers (%s) when available to confirm live state matches the reported evidence.", formatBacktickList(allowedMCP))
	} else {
		evidenceStep.WriteString("   - Verify claimed runtime behavior strictly from on-disk source, tests, diffs, and runner-produced cryptographic evidence.")
	}

	var antiMockStep strings.Builder
	antiMockStep.WriteString("4. ANTI-MOCK & GRADE EVERY `AC-1..N`:\n")
	if len(antiMockRules) > 0 {
		fmt.Fprintf(&antiMockStep, "   - Enforce active guild anti-mock rules (%s) plus universal anti-mock checks: reject skipped/focused tests (`t.Skip`, `.skip`, `.only`), zero-test runs, hardcoded dummy outputs, or fake shortcuts in live/UAT paths.\n", formatBacktickList(antiMockRules))
	} else {
		antiMockStep.WriteString("   - Audit for Anti-Mock compliance: reject skipped/focused tests (`t.Skip`, `.skip`, `.only`), zero-test runs, hardcoded dummy outputs, or fake shortcuts in live/UAT paths.\n")
	}
	antiMockStep.WriteString("   - Grade EVERY criterion (`AC-1..N`) in the Quality Contract against its `verificationMethod`, `requiredEvidenceKind`, `antiMockRule`, and `Rubric`. Even if the worktree is clean (such as a read-only audit), you MUST return `QA_FAIL` for any code defect or failed check.")

	prompt = fmt.Sprintf(`Perform independent read-only QA on worker session %[1]s (runId=%[2]s, expectedRevision=%[3]s).

Steps:
%[4]s
%[13]s%[5]s%[6]s%[7]s%[8]s%[9]s%[10]s2. ZERO TRUST ON EXECUTOR SELF-REPORTS: Treat any Worker/Executor report strictly as an unverified claim, never as proof. Cross-check every claim directly against actual workspace files and cryptographic evidence on revision `+"`%[3]s`"+`.
%[11]s
%[12]s
5. If the code has zero defects and only daemon evidence is absent from the manifest, return {"status":"QA_EVIDENCE_MISSING","summary":"Evidence missing, no change needed","missingEvidenceKinds":["<kind>"],"findings":[]}. Never ask the worker to create evidence. For another external prerequisite that prevents review without an evidenced defect, return {"status":"QA_BLOCKED","summary":"<check reached, evidence already collected, missing prerequisite, and who needs to provide it>","findings":[]}.
6. End your response with a single `+"`json`"+` code block containing your exact verdict:
`+"```json"+`
{
  "status": "QA_PASS",
  "summary": "<concise independent verification summary covering AC-1..N, evidence provenance, and anti-mock checks>",
  "findings": []
}
`+"```"+`
   If any defect, anti-mock violation, untrusted/stale or corrupt evidence, or unmet `+"`AC-1..N`"+` is found, set `+"`\"status\": \"QA_FAIL\"`"+` and list structured findings:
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
      "evidence": "<concrete file/MCP/evidence observation and trigger>",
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
		evidenceStep.String(),
		antiMockStep.String(),
		guidanceBlock,
	)
	return prompt, systemPrompt
}

// buildPackAwareHarnessSpecQAPrompt asks for criteria owned by real specialists
// in this batch and uses the selected pack's evidence and inspection rules.
func buildPackAwareHarnessSpecQAPrompt(
	spec LaunchSpec,
	sq *HarnessSpecQASpec,
	packCtx *PackPromptContext,
	guidanceBlock, taskBlock, memoriesBlock, existingBlock string,
) (prompt, systemPrompt string) {
	allowedMCP := cleanPromptList(packCtx.AllowedMCPServers)
	requiredKinds := cleanPromptList(append(append([]string(nil), packCtx.RequiredEvidenceKinds...), packCtx.VisualEvidenceKinds...))
	antiMockRules := cleanPromptList(packCtx.AntiMockRules)

	systemPrompt = `## Harness Phase 2 Shift-Left SpecQA Architect (Strictly Read-Only)

You are the independent Phase 2 Shift-Left SpecQA Architect for Multi-Agents-Harness.
- You run BEFORE any specialist Executor writes files. Your mission is to lock an unambiguous, verifiable Quality Contract (AC-1..N + Rubric + Anti-Mock rules + Required Evidence Kinds) tailored strictly to the active Domain Pack and Guild.
- Never edit, create, delete, rename, stage, or commit any files in the workspace.
- Do not make arbitrary outbound HTTP requests; Orchestrator reads your locked Quality Contract JSON directly from your response.`

	mcpClause := ""
	if len(allowedMCP) > 0 {
		mcpClause = fmt.Sprintf(" and your allowlisted read-only verification MCP tools (%s)", formatBacktickList(allowedMCP))
	}
	inspectStep := fmt.Sprintf(`1. Inspect existing project conventions, interfaces, contracts, and directory structure using ONLY built-in file read/search tools (such as `+"`read_file`"+`)%s.
   CRITICAL: Do NOT invoke shell commands (`+"`run_command`"+`, PowerShell, bash, compilers, or test runners) — the read-only sandbox denies shell commands.`, mcpClause)
	if spec.Harness == domain.ReviewerCodex {
		inspectStep = fmt.Sprintf(`1. Inspect existing project conventions, interfaces, contracts, and directory structure using read-only inspection commands (such as `+"`Get-Content`"+`, `+"`cat`"+`, `+"`rg`"+`, or `+"`git status`"+`)%s.
   Do NOT modify files or run compilers/test runners — your sandbox is strictly read-only.`, mcpClause)
	}

	var contextLines strings.Builder
	contextLines.WriteString(packCtx.FormatPackMetadataLines())
	if strings.TrimSpace(sq.AllowedFiles) != "" {
		fmt.Fprintf(&contextLines, "- Planned AllowedFiles Scope: `%s`\n", strings.TrimSpace(sq.AllowedFiles))
	}

	guildExample := writeContractPlan(&contextLines, packCtx, sq)
	evKindExample := ""
	evKindGuide := "`\"\"` for pure unit/code checks or a normalized pack evidence slug"
	if len(requiredKinds) > 0 {
		evKindExample = requiredKinds[0]
		evKindGuide = formatBacktickList(requiredKinds) + `, or ` + "`\"\"`" + ` for pure unit/code checks`
	}
	antiMockGuide := "explicit prohibition against mocks/stubs/fakes in live/UAT paths, skipped tests (`t.Skip`/`.skip`), or hardcoded dummy outputs"
	if len(antiMockRules) > 0 {
		antiMockGuide = fmt.Sprintf("enforce active guild rules (%s) and prohibit skipped tests, fakes in live/UAT paths, or hardcoded dummy outputs", formatBacktickList(antiMockRules))
	}

	sessionLabel := sq.SessionID
	if sessionLabel == "" {
		sessionLabel = spec.WorkerID
	}

	prompt = fmt.Sprintf(`Author and lock the Phase 2 Shift-Left Quality Contract for session %[1]s (batchId=%[2]s, runId=%[3]s) BEFORE execution starts.

%[13]s%[4]s%[5]s%[6]s%[7]s
Instructions:
%[8]s
2. Decompose the full original prompt into concrete, testable Acceptance Criteria (`+"`AC-1..AC-N`"+`). Every criterion MUST define:
   - `+"`id`"+`: sequential identifier (`+"`\"AC-1\"`"+`, `+"`\"AC-2\"`"+`, ...)
   - `+"`guildId`"+`: use the corresponding planned task owner (example `+"`%[9]q`"+`)
   - `+"`title`"+` & `+"`description`"+`: exact behavioral and technical invariant
   - `+"`verificationMethod`"+`: objective machine or read-only verification procedure QA will execute
   - `+"`antiMockRule`"+`: %[10]s
   - `+"`requiredEvidenceKind`"+`: exact artifact kind required when applicable (%[11]s)
   - `+"`mandatory`"+`: `+"`true`"+` for blocking gates, `+"`false`"+` for non-blocking advisories
3. Perform a **Pre-Execution Impact & Hazard Audit** BEFORE locking the JSON contract:
   - Scan 1-hop callers/callees, shared interfaces, configs, schemas, metadata sidecars (e.g., `+"`.meta`"+`/`+"`.asmdef`"+` or generated manifests), and tests connected to `+"`Planned AllowedFiles Scope`"+` and the task brief -> populate `+"`impactAudit.blastRadiusCallers[]`"+`.
   - Identify concrete cross-cutting traps (destructive/lifecycle/teardown/cleanup bugs, Git hazards, metadata sidecar drift, OpenAPI/schema/DTO parity, CSS/DOM contrast, or test-mock shortcuts) and how to prevent them -> populate `+"`impactAudit.hazards[]`"+`.
   - Lock files, globs, or invariants the Executor MUST NOT edit or delete -> populate `+"`impactAudit.forbiddenTouches[]`"+`. `+workplaceIsNeverForbidden+`
   - List exact targeted regression test commands the Executor/QA must run after edits -> populate `+"`impactAudit.regressionTests[]`"+`.
   - **Harness V2 Precedence:** In a Harness V2 run, machine-enforced Harness gates (`+"`ZERO_TOUCH_DEV_LEASE`"+`, `+"`IN_PLACE_BRANCH_LEASE`"+`, `+"`ProtectedVerificationGlobs`"+`, `+"`BLOCKED_WITH_EVIDENCE`"+`, locked `+"`QualityContract`"+`) supersede legacy manual workflow/approval rituals in repository `+"`AGENTS.md`"+` / `+"`*_RULES.md`"+` (never instruct the Executor to pause for manual approval during an active automated lease), while preserving 100%% of the repository's technical/domain engineering standards -> record a 1-line confirmation in `+"`impactAudit.harnessPrecedenceNote`"+`.
4. Define a clear `+"`rubric`"+` (scoring dimensions, weights summing to 1.0, and concrete pass thresholds) plus `+"`interfaceContracts`"+` locking file/API boundaries.
5. End your response with a single `+"`json`"+` code block locking the contract:
`+"```json"+`
{
  "status": "CONTRACT_LOCKED",
  "normalizedBrief": "<crisp normalized specification>",
  "acceptanceCriteria": [
    {
      "id": "AC-1",
      "guildId": %[9]q,
      "title": "<short criterion title>",
      "description": "<measurable acceptance requirement>",
      "verificationMethod": "<independent verification steps>",
      "antiMockRule": "<strict anti-mock & real-runtime requirement>",
      "requiredEvidenceKind": %[12]q,
      "mandatory": true
    }
  ],
  "rubric": {
    "Verification & Correctness": {
      "description": "<grading standard>",
      "weight": 1.0,
      "passThreshold": "All mandatory AC-1..N pass with revision-fenced SHA-256 evidence and trusted Layer 2 producer"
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
		guildExample,
		antiMockGuide,
		evKindGuide,
		evKindExample,
		guidanceBlock,
	)
	return prompt, systemPrompt
}

// writeContractPlan shows the architect the actual work and the guilds it can
// assign. The example must describe a scheduled owner whenever there is one.
// WARNING: Keep HTML escaping off so display names with ampersands (such as
// "01 - Game Design & Economy") never turn into \u0026 in plain-text prompts.
func writeContractPlan(builder *strings.Builder, packContext *PackPromptContext, specification *HarnessSpecQASpec) string {
	var guilds []PackGuildPromptSpec
	var preferredGuild string
	if packContext != nil {
		guilds = packContext.Guilds
		preferredGuild = strings.TrimSpace(packContext.GuildID)
	}
	if preferredGuild == "" {
		preferredGuild = strings.TrimSpace(specification.GuildID)
	}
	encoder := json.NewEncoder(builder)
	encoder.SetEscapeHTML(false)
	if len(guilds) > 0 {
		builder.WriteString("\nActive Domain Pack Guilds (valid guildId values):\n")
		if encodeError := encoder.Encode(guilds); encodeError != nil {
			builder.WriteString("[]\n")
		}
	}
	if len(specification.PlannedTasks) > 0 {
		builder.WriteString("\nPlanned Phase 3 Tasks in This Batch:\n")
		if encodeError := encoder.Encode(specification.PlannedTasks); encodeError != nil {
			builder.WriteString("[]\n")
		}
	}
	if len(guilds) > 0 || len(specification.PlannedTasks) > 0 {
		builder.WriteString("Cover each planned task. Use only guildId values declared by the active pack. Every mandatory criterion must name the guildId of a planned Phase 3 task in this batch. An advisory criterion may leave guildId empty to apply to every task.\n")
	}
	for _, task := range specification.PlannedTasks {
		taskGuild := strings.TrimSpace(task.GuildID)
		if taskGuild != "" && taskGuild == preferredGuild {
			return preferredGuild
		}
	}
	for _, task := range specification.PlannedTasks {
		taskGuild := strings.TrimSpace(task.GuildID)
		if taskGuild != "" {
			return taskGuild
		}
	}
	for _, guild := range guilds {
		if guild.ID == preferredGuild {
			return preferredGuild
		}
	}
	for _, guild := range guilds {
		if strings.EqualFold(guild.DefaultRoleTier, "EXECUTOR") || guild.DefaultRoleTier == "" {
			return guild.ID
		}
	}
	if len(guilds) > 0 {
		return guilds[0].ID
	}
	if preferredGuild != "" {
		return preferredGuild
	}
	if packContext != nil && packContext.PackID != "" && packContext.PackID != "generic" {
		return "<declared guildId>"
	}
	return "guild.app_code"
}
