//go:build !windows

package harnessloop

import (
	"os"
	"testing"

	"github.com/stretchr/testify/require"
)

func makeFolderLink(t *testing.T, target, link string) {
	t.Helper()
	require.NoError(t, os.Symlink(target, link))
}
