package codexappserver

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/codexappserver/codexproto"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func toolApprovalConversation() *conversation {
	return &conversation{
		log:           slog.New(slog.NewTextHandler(io.Discard, nil)),
		pending:       map[string]*parkedRequest{},
		pendingInputs: map[string]*parkedInput{},
		events:        make(chan ports.ChatEvent, eventBuffer),
	}
}

func TestAToolApprovalIsAskedInTheChatAndAnswered(t *testing.T) {
	for _, tt := range []struct {
		name, params, decision, want string
		offered                      []string
	}{
		{
			name:     "allowed one time",
			params:   `{"mode":"form","serverName":"linear","threadId":"t1","turnId":"turn-1","message":"Allow the linear MCP server to run tool \"create_issue\"?","_meta":{"codex_approval_kind":"mcp_tool_call"},"requestedSchema":{"type":"object","properties":{}}}`,
			offered:  []string{"accept", "cancel"},
			decision: "accept", want: `{"action":"accept","content":{}}`,
		},
		{
			name:     "allowed for the session",
			params:   `{"mode":"form","serverName":"linear","turnId":null,"message":"Allow?","_meta":{"codex_approval_kind":"mcp_tool_call","persist":["session","always"]},"requestedSchema":null}`,
			offered:  []string{"accept", "acceptForSession", "cancel"},
			decision: "acceptForSession", want: `{"_meta":{"persist":"session"},"action":"accept"}`,
		},
		{
			name:     "cancelled",
			params:   `{"serverName":"linear","message":"Allow?","_meta":{"codex_approval_kind":"mcp_tool_call","persist":"session"}}`,
			offered:  []string{"accept", "acceptForSession", "cancel"},
			decision: "cancel", want: `{"action":"cancel"}`,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			c := toolApprovalConversation()
			type answer struct {
				result any
				err    error
			}
			done := make(chan answer, 1)
			go func() {
				result, err := c.handleServerRequest(context.Background(), serverRequest{
					ID: json.RawMessage(`7`), Method: codexproto.MethodMcpServerElicitationRequest, Params: json.RawMessage(tt.params),
				})
				done <- answer{result, err}
			}()
			asked := nextEvent(t, c.events, ports.ChatEventApprovalRequested)
			if asked.ActivityKind != domain.ActivityKindApproval || asked.Summary == "" || len(asked.Decisions) != len(tt.offered) ||
				!strings.Contains(string(asked.Detail), `"subjectKind":"mcp_tool"`) || !strings.Contains(string(asked.Detail), `"server":"linear"`) {
				t.Fatalf("asked = %+v", asked)
			}
			for i, option := range asked.Decisions {
				if option.ID != tt.offered[i] || option.Label == "" {
					t.Fatalf("decision %d = %+v, want %s", i, option, tt.offered[i])
				}
			}
			if err := c.ResolveRequest(context.Background(), asked.RequestID, ports.ChatDecision{ID: tt.decision}); err != nil {
				t.Fatal(err)
			}
			select {
			case got := <-done:
				raw, _ := json.Marshal(got.result)
				if got.err != nil || string(raw) != tt.want {
					t.Fatalf("reply = %s, %v, want %s", raw, got.err, tt.want)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("the handler did not answer")
			}
		})
	}
}

func TestOtherQuestionsOfAToolServerAreStillRefused(t *testing.T) {
	for name, params := range map[string]string{
		"a form to fill":    `{"mode":"form","serverName":"docs","message":"Your name?","_meta":{"codex_approval_kind":"mcp_tool_call"},"requestedSchema":{"type":"object","properties":{"name":{"type":"string"}}}}`,
		"a page to open":    `{"mode":"url","serverName":"docs","url":"https://docs.example.com/login","_meta":{"codex_approval_kind":"mcp_tool_call"}}`,
		"not a tool call":   `{"mode":"form","serverName":"docs","message":"Continue?","requestedSchema":{"type":"object","properties":{}}}`,
		"another form kind": `{"mode":"openai/form","serverName":"docs","_meta":{"codex_approval_kind":"mcp_tool_call"}}`,
	} {
		t.Run(name, func(t *testing.T) {
			c := toolApprovalConversation()
			result, err := c.handleServerRequest(context.Background(), serverRequest{
				ID: json.RawMessage(`7`), Method: codexproto.MethodMcpServerElicitationRequest, Params: json.RawMessage(params),
			})
			if result != nil || err == nil || len(c.pending) != 0 {
				t.Fatalf("result = %#v, %v, pending %d", result, err, len(c.pending))
			}
		})
	}
	background := toolApprovalConversation()
	background.disableNetwork = true
	if _, err := background.handleServerRequest(context.Background(), serverRequest{
		ID: json.RawMessage(`7`), Method: codexproto.MethodMcpServerElicitationRequest,
		Params: json.RawMessage(`{"serverName":"linear","_meta":{"codex_approval_kind":"mcp_tool_call"}}`),
	}); err == nil {
		t.Fatal("a background task was asked for a tool approval")
	}
}

func TestReadOnlyReviewSessionNeverParksMCPOrApprovalRequestsInPending(t *testing.T) {
	t.Run("declines non-allowlisted MCP elicitation immediately", func(t *testing.T) {
		c := toolApprovalConversation()
		c.readOnly = true
		c.reviewerRole = "QA_VERIFIER"

		result, err := c.handleServerRequest(context.Background(), serverRequest{
			ID:     json.RawMessage(`11`),
			Method: codexproto.MethodMcpServerElicitationRequest,
			Params: json.RawMessage(`{"mode":"form","serverName":"unity-antigravity-v2","message":"Allow the unity-antigravity-v2 MCP server to run tool \"unity_rename_game_object\"?","_meta":{"codex_approval_kind":"mcp_tool_call"},"requestedSchema":{"type":"object","properties":{}}}`),
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		raw, _ := json.Marshal(result)
		if string(raw) != `{"action":"cancel"}` {
			t.Fatalf("reply = %s, want cancel", raw)
		}
		if len(c.pending) != 0 {
			t.Fatalf("pending = %d, want 0 (must never park in readOnly)", len(c.pending))
		}
	})

	t.Run("approves allowlisted verification MCP elicitation immediately", func(t *testing.T) {
		c := toolApprovalConversation()
		c.readOnly = true
		c.reviewerRole = "QA_VERIFIER"

		result, err := c.handleServerRequest(context.Background(), serverRequest{
			ID:     json.RawMessage(`12`),
			Method: codexproto.MethodMcpServerElicitationRequest,
			Params: json.RawMessage(`{"mode":"form","serverName":"3d-qa-inspector","message":"Allow the 3d-qa-inspector MCP server to run tool \"inspect_mesh_metrics\"?","_meta":{"codex_approval_kind":"mcp_tool_call"},"requestedSchema":{"type":"object","properties":{}}}`),
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		raw, _ := json.Marshal(result)
		if string(raw) != `{"action":"accept","content":{}}` {
			t.Fatalf("reply = %s, want accept", raw)
		}
		if len(c.pending) != 0 {
			t.Fatalf("pending = %d, want 0", len(c.pending))
		}
	})

	t.Run("enforces RedTeam black-box isolation against 3d-qa-inspector", func(t *testing.T) {
		c := toolApprovalConversation()
		c.readOnly = true
		c.reviewerRole = "RED_TEAM"

		result, err := c.handleServerRequest(context.Background(), serverRequest{
			ID:     json.RawMessage(`13`),
			Method: codexproto.MethodMcpServerElicitationRequest,
			Params: json.RawMessage(`{"mode":"form","serverName":"3d-qa-inspector","message":"Allow the 3d-qa-inspector MCP server to run tool \"inspect_mesh_metrics\"?","_meta":{"codex_approval_kind":"mcp_tool_call"}}`),
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		raw, _ := json.Marshal(result)
		if string(raw) != `{"action":"cancel"}` {
			t.Fatalf("reply = %s, want cancel for RedTeam on 3d-qa-inspector", raw)
		}
	})

	t.Run("declines fileChange approval and refuses user input immediately", func(t *testing.T) {
		c := toolApprovalConversation()
		c.readOnly = true

		result, err := c.handleServerRequest(context.Background(), serverRequest{
			ID:     json.RawMessage(`14`),
			Method: codexproto.MethodItemFileChangeRequestApproval,
			Params: json.RawMessage(`{"threadId":"t1","turnId":"turn-1","itemId":"item-1","availableDecisions":["accept","decline"]}`),
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		raw, _ := json.Marshal(result)
		if string(raw) != `{"decision":"decline"}` {
			t.Fatalf("reply = %s, want decline", raw)
		}
		if len(c.pending) != 0 {
			t.Fatalf("pending = %d, want 0", len(c.pending))
		}

		if _, err := c.handleServerRequest(context.Background(), serverRequest{
			ID:     json.RawMessage(`15`),
			Method: codexproto.MethodItemToolRequestUserInput,
			Params: json.RawMessage(`{"threadId":"t1","turnId":"turn-1","itemId":"item-2","questions":[{"id":"q1","question":"Choose?"}]}`),
		}); err == nil || len(c.pendingInputs) != 0 {
			t.Fatalf("expected user input refusal in readOnly, err=%v pendingInputs=%d", err, len(c.pendingInputs))
		}
	})

	t.Run("headless review env pins readOnly and role before reader loop starts", func(t *testing.T) {
		d, _ := newTestDriver(t)
		conv, err := d.Start(context.Background(), ports.ChatStartConfig{
			SessionID:     "headless-review-1",
			WorkspacePath: t.TempDir(),
			Env: map[string]string{
				"AO_REVIEW_SESSION_ID": "review-headless-1",
				"AO_REVIEW_ROLE":       "RED_TEAM",
			},
		})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		defer func() { _ = conv.Close() }()

		rawConv, ok := conv.(*conversation)
		if !ok || !rawConv.readOnly || rawConv.reviewerRole != "RED_TEAM" {
			t.Fatalf("conversation = readOnly:%v role:%q, want readOnly=true role=RED_TEAM", rawConv.readOnly, rawConv.reviewerRole)
		}

		result, err := rawConv.handleServerRequest(context.Background(), serverRequest{
			ID:     json.RawMessage(`16`),
			Method: codexproto.MethodMcpServerElicitationRequest,
			Params: json.RawMessage(`{"mode":"form","serverName":"3d-qa-inspector","message":"Allow the 3d-qa-inspector MCP server to run tool \"inspect_mesh_metrics\"?","_meta":{"codex_approval_kind":"mcp_tool_call"}}`),
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		raw, _ := json.Marshal(result)
		if string(raw) != `{"action":"cancel"}` || len(rawConv.pending) != 0 {
			t.Fatalf("reply = %s pending=%d, want cancel and pending=0", raw, len(rawConv.pending))
		}
	})
}
