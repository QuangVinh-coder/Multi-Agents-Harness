package daemon

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func inTerminal(config *ports.SpawnConfig) {
	config.Async, config.RequestedMode = false, domain.SessionModeTUI
}

// shows puts on record what the terminal of a worker shows now, as the hooks of the agent do.
func (fixture *shopFixture) shows(test *testing.T, sessionID domain.SessionID, state domain.ActivityState) {
	test.Helper()
	session := fixture.stored(test, sessionID)
	session.Activity = domain.Activity{State: state, LastActivityAt: time.Now().UTC()}
	if saveError := fixture.store.UpdateSession(context.Background(), session); saveError != nil {
		test.Fatal(saveError)
	}
}

func (fixture *shopFixture) hasTerminal(test *testing.T, sessionID domain.SessionID) bool {
	test.Helper()
	return fixture.stored(test, sessionID).Metadata.RuntimeHandleID != ""
}

func TestProjectFolder_ATerminalTaskKeepsTheFolderUntilItsFirstTurnHasEnded(test *testing.T) {
	endings := map[string]func(test *testing.T, fixture *shopFixture, first domain.SessionID){
		"the agent has worked and rests now": func(test *testing.T, fixture *shopFixture, first domain.SessionID) {
			fixture.shows(test, first, domain.ActivityIdle)
		},
		"the agent has ended": func(test *testing.T, fixture *shopFixture, first domain.SessionID) {
			fixture.shows(test, first, domain.ActivityExited)
		},
		"the user closed the task": func(test *testing.T, fixture *shopFixture, first domain.SessionID) {
			if _, killError := fixture.sessions.Kill(context.Background(), first); killError != nil {
				test.Fatal(killError)
			}
		},
	}
	for name, end := range endings {
		test.Run(name, func(test *testing.T) {
			fixture := newShopFixture(test)
			first := fixture.mustFile(test, "first", inTerminal)
			if !sameFolder(fixture.stored(test, first.ID).Metadata.WorkspacePath, fixture.folder) {
				test.Fatalf("the terminal stands in %q", fixture.stored(test, first.ID).Metadata.WorkspacePath)
			}
			fixture.shows(test, first.ID, domain.ActivityActive)

			second := fixture.mustFile(test, "second", inTerminal)
			waitUntil(test, "the second task waits", func() bool { return waitingNameOf(fixture.stored(test, second.ID)) == "first" })
			time.Sleep(shopQuiet)
			if fixture.hasTerminal(test, second.ID) {
				test.Fatal("two terminals work in the folder at the same time")
			}

			end(test, fixture, first.ID)
			waitUntil(test, "the second terminal opens", func() bool { return fixture.hasTerminal(test, second.ID) })
			if state := fixture.stored(test, second.ID).ProvisionState; state == domain.SessionProvisionFailed {
				test.Errorf("the second task failed: %s", fixture.stored(test, second.ID).ProvisionError)
			}
		})
	}
}

func TestProjectFolder_ATerminalThatWaitsForTheUserDoesNotGiveTheFolderAway(test *testing.T) {
	fixture := newShopFixture(test)
	first := fixture.mustFile(test, "first", inTerminal)
	fixture.shows(test, first.ID, domain.ActivityActive)
	second := fixture.mustFile(test, "second", inTerminal)
	waitUntil(test, "the second task waits", func() bool { return waitingNameOf(fixture.stored(test, second.ID)) == "first" })

	fixture.shows(test, first.ID, domain.ActivityWaitingInput) // its turn is open: it asks something
	time.Sleep(shopQuiet)
	if fixture.hasTerminal(test, second.ID) {
		test.Fatal("the second task started in the middle of the first one's turn")
	}
}

func TestProjectFolder_TheFirstMessageSaysWhereATerminalWorks(test *testing.T) {
	fixture := newShopFixture(test)
	session := fixture.mustFile(test, "price list", inTerminal)
	command := strings.Join(fixture.runtime.lastCfg.Argv, "\n")
	for _, part := range []string{
		"do price list", "You work directly in the project folder `", "on the checked-out branch `work`",
		"It holds 2 older uncommitted files", "Create and change files only inside this folder.",
	} {
		if !strings.Contains(command, part) {
			test.Errorf("the first message of %s does not say %q:\n%s", session.ID, part, command)
		}
	}
}
