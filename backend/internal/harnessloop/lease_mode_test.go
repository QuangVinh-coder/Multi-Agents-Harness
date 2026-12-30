package harnessloop

import (
	"context"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// TestLeaseModeIn covers the signed file without which the Unity bridge obeys no AI. The stored setting says "copies" in every
// case, as it does in most projects that an older version made.
func TestLeaseModeIn(test *testing.T) {
	onWorkBranch := initV2TestRepo(test, "work", map[string]string{"Assets/Player.cs": "class Player {}\n"})
	onMain := initV2TestRepo(test, "main", map[string]string{"Assets/Player.cs": "class Player {}\n"})
	const unity, generic = store.HarnessVerificationProfileUnity3DStudio, store.HarnessVerificationProfileGeneric
	const withLease, asStored = store.HarnessWorkspaceModeInPlaceBranchLease, store.HarnessWorkspaceModeWorktree
	cases := map[string]struct {
		profile     string
		projectPath string
		folder      string
		wanted      string
	}{
		"a Unity task in the project folder":     {profile: unity, projectPath: onWorkBranch, folder: onWorkBranch, wanted: withLease},
		"a Unity task in a copy":                 {profile: unity, projectPath: onMain, folder: onWorkBranch, wanted: asStored},
		"a project without Unity":                {profile: generic, projectPath: onWorkBranch, folder: onWorkBranch, wanted: asStored},
		"a Unity project where main is open now": {profile: unity, projectPath: onMain, folder: onMain, wanted: asStored},
	}
	for name, task := range cases {
		test.Run(name, func(test *testing.T) {
			policy := store.HarnessProjectPolicy{WorkspaceMode: asStored, VerificationProfile: task.profile}
			mode := LeaseModeIn(context.Background(), domain.ProjectRecord{Path: task.projectPath}, task.folder, policy)
			if mode != task.wanted {
				test.Errorf("the task holds its folder with %s, want %s", mode, task.wanted)
			}
		})
	}
}
