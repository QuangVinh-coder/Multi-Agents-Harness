package agentauth

import (
	"context"

	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apierr"
)

// catalogKeyMethod is the login method for a key whose provider the user
// picks from the harness's own provider catalog.
const catalogKeyMethod = "provider_key"

// CatalogProvider is one provider from a harness's own catalog that AO can
// configure with a key alone. Providers that also need a region, account,
// or endpoint stay with the harness's native sign-in.
type CatalogProvider struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Env is the first environment variable the harness reads for the key.
	Env    string `json:"env,omitempty"`
	Models int    `json:"models"`
}

// CatalogProviders lists the key-only providers in agentID's own catalog.
func (s *Service) CatalogProviders(_ context.Context, agentID string) ([]CatalogProvider, error) {
	if _, ok := planByAgentID[agentID]; !ok {
		return nil, apierr.Invalid("AGENT_AUTH_TARGET_UNKNOWN", "Unknown agent authentication target.", nil)
	}
	return nil, apierr.NotFound("AGENT_AUTH_CATALOG_UNAVAILABLE", "This harness has no provider catalog on this device. Run it once, or use its native sign-in.")
}

// CatalogModels lists the model IDs agentID's catalog offers for providerID.
func (s *Service) CatalogModels(_ context.Context, _ string, _ string) ([]string, error) {
	return nil, apierr.NotFound("AGENT_AUTH_CATALOG_UNAVAILABLE", "This harness has no provider catalog on this device.")
}
