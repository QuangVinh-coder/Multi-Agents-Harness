package claudecode

import (
	"regexp"
	"slices"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// Reviewer role identifiers for role-scoped read-only verification MCP allowlists.
const (
	ReviewerRoleSpecQA        = "SPEC_QA"
	ReviewerRoleQAVerifier    = "QA_VERIFIER"
	ReviewerRoleIntegratedUAT = "INTEGRATED_UAT"
	ReviewerRoleRedTeam       = "RED_TEAM"
	ReviewerRoleCTO           = "CTO"
	invalidReviewerRole       = "INVALID_REVIEWER_ROLE"
)

// NormalizeReviewerRole normalizes a reviewer role identifier. An empty string
// represents the default read-only reviewer posture; any unrecognized non-empty
// role fails closed so a malformed role cannot gain unintended tool access.
func NormalizeReviewerRole(role string) string {
	switch strings.ToUpper(strings.TrimSpace(role)) {
	case "":
		return ""
	case ReviewerRoleSpecQA, "SPECQA", "QUALITY_CONTRACT":
		return ReviewerRoleSpecQA
	case ReviewerRoleQAVerifier, "QA", "TESTER":
		return ReviewerRoleQAVerifier
	case ReviewerRoleIntegratedUAT, "UAT":
		return ReviewerRoleIntegratedUAT
	case ReviewerRoleRedTeam, "REDTEAM", "BLACKBOX_REDTEAM", "BLACK_BOX_HACKER":
		return ReviewerRoleRedTeam
	case ReviewerRoleCTO:
		return ReviewerRoleCTO
	default:
		return invalidReviewerRole
	}
}

// Antigravity adds an eight-hex-digit instance identifier to a running server.
// WARNING: Strip it only on permission requests. Configured connectors and guild
// grants must still be matched against the original list of trusted aliases.
var reviewerServerInstance = regexp.MustCompile("(?i)[_-][0-9a-f]{8}$")

// The single-underscore spelling embeds the server instance before the tool name.
var qualifiedReviewerInstance = regexp.MustCompile("(?i)^[_-][0-9a-f]{8}_")

// canonicalReviewerToolServer resolves a tool call to its configured verification server.
func canonicalReviewerToolServer(serverName string) string {
	return CanonicalReviewerMCPServer(reviewerServerInstance.ReplaceAllString(strings.TrimSpace(serverName), ""))
}

// CanonicalReviewerMCPServer maps an MCP server name or alias to its canonical
// read-only verification server identifier, or "" when the server is not an
// approved reviewer verification server.
func CanonicalReviewerMCPServer(serverName string) string {
	normalized := strings.ToLower(strings.TrimSpace(serverName))
	normalized = strings.ReplaceAll(normalized, "_", "-")
	switch normalized {
	case "3d-qa-inspector", "3d-qa-inspector-mcp":
		return "3d-qa-inspector"
	case "unity-antigravity-v2", "unity-antigravity-mcp", "unity-antigravity-mcp-v2":
		return "unity-antigravity-v2"
	case "ao", "ao-mcp":
		return "ao"
	case "cua", "cua-driver", "computer-use":
		return "cua"
	case "playtest-probe", "playtest-automation", "unity-playtest", "playtest":
		return "playtest-probe"
	default:
		return ""
	}
}

var (
	threeDQAInspectorReadTools = []string{
		"inspect_mesh_metrics",
		"inspect_texture_contract",
		"inspect_manifest_and_trajectory",
		"render_contact_sheet_and_diagnostics",
	}

	unityReadAndCaptureTools = []string{
		"unity_capture_playmode",
		"unity_get_console_logs_live",
		"unity_get_editor_status",
		"unity_get_console_logs",
		"unity_get_hierarchy",
		"unity_inspect_object_deep",
		"unity_find_assets_and_types",
		"unity_list_packages",
		"unity_inspect_csharp_project",
		"unity_get_operation_journal",
	}

	unityRedTeamTools = []string{
		"unity_capture_playmode",
		"unity_get_console_logs_live",
		"unity_get_editor_status",
		"unity_get_console_logs",
	}

	aoReadOnlyTools = []string{
		"capabilities",
		"agent_models",
		"project_list",
		"project_instructions_get",
		"session_list",
		"session_get",
		"session_read",
		"session_search",
		"pending_list",
		"pr_status",
		"review_list",
		"harness_role_configs_list",
		"harness_grant_get",
		"harness_review_get",
		"harness_guilds_list",
		"harness_dag_get",
		"harness_contract_get",
		"harness_experience_list",
		"list_windows",
		"get_window_state",
	}

	cuaReadAndScreenshotTools = []string{
		"list_windows",
		"get_window_state",
		"capture_screenshot",
		"screenshot",
		"take_screenshot",
		"get_screenshot",
	}

	playtestProbeReadTools = []string{
		"playtest_get_status",
		"playtest_probe_status",
		"playtest_get_state",
		"playtest_observe_ui",
		"playtest_observe_entities",
		"playtest_inspect_ui",
		"playtest_inspect_entities",
		"playtest_capture_screenshot",
		"playtest_get_telemetry",
		"playtest_probe_inspect",
	}

	canonicalServerOrder = []string{
		"3d-qa-inspector",
		"unity-antigravity-v2",
		"ao",
		"cua",
		"playtest-probe",
	}

	claudeServerAliases = map[string][]string{
		"3d-qa-inspector":      {"3d-qa-inspector", "3d_qa_inspector", "3d-qa-inspector-mcp", "3d_qa_inspector_mcp"},
		"unity-antigravity-v2": {"unity-antigravity-v2", "unity_antigravity_v2", "unity-antigravity-mcp", "unity_antigravity_mcp"},
		"ao":                   {"ao"},
		"cua":                  {"cua", "computer-use", "computer_use"},
		"playtest-probe":       {"playtest-probe", "playtest_probe", "playtest-automation", "playtest_automation"},
	}

	knownUnderscoreMCPPrefixes = []struct {
		prefix          string
		canonicalServer string
	}{
		{"mcp_unity_antigravity_mcp_v2_", "unity-antigravity-v2"},
		{"mcp_unity-antigravity-mcp-v2_", "unity-antigravity-v2"},
		{"mcp_unity_antigravity_v2_", "unity-antigravity-v2"},
		{"mcp_unity-antigravity-v2_", "unity-antigravity-v2"},
		{"mcp_unity_antigravity_mcp_", "unity-antigravity-v2"},
		{"mcp_unity-antigravity-mcp_", "unity-antigravity-v2"},
		{"mcp_3d_qa_inspector_mcp_", "3d-qa-inspector"},
		{"mcp_3d-qa-inspector-mcp_", "3d-qa-inspector"},
		{"mcp_3d_qa_inspector_", "3d-qa-inspector"},
		{"mcp_3d-qa-inspector_", "3d-qa-inspector"},
		{"mcp_playtest_automation_", "playtest-probe"},
		{"mcp_playtest-automation_", "playtest-probe"},
		{"mcp_playtest_probe_", "playtest-probe"},
		{"mcp_playtest-probe_", "playtest-probe"},
		{"mcp_unity_playtest_", "playtest-probe"},
		{"mcp_unity-playtest_", "playtest-probe"},
		{"mcp_computer_use_", "cua"},
		{"mcp_computer-use_", "cua"},
		{"mcp_cua_driver_", "cua"},
		{"mcp_cua-driver_", "cua"},
		{"mcp_cua_", "cua"},
		{"mcp_ao_mcp_", "ao"},
		{"mcp_ao-mcp_", "ao"},
		{"mcp_ao_", "ao"},
	}

	mcpBareToolIdentifier = regexp.MustCompile(`^[A-Za-z0-9_]+$`)
)

func allowedServerToolsForRole(normRole string) map[string][]string {
	switch normRole {
	case invalidReviewerRole:
		return nil
	case ReviewerRoleSpecQA:
		aoTools := append(slices.Clone(aoReadOnlyTools), "harness_contract_submit", "contract_submit")
		return map[string][]string{
			"3d-qa-inspector":      threeDQAInspectorReadTools,
			"unity-antigravity-v2": unityReadAndCaptureTools,
			"ao":                   aoTools,
			"cua":                  cuaReadAndScreenshotTools,
		}
	case ReviewerRoleQAVerifier:
		aoTools := append(slices.Clone(aoReadOnlyTools), "harness_qa_submit", "qa_submit")
		return map[string][]string{
			"3d-qa-inspector":      threeDQAInspectorReadTools,
			"unity-antigravity-v2": unityReadAndCaptureTools,
			"ao":                   aoTools,
			"cua":                  cuaReadAndScreenshotTools,
		}
	case ReviewerRoleIntegratedUAT:
		aoTools := append(slices.Clone(aoReadOnlyTools), "harness_qa_submit", "qa_submit")
		return map[string][]string{
			"3d-qa-inspector":      threeDQAInspectorReadTools,
			"unity-antigravity-v2": unityReadAndCaptureTools,
			"ao":                   aoTools,
			"cua":                  cuaReadAndScreenshotTools,
			"playtest-probe":       playtestProbeReadTools,
		}
	case ReviewerRoleRedTeam:
		// Strict black-box isolation: RED_TEAM never receives "ao" (prevents any
		// contract/DAG/session-history leak or Codex pre-approve bypass), never
		// receives 3d-qa-inspector, and never receives C# source/asset/hierarchy
		// inspection tools.
		return map[string][]string{
			"unity-antigravity-v2": unityRedTeamTools,
			"cua":                  cuaReadAndScreenshotTools,
			"playtest-probe":       playtestProbeReadTools,
		}
	case ReviewerRoleCTO, "":
		return map[string][]string{
			"3d-qa-inspector":      threeDQAInspectorReadTools,
			"unity-antigravity-v2": unityReadAndCaptureTools,
			"ao":                   aoReadOnlyTools,
			"cua":                  cuaReadAndScreenshotTools,
		}
	default:
		return nil
	}
}

// AllowedReviewerMCPServersForRole returns the canonical read-only verification
// MCP server names permitted for role.
func AllowedReviewerMCPServersForRole(role string) []string {
	allowed := allowedServerToolsForRole(NormalizeReviewerRole(role))
	if len(allowed) == 0 {
		return nil
	}
	out := make([]string, 0, len(canonicalServerOrder))
	for _, server := range canonicalServerOrder {
		if len(allowed[server]) > 0 {
			out = append(out, server)
		}
	}
	return out
}

// IsAllowedReviewerMCPServer reports whether serverName is an approved
// verification MCP server for role.
func IsAllowedReviewerMCPServer(role, serverName string) bool {
	canon := CanonicalReviewerMCPServer(serverName)
	if canon == "" {
		return false
	}
	allowed := allowedServerToolsForRole(NormalizeReviewerRole(role))
	return len(allowed[canon]) > 0
}

// FilterReviewerMCPServersForRole returns a deep-filtered copy of servers
// retaining only verification MCP servers allowed for role.
func FilterReviewerMCPServersForRole(role string, servers []ports.ChatMCPServerConfig) []ports.ChatMCPServerConfig {
	if len(servers) == 0 {
		return nil
	}
	var out []ports.ChatMCPServerConfig
	for _, srv := range servers {
		if IsAllowedReviewerMCPServer(role, srv.Name) {
			out = append(out, srv)
		}
	}
	return out
}

// AllowedReviewerMCPToolsForRole returns the explicit Claude-formatted
// `mcp__<server>__<tool>` allowlist entries for role. No wildcard `mcp__*` is
// ever emitted, so every non-allowlisted MCP tool remains blocked.
func AllowedReviewerMCPToolsForRole(role string) []string {
	allowed := allowedServerToolsForRole(NormalizeReviewerRole(role))
	if len(allowed) == 0 {
		return nil
	}
	var out []string
	for _, canon := range canonicalServerOrder {
		tools := allowed[canon]
		if len(tools) == 0 {
			continue
		}
		for _, serverAlias := range claudeServerAliases[canon] {
			for _, tool := range tools {
				out = append(out, "mcp__"+serverAlias+"__"+tool)
			}
		}
	}
	return out
}

// IsAllowedReviewerMCPTool reports whether (serverName, toolName) is an
// explicitly allowlisted read-only verification MCP tool for role.
//
// WARNING: Only a running tool call may carry an Antigravity instance suffix.
// When serverName is empty, toolName may be either a qualified identifier
// (`mcp__<server>__<tool>`, `mcp_<server>_<tool>`, `<server>/<tool>`,
// `<server>:<tool>`) or a clean bare tool identifier reported by an ACP adapter.
func IsAllowedReviewerMCPTool(role, serverName, toolName string) bool {
	allowed := allowedServerToolsForRole(NormalizeReviewerRole(role))
	if len(allowed) == 0 {
		return false
	}
	serverName = strings.TrimSpace(serverName)
	toolName = strings.TrimSpace(toolName)
	if toolName == "" {
		return false
	}
	if serverName == "" {
		if srv, tl, qualified := splitQualifiedMCPToolName(toolName); qualified {
			serverName, toolName = srv, tl
		}
	}
	if serverName != "" {
		canon := canonicalReviewerToolServer(serverName)
		if canon == "" {
			return false
		}
		return slices.Contains(allowed[canon], toolName)
	}
	if !mcpBareToolIdentifier.MatchString(toolName) {
		return false
	}
	for _, canon := range canonicalServerOrder {
		if slices.Contains(allowed[canon], toolName) {
			return true
		}
	}
	return false
}

// splitQualifiedMCPToolName decodes the provider's server and tool pair.
// WARNING: A malformed qualified name must never fall back to a bare tool.
func splitQualifiedMCPToolName(raw string) (serverName, toolName string, qualified bool) {
	raw = strings.TrimSpace(raw)
	rest, hasPrefix := strings.CutPrefix(raw, "mcp__")
	if hasPrefix {
		server, tool, found := strings.Cut(rest, "__")
		if !found || strings.TrimSpace(server) == "" || strings.TrimSpace(tool) == "" {
			return "invalid-mcp-server", raw, true
		}
		return strings.TrimSpace(server), strings.TrimSpace(tool), true
	}
	lower := strings.ToLower(raw)
	if strings.HasPrefix(lower, "mcp_") {
		for _, entry := range knownUnderscoreMCPPrefixes {
			prefix := strings.TrimSuffix(entry.prefix, "_")
			if !strings.HasPrefix(lower, prefix) {
				continue
			}
			suffix := raw[len(prefix):]
			instance := qualifiedReviewerInstance.FindString(suffix)
			if instance != "" {
				return entry.canonicalServer, strings.TrimPrefix(suffix, instance), true
			}
			if strings.HasPrefix(suffix, "_") {
				return entry.canonicalServer, suffix[1:], true
			}
		}
		return "unapproved-mcp-server", raw, true
	}
	for _, separator := range []string{"/", ":"} {
		server, tool, found := strings.Cut(raw, separator)
		server = strings.TrimSpace(server)
		tool = strings.TrimSpace(tool)
		if found && server != "" && !strings.ContainsAny(server, " \t") && mcpBareToolIdentifier.MatchString(tool) {
			return server, tool, true
		}
	}
	return "", "", false
}

// ExtractACPReviewerMCPTool pairs a provider's permission title with its server metadata.
// WARNING: Keep unknown or conflicting servers attached to a denied tool. Dropping the
// server could authorize the same bare name on a different server or as a built-in read.
func ExtractACPReviewerMCPTool(title string, metadata map[string]any) (serverName, toolName string, projectTool bool) {
	return ExtractACPReviewerMCPToolWithInput(title, metadata, nil)
}

// ExtractACPReviewerMCPToolWithInput extracts a reviewer MCP server and tool name from
// ACP permission metadata, the provider's raw tool input, and the request title.
// Real Antigravity execute requests place ServerName and ToolName inside RawInput while
// leaving Meta empty, so reading only Meta would lose the server identity and fail open
// on bare tool names shared across roles.
// WARNING: Inspect only explicit MCP envelope keys in rawInput (never generic "name",
// "tool", or "server") so built-in read tools are not misclassified as project MCP calls,
// and keep unknown or conflicting servers attached to a denied tool.
func ExtractACPReviewerMCPToolWithInput(title string, metadata map[string]any, rawInput any) (serverName, toolName string, projectTool bool) {
	claudeMetadata := nestedStringMap(metadata, "claudeCode")
	metadataContainers := []map[string]any{
		claudeMetadata,
		nestedStringMap(metadata, "mcp"),
		nestedStringMap(metadata, "antigravity"),
		metadata,
	}
	for _, container := range metadataContainers {
		for _, key := range []string{"serverName", "ServerName", "server", "mcpServer", "mcp_server"} {
			rawServer, present := container[key]
			if !present {
				continue
			}
			server, valid := rawServer.(string)
			if !valid || canonicalReviewerToolServer(server) == "" {
				return "invalid-mcp-server", "", true
			}
			if serverName != "" && canonicalReviewerToolServer(serverName) != canonicalReviewerToolServer(server) {
				return "invalid-mcp-server", "", true
			}
			serverName = strings.TrimSpace(server)
		}
		candidate := firstNonEmptyString(container, "toolName", "ToolName", "tool_name", "mcpToolName", "tool", "name")
		if candidate != "" {
			if toolName != "" && candidate != toolName {
				return "invalid-mcp-server", "", true
			}
			toolName = candidate
		}
	}
	inputMap, hasInputMap := rawInput.(map[string]any)
	if hasInputMap {
		for _, key := range []string{"ServerName", "serverName", "mcpServer", "mcp_server"} {
			rawServer, present := inputMap[key]
			if !present {
				continue
			}
			server, valid := rawServer.(string)
			if !valid || canonicalReviewerToolServer(server) == "" {
				return "invalid-mcp-server", "", true
			}
			if serverName != "" && canonicalReviewerToolServer(serverName) != canonicalReviewerToolServer(server) {
				return "invalid-mcp-server", "", true
			}
			serverName = strings.TrimSpace(server)
		}
		inputTool := firstNonEmptyString(inputMap, "ToolName", "toolName", "tool_name", "mcpToolName")
		if inputTool != "" {
			if toolName != "" && inputTool != toolName {
				return "invalid-mcp-server", "", true
			}
			toolName = inputTool
		}
	}
	if toolName == "" {
		toolName = strings.TrimSpace(title)
		for _, prefix := range []string{"MCP Tool ", "MCP: ", "Run ", "Call ", "Use ", "Invoke "} {
			if len(toolName) >= len(prefix) && strings.EqualFold(toolName[:len(prefix)], prefix) {
				toolName = strings.TrimSpace(toolName[len(prefix):])
				break
			}
		}
	}
	qualifiedServer, qualifiedTool, qualified := splitQualifiedMCPToolName(toolName)
	if qualified {
		if serverName != "" && canonicalReviewerToolServer(serverName) != canonicalReviewerToolServer(qualifiedServer) {
			return "invalid-mcp-server", "", true
		}
		return qualifiedServer, qualifiedTool, true
	}
	if firstNonEmptyString(claudeMetadata, "toolName") != "" {
		return "", "", false
	}
	if serverName != "" {
		return serverName, toolName, true
	}
	if mcpBareToolIdentifier.MatchString(toolName) && !isKnownBuiltInNonMCPTool(toolName) {
		return "", toolName, true
	}
	return "", "", false
}

func nestedStringMap(m map[string]any, key string) map[string]any {
	if m == nil {
		return nil
	}
	sub, _ := m[key].(map[string]any)
	return sub
}

func firstNonEmptyString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k].(string); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func isKnownBuiltInNonMCPTool(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "bash", "edit", "write", "read", "grep", "glob", "notebookedit", "askuserquestion",
		"run_command", "write_file", "edit_file", "delete_file", "invoke_subagent", "send_message",
		"read_file", "grep_search", "find_by_name", "list_dir", "view_file_outline", "view_code_item":
		return true
	default:
		return false
	}
}

var baseReviewerAllowedTools = []string{
	"Read",
	"Grep",
	"Glob",
	"Bash(printf:*)",
	"Bash(gh pr view:*)",
	"Bash(gh pr diff:*)",
	"Bash(gh pr checks:*)",
	"Bash(git status:*)",
}

// ReviewerAllowedToolsForRole returns the read-only tool allowlist for a Claude
// Code reviewer running under role: built-in read/PR metadata tools plus the
// explicit read-only verification MCP tools allowed for that role.
func ReviewerAllowedToolsForRole(role string) []string {
	mcpTools := AllowedReviewerMCPToolsForRole(role)
	out := make([]string, 0, len(baseReviewerAllowedTools)+len(mcpTools))
	out = append(out, baseReviewerAllowedTools...)
	out = append(out, mcpTools...)
	return out
}

// ReviewerAllowedTools is the default read-only tool allowlist an AO code
// reviewer runs with, in a terminal pane or a Chat. Built-in read commands and
// explicitly allowlisted read-only verification MCP tools auto-approve; every
// non-allowlisted MCP tool, shell command, or file edit reaches AO's permission
// gate (or is hard-denied by ReviewerDisallowedTools) and is blocked unless
// matched by ReviewerSubmitCommandAllowed or IsAllowedReviewerMCPTool.
var ReviewerAllowedTools = ReviewerAllowedToolsForRole("")

// ReviewerDisallowedTools hard-denies write/mutation paths and mutating MCP
// servers/tools as defense in depth, while allowing explicit read-only
// verification MCP tools listed in ReviewerAllowedToolsForRole.
var ReviewerDisallowedTools = []string{
	"Edit",
	"Write",
	"NotebookEdit",
	"Bash(git push:*)",
	"Bash(git commit:*)",
	// The reviewer must never merge. No allow rule admits it, so this only
	// documents the intent and survives a future broader gh allow entry.
	"Bash(gh pr merge:*)",
	// No human answers a headless reviewer. A Chat client that renders forms
	// would otherwise turn this tool into a question that waits forever.
	"AskUserQuestion",
	// Hard-block mutating 3D/Unity/AO MCP servers and write/batch MCP tools.
	"mcp__blender-antigravity__*",
	"mcp__blender_antigravity__*",
	"mcp__blender-lab-live__*",
	"mcp__blender_lab_live__*",
	"mcp__genai-3d__*",
	"mcp__genai_3d__*",
	"mcp__*__publish_verified_asset_manifest",
	"mcp__*__unity_rename_game_object",
	"mcp__*__unity_import_asset",
	"mcp__*__unity_compile_shader",
	"mcp__*__unity_run_tests_live",
	"mcp__*__unity_save_scene_checkpoint",
	"mcp__ao__session_spawn",
	"mcp__ao__session_send",
	"mcp__ao__session_interrupt",
	"mcp__ao__session_stop",
	"mcp__ao__session_restore",
	"mcp__ao__session_rename",
	"mcp__ao__session_fork",
	"mcp__ao__session_switch",
	"mcp__ao__pending_respond",
	"mcp__ao__pr_claim",
	"mcp__ao__review_trigger",
	"mcp__ao__review_cancel",
	"mcp__ao__project_instructions_update",
	"mcp__ao__automation_create",
	"mcp__ao__automation_update",
	"mcp__ao__harness_dag_upsert",
	"mcp__ao__harness_evidence_register",
	"mcp__ao__harness_review_run",
	"mcp__ao__report",
}

// reviewerSubmitJSONLiteral is a single-quoted shell literal. An embedded single
// quote may use either common escape: quote-backslash-quote-quote, or a
// double-quoted quote between closing and reopening quotes. Neither can expand
// anything, and models pick either one for apostrophes in review text.
const reviewerSubmitJSONLiteral = `'[^']*(?:(?:'\\''|'"'"')[^']*)*'`

// Both transports accept only the same two downstream commands.
const reviewerSubmitCommand = `(?:` + ports.ReviewPostCommandPattern +
	`|ao review submit --session (?P<session>[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*) ` + ports.ReviewRunArgsPattern + `)`

var reviewerSubmitPipe = regexp.MustCompile(`^printf '%s' ` + reviewerSubmitJSONLiteral + ` \| ` + reviewerSubmitCommand + `$`)
var reviewerSubmitHeredoc = regexp.MustCompile(`^` + reviewerSubmitCommand + ` <<'` + ports.ReviewSubmitHeredocDelimiter + `'\n(?P<body>(?s:.*\n)?)` + ports.ReviewSubmitHeredocDelimiter + `\n?$`)

// ReviewerSubmitCommandAllowed validates the whole shell command for both a
// reviewer pane and Chat. A missing worker id indicates a broken launch.
func ReviewerSubmitCommandAllowed(command, workerSessionID string) bool {
	if workerSessionID == "" {
		return false
	}
	command = strings.TrimSpace(command)
	if m := reviewerSubmitPipe.FindStringSubmatch(command); m != nil {
		session := m[reviewerSubmitPipe.SubexpIndex("session")]
		return session == "" || session == workerSessionID
	}
	m := reviewerSubmitHeredoc.FindStringSubmatch(command)
	if m == nil {
		return false
	}
	// An interior terminator would end the body before the validated end.
	for _, line := range strings.Split(m[reviewerSubmitHeredoc.SubexpIndex("body")], "\n") {
		if line == ports.ReviewSubmitHeredocDelimiter {
			return false
		}
	}
	session := m[reviewerSubmitHeredoc.SubexpIndex("session")]
	return session == "" || session == workerSessionID
}
