package httpd

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

// Restore and undo change files on this computer: the LAN listener does not know these routes.
func TestLANListener_HidesRestoreAndUndo(t *testing.T) {
	for _, path := range []string{
		"/api/v1/projects/p/harness-runs/b/nodes/n/restore",
		"/api/v1/projects/p/harness-runs/b/nodes/n/undo",
		"/api/v1/projects/p/harness-runs/b/nodes/n/restore/",
	} {
		require.True(t, isLANControlBlockedRequest(http.MethodPost, path), path)
	}
	require.False(t, isLANControlBlockedRequest(http.MethodGet, "/api/v1/projects/p/harness-dag"), "reading stays possible")
}

// The list of undone tasks names files of the Owner's folders: other devices do not get it, whatever they ask with.
func TestLANListener_HidesTheListOfUndoneTasks(t *testing.T) {
	for _, path := range []string{"/api/v1/projects/p/harness-task-undos", "/api/v1/projects/p/harness-task-undos/"} {
		require.True(t, isLANControlBlockedPath(path), path)
	}
	require.False(t, isLANControlBlockedPath("/api/v1/projects/p/harness-dag"), "reading stays possible")
	require.False(t, isLANControlBlockedPath("/api/v1/projects/harness-task-undos"), "a project of that name is not the list")
}
