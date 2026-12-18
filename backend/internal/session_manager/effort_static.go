package sessionmanager

import (
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// harnessTakesEffort reports whether a harness's launch takes an effort level
// in every mode.
func harnessTakesEffort(harness domain.AgentHarness) bool {
	switch harness {
	case domain.HarnessCodex, domain.HarnessClaudeCode:
		return true
	}
	return false
}

func harnessEffortUnsupportedError(harness domain.AgentHarness) error {
	return errors.Errorf("%w for harness %q: effort is only supported for codex and claude-code agents", ports.ErrUnsupportedEffort, harness)
}

// CheckEffortOffline refuses an explicit effort that no launch of harness can
// take, using only what is known without running the agent or reading its
// model catalog: a harness with no effort at all and a level no Claude model
// accepts. It returns an error wrapping ports.ErrUnsupportedEffort, the same
// one a spawn gives for these cases.
func CheckEffortOffline(harness domain.AgentHarness, effort string) error {
	effort = strings.TrimSpace(effort)
	if effort == "" || harness == "" {
		return nil
	}
	if !harnessTakesEffort(harness) {
		return harnessEffortUnsupportedError(harness)
	}
	if harness == domain.HarnessClaudeCode {
		if !containsString(claudeEffortLevels, effort) {
			return errors.Errorf("%w %q for harness %q: Claude Code levels are %s",
				ports.ErrUnsupportedEffort, effort, harness, strings.Join(claudeEffortLevels, ", "))
		}
	}
	return nil
}
