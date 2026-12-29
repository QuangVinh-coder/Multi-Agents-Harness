package e2e_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	acpsdk "github.com/coder/acp-go-sdk"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/claudecode"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/agyacp"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type fixtureProvenance struct {
	Source        string `json:"source"`
	Vendor        string `json:"vendor"`
	Model         string `json:"model"`
	RecordedAt    string `json:"recordedAt"`
	RedactionNote string `json:"redactionNote"`
}

type agyRecordingFixture struct {
	Provenance   fixtureProvenance `json:"provenance"`
	Conversation struct {
		TurnID      string `json:"turnId"`
		State       string `json:"state"`
		UserMessage struct {
			Role           string `json:"role"`
			ProviderItemID string `json:"providerItemId"`
		} `json:"userMessage"`
		Activities []struct {
			ToolKind string         `json:"toolKind"`
			Summary  string         `json:"summary"`
			Input    map[string]any `json:"input"`
		} `json:"activities"`
		AssistantMessage struct {
			Text string `json:"text"`
		} `json:"assistantMessage"`
	} `json:"conversation"`
	PermissionCases []struct {
		Name             string         `json:"name"`
		Role             string         `json:"role"`
		Kind             string         `json:"kind"`
		Title            string         `json:"title"`
		Meta             map[string]any `json:"meta"`
		RawInput         map[string]any `json:"rawInput"`
		ExpectedDecision string         `json:"expectedDecision"`
	} `json:"permissionCases"`
}

type codexHelperTurnFixture struct {
	Provenance fixtureProvenance `json:"provenance"`
	MainTurn   struct {
		TurnID                  string `json:"turnId"`
		ProviderTurnID          string `json:"providerTurnId"`
		UserMessageID           string `json:"userMessageId"`
		ClientMessageID         string `json:"clientMessageId"`
		Prompt                  string `json:"prompt"`
		AssistantMessageID      string `json:"assistantMessageId"`
		AssistantProviderItemID string `json:"assistantProviderItemId"`
		AssistantText           string `json:"assistantText"`
	} `json:"mainTurn"`
	AdoptedHelperTurn struct {
		TurnID                  string `json:"turnId"`
		ProviderTurnID          string `json:"providerTurnId"`
		UserMessageID           string `json:"userMessageId"`
		UserProviderItemID      string `json:"userProviderItemId"`
		Prompt                  string `json:"prompt"`
		AssistantMessageID      string `json:"assistantMessageId"`
		AssistantProviderItemID string `json:"assistantProviderItemId"`
		AssistantText           string `json:"assistantText"`
	} `json:"adoptedHelperTurn"`
}

type claudeCodeReviewerFixture struct {
	Provenance        fixtureProvenance `json:"provenance"`
	ReviewerMCPChecks []struct {
		Name            string         `json:"name"`
		Role            string         `json:"role"`
		Title           string         `json:"title"`
		Meta            map[string]any `json:"meta"`
		ExpectedAllowed bool           `json:"expectedAllowed"`
	} `json:"reviewerMCPChecks"`
	FallbackContract struct {
		ContractID         string                             `json:"contractId"`
		NormalizedBrief    string                             `json:"normalizedBrief"`
		AcceptanceCriteria []store.HarnessAcceptanceCriterion `json:"acceptanceCriteria"`
	} `json:"fallbackContract"`
}

func loadPipelineFixture[T any](test *testing.T, filename string) T {
	test.Helper()
	rawBytes, readError := os.ReadFile(filepath.Join("testdata", filename))
	require.NoError(test, readError)
	var decoded T
	require.NoError(test, json.Unmarshal(rawBytes, &decoded))
	return decoded
}

// runPipelineFixtureChecks replays redacted vendor fixtures against the real
// permission policies and SQLite turn queries so reverting any single boundary
// fix breaks the standing end-to-end suite.
func runPipelineFixtureChecks(test *testing.T) {
	test.Run("agy real recording MCP policy", func(test *testing.T) {
		fixture := loadPipelineFixture[agyRecordingFixture](test, "agy_readonly_mcp_recording.json")
		require.Equal(test, "real_recording", fixture.Provenance.Source)
		require.Equal(test, "agy", fixture.Provenance.Vendor)
		require.Equal(test, "gemini-helium-medium", fixture.Provenance.Model)
		require.NotEmpty(test, fixture.Provenance.RecordedAt)
		require.NotEmpty(test, fixture.Provenance.RedactionNote)
		require.Equal(test, "user", fixture.Conversation.UserMessage.Role)
		require.Empty(test, fixture.Conversation.UserMessage.ProviderItemID)
		require.GreaterOrEqual(test, len(fixture.Conversation.Activities), 2)
		require.Equal(test, "execute", fixture.Conversation.Activities[1].ToolKind)
		require.Equal(test, "MCP Tool capabilities", fixture.Conversation.Activities[1].Summary)
		require.NotEmpty(test, fixture.PermissionCases)

		options := []acpsdk.PermissionOption{
			{OptionId: "allow", Kind: acpsdk.PermissionOptionKindAllowOnce},
			{OptionId: "reject", Kind: acpsdk.PermissionOptionKindRejectOnce},
		}
		for _, permissionCase := range fixture.PermissionCases {
			policy := agyacp.ReviewerPermissionPolicyWithRoleAndRoot("worker-fixture", permissionCase.Role, "")
			kind := acpsdk.ToolKind(permissionCase.Kind)
			title := permissionCase.Title
			decision, answered := policy(ports.PermissionModeAuto, acpsdk.RequestPermissionRequest{
				Options: options,
				ToolCall: acpsdk.ToolCallUpdate{
					Kind:     &kind,
					Title:    &title,
					Meta:     permissionCase.Meta,
					RawInput: permissionCase.RawInput,
				},
			})
			require.True(test, answered, permissionCase.Name)
			require.Equal(test, permissionCase.ExpectedDecision, string(decision), permissionCase.Name)
		}
	})

	test.Run("codex protocol shape helper turn isolation", func(test *testing.T) {
		fixture := loadPipelineFixture[codexHelperTurnFixture](test, "codex_helper_turn_protocol_shape.json")
		require.Equal(test, "protocol_shape", fixture.Provenance.Source)
		require.Equal(test, "codex", fixture.Provenance.Vendor)
		require.True(test, strings.HasPrefix(fixture.Provenance.RecordedAt, "not_recorded_yet"))

		project, _ := newPipeline(test)
		requestContext := test.Context()
		now := time.Now().UTC().Truncate(time.Second)
		session, sessionError := project.store.CreateSession(requestContext, domain.SessionRecord{
			ProjectID: fullAutoProjectID,
			Kind:      domain.KindWorker,
			Harness:   domain.HarnessCodex,
			Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
			Metadata:  domain.SessionMetadata{Branch: "work", WorkspacePath: project.folder},
			CreatedAt: now,
			UpdatedAt: now,
		})
		require.NoError(test, sessionError)
		conversation, convError := project.store.CreateConversation(requestContext, "conv-codex-fixture", domain.ConversationScopeSession, fullAutoProjectID, session.ID, now)
		require.NoError(test, convError)

		created, appendError := project.store.AppendUserMessage(requestContext, conversation.ID, session.ID, "gen-1", domain.ConversationMessage{
			ID:              fixture.MainTurn.UserMessageID,
			Origin:          domain.MessageOriginHuman,
			Text:            fixture.MainTurn.Prompt,
			ClientMessageID: fixture.MainTurn.ClientMessageID,
		}, fixture.MainTurn.TurnID, now.Add(time.Second))
		require.NoError(test, appendError)
		require.True(test, created)
		require.NoError(test, project.store.BindTurnToProvider(requestContext, fixture.MainTurn.TurnID, fixture.MainTurn.ProviderTurnID, now.Add(2*time.Second)))

		helperTime := now.Add(3 * time.Second)
		require.NoError(test, project.store.AdoptProviderTurn(requestContext, conversation.ID, session.ID, "gen-1", fixture.AdoptedHelperTurn.TurnID, fixture.AdoptedHelperTurn.ProviderTurnID, helperTime))
		require.NoError(test, project.store.AppendImportedUserMessage(requestContext, conversation.ID, fixture.AdoptedHelperTurn.ProviderTurnID, domain.ConversationMessage{
			ID:             fixture.AdoptedHelperTurn.UserMessageID,
			TurnID:         fixture.AdoptedHelperTurn.TurnID,
			Role:           domain.MessageRoleUser,
			Origin:         domain.MessageOriginProvider,
			Text:           fixture.AdoptedHelperTurn.Prompt,
			ProviderItemID: fixture.AdoptedHelperTurn.UserProviderItemID,
		}, helperTime))
		require.NoError(test, project.store.SettleAssistantMessage(
			requestContext,
			conversation.ID,
			fixture.AdoptedHelperTurn.AssistantProviderItemID,
			fixture.AdoptedHelperTurn.ProviderTurnID,
			fixture.AdoptedHelperTurn.AssistantText,
			fixture.AdoptedHelperTurn.AssistantMessageID,
			helperTime.Add(time.Second),
		))
		require.NoError(test, project.store.SettleTurnByID(requestContext, fixture.AdoptedHelperTurn.TurnID, domain.TurnStateCompleted, "", helperTime.Add(2*time.Second)))

		latestAny, anyError := project.store.LatestConversationTurn(requestContext, conversation.ID)
		require.NoError(test, anyError)
		require.Equal(test, fixture.AdoptedHelperTurn.TurnID, latestAny.ID)
		require.Equal(test, domain.TurnStateCompleted, latestAny.State)

		latestMain, mainError := project.store.LatestMainConversationTurn(requestContext, conversation.ID)
		require.NoError(test, mainError)
		require.Equal(test, fixture.MainTurn.TurnID, latestMain.ID)
		require.Equal(test, domain.TurnStateRunning, latestMain.State)
	})

	test.Run("claude-code protocol shape reviewer policy and fallback payload", func(test *testing.T) {
		fixture := loadPipelineFixture[claudeCodeReviewerFixture](test, "claude_code_reviewer_protocol_shape.json")
		require.Equal(test, "protocol_shape", fixture.Provenance.Source)
		require.Equal(test, "claude-code", fixture.Provenance.Vendor)
		require.True(test, strings.HasPrefix(fixture.Provenance.RecordedAt, "not_recorded_yet"))
		require.NotEmpty(test, fixture.ReviewerMCPChecks)
		require.NotEmpty(test, fixture.FallbackContract.ContractID)
		require.NotEmpty(test, fixture.FallbackContract.AcceptanceCriteria)

		for _, check := range fixture.ReviewerMCPChecks {
			serverName, toolName, projectTool := claudecode.ExtractACPReviewerMCPTool(check.Title, check.Meta)
			require.True(test, projectTool, check.Name)
			allowed := claudecode.IsAllowedReviewerMCPTool(check.Role, serverName, toolName)
			require.Equal(test, check.ExpectedAllowed, allowed, check.Name)
		}
	})
}
