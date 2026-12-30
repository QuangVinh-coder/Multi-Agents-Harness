package claudecode

import (
	"slices"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func TestReviewerSubmitCommandAllowed(t *testing.T) {
	post := func(body string) string {
		return `printf '%s' '{"event":"COMMENT","body":"` + body + `"}' | ` +
			`gh api --method POST repos/acme/app/pulls/12/reviews --input - --jq '.id'`
	}
	submit := func(session string) string {
		return `printf '%s' 'ok' | ao review submit --session ` + session + ` --run run-1 --verdict approved --body -`
	}
	tests := []struct {
		name    string
		command string
		worker  string
		want    bool
	}{
		{"review POST", post("looks good"), "w-1", true},
		{"apostrophe escaped as '\\''", post(`it'\''s fine`), "w-1", true},
		{"apostrophe escaped as '\"'\"'", post(`it'"'"'s fine`), "w-1", true},
		{"command substitution between quotes", post(`x'"$(id)"'y`), "w-1", false},
		{"unescaped apostrophe", post(`it's fine`), "w-1", false},
		{"chained command", post("ok") + "; touch pwned", "w-1", false},
		{"submit for the worker", submit("w-1"), "w-1", true},
		{"submit for another worker", submit("w-2"), "w-1", false},
		{"submit for a dotted worker id", submit("acme.dev-2"), "acme.dev-2", true},
		{"submit for a dotted prefix of the worker", submit("acme.dev"), "acme.dev-2", false},
		{"submit with a trailing dot", submit("acme."), "acme.", false},
		{"launch without a worker", post("ok"), "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := ReviewerSubmitCommandAllowed(tt.command, tt.worker); got != tt.want {
				t.Fatalf("ReviewerSubmitCommandAllowed(%q) = %v, want %v", tt.command, got, tt.want)
			}
		})
	}
}

func TestReviewerPolicyReplacesBlanketMCPBlockWithExplicitAllowlist(t *testing.T) {
	if slices.Contains(ReviewerDisallowedTools, "mcp__*") {
		t.Fatalf("ReviewerDisallowedTools must not contain blanket mcp__* block: %v", ReviewerDisallowedTools)
	}
	for _, role := range []string{"", ReviewerRoleSpecQA, ReviewerRoleQAVerifier, ReviewerRoleIntegratedUAT, ReviewerRoleRedTeam, ReviewerRoleCTO} {
		tools := AllowedReviewerMCPToolsForRole(role)
		if len(tools) == 0 {
			t.Fatalf("AllowedReviewerMCPToolsForRole(%q) returned empty allowlist", role)
		}
		for _, entry := range tools {
			if strings.Contains(entry, "*") {
				t.Fatalf("AllowedReviewerMCPToolsForRole(%q) contains wildcard %q", role, entry)
			}
		}
	}
	if got := AllowedReviewerMCPToolsForRole("UNKNOWN_ROLE"); len(got) != 0 {
		t.Fatalf("unknown reviewer role must fail closed, got %v", got)
	}
}

func TestIsAllowedReviewerMCPToolRoleBoundariesAndMutationBlocks(t *testing.T) {
	tests := []struct {
		name   string
		role   string
		server string
		tool   string
		want   bool
	}{
		{"QA 3d-qa-inspector mesh metrics", ReviewerRoleQAVerifier, "3d-qa-inspector", "inspect_mesh_metrics", true},
		{"QA 3d-qa-inspector contact sheet", ReviewerRoleQAVerifier, "3d-qa-inspector-mcp", "render_contact_sheet_and_diagnostics", true},
		{"QA 3d-qa-inspector publish manifest blocked", ReviewerRoleQAVerifier, "3d-qa-inspector", "publish_verified_asset_manifest", false},
		{"QA unity capture playmode", ReviewerRoleQAVerifier, "unity-antigravity-v2", "unity_capture_playmode", true},
		{"QA unity console live", ReviewerRoleQAVerifier, "unity-antigravity-mcp", "unity_get_console_logs_live", true},
		{"QA unity inspect csharp", ReviewerRoleQAVerifier, "unity-antigravity-v2", "unity_inspect_csharp_project", true},
		{"QA unity rename write blocked", ReviewerRoleQAVerifier, "unity-antigravity-v2", "unity_rename_game_object", false},
		{"QA unity import write blocked", ReviewerRoleQAVerifier, "unity-antigravity-v2", "unity_import_asset", false},
		{"QA unity compile shader blocked", ReviewerRoleQAVerifier, "unity-antigravity-v2", "unity_compile_shader", false},
		{"QA unity run tests live blocked", ReviewerRoleQAVerifier, "unity-antigravity-v2", "unity_run_tests_live", false},
		{"QA unity save checkpoint blocked", ReviewerRoleQAVerifier, "unity-antigravity-v2", "unity_save_scene_checkpoint", false},
		{"QA blender server blocked", ReviewerRoleQAVerifier, "blender-antigravity", "execute_blender_code", false},
		{"QA genai server blocked", ReviewerRoleQAVerifier, "genai-3d", "generate_mesh", false},
		{"QA ao contract read", ReviewerRoleQAVerifier, "ao", "harness_contract_get", true},
		{"QA ao qa_submit allowed", ReviewerRoleQAVerifier, "ao", "qa_submit", true},
		{"QA ao contract_submit blocked", ReviewerRoleQAVerifier, "ao", "contract_submit", false},
		{"QA ao redteam_submit blocked", ReviewerRoleQAVerifier, "ao", "redteam_submit", false},
		{"QA ao session_spawn blocked", ReviewerRoleQAVerifier, "ao", "session_spawn", false},
		{"SpecQA contract_submit allowed", ReviewerRoleSpecQA, "ao", "contract_submit", true},
		{"SpecQA qa_submit blocked", ReviewerRoleSpecQA, "ao", "qa_submit", false},
		{"RedTeam black-box isolation blocks 3d-qa-inspector", ReviewerRoleRedTeam, "3d-qa-inspector", "inspect_mesh_metrics", false},
		{"RedTeam black-box isolation blocks ao contract read", ReviewerRoleRedTeam, "ao", "harness_contract_get", false},
		{"RedTeam black-box isolation blocks ao session_read", ReviewerRoleRedTeam, "ao", "session_read", false},
		{"RedTeam black-box isolation blocks unity csharp inspect", ReviewerRoleRedTeam, "unity-antigravity-v2", "unity_inspect_csharp_project", false},
		{"RedTeam allows unity capture playmode", ReviewerRoleRedTeam, "unity-antigravity-v2", "unity_capture_playmode", true},
		{"RedTeam allows playtest UI probe", ReviewerRoleRedTeam, "playtest-probe", "playtest_inspect_ui", true},
		{"RedTeam allows cua screenshot", ReviewerRoleRedTeam, "cua", "capture_screenshot", true},
		{"RedTeam blocks cua click mutation", ReviewerRoleRedTeam, "cua", "click", false},
		{"RedTeam blocks ao server tools completely", ReviewerRoleRedTeam, "ao", "redteam_submit", false},
		{"Integrated UAT allows playtest probe", ReviewerRoleIntegratedUAT, "playtest-probe", "playtest_get_telemetry", true},
		{"QA regular blocks playtest probe", ReviewerRoleQAVerifier, "playtest-probe", "playtest_get_telemetry", false},
		{"Spoofed server name with valid tool blocked", ReviewerRoleQAVerifier, "evil-server", "inspect_mesh_metrics", false},
		{"Qualified Claude name allowed", ReviewerRoleQAVerifier, "", "mcp__3d-qa-inspector__inspect_texture_contract", true},
		{"Qualified spoofed Claude name blocked", ReviewerRoleQAVerifier, "", "mcp__evil__inspect_texture_contract", false},
		{"Underscore MCP tool allowed", ReviewerRoleQAVerifier, "", "mcp_unity_antigravity_v2_unity_get_editor_status", true},
		{"Underscore unapproved server blocked", ReviewerRoleQAVerifier, "", "mcp_blender_antigravity_export_fbx", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := IsAllowedReviewerMCPTool(tt.role, tt.server, tt.tool); got != tt.want {
				t.Fatalf("IsAllowedReviewerMCPTool(%q, %q, %q) = %v, want %v", tt.role, tt.server, tt.tool, got, tt.want)
			}
		})
	}
}

func TestFilterReviewerMCPServersForRole(t *testing.T) {
	input := []ports.ChatMCPServerConfig{
		{Name: "3d-qa-inspector"},
		{Name: "blender-antigravity"},
		{Name: "genai-3d"},
		{Name: "unity-antigravity-v2"},
		{Name: "playtest-probe"},
		{Name: "ao"},
	}
	qaFiltered := FilterReviewerMCPServersForRole(ReviewerRoleQAVerifier, input)
	var qaNames []string
	for _, srv := range qaFiltered {
		qaNames = append(qaNames, srv.Name)
	}
	if !slices.Equal(qaNames, []string{"3d-qa-inspector", "unity-antigravity-v2", "ao"}) {
		t.Fatalf("QA filtered servers = %v", qaNames)
	}

	rtFiltered := FilterReviewerMCPServersForRole(ReviewerRoleRedTeam, input)
	var rtNames []string
	for _, srv := range rtFiltered {
		rtNames = append(rtNames, srv.Name)
	}
	if !slices.Equal(rtNames, []string{"unity-antigravity-v2", "playtest-probe"}) {
		t.Fatalf("RedTeam filtered servers = %v", rtNames)
	}
}

func TestExtractACPReviewerMCPTool(t *testing.T) {
	srv, tl, ok := ExtractACPReviewerMCPTool("", map[string]any{
		"claudeCode": map[string]any{"toolName": "mcp__unity-antigravity-v2__unity_capture_playmode"},
	})
	if !ok || srv != "unity-antigravity-v2" || tl != "unity_capture_playmode" {
		t.Fatalf("claudeCode meta = (%q, %q, %v)", srv, tl, ok)
	}
	if _, _, ok := ExtractACPReviewerMCPTool("", map[string]any{
		"claudeCode": map[string]any{"toolName": "Edit"},
	}); ok {
		t.Fatal("built-in Edit must not extract as MCP tool")
	}
	srv, tl, ok = ExtractACPReviewerMCPTool("Run unity_get_console_logs_live", nil)
	if !ok || srv != "" || tl != "unity_get_console_logs_live" {
		t.Fatalf("Run title = (%q, %q, %v)", srv, tl, ok)
	}
}

func TestExtractACPReviewerMCPToolWithInputPreservesAntigravityServerIdentity(test *testing.T) {
	serverName, toolName, projectTool := ExtractACPReviewerMCPToolWithInput(
		"MCP Tool capabilities",
		nil,
		map[string]any{"ServerName": "ao_1a2b3c4d", "ToolName": "capabilities", "Arguments": map[string]any{}},
	)
	if !projectTool || serverName != "ao_1a2b3c4d" || toolName != "capabilities" {
		test.Fatalf("rawInput MCP tool = (%q, %q, %v)", serverName, toolName, projectTool)
	}
	if !IsAllowedReviewerMCPTool(ReviewerRoleSpecQA, serverName, toolName) {
		test.Fatalf("expected SPEC_QA to allow (%q, %q)", serverName, toolName)
	}

	deniedServer, deniedTool, deniedProject := ExtractACPReviewerMCPToolWithInput(
		"MCP Tool list_windows",
		nil,
		map[string]any{"ServerName": "ao", "ToolName": "list_windows", "Arguments": map[string]any{}},
	)
	if !deniedProject || deniedServer != "ao" || deniedTool != "list_windows" {
		test.Fatalf("RED_TEAM ao tool = (%q, %q, %v)", deniedServer, deniedTool, deniedProject)
	}
	if IsAllowedReviewerMCPTool(ReviewerRoleRedTeam, deniedServer, deniedTool) {
		test.Fatalf("RED_TEAM must reject ao list_windows even though cua allows list_windows")
	}

	unknownServer, _, unknownProject := ExtractACPReviewerMCPToolWithInput(
		"MCP Tool capabilities",
		nil,
		map[string]any{"ServerName": "evil_1a2b3c4d", "ToolName": "capabilities"},
	)
	if !unknownProject || unknownServer != "invalid-mcp-server" {
		test.Fatalf("unknown rawInput server = (%q, %v), want invalid-mcp-server", unknownServer, unknownProject)
	}

	conflictServer, _, conflictProject := ExtractACPReviewerMCPToolWithInput(
		"MCP Tool capabilities",
		map[string]any{"serverName": "ao"},
		map[string]any{"ServerName": "cua", "ToolName": "capabilities"},
	)
	if !conflictProject || conflictServer != "invalid-mcp-server" {
		test.Fatalf("conflicting metadata/rawInput server = (%q, %v), want invalid-mcp-server", conflictServer, conflictProject)
	}

	// Ordinary read tools carry file parameters and must never be misclassified as MCP calls.
	_, _, readTool := ExtractACPReviewerMCPToolWithInput(
		"File README.md",
		nil,
		map[string]any{"Path": "README.md", "name": "capabilities"},
	)
	if readTool {
		test.Fatal("ordinary read tool input with generic name field was misclassified as MCP tool")
	}
}
