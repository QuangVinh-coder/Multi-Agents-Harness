package agentauth

import (
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/providerkeys"
)

var publishProviderKey = providerkeys.Publish

// deviceSupported reports that publishProviderKey can reach programs started
// outside AO on this platform.
var deviceSupported = providerkeys.DeviceSupported

// Environment methods are deliberately per harness. A key is offered only
// where that CLI has a documented environment credential source. The same
// provider key is device-wide for AO-launched sessions, regardless of project.
var providerEnvironment = map[string][]LoginMethod{
	"claude-code": {{"env_ANTHROPIC_API_KEY", "Anthropic API key", true}},
}

func environmentMethod(agentID, method string) (string, bool) {
	for _, candidate := range providerEnvironment[agentID] {
		if candidate.ID == method {
			return strings.TrimPrefix(method, "env_"), true
		}
	}
	return "", false
}
