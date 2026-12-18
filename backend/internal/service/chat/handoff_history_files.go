package chat

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// handoffHistoryFiles points the next agent at the own history of each agent
// whose answers AO did not record in this session.
func (s *Service) handoffHistoryFiles(record domain.SessionRecord, turns []domain.HandoffTurn) []domain.HandoffHistoryFile {
	workspace := strings.TrimSpace(record.Metadata.WorkspacePath)
	home, _ := os.UserHomeDir()
	if workspace == "" || home == "" {
		return nil
	}
	answered, asked := map[domain.AgentHarness]bool{}, map[domain.AgentHarness]bool{}
	for _, turn := range turns {
		asked[turn.Harness] = true
		if strings.TrimSpace(turn.AgentResponse) != "" {
			answered[turn.Harness] = true
		}
	}
	sources := []struct {
		harness domain.AgentHarness
		paths   []string
		read    string
	}{
		{domain.HarnessAgy, agyConversation(home, record),
			"Binary: `strings <file>` shows the messages."},
	}
	var files []domain.HandoffHistoryFile
	for _, source := range sources {
		if answered[source.harness] {
			continue
		}
		for _, path := range source.paths {
			// A chat untouched since the session began is another session's.
			if info, err := os.Stat(path); err != nil || info.ModTime().Before(record.CreatedAt) {
				continue
			}
			files = append(files, domain.HandoffHistoryFile{Harness: source.harness, Path: path, Read: source.read, RequestsOnly: asked[source.harness]})
		}
	}
	return files
}

// agyConversation is the outgoing agy session's conversation store.
func agyConversation(home string, record domain.SessionRecord) []string {
	id := strings.TrimSpace(record.Metadata.AgentSessionID)
	if record.Harness != domain.HarnessAgy || id == "" || strings.ContainsAny(id, `/\`) {
		return nil
	}
	gemini := strings.TrimSpace(os.Getenv("GEMINI_HOME"))
	if gemini == "" {
		gemini = filepath.Join(home, ".gemini")
	}
	if path := filepath.Join(gemini, "antigravity-cli", "conversations", id+".db"); regularFile(path) {
		return []string{path}
	}
	return nil
}

func regularFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}
