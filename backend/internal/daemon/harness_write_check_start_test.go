package daemon

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/agentlaunch"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// preparedProgram is the program "ao" that the agents of the workers ask before each write. A test can take it away.
type preparedProgram struct {
	folder string
	path   string
}

// prepareProgram does what the daemon does when it starts under another name than "ao", like the program of this test.
func prepareProgram(test *testing.T) *preparedProgram {
	test.Helper()
	program := &preparedProgram{folder: test.TempDir()}
	test.Cleanup(func() { program.forget(test) })
	program.bringBack(test)
	return program
}

func (program *preparedProgram) forget(test *testing.T) {
	test.Helper()
	if forgetError := agentlaunch.UseStableExecutable(program.folder, func(string) string { return "" }); forgetError != nil {
		test.Error(forgetError)
	}
}

func (program *preparedProgram) bringBack(test *testing.T) {
	test.Helper()
	program.forget(test)
	if prepareError := agentlaunch.UseProgramNamedAO(program.folder); prepareError != nil {
		test.Fatal(prepareError)
	}
	path, programError := agentlaunch.Executable()
	if programError != nil || !strings.HasPrefix(path, program.folder) {
		test.Fatalf("the sessions run %q (%v), want a program in %s", path, programError, program.folder)
	}
	program.path = path
}

func (program *preparedProgram) takeAway(test *testing.T) {
	test.Helper()
	if removeError := os.Remove(program.path); removeError != nil {
		test.Fatal(removeError)
	}
}

func (program *preparedProgram) wantReason(test *testing.T, reason string) {
	test.Helper()
	if !strings.Contains(reason, "could not check where it writes") || !strings.Contains(reason, program.path) {
		test.Errorf("the reason is %q, want one that names the missing program %s", reason, program.path)
	}
}

// When the program disappears while the daemon runs, the daemon must refuse every start and resume of a worker, in a chat and in
// the terminal.
func TestProjectFolder_NoWorkerStartsWithoutTheProgramThatChecksItsWrites(test *testing.T) {
	for name, change := range map[string]func(config *ports.SpawnConfig){
		"chat":     func(config *ports.SpawnConfig) { config.Async = false },
		"terminal": inTerminal,
	} {
		test.Run(name, func(test *testing.T) {
			program := prepareProgram(test)
			fixture := newShopFixture(test)
			program.takeAway(test)
			_, spawnError := fixture.file(test, "price list", change)
			if spawnError == nil {
				test.Fatal("the worker was started although nobody can check its writes")
			}
			program.wantReason(test, spawnError.Error())

			program.bringBack(test)
			task := fixture.mustFile(test, "price list", change)
			if _, killError := fixture.sessions.Kill(context.Background(), task.ID); killError != nil {
				test.Fatal(killError)
			}
			program.takeAway(test)
			if _, restoreError := fixture.service.Restore(context.Background(), task.ID); restoreError == nil || !strings.Contains(restoreError.Error(), "write check") {
				test.Errorf("the resume of the worker answers %v, want a refusal that names the write check", restoreError)
			}
			program.bringBack(test)
			if _, restoreError := fixture.service.Restore(context.Background(), task.ID); restoreError != nil {
				test.Errorf("a worker with a working check does not resume: %v", restoreError)
			}
		})
	}
}

// The start of a task from the board fails after the screen has its answer, so the reason has to stand on the task.
func TestProjectFolder_ATaskOnTheBoardShowsWhyItsWorkerDidNotStart(test *testing.T) {
	program := prepareProgram(test)
	fixture := newShopFixture(test)
	program.takeAway(test)
	task := fixture.mustFile(test, "price list", nil)
	waitUntil(test, "the start has failed", func() bool {
		return fixture.stored(test, task.ID).ProvisionState == domain.SessionProvisionFailed
	})
	program.wantReason(test, fixture.stored(test, task.ID).ProvisionError)
	if fixture.workers.hasBegun(task.ID) || len(fixture.workers.environmentsOf(task.ID)) != 0 {
		test.Error("the worker was started although nobody can check its writes")
	}
}
