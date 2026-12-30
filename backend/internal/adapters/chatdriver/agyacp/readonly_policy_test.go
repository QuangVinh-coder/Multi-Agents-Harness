package agyacp

import (
	"testing"

	acpsdk "github.com/coder/acp-go-sdk"

	acpdriver "github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/acp"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func TestAgyReadOnlySessionPinsDefaultAndEnforcesPermissionPolicy(t *testing.T) {
	session := agyReadOnlySession(acpdriver.LaunchConfig{
		ReadOnly: true,
		Env:      map[string]string{"AO_REVIEW_WORKER_SESSION_ID": "w1"},
	})
	if session.Mode != modeDefault {
		t.Fatalf("Mode = %q, want %q", session.Mode, modeDefault)
	}
	if session.PermissionPolicy == nil {
		t.Fatal("PermissionPolicy is nil")
	}

	options := []acpsdk.PermissionOption{
		{OptionId: "allow", Kind: acpsdk.PermissionOptionKindAllowOnce},
		{OptionId: "reject", Kind: acpsdk.PermissionOptionKindRejectOnce},
	}
	ask := func(kind *acpsdk.ToolKind, rawInput any) acpsdk.PermissionOptionId {
		id, ok := session.PermissionPolicy(ports.PermissionModeAuto, acpsdk.RequestPermissionRequest{
			Options: options,
			ToolCall: acpsdk.ToolCallUpdate{
				Kind:     kind,
				RawInput: rawInput,
			},
		})
		if !ok {
			t.Fatal("read-only policy must always answer permission requests")
		}
		return id
	}

	for _, kind := range []acpsdk.ToolKind{acpsdk.ToolKindRead, acpsdk.ToolKindSearch, acpsdk.ToolKindThink} {
		k := kind
		if got := ask(&k, nil); got != "allow" {
			t.Errorf("tool kind %q = %q, want allow", kind, got)
		}
	}
	for _, kind := range []acpsdk.ToolKind{
		acpsdk.ToolKindEdit, acpsdk.ToolKindDelete, acpsdk.ToolKindMove,
		acpsdk.ToolKindSwitchMode, acpsdk.ToolKindFetch, acpsdk.ToolKindOther,
	} {
		k := kind
		if got := ask(&k, nil); got != "reject" {
			t.Errorf("write/unsafe tool kind %q = %q, want reject", kind, got)
		}
	}
	if got := ask(nil, nil); got != "reject" {
		t.Errorf("nil tool kind = %q, want reject", got)
	}

	execKind := acpsdk.ToolKindExecute
	allowedCmds := []map[string]any{
		{"CommandLine": "git status"},
		{"command": "git status --short; git diff --stat HEAD"},
		{"command": "git diff HEAD"},
		{"command": "git log -n 5"},
		{"command": "git ls-files"},
		{"CommandLine": "Get-ChildItem -Force"},
		{"CommandLine": "Get-ChildItem -Name docs"},
		{"CommandLine": "Get-ChildItem -Force apps/api-worker"},
		{"CommandLine": `Get-ChildItem -Recurse -File -Include *.md | Select-String -Pattern "P3\.D\.2" | Select-Object -First 30`},
		{"CommandLine": `Select-String -Path "docs\*.md","*.md" -Pattern "P3\.D\.2" -ErrorAction SilentlyContinue`},
		{"command": "go test ./internal/adapters/reviewer/agy/..."},
		{"command": "ao review submit --session w1 --run r1 --verdict approved --body - <<'AO_REVIEW_EOF'\nok\nAO_REVIEW_EOF"},
	}
	for _, input := range allowedCmds {
		if got := ask(&execKind, input); got != "allow" {
			t.Errorf("allowed execute %v = %q, want allow", input, got)
		}
	}

	deniedCmds := []map[string]any{
		{"CommandLine": "rm -rf ."},
		{"command": "git commit -m nope"},
		{"command": "git diff --output=leak.patch"},
		{"CommandLine": "Get-ChildItem C:\\Windows"},
		{"CommandLine": "Get-ChildItem .."},
		{"CommandLine": "Get-ChildItem ../secret"},
		{"command": "git status && touch evil"},
		{"command": "git status; rm -rf ."},
		{"command": "git status; echo x > a"},
		{"CommandLine": "Get-ChildItem | Out-File evil.txt"},
		{"CommandLine": "Get-ChildItem | Remove-Item"},
		{"command": ";"},
		{"command": "echo hi > evil.txt"},
		{"command": "ao review submit --session other --run r1 --verdict approved --body - <<'AO_REVIEW_EOF'\nok\nAO_REVIEW_EOF"},
		{"command": ""},
	}
	for _, input := range deniedCmds {
		if got := ask(&execKind, input); got != "reject" {
			t.Errorf("denied execute %v = %q, want reject", input, got)
		}
	}
}

func TestAgyReadOnlySessionAllowsRoleScopedVerificationMCPToolsOnly(t *testing.T) {
	options := []acpsdk.PermissionOption{
		{OptionId: "allow", Kind: acpsdk.PermissionOptionKindAllowOnce},
		{OptionId: "reject", Kind: acpsdk.PermissionOptionKindRejectOnce},
	}
	askMCP := func(role string, kind acpsdk.ToolKind, title string, meta map[string]any) acpsdk.PermissionOptionId {
		session := agyReadOnlySession(acpdriver.LaunchConfig{
			ReadOnly: true,
			Env:      map[string]string{"AO_REVIEW_WORKER_SESSION_ID": "w1", "AO_REVIEW_ROLE": role},
		})
		id, ok := session.PermissionPolicy(ports.PermissionModeAuto, acpsdk.RequestPermissionRequest{
			Options: options,
			ToolCall: acpsdk.ToolCallUpdate{
				Kind:  &kind,
				Title: &title,
				Meta:  meta,
			},
		})
		if !ok {
			t.Fatal("read-only policy must always answer MCP permission requests")
		}
		return id
	}

	if got := askMCP("QA_VERIFIER", acpsdk.ToolKindOther, "Run inspect_mesh_metrics", nil); got != "allow" {
		t.Fatalf("QA 3d-qa-inspector tool = %q, want allow", got)
	}
	if got := askMCP("QA_VERIFIER", acpsdk.ToolKindOther, "Run unity_capture_playmode", nil); got != "allow" {
		t.Fatalf("QA unity_capture_playmode = %q, want allow", got)
	}
	if got := askMCP("QA_VERIFIER", acpsdk.ToolKindOther, "Run unity_rename_game_object", nil); got != "reject" {
		t.Fatalf("QA mutating unity tool = %q, want reject", got)
	}
	if got := askMCP("QA_VERIFIER", acpsdk.ToolKindEdit, "Run unity_capture_playmode", nil); got != "reject" {
		t.Fatalf("Edit kind disguised as MCP tool = %q, want reject", got)
	}
	if got := askMCP("RED_TEAM", acpsdk.ToolKindOther, "Run inspect_mesh_metrics", nil); got != "reject" {
		t.Fatalf("RedTeam 3d-qa-inspector tool = %q, want reject", got)
	}
	if got := askMCP("RED_TEAM", acpsdk.ToolKindOther, "Run playtest_inspect_ui", nil); got != "allow" {
		t.Fatalf("RedTeam playtest_inspect_ui = %q, want allow", got)
	}
	if got := askMCP("SPEC_QA", acpsdk.ToolKindOther, "", map[string]any{"serverName": "ao", "toolName": "contract_submit"}); got != "allow" {
		t.Fatalf("SpecQA contract_submit = %q, want allow", got)
	}
	if got := askMCP("SPEC_QA", acpsdk.ToolKindOther, "", map[string]any{"serverName": "ao", "toolName": "qa_submit"}); got != "reject" {
		t.Fatalf("SpecQA qa_submit = %q, want reject", got)
	}
}

// TestReviewerProjectToolExecution checks the permission answer a headless reviewer receives.
// WARNING: An execute label can describe either a project tool or an actual shell command.
func TestReviewerProjectToolExecution(test *testing.T) {
	requests := []struct {
		role, title, server, command, decision string
	}{
		{"SPEC_QA", "MCP Tool contract_submit", "ao_1a2b3c4d", "", "allow"},
		{"QA_VERIFIER", "mcp: qa_submit", "ao-1234ABCD", "", "allow"},
		{"QA_VERIFIER", "Mcp Tool inspect_mesh_metrics", "3d_qa_inspector_deadbeef", "", "allow"},
		{"QA_VERIFIER", "MCP Tool unity_get_editor_status", "unity-antigravity-v2_8f3e9a01", "", "allow"},
		{"QA_VERIFIER", "mcp_ao_12345678_qa_submit", "", "", "allow"},
		{"SPEC_QA", "mcp__ao_12345678__contract_submit", "", "", "allow"},
		{"SPEC_QA", "MCP Tool contract_submit", "ao_1234567", "", "reject"},
		{"SPEC_QA", "MCP Tool contract_submit", "ao_12345678_12345678", "", "reject"},
		{"SPEC_QA", "MCP Tool contract_submit", "other_12345678", "", "reject"},
		{"SPEC_QA", "MCP Tool ao:contract_submit", "other", "", "reject"},
		{"SPEC_QA", "MCP Tool session_spawn", "ao_12345678", "", "reject"},
		{"RED_TEAM", "MCP Tool list_windows", "ao_12345678", "", "reject"},
		{"SPEC_QA", "MCP Tool contract_submit", "ao", "echo unexpected", "reject"},
		{"QA_VERIFIER", "MCP Tool session_spawn", "ao", "git status", "reject"},
	}
	for _, request := range requests {
		permission := reviewerPermissionPolicyWithRole("worker", request.role)
		metadata := map[string]any{}
		if request.server != "" {
			metadata["serverName"] = request.server
		}
		kind := acpsdk.ToolKindExecute
		answer, answered := permission(ports.PermissionModeAuto, acpsdk.RequestPermissionRequest{
			Options: []acpsdk.PermissionOption{
				{OptionId: "allow", Kind: acpsdk.PermissionOptionKindAllowOnce},
				{OptionId: "reject", Kind: acpsdk.PermissionOptionKindRejectOnce},
			},
			ToolCall: acpsdk.ToolCallUpdate{Kind: &kind, Title: &request.title, Meta: metadata, RawInput: map[string]any{"CommandLine": request.command}},
		})
		if !answered || string(answer) != request.decision {
			test.Errorf("%+v received %q", request, answer)
		}
	}

	rawInputCases := []struct {
		name     string
		role     string
		title    string
		metadata map[string]any
		rawInput map[string]any
		decision string
	}{
		{
			name:     "recorded agy execute MCP tool capabilities on ao",
			role:     "SPEC_QA",
			title:    "MCP Tool capabilities",
			rawInput: map[string]any{"ServerName": "ao", "ToolName": "capabilities", "Arguments": map[string]any{}},
			decision: "allow",
		},
		{
			name:     "agy execute MCP tool with eight-hex suffix in rawInput",
			role:     "SPEC_QA",
			title:    "MCP Tool contract_submit",
			rawInput: map[string]any{"ServerName": "ao_1a2b3c4d", "ToolName": "contract_submit", "Arguments": map[string]any{}},
			decision: "allow",
		},
		{
			name:     "red-team rejects ao list_windows when server is in rawInput only",
			role:     "RED_TEAM",
			title:    "MCP Tool list_windows",
			rawInput: map[string]any{"ServerName": "ao", "ToolName": "list_windows", "Arguments": map[string]any{}},
			decision: "reject",
		},
		{
			name:     "unknown server in rawInput cannot borrow bare allowlisted tool name",
			role:     "SPEC_QA",
			title:    "MCP Tool capabilities",
			rawInput: map[string]any{"ServerName": "evil_1a2b3c4d", "ToolName": "capabilities", "Arguments": map[string]any{}},
			decision: "reject",
		},
		{
			name:     "conflicting metadata and rawInput server fails closed",
			role:     "QA_VERIFIER",
			title:    "MCP Tool list_windows",
			metadata: map[string]any{"serverName": "cua"},
			rawInput: map[string]any{"ServerName": "ao", "ToolName": "list_windows"},
			decision: "reject",
		},
	}
	for _, testCase := range rawInputCases {
		permission := reviewerPermissionPolicyWithRole("worker", testCase.role)
		kind := acpsdk.ToolKindExecute
		title := testCase.title
		answer, answered := permission(ports.PermissionModeAuto, acpsdk.RequestPermissionRequest{
			Options: []acpsdk.PermissionOption{
				{OptionId: "allow", Kind: acpsdk.PermissionOptionKindAllowOnce},
				{OptionId: "reject", Kind: acpsdk.PermissionOptionKindRejectOnce},
			},
			ToolCall: acpsdk.ToolCallUpdate{
				Kind:     &kind,
				Title:    &title,
				Meta:     testCase.metadata,
				RawInput: testCase.rawInput,
			},
		})
		if !answered || string(answer) != testCase.decision {
			test.Errorf("%s: received %q (answered=%v), want %q", testCase.name, answer, answered, testCase.decision)
		}
	}
}
