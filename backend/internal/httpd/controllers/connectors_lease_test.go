package controllers_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/httpd"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
)

// leaseConnectors answers the lease route and nothing else.
type leaseConnectors struct {
	controllers.ConnectorService
	asked []string
}

func (l *leaseConnectors) ServeLease(w http.ResponseWriter, _ *http.Request, sessionID, key string) {
	l.asked = append(l.asked, sessionID+" "+key)
	w.WriteHeader(http.StatusOK)
}

func TestToolLeaseRouteAnswersOnLoopbackOnly(t *testing.T) {
	const path = "/mcp/s/ao-1/connectors/blender/lease"
	svc := &leaseConnectors{}
	router := chi.NewRouter()
	(&controllers.ConnectorsController{Svc: svc}).RegisterRoot(router)
	ask := func(method string, lan bool) int {
		request := httptest.NewRequest(method, path, http.NoBody)
		if lan {
			request = request.WithContext(requestscope.WithLAN(request.Context()))
		}
		answer := httptest.NewRecorder()
		router.ServeHTTP(answer, request)
		return answer.Code
	}
	if status := ask(http.MethodGet, false); status != http.StatusOK || len(svc.asked) != 1 || svc.asked[0] != "ao-1 blender" {
		t.Fatalf("on loopback: %d, asked %v", status, svc.asked)
	}
	if status := ask(http.MethodGet, true); status != http.StatusNotFound || len(svc.asked) != 1 {
		t.Fatalf("on the remote listener: %d, asked %v", status, svc.asked)
	}
	if status := ask(http.MethodPost, false); status != http.StatusMethodNotAllowed {
		t.Fatalf("POST: %d", status)
	}
	// The remote listener stops the path before any route sees it.
	if !httpd.IsLANControlBlockedPathForTest(path) {
		t.Fatalf("%s must not answer on the remote listener", path)
	}
	// Without a service that knows the leases the relay gets no answer to act on.
	bare := chi.NewRouter()
	(&controllers.ConnectorsController{}).RegisterRoot(bare)
	answer := httptest.NewRecorder()
	bare.ServeHTTP(answer, httptest.NewRequest(http.MethodGet, path, http.NoBody))
	if answer.Code != http.StatusNotFound {
		t.Fatalf("without a service: %d", answer.Code)
	}
}

// The daemon's own server mounts the route: a stranger is turned away by the
// real connector service, not by a missing route.
func TestToolLeaseRouteNeedsAServiceThatKnowsTheLeases(t *testing.T) {
	srv := newConnectorTestServer(t, false)
	if status, body := connectorCall(t, srv, http.MethodGet, "/mcp/s/ao-1/connectors/paper/lease", ""); status != http.StatusNotFound {
		t.Fatalf("a connector service without leases = %d %s", status, body)
	}
}
