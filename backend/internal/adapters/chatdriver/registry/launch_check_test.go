package registry

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

const (
	// chatHostCommand is the first argument of the background process that a chat driver starts for its vendor's program.
	chatHostCommand = "chat-host"
	// refusedChatHostExitCode ends such a process of this test. Nobody reads it.
	refusedChatHostExitCode = 2
	// startLimit is much more than a refused start needs, which starts nothing.
	startLimit = 10 * time.Second
)

// TestMain ends this program at once when a chat driver has started it as the background process of a chat.
//
// WARNING: do not remove this, and do not call process.AllowTestSelfExec in this package. A driver starts that process from its own
// program file, and in a test this is the test itself. When a driver has lost its check, which is what the test below looks for,
// process.RefuseTestSelfExec refuses the start, and this function is the second stop behind it. Without both, the process would run
// all tests again, and each of them would start more such processes. They do not end with the test: within minutes they fill the
// memory of the computer.
func TestMain(tests *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == chatHostCommand {
		os.Exit(refusedChatHostExitCode)
	}
	os.Exit(tests.Run())
}

// installNoRealAgent puts programs with the names of the agents first on the search path. A test that starts one by mistake
// then starts a program that does nothing, and never an agent that costs the user something.
func installNoRealAgent(test *testing.T) {
	test.Helper()
	folder := test.TempDir()
	for _, name := range []string{"codex", "claude", "agy", "node"} {
		fileName, content := name, "#!/bin/sh\nexit 1\n"
		if runtime.GOOS == "windows" {
			fileName, content = name+".cmd", "@exit /b 1\r\n"
		}
		if writeError := os.WriteFile(filepath.Join(folder, fileName), []byte(content), 0o755); writeError != nil {
			test.Fatal(writeError)
		}
	}
	test.Setenv("PATH", folder+string(os.PathListSeparator)+os.Getenv("PATH"))
}

// Each driver that the app ships asks before it starts its program. Until the app has connected the check, no agent starts.
func TestEveryShippedDriverAsksBeforeItStartsAnAgent(test *testing.T) {
	installNoRealAgent(test)
	registry := Build(nil, nil)
	for _, harness := range registry.Harnesses() {
		driver, driverError := registry.Driver(harness)
		if driverError != nil {
			test.Fatal(driverError)
		}
		start := func() error {
			startContext, cancel := context.WithTimeout(context.Background(), startLimit)
			defer cancel()
			chat, startError := driver.Start(startContext, ports.ChatStartConfig{
				SessionID: "shop-1", DataDir: test.TempDir(), WorkspacePath: test.TempDir(), Env: map[string]string{"PATH": os.Getenv("PATH")},
			})
			if startError == nil {
				_ = chat.Close()
			}
			return startError
		}
		startError := start()
		if startError == nil || !strings.Contains(startError.Error(), "this app has no check") {
			test.Errorf("%s: a start without a connected check ended with: %v", harness, startError)
		}

		var asked []ports.ChatLaunch
		registry.SetLaunchCheck(func(_ context.Context, launch ports.ChatLaunch) (map[string]string, error) {
			asked = append(asked, launch)
			return nil, errors.New("refused by the check of the app")
		})
		startError = start()
		if startError == nil || !strings.Contains(startError.Error(), "refused by the check of the app") {
			test.Errorf("%s: a start that the check refused ended with: %v", harness, startError)
		}
		isAboutTheDriver := func(launch ports.ChatLaunch) bool { return launch.Harness == harness && launch.SessionID == "shop-1" }
		if len(asked) != 1 || !slices.ContainsFunc(asked, isAboutTheDriver) {
			test.Errorf("%s: the check was asked about %+v", harness, asked)
		}
		registry.SetLaunchCheck(refuseLaunch)
	}
}
