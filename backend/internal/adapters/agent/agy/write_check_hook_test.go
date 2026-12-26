package agy

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// Antigravity does not ask anybody before it writes in a terminal with full access. The hook is the only thing that can say no.
func TestAntigravityAsksTheAppBeforeEveryTool(test *testing.T) {
	folder := test.TempDir()
	if installError := (&Plugin{}).GetAgentHooks(context.Background(), ports.WorkspaceHookConfig{WorkspacePath: folder}); installError != nil {
		test.Fatal(installError)
	}
	content, readError := os.ReadFile(filepath.Join(folder, ".agents", "hooks.json"))
	if readError != nil {
		test.Fatal(readError)
	}
	var settings map[string]map[string][]struct {
		Matcher *string `json:"matcher"`
		Hooks   []struct {
			Command string `json:"command"`
		} `json:"hooks"`
	}
	if decodeError := json.Unmarshal(content, &settings); decodeError != nil {
		test.Fatal(decodeError)
	}
	groups := settings[agyManagedHookName]["PreToolUse"]
	if len(groups) != 1 || len(groups[0].Hooks) != 1 {
		test.Fatalf("before a tool Antigravity runs %+v, want one question to the app", groups)
	}
	if command := groups[0].Hooks[0].Command; !strings.HasSuffix(command, "hooks agy pre-tool-use") {
		test.Errorf("the question is %q", command)
	}
	after := settings[agyManagedHookName]["PostToolUse"]
	if len(after) != 1 || groups[0].Matcher == nil || after[0].Matcher == nil || *groups[0].Matcher != *after[0].Matcher {
		test.Error("the question is not asked for every tool")
	}
}
