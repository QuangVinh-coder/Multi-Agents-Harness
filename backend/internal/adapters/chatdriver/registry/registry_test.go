package registry

import (
	"errors"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// What the daemon ships, stated once.
//
// Registration is the whole capability gate — a harness with no driver here cannot
// run chat mode — so the shipped set is a release decision, not an implementation
// detail. Codex uses its native app-server; Claude Code and Agy use the reusable
// ACP transport.
func TestShippedChatDrivers(t *testing.T) {
	r := Build(nil, nil)

	want := []domain.AgentHarness{
		domain.HarnessCodex,
		domain.HarnessClaudeCode,
		domain.HarnessAgy,
	}
	if len(r.Harnesses()) != len(want) {
		t.Fatalf("Harnesses() count = %d, want %d (%v)", len(r.Harnesses()), len(want), r.Harnesses())
	}
	for _, harness := range want {
		if !r.SupportsChat(harness) {
			t.Errorf("%s has no chat driver", harness)
		}
		if _, err := r.Driver(harness); err != nil {
			t.Errorf("resolving the %s driver: %v", harness, err)
		}
	}

	// Any other harness must be refused with ErrChatUnsupported.
	for _, harness := range []domain.AgentHarness{
		domain.HarnessFake,
		"definitely-not-an-agent",
	} {
		if _, err := r.Driver(harness); err == nil {
			t.Errorf("%s resolved a chat driver", harness)
		} else if !errors.Is(err, ports.ErrChatUnsupported) {
			t.Errorf("%s refused with %v, want ErrChatUnsupported so callers can branch", harness, err)
		}
	}
}
