package daemon

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// The user changes the vendor in the middle of a run. The settings file of the new vendor is no work of the run: Git does not
// show it, the scope check does not blame the worker for it, and the undo finds nothing to take back.
func TestTheSettingsOfAChangedVendorAreNoWorkOfTheRun(test *testing.T) {
	for vendor, target := range map[domain.AgentHarness]domain.AgentHarness{
		domain.HarnessClaudeCode: domain.HarnessAgy,
		domain.HarnessAgy:        domain.HarnessClaudeCode,
	} {
		test.Run(string(vendor)+" changes to "+string(target), func(test *testing.T) {
			shop := newChatShop(test, false)
			worker := shop.startWorker(test, vendor)
			statusBefore := shopGit(test, shop.folder, "status", "--porcelain", "-uall")
			_, treeBefore, captureError := harnessloop.CaptureWorktreeTreeSHAWithOptions(context.Background(), shop.folder, nil)
			if captureError != nil {
				test.Fatal(captureError)
			}
			shop.mustChangeVendor(test, worker.ID, target)
			if _, statError := os.Stat(filepath.Join(shop.folder, settingsFiles[target])); statError != nil {
				test.Fatalf("this sample proves nothing, the settings of %s are missing: %v", target, statError)
			}
			if status := shopGit(test, shop.folder, "status", "--porcelain", "-uall"); status != statusBefore {
				test.Errorf("git status shows files of the app:\n%s", status)
			}
			scope, scopeError := harnessloop.EnforceWorktreeScopeAgainstTreeWithOptions(
				context.Background(), shop.folder, treeBefore, "index.js", harnessloop.DiffScopeOptions{})
			if scopeError != nil {
				test.Errorf("the worker is blamed for %v: %v", scope.ViolatingFiles, scopeError)
			}
			_, treeAfter, captureError := harnessloop.CaptureWorktreeTreeSHAWithOptions(context.Background(), shop.folder, nil)
			if captureError != nil || treeAfter != treeBefore {
				test.Errorf("the undo of the run would take something back: %s became %s (%v)", treeBefore, treeAfter, captureError)
			}
		})
	}
}

// launchCheckOf keeps the check that the app gives to its drivers.
type launchCheckOf struct{ check ports.ChatLaunchCheck }

func (drivers *launchCheckOf) SetLaunchCheck(check ports.ChatLaunchCheck) { drivers.check = check }

// A daemon whose parts do not fit together must not run without the check. It stops with a reason.
func TestTheDaemonDoesNotRunWithoutTheCheckOfItsChats(test *testing.T) {
	drivers := &launchCheckOf{}
	connectError := connectLaunchCheck(drivers, struct{}{})
	if connectError == nil || drivers.check != nil {
		test.Fatal("a session manager without the check was accepted")
	}
	shop := newChatShop(test, false)
	if connectError = connectLaunchCheck(drivers, shop.sessions); connectError != nil || drivers.check == nil {
		test.Fatalf("the session manager of the app was not accepted: %v", connectError)
	}
}
