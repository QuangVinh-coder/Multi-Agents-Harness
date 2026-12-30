package connectors

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
)

// What the relay does with a call of a tool that takes the Harness token.
const (
	ToolCallToken   = "token"   // set the token of the live lease and pass the call on
	ToolCallForward = "forward" // pass the call on without the token
	ToolCallRefuse  = "refuse"  // do not run it: the task it belongs to is over
)

// ToolCallDecision answers one call of such a tool. Token is set only with
// ToolCallToken, Message only with ToolCallRefuse.
type ToolCallDecision struct {
	Action  string `json:"action"`
	Token   string `json:"token,omitempty"`
	Message string `json:"message,omitempty"`
}

// ServeToolCallDecision tells the relay of a session's command connector what
// to do with the call it holds right now. Only the session's own connector
// token opens it, and only for a command connector the session may use.
func (s *Service) ServeToolCallDecision(w http.ResponseWriter, r *http.Request, sessionID, key string, decide func(ctx context.Context, sessionID string) (ToolCallDecision, error)) {
	w.Header().Set("Cache-Control", "no-store")
	if rec, problem := s.admit(r, sessionID, key, TransportStdio); problem != "" {
		refuseAdmission(w, rec, problem)
		return
	}
	decision, err := decide(r.Context(), sessionID)
	if err != nil {
		slog.Default().Warn("no decision about a tool call", "session", sessionID, "connector", key, "error", err)
		http.Error(w, "the daemon could not read the state of this session", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(decision)
}
