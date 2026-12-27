package integration

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/runtime/conpty"
	"github.com/aoagents/agent-orchestrator/backend/internal/cli"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// The app starts its own program file again for each chat, for each terminal, and for its daemon. In a test this file is the test
// program, which would run all its tests again, and each of them would start the next one until the memory of the computer is full.
// So each of the three starts has to refuse it.
//
// WARNING: never call process.AllowTestSelfExec in this package, otherwise these starts are no longer refused here. If one of them
// loses its refusal, the process that it starts ends at once in TestMain (main_test.go) and runs no test.
func TestNoTestProgramStartsItselfForAChatATerminalOrTheDaemon(test *testing.T) {
	// patience is much more than a refused start needs, which starts nothing.
	const patience = 30 * time.Second
	starts := map[string]func(startContext context.Context, folder string) error{
		"chat-host": func(startContext context.Context, folder string) error {
			_, startError := persistenthost.ConnectOrStart(startContext, persistenthost.Config{
				SessionID: "shop-1", DataDir: folder, Workdir: folder, Env: os.Environ(), Argv: []string{"agent"},
			})
			return startError
		},
		"pty-host": func(startContext context.Context, folder string) error {
			terminals := conpty.New(conpty.Options{RunFilePath: filepath.Join(folder, "running.json")})
			_, startError := terminals.Create(startContext, ports.RuntimeConfig{SessionID: "shop-1", WorkspacePath: folder, Argv: []string{"agent"}})
			return startError
		},
		"daemon": func(startContext context.Context, _ string) error {
			var output bytes.Buffer
			command := cli.NewRootCommand(cli.Deps{Out: &output, Err: &output})
			command.SetArgs([]string{"serve", "--json", "--timeout", patience.String()})
			return command.ExecuteContext(startContext)
		},
	}
	for role, start := range starts {
		test.Run(role, func(test *testing.T) {
			folder := test.TempDir()
			// Nothing here may reach the data of the person who runs this test.
			for name, value := range map[string]string{
				"AO_DATA_DIR": folder, "AO_RUN_FILE": filepath.Join(folder, "running.json"), "HOME": folder, "USERPROFILE": folder,
				"AO_TELEMETRY_REMOTE": "off",
			} {
				test.Setenv(name, value)
			}
			startContext, cancel := context.WithTimeout(context.Background(), patience)
			defer cancel()
			startError := start(startContext, folder)
			if startError == nil || !strings.Contains(startError.Error(), `process.AllowTestSelfExec("`+role+`")`) {
				test.Errorf("the start was not refused, it ended with: %v", startError)
			}
		})
	}
}
