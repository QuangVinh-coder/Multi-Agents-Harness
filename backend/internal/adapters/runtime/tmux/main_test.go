package tmux

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/testenv"
)

func TestMain(tests *testing.M) {
	testenv.ClearSession()
	os.Exit(runWithOwnDataFolder(tests))
}

// runWithOwnDataFolder runs all tests of this package with a temporary folder as the data folder of the app and returns their exit
// code. Before a terminal starts, its environment, saved keys included, is written into the data folder.
//
// WARNING: do not start the tests without this folder. A test that names no folder of its own would then write into ~/.ao, the real
// data of the person who runs the tests.
func runWithOwnDataFolder(tests *testing.M) int {
	dataFolder, createError := os.MkdirTemp("", "ao-tmux-test-data")
	if createError != nil {
		fmt.Fprintln(os.Stderr, "no test was run, because the tests have no data folder of their own:", createError)
		return 1
	}
	defer func() { _ = os.RemoveAll(dataFolder) }()
	if setError := os.Setenv("AO_DATA_DIR", dataFolder); setError != nil {
		fmt.Fprintln(os.Stderr, "no test was run, because the tests have no data folder of their own:", setError)
		return 1
	}
	return tests.Run()
}

// A terminal that gets no folder from its test must not write into the real data of the person who runs the tests.
func TestTheseTestsStayOutOfTheRealDataFolder(test *testing.T) {
	home, homeError := os.UserHomeDir()
	if homeError != nil {
		test.Fatal(homeError)
	}
	folder, folderError := New(Options{}).launchEnvDir(ports.RuntimeConfig{})
	if folderError != nil {
		test.Fatal(folderError)
	}
	if strings.HasPrefix(folder, filepath.Join(home, ".ao")+string(filepath.Separator)) {
		test.Fatalf("the environment of a terminal would be written into %s", folder)
	}
}
