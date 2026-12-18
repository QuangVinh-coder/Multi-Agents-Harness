package chat

import (
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func TestSettingsFromConfigOptionsKeepsClaudeModelAndEffortAcrossRestart(t *testing.T) {
	settings, changed := settingsFromConfigOptions(domain.HarnessClaudeCode, domain.ConversationSettings{
		ApprovalMode: domain.PermissionModeBypassPermissions,
	}, []ports.ChatConfigOption{
		{ID: "model", Category: "model", Current: ports.ChatConfigOptionValue{Select: "sonnet"}},
		{ID: "effort", Category: "thought_level", Current: ports.ChatConfigOptionValue{Select: "high"}},
	})
	if !changed {
		t.Fatal("settings should change")
	}
	if settings.Model != "sonnet" || settings.ReasoningEffort != "high" || settings.ApprovalMode != domain.PermissionModeBypassPermissions {
		t.Fatalf("settings = %+v, want model and effort while preserving approval", settings)
	}
}

func TestPermissionConfigOptions(t *testing.T) {
	for _, tc := range []struct {
		value string
		want  domain.PermissionMode
	}{{"manual", domain.PermissionModeDefault}, {"default", domain.PermissionModeDefault}, {"acceptEdits", domain.PermissionModeAcceptEdits}, {"auto", domain.PermissionModeAuto}, {"bypassPermissions", domain.PermissionModeBypassPermissions}, {"dontAsk", ""}, {"plan", ""}, {"custom", ""}} {
		input := []ports.ChatConfigOption{{ID: "mode", Current: ports.ChatConfigOptionValue{Select: tc.value}, Choices: []ports.ChatConfigOptionChoice{{Value: tc.value}}}}
		got := permissionConfigOptions(domain.HarnessClaudeCode, input)
		if got[0].Choices[0].PermissionMode != tc.want {
			t.Fatalf("%s mapping = %q", tc.value, got[0].Choices[0].PermissionMode)
		}
		settings, _ := settingsFromConfigOptions(domain.HarnessClaudeCode, domain.ConversationSettings{ApprovalMode: domain.PermissionModeAuto}, got)
		want := tc.want
		if want == "" {
			want = domain.PermissionModeAuto
		}
		if settings.ApprovalMode != want {
			t.Fatalf("%s settings=%q", tc.value, settings.ApprovalMode)
		}
		if input[0].Choices[0].PermissionMode != "" {
			t.Fatal("mutated provider catalog")
		}
		if other := permissionConfigOptions(domain.HarnessCodex, input); other[0].Choices[0].PermissionMode != "" {
			t.Fatal("mapped unknown provider")
		}
		input[0].ID = "model"
		if model := permissionConfigOptions(domain.HarnessClaudeCode, input); model[0].Choices[0].PermissionMode != "" {
			t.Fatal("mapped model choice")
		}
	}
}

func TestSettingsFromConfigOptionsMapsAgyAcceptEditsAndKeepsAutoTiers(t *testing.T) {
	for _, tc := range []struct {
		name         string
		previous     domain.PermissionMode
		selectedMode string
		want         domain.PermissionMode
	}{
		{"empty settings adopt accept edits", "", "", domain.PermissionModeAcceptEdits},
		{"auto keeps auto", domain.PermissionModeAuto, "", domain.PermissionModeAuto},
		{"bypass keeps bypass", domain.PermissionModeBypassPermissions, "", domain.PermissionModeBypassPermissions},
		{"explicit selection downgrades auto", domain.PermissionModeAuto, "accept-edits", domain.PermissionModeAcceptEdits},
		{"explicit selection downgrades bypass", domain.PermissionModeBypassPermissions, "accept-edits", domain.PermissionModeAcceptEdits},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := []ports.ChatConfigOption{{
				ID:      "mode",
				Current: ports.ChatConfigOptionValue{Select: "accept-edits"},
				Choices: []ports.ChatConfigOptionChoice{{Value: "accept-edits", Name: "Accept Edits"}},
			}}
			got := permissionConfigOptions(domain.HarnessAgy, input)
			settings, _ := settingsFromConfigOptions(domain.HarnessAgy, domain.ConversationSettings{ApprovalMode: tc.previous}, got)
			if mode, ok := explicitModeApproval(got, tc.selectedMode); ok {
				settings.ApprovalMode = mode
			}
			if settings.ApprovalMode != tc.want {
				t.Fatalf("settings approval = %q, want %q", settings.ApprovalMode, tc.want)
			}
		})
	}
}

func TestExplicitModeApprovalRequiresProviderConfirmation(t *testing.T) {
	options := []ports.ChatConfigOption{{
		ID:      "mode",
		Current: ports.ChatConfigOptionValue{Select: "default"},
		Choices: []ports.ChatConfigOptionChoice{
			{Value: "default", PermissionMode: domain.PermissionModeDefault},
			{Value: "bypassPermissions", PermissionMode: domain.PermissionModeBypassPermissions},
		},
	}}
	if mode, ok := explicitModeApproval(options, "bypassPermissions"); ok {
		t.Fatalf("explicitModeApproval = (%q, true), want no override when provider stayed on %q", mode, options[0].Current.Select)
	}
	options[0].Current.Select = "bypassPermissions"
	if mode, ok := explicitModeApproval(options, "bypassPermissions"); !ok || mode != domain.PermissionModeBypassPermissions {
		t.Fatalf("explicitModeApproval = (%q, %v), want bypass-permissions", mode, ok)
	}
}

func TestPermissionConfigOptionsMapsAgyModesOntoApprovalTiers(t *testing.T) {
	input := []ports.ChatConfigOption{{
		ID:      "mode",
		Current: ports.ChatConfigOptionValue{Select: "yolo"},
		Choices: []ports.ChatConfigOptionChoice{
			{Value: "default", Name: "Default"},
			{Value: "accept-edits", Name: "Accept Edits"},
			{Value: "auto_edit", Name: "Auto Edit"},
			{Value: "yolo", Name: "YOLO"},
		},
	}}
	got := permissionConfigOptions(domain.HarnessAgy, input)
	want := []struct {
		mode domain.PermissionMode
		name string
	}{
		{domain.PermissionModeDefault, "Use agent permissions"},
		{domain.PermissionModeAcceptEdits, "Accept edits"},
		{domain.PermissionModeAcceptEdits, "Accept edits"},
		{domain.PermissionModeAuto, "Auto-approve"},
	}
	for i, choice := range got[0].Choices {
		if choice.PermissionMode != want[i].mode || choice.Name != want[i].name {
			t.Fatalf("choice %q = (%q, %q), want (%q, %q)", choice.Value, choice.PermissionMode, choice.Name, want[i].mode, want[i].name)
		}
	}
	settings, _ := settingsFromConfigOptions(domain.HarnessAgy, domain.ConversationSettings{}, got)
	if settings.ApprovalMode != domain.PermissionModeAuto {
		t.Fatalf("settings approval = %q, want auto for yolo", settings.ApprovalMode)
	}
	if input[0].Choices[3].Name != "YOLO" {
		t.Fatal("mutated provider catalog")
	}
}
