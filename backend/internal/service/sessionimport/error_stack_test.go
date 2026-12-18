package sessionimport

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors/errorstest"
)

// A transcript deleted after import fails the archive refresh with a stack
// recorded inside sessionimport.
func TestRefreshArchiveErrorCarriesOriginStack(t *testing.T) {
	root := t.TempDir()
	rec := domain.SessionRecord{ID: "import-1", Harness: domain.HarnessClaudeCode, Metadata: domain.SessionMetadata{
		NativeTranscriptPath: filepath.Join(root, "missing.jsonl"),
		ImportSource:         &domain.SessionImportSource{NativeID: "66666666-6666-4666-8666-666666666666", ConfigDir: root},
	}}
	err := New(&importStore{}, "", chatSupported).RefreshArchive(context.Background(), rec)
	errorstest.RequireOriginStack(t, err, "service/sessionimport")
}
