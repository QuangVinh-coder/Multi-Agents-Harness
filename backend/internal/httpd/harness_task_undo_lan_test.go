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
