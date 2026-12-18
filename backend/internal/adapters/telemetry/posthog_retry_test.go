package telemetry

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func activeEvent() ports.TelemetryEvent {
	return ports.TelemetryEvent{
		Name:       "ao.app.active",
		Source:     "cli",
		OccurredAt: time.Unix(0, 0).UTC(),
		Payload:    map[string]any{"channel": "cli", "actor_type": "user"},
	}
}

func TestPostHogSinkZeroNetworkCallsOnEmitAndSend(t *testing.T) {
	var attempts atomic.Int32
	sink, err := NewPostHogSink(t.TempDir(), "phc_test", "https://example.test", "", "", roundTripClient(func(_ *http.Request) (*http.Response, error) {
		attempts.Add(1)
		return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}, nil
	}), nil)
	if err != nil {
		t.Fatalf("NewPostHogSink: %v", err)
	}
	sink.Emit(context.Background(), activeEvent())
	sink.send(context.Background(), activeEvent())
	if err := sink.Close(context.Background()); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if got := attempts.Load(); got != 0 {
		t.Fatalf("attempts = %d, want 0 (outbound PostHog HTTP upload is disabled)", got)
	}
}
