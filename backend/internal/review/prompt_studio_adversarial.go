package review

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessguidance"
)

func isUnityRedTeamProfile(profile string) bool {
	p := strings.ToLower(strings.TrimSpace(profile))
	return p == "unity-3d-studio" || strings.Contains(p, "unity")
}

// BuildHarnessRedTeamPrompt constructs the isolated Phase 5 Black-Box Red-Team
// Hacker prompt (`RED_TEAM`). To enforce strict black-box information isolation,
// it injects ONLY `SurfaceManifest.json` controls/endpoints/PoC output directory
// and NEVER injects QualityContract, TaskPrompt, DiffSummary, or Executor/QA history.
func BuildHarnessRedTeamPrompt(spec LaunchSpec) (prompt, systemPrompt string) {
	rt := spec.HarnessRedTeam
	var manifest *SurfaceManifestSpec
	var rtPackCtx *PackPromptContext
	sessionID := spec.WorkerID
	runID := spec.RunID
	expectedRev := spec.TargetSHA
	roundNo := 1
	verificationProfile := ""
	if rt != nil {
		if rt.SessionID != "" {
			sessionID = rt.SessionID
		}
		if rt.RunID != "" {
			runID = rt.RunID
		}
		if rt.ExpectedRevision != "" {
			expectedRev = rt.ExpectedRevision
		}
		if rt.RoundNo > 0 {
			roundNo = rt.RoundNo
		}
		verificationProfile = strings.TrimSpace(rt.VerificationProfile)
		manifest = rt.SurfaceManifest
		rtPackCtx = rt.PackContext
	}
	if manifest == nil {
		manifest = spec.SurfaceManifest
	}
	packCtx := resolvePackPromptContext(rtPackCtx, spec.PackContext)
	if packCtx != nil {
		return buildPackAwareHarnessRedTeamPrompt(spec, packCtx, sessionID, runID, roundNo, expectedRev, verificationProfile, manifest)
	}
	unityProfile := isUnityRedTeamProfile(verificationProfile)
	profileLabel := verificationProfile
	if profileLabel == "" {
		profileLabel = "generic"
	}

	systemPrompt = `## Harness Phase 5 Adversarial Black-Box Red-Team Hacker (Isolated Surface)

You are an independent, adversarial Phase 5 Black-Box Red-Team Hacker.
- INFORMATION ISOLATION: You operate strictly as an external black-box attacker/player. You receive ONLY SurfaceManifest.json (exposed controls, UI surface, loopback endpoints/ports, build/server target, and PoC output directory).
- NEVER attempt to read internal design docs (docs/**), Quality Contracts (Contracts/**), agent rules (.agents/**), source code repositories outside your isolated directory, or Executor/QA chat transcripts.
- NEVER modify target application source files or project assets.
- ZERO SPECULATION RULE: Report ONLY reproducible defects/exploits backed by a concrete attackVector, deterministic pocSteps, and observed runtime failure evidence (crash, exception, state/economy desync, security bypass, UI soft-lock, negative/NaN/overflow exploit, or severe FPS/VRAM degradation).`

	var toolRule, attackScopeRule, reproGateRule string
	if unityProfile {
		toolRule = `1. Read ` + "`SurfaceManifest.json`" + ` using built-in ` + "`read_file`" + ` and probe the live target strictly through your allowlisted black-box observation & playtest probe MCP tools (` + "`playtest-probe`" + ` UI/entity/telemetry inspection, ` + "`cua`" + ` window/screenshot inspection, and ` + "`unity-antigravity-v2`" + ` ` + "`unity_capture_playmode`" + ` / ` + "`unity_get_console_logs_live`" + `).
   CRITICAL: Do NOT invoke shell commands (` + "`run_command`" + `, PowerShell, bash, compilers, or git) — the sandbox denies shell execution.`
		if spec.Harness == domain.ReviewerCodex {
			toolRule = `1. Read ` + "`SurfaceManifest.json`" + ` in your isolated working directory using read-only inspection commands and probe the live target strictly through your allowlisted black-box observation & playtest probe MCP tools (` + "`playtest-probe`" + `, ` + "`cua`" + ` window/screenshot inspection, and ` + "`unity-antigravity-v2`" + ` ` + "`unity_capture_playmode`" + ` / ` + "`unity_get_console_logs_live`" + `).
   Do NOT modify target source files, escape the isolated directory, or run compilers/build mutators — your sandbox is strictly read-only.`
		}
		attackScopeRule = `2. Systematically attack the exposed player controls, UI inputs, state transitions, and endpoints listed in ` + "`SurfaceManifest.json`" + `:
   - Boundary & malformed input attacks: negative quantities/prices, ` + "`0`" + `, ` + "`Int32.MaxValue`" + `/overflow, ` + "`NaN`" + `/` + "`Infinity`" + `, empty/oversized/injection strings in UI fields and endpoints.
   - Concurrency & state-machine attacks: rapid double-click / simultaneous purchase-or-loot spam, mid-animation/mid-transition cancel, out-of-order actions, and reconnect/desync races.
   - Runtime health & visual integrity: inspect live Console errors/exceptions, UI soft-locks/unclickable overlays, ` + "`1920x1080`" + ` screenshots, and FPS/VRAM telemetry spikes.`
		reproGateRule = `3. Reproducibility Gate: Re-verify every candidate exploit before reporting. Discard theoretical guesses that you did not reproduce against the exposed surface. Save or reference concrete PoC screenshots/telemetry under ` + "`pocOutputDir`" + ` when applicable.`
	} else {
		toolRule = `1. Read ` + "`SurfaceManifest.json`" + ` using built-in ` + "`read_file`" + ` and probe the live target through your allowlisted black-box observation MCP tools (` + "`cua`" + ` window/screenshot inspection and ` + "`playtest-probe`" + ` when available).
   CRITICAL: Do NOT invoke shell commands (` + "`run_command`" + `, PowerShell, bash, compilers, or git) — the sandbox denies shell execution.`
		if spec.Harness == domain.ReviewerCodex {
			toolRule = fmt.Sprintf(`1. Read `+"`SurfaceManifest.json`"+` in your isolated working directory using read-only inspection commands. For this non-Unity profile (`+"`%s`"+`), you may execute read-only loopback black-box HTTP probes (`+"`curl`"+` or PowerShell `+"`Invoke-WebRequest`"+` / `+"`Invoke-RestMethod`"+` strictly targeting `+"`127.0.0.1`"+` or `+"`localhost`"+` URLs/ports declared in `+"`SurfaceManifest.json`"+`), in addition to any allowlisted black-box MCP observation tools (`+"`cua`"+` / `+"`playtest-probe`"+`) if available.
   STRICT READ-ONLY SANDBOX BOUNDARIES: NEVER read repository source code, docs, Quality Contracts, or any files outside your isolated working directory; NEVER edit or create project files; NEVER run compilers, test runners, `+"`git`"+`, or `+"`gh`"+`; and NEVER send network requests to any non-loopback host.`, profileLabel)
		}
		attackScopeRule = `2. Systematically attack the exposed loopback HTTP endpoints, ports, UI inputs, and controls listed in ` + "`SurfaceManifest.json`" + `:
   - Boundary & malformed input attacks: invalid HTTP methods, unexpected paths/traversal segments, malformed/oversized JSON bodies, negative/zero/overflow numbers, ` + "`NaN`" + `/` + "`Infinity`" + `, empty/null/injection strings, and missing/invalid headers.
   - Concurrency & state-machine attacks: rapid bursts / parallel loopback requests, out-of-order transitions, replay/idempotency races, and error-handling resilience (checking for 500s, panics, crashes, or sensitive leaks).
   - Runtime health & contract behavior: verify endpoints stay responsive after adversarial probes and inspect status codes, headers, and response payloads.`
		reproGateRule = `3. Reproducibility Gate: Re-verify every candidate exploit before reporting. Discard theoretical guesses that you did not reproduce against the exposed surface. Inside ` + "`--sandbox read-only`" + `, if writing files to ` + "`pocOutputDir`" + ` is disallowed by the sandbox, record the exact probe commands, HTTP status codes, and response snippets inline in ` + "`summary`" + ` / ` + "`findings[].description`" + ` / ` + "`pocSteps`" + ` and leave ` + "`pocArtifactPath`" + ` empty (always leave ` + "`pocArtifactPath`" + ` empty on a clean ` + "`REDTEAM_PASS`" + `).`
	}

	manifestBlock := formatSurfaceManifestSection(manifest)

	prompt = fmt.Sprintf(`Execute Phase 5 Adversarial Black-Box Red-Team testing for target session %[1]s (runId=%[2]s, round=%[3]d, targetRevision=%[4]s, verificationProfile=%[5]s).
%[6]s
Adversarial Black-Box Protocol:
%[7]s
%[8]s
%[9]s
4. End your response with a single `+"`json`"+` code block:
   - If the target withstands all black-box attacks with zero reproducible exploits or critical runtime failures:
`+"```json"+`
{
  "status": "REDTEAM_PASS",
  "summary": "<concise summary of attack vectors exercised and observed resilience>",
  "findings": []
}
`+"```"+`
   - If one or more reproducible vulnerabilities or black-box defects are confirmed:
`+"```json"+`
{
  "status": "REDTEAM_FAIL",
  "summary": "<concise summary of confirmed reproducible black-box exploits>",
  "findings": [
    {
      "id": "RT-1",
      "guildId": "<target guild if identifiable, e.g. guild.gameplay_ui or guild.netcode_backend>",
      "severity": "CRITICAL",
      "surface": "<affected endpoint, UI screen, or player control surface>",
      "title": "<short reproducible exploit or failure title>",
      "description": "<observed runtime error, console stack trace, or state/economy desync details>",
      "suggestion": "<optional 3-layer remediation hint>",
      "attackVector": "<exact exposed control, UI input, race condition, or endpoint vector attacked>",
      "pocSteps": [
        "1. <exact deterministic step 1>",
        "2. <exact deterministic step 2>",
        "3. <observed exploit/exception/desync vs expected safe behavior>"
      ],
      "pocArtifactPath": "<optional path to PoC screenshot/log saved under pocOutputDir>",
      "pocSha256": "<optional lowercase hex sha256 of pocArtifactPath>",
      "reproducible": true
    }
  ]
}
`+"```"+``,
		sessionID,
		runID,
		roundNo,
		expectedRev,
		profileLabel,
		manifestBlock,
		toolRule,
		attackScopeRule,
		reproGateRule,
	)
	return prompt, systemPrompt
}

func buildPackAwareHarnessRedTeamPrompt(
	spec LaunchSpec,
	packCtx *PackPromptContext,
	sessionID domain.SessionID,
	runID string,
	roundNo int,
	expectedRev string,
	verificationProfile string,
	manifest *SurfaceManifestSpec,
) (prompt, systemPrompt string) {
	mode := strings.ToLower(strings.TrimSpace(packCtx.RedTeamMode))
	if mode == "" {
		if isUnityRedTeamProfile(verificationProfile) {
			mode = "unity_mcp_only"
		} else {
			mode = "loopback_http"
		}
	}
	packLabel := packCtx.EffectivePackLabel()
	if packLabel == "" {
		packLabel = strings.TrimSpace(verificationProfile)
	}
	if packLabel == "" {
		packLabel = "generic"
	}
	allowedMCP := cleanPromptList(packCtx.AllowedMCPServers)
	mcpText := "your allowlisted black-box observation MCP tools"
	if len(allowedMCP) > 0 {
		mcpText = fmt.Sprintf("your allowlisted black-box observation MCP tools (%s)", formatBacktickList(allowedMCP))
	}
	unityMode := mode == "unity_mcp_only"
	allowCodexHTTP := packCtx.AllowCodexLoopbackHTTP && !unityMode

	failureExamples := "crash, exception, state desync, security bypass, auth boundary failure, negative/NaN/overflow exploit, or unhandled 500 error"
	if unityMode {
		failureExamples = "crash, exception, state/economy desync, security bypass, UI soft-lock, negative/NaN/overflow exploit, or severe FPS/VRAM degradation"
	}
	systemPrompt = fmt.Sprintf(`## Harness Phase 5 Adversarial Black-Box Red-Team Hacker (Isolated Surface)

You are an independent, adversarial Phase 5 Black-Box Red-Team Hacker.
- INFORMATION ISOLATION: You operate strictly as an external black-box attacker. You receive ONLY SurfaceManifest.json (exposed controls, UI surface, loopback endpoints/ports, build/server target, and PoC output directory).
- NEVER attempt to read internal design docs (docs/**), Quality Contracts (Contracts/**), agent rules (.agents/**), source code repositories outside your isolated directory, or Executor/QA chat transcripts.
- NEVER modify target application source files or project assets.
- ZERO SPECULATION RULE: Report ONLY reproducible defects/exploits backed by a concrete attackVector, deterministic pocSteps, and observed runtime failure evidence (%s).`, failureExamples)

	var toolRule, reproGateRule string
	if spec.Harness == domain.ReviewerCodex {
		if allowCodexHTTP {
			toolRule = fmt.Sprintf(`1. Read `+"`SurfaceManifest.json`"+` in your isolated working directory using read-only inspection commands. Under redTeamMode `+"`%s`"+` (`+"`allowCodexLoopbackHttp=true`"+`), you may execute read-only loopback black-box HTTP probes (`+"`curl`"+` or PowerShell `+"`Invoke-WebRequest`"+` / `+"`Invoke-RestMethod`"+` strictly targeting `+"`127.0.0.1`"+` or `+"`localhost`"+` URLs/ports declared in `+"`SurfaceManifest.json`"+`), in addition to %s when available.
   STRICT READ-ONLY SANDBOX BOUNDARIES: NEVER read repository source code, docs, Quality Contracts, or any files outside your isolated working directory; NEVER edit or create project files; NEVER run compilers, test runners, `+"`git`"+`, or `+"`gh`"+`; and NEVER send network requests to any non-loopback host.`, mode, mcpText)
		} else {
			toolRule = fmt.Sprintf(`1. Read `+"`SurfaceManifest.json`"+` in your isolated working directory using read-only inspection commands and probe the live target strictly through %s (redTeamMode `+"`%s`"+`; shell HTTP probing is disabled).
   Do NOT modify target source files, escape the isolated directory, or run compilers/build mutators — your sandbox is strictly read-only.`, mcpText, mode)
		}
	} else {
		toolRule = fmt.Sprintf(`1. Read `+"`SurfaceManifest.json`"+` using built-in `+"`read_file`"+` and probe the live target strictly through %s (redTeamMode `+"`%s`"+`).
   CRITICAL: Do NOT invoke shell commands (`+"`run_command`"+`, PowerShell, bash, compilers, or git) — the sandbox denies shell execution.`, mcpText, mode)
	}

	var attackScope strings.Builder
	switch mode {
	case "unity_mcp_only":
		attackScope.WriteString("2. Systematically attack the exposed player controls, UI inputs, state transitions, and endpoints listed in `SurfaceManifest.json`:\n")
		attackScope.WriteString("   - Boundary & malformed input attacks: negative quantities/prices, `0`, overflow, `NaN`/`Infinity`, empty/oversized/injection strings.\n")
		attackScope.WriteString("   - Concurrency & state-machine attacks: rapid double-click / simultaneous action spam, mid-transition cancel, out-of-order actions, and reconnect/desync races.\n")
		attackScope.WriteString("   - Runtime health & visual integrity: inspect live Console errors/exceptions, UI soft-locks, and telemetry spikes.")
	case "loopback_http_and_browser":
		attackScope.WriteString("2. Systematically attack the exposed loopback HTTP endpoints, ports, and browser UI controls listed in `SurfaceManifest.json`:\n")
		attackScope.WriteString("   - Boundary & malformed input attacks: invalid HTTP methods, traversal segments, malformed/oversized JSON, boundary/overflow/`NaN` values, and auth boundary probes.\n")
		attackScope.WriteString("   - Concurrency & UI/state races: parallel loopback bursts, duplicate submissions, out-of-order UI/API transitions, and browser console/network errors.")
	case "mobile_probe":
		attackScope.WriteString("2. Systematically attack the exposed mobile UI controls, deep links, and loopback endpoints listed in `SurfaceManifest.json`:\n")
		attackScope.WriteString("   - Boundary & malformed input attacks: invalid payloads, empty/oversized fields, boundary/overflow numbers, and auth/permission checks.\n")
		attackScope.WriteString("   - Concurrency & lifecycle races: rapid tap/gesture bursts, out-of-order navigation transitions, and runtime crash/error inspection.")
	default:
		attackScope.WriteString("2. Systematically attack the exposed loopback endpoints, ports, and controls listed in `SurfaceManifest.json`:\n")
		attackScope.WriteString("   - Boundary & malformed input attacks: invalid HTTP methods, unexpected paths/traversal segments, malformed/oversized JSON bodies, negative/zero/overflow/`NaN` numbers, empty/null/injection strings, and missing/invalid headers.\n")
		attackScope.WriteString("   - Concurrency & state-machine attacks: rapid bursts / parallel loopback requests, out-of-order transitions, replay/idempotency races, and error-handling resilience (500s, panics, crashes, or leaks).")
	}
	if customRules := cleanPromptList(packCtx.RedTeamPromptRules); len(customRules) > 0 {
		attackScope.WriteString("\n   - Pack-specific Red-Team rules:")
		for _, rule := range customRules {
			fmt.Fprintf(&attackScope, "\n     - %s", rule)
		}
	}

	if unityMode {
		reproGateRule = "3. Reproducibility Gate: Re-verify every candidate exploit before reporting. Discard theoretical guesses that you did not reproduce against the exposed surface. Save or reference concrete PoC evidence under `pocOutputDir` when applicable."
	} else {
		reproGateRule = "3. Reproducibility Gate: Re-verify every candidate exploit before reporting. Discard theoretical guesses that you did not reproduce against the exposed surface. Inside `--sandbox read-only`, if writing files to `pocOutputDir` is disallowed by the sandbox, record exact probe commands, status codes, and response snippets inline in `summary` / `findings[].description` / `pocSteps` and leave `pocArtifactPath` empty (always leave `pocArtifactPath` empty on a clean `REDTEAM_PASS`)."
	}

	guildHint := "<target guild if identifiable>"
	if gid := strings.TrimSpace(packCtx.GuildID); gid != "" {
		guildHint = gid
	}

	manifestBlock := formatSurfaceManifestSection(manifest)
	prompt = fmt.Sprintf(`Execute Phase 5 Adversarial Black-Box Red-Team testing for target session %[1]s (runId=%[2]s, round=%[3]d, targetRevision=%[4]s, pack=%[5]s, redTeamMode=%[6]s).
%[7]s
Adversarial Black-Box Protocol:
%[8]s
%[9]s
%[10]s
4. End your response with a single `+"`json`"+` code block:
   - If the target withstands all black-box attacks with zero reproducible exploits or critical runtime failures:
`+"```json"+`
{
  "status": "REDTEAM_PASS",
  "summary": "<concise summary of attack vectors exercised and observed resilience>",
  "findings": []
}
`+"```"+`
   - If one or more reproducible vulnerabilities or black-box defects are confirmed:
`+"```json"+`
{
  "status": "REDTEAM_FAIL",
  "summary": "<concise summary of confirmed reproducible black-box exploits>",
  "findings": [
    {
      "id": "RT-1",
      "guildId": %[11]q,
      "severity": "CRITICAL",
      "surface": "<affected endpoint, UI screen, or control surface>",
      "title": "<short reproducible exploit or failure title>",
      "description": "<observed runtime error, stack trace, or state desync details>",
      "suggestion": "<optional remediation hint>",
      "attackVector": "<exact exposed control, UI input, race condition, or endpoint vector attacked>",
      "pocSteps": [
        "1. <exact deterministic step 1>",
        "2. <exact deterministic step 2>",
        "3. <observed exploit/exception/desync vs expected safe behavior>"
      ],
      "pocArtifactPath": "<optional path to PoC artifact saved under pocOutputDir>",
      "pocSha256": "<optional lowercase hex sha256 of pocArtifactPath>",
      "reproducible": true
    }
  ]
}
`+"```"+``,
		sessionID,
		runID,
		roundNo,
		expectedRev,
		packLabel,
		mode,
		manifestBlock,
		toolRule,
		attackScope.String(),
		reproGateRule,
		guildHint,
	)
	return prompt, systemPrompt
}

func formatSurfaceManifestSection(m *SurfaceManifestSpec) string {
	var b strings.Builder
	b.WriteString("\nIsolated Attack Surface (`SurfaceManifest.json` ONLY):\n")
	if m == nil {
		b.WriteString("- Manifest File: `SurfaceManifest.json` (read directly from current isolated working directory)\n")
		return b.String()
	}
	path := strings.TrimSpace(m.ManifestPath)
	if path == "" {
		path = "SurfaceManifest.json"
	}
	fmt.Fprintf(&b, "- Manifest File: `%s`\n", path)
	if strings.TrimSpace(m.BuildPath) != "" {
		fmt.Fprintf(&b, "- Target Build Path: `%s`\n", strings.TrimSpace(m.BuildPath))
	}
	if strings.TrimSpace(m.ServerPath) != "" {
		fmt.Fprintf(&b, "- Target Server Path: `%s`\n", strings.TrimSpace(m.ServerPath))
	}
	if len(m.Endpoints) > 0 {
		fmt.Fprintf(&b, "- Exposed Loopback Endpoints: `%s`\n", strings.Join(m.Endpoints, "`, `"))
	}
	if len(m.Ports) > 0 {
		portsText := make([]string, 0, len(m.Ports))
		for _, p := range m.Ports {
			portsText = append(portsText, strconv.Itoa(p))
		}
		fmt.Fprintf(&b, "- Exposed Ports: `%s`\n", strings.Join(portsText, "`, `"))
	}
	if len(m.InputControls) > 0 {
		fmt.Fprintf(&b, "- Player Input Controls: `%s`\n", strings.Join(m.InputControls, "`, `"))
	}
	if len(m.UIElements) > 0 {
		fmt.Fprintf(&b, "- Interactive UI Surface: `%s`\n", strings.Join(m.UIElements, "`, `"))
	}
	if strings.TrimSpace(m.PoCOutputDir) != "" {
		fmt.Fprintf(&b, "- PoC Output Directory: `%s`\n", strings.TrimSpace(m.PoCOutputDir))
	}
	if strings.TrimSpace(m.RawJSON) != "" {
		fmt.Fprintf(&b, "\n`SurfaceManifest.json` Payload:\n```json\n%s\n```\n", strings.TrimSpace(m.RawJSON))
	}
	return b.String()
}

// BuildHarnessCTOPrompt constructs the read-only CTO escalation arbitrator prompt.
func BuildHarnessCTOPrompt(spec LaunchSpec) (prompt, systemPrompt string) {
	cto := spec.HarnessCTO
	if cto == nil {
		cto = &HarnessCTOSpec{SessionID: spec.WorkerID, Revision: spec.TargetSHA}
	}
	return harnessCTOTextsWithSpec(spec, cto)
}

func harnessCTOTexts(spec LaunchSpec) (prompt, systemPrompt string) {
	return BuildHarnessCTOPrompt(spec)
}

func harnessCTOTextsWithSpec(spec LaunchSpec, cto *HarnessCTOSpec) (prompt, systemPrompt string) {
	systemPrompt = `## Harness CTO Arbitrator (Read-Only)

You are the independent, strictly read-only CTO arbitrator for Multi-Agents-Harness.
- You are invoked when QA or Red-Team verification has failed repeatedly (Escalation Cap = 2).
- Never edit, create, delete, rename, stage, or commit any files in the workspace.
- Do not make outbound HTTP requests; Orchestrator reads your final structured JSON decision directly from your response.`

	scopeLine := ""
	if strings.TrimSpace(cto.AllowedFiles) != "" {
		scopeLine = fmt.Sprintf("- AllowedFiles scope: `%s`\n", strings.TrimSpace(cto.AllowedFiles))
	}
	taskBlock := formatFullTaskSection(cto.TaskTitle, cto.TaskPrompt, cto.TaskSummary)
	contractBlock := formatQualityContractSection(resolveQualityContract(cto.QualityContract, spec.QualityContract))
	evidenceBlock := formatEvidenceArtifactsSection(resolveEvidenceArtifacts(cto.EvidenceArtifacts, spec.EvidenceArtifacts), cto.Revision, spec.Harness, spec.PackContext)
	diffBlock := FormatStructuredDiffSection(cto.BaseRevision, cto.DiffSummary, resolveDiffFiles(cto.DiffFiles, spec.DiffFiles))

	failureBlock := ""
	if strings.TrimSpace(cto.FailureReport) != "" {
		failureBlock = fmt.Sprintf("\nRecent QA / Red-Team Failures & Findings:\n%s\n", strings.TrimSpace(cto.FailureReport))
	}

	ctoInspectStep := "1. Inspect the relevant files and visual evidence artifacts if needed using ONLY built-in file read/search tools and allowlisted read-only verification MCP tools (do not invoke shell commands or modify any files)."
	if spec.Harness == domain.ReviewerCodex {
		ctoInspectStep = "1. Inspect the relevant files and evidence artifacts if needed using read-only inspection commands and allowlisted read-only verification MCP tools (do not modify any files or run compilers/test runners)."
	}

	ctoGuidanceBlock := formatReviewerHarnessGuidance(spec, harnessguidance.RoleCTO)
	prompt = fmt.Sprintf(`Arbitrate escalation for worker session %[1]s on revision %[2]s.

%[10]s%[3]s%[4]s%[5]s%[6]s%[7]s%[8]sInstructions:
%[9]s
2. Decide one of:
   - "RETRY_FIX": The QA/Red-Team findings are clear, fixable technical/asset/test defects within AllowedFiles scope with no Owner product/tradeoff conflict. Provide concrete, actionable fix instructions in "guidance" so the Executor can fix them in one targeted pass.
   - "CTO_APPROVE": All main-flow (TIER_B) and safety (TIER_C) criteria and mandatory Quality Contract ACs are satisfied with valid revision-fenced evidence, and only minor non-blocking TIER_A advisories remain.
   - "ESCALATE_OWNER": There is a genuine product/tradeoff conflict, missing Owner credential/decision, out-of-scope prerequisite, or [REPEATED_SAME_ERROR] shows the exact same defect is repeating without progress after prior CTO retries.
3. End your response with a single `+"`json`"+` code block:
`+"```json"+`
{
  "decision": "RETRY_FIX",
  "reason": "<concise CTO decision rationale>",
  "guidance": "<concrete technical instructions for Executor when RETRY_FIX, else empty>"
}
`+"```"+``,
		cto.SessionID,
		cto.Revision,
		scopeLine,
		taskBlock,
		contractBlock,
		evidenceBlock,
		diffBlock,
		failureBlock,
		ctoInspectStep,
		ctoGuidanceBlock,
	)
	return prompt, systemPrompt
}
