package registry_test

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	agentregistry "github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/registry"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// Exercise every shipped adapter through its real native restore builder. No
// provider is installed or contacted: all resolution/probes use isolated CLIs.
func TestEveryRefreshHarnessResumesExactConversation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX executable fixtures")
	}
	binaries := map[string]string{"claude-code": "claude", "codex": "codex", "agy": "agy"}
	for _, harness := range agentregistry.Harnessed() {
		t.Run(string(harness.Harness), func(t *testing.T) {
			capability, ok := harness.Agent.(ports.AgentTerminalVersionRefresher)
			if !ok {
				t.Fatal("missing explicit refresh capability")
			}
			if !capability.SupportsTerminalVersionRefresh() {
				return
			}
			nativeID := "019e950e-52e0-7411-961b-d380ca7e610f"
			dir := t.TempDir()
			home := t.TempDir()
			workspace := t.TempDir()
			cli := binaries[string(harness.Harness)]
			if cli == "" {
				t.Fatal("supported harness missing native command fixture")
			}
			binary := filepath.Join(dir, cli)
			version := "1.36.0"
			script := "#!/bin/sh\ncase \"$1\" in --version|-v|-V) echo '" + cli + " " + version + "';; *) if [ \"$2\" = list ]; then printf '%s' '[{\"id\":\"" + nativeID + "\"}]'; else printf '%s' '{\"info\":{\"id\":\"" + nativeID + "\"}}'; fi;; esac\n"
			if err := os.WriteFile(binary, []byte(script), 0755); err != nil {
				t.Fatal(err)
			}
			t.Setenv("PATH", dir)
			t.Setenv("HOME", home)
			t.Setenv("USERPROFILE", home)
			t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
			t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, "config"))
			promptFile := filepath.Join(t.TempDir(), "system.md")
			if err := os.WriteFile(promptFile, []byte("Keep code-word papaya"), 0600); err != nil {
				t.Fatal(err)
			}
			cfg := ports.RestoreConfig{SystemPromptFile: promptFile, Session: ports.SessionRef{ID: "ao-fixture", WorkspacePath: workspace, Metadata: map[string]string{ports.MetadataKeyAgentSessionID: nativeID}}, DataDir: t.TempDir(), Config: ports.AgentConfig{Model: "provider/preserved-model"}, SystemPrompt: "Keep the original conversation and code-word papaya", Permissions: ports.PermissionModeDefault}
			argv, canResume, err := harness.Agent.GetRestoreCommand(context.Background(), cfg)
			if err != nil || !canResume {
				t.Fatalf("native restore=%t, %v", canResume, err)
			}
			if !slices.Contains(argv, nativeID) {
				t.Fatalf("restore does not target original identity: %q", argv)
			}
			if !slices.Contains(argv, binary) {
				t.Fatalf("restore escaped isolated executable: %q", argv)
			}
			for _, arg := range argv {
				if arg == "--fork" || arg == "--fork-session" || arg == "--continue" || arg == "--last" || arg == "--print" {
					t.Fatalf("passive resume starts another conversation/turn: %q", argv)
				}
			}
			cfg.Session.Metadata = nil
			cfg.Session.ID = ""
			if _, canResume, err := harness.Agent.GetRestoreCommand(context.Background(), cfg); err == nil && canResume {
				t.Fatal("missing native identity accepted")
			}
		})
	}
}
