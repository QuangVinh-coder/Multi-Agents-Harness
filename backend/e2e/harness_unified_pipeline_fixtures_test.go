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
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/review"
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

// codexLiveRecordingFixture holds a redacted real Codex worker turn captured
// against the live daemon and SQLite store during multi-guild Phase 3 execution.
// Keeping this beside codex_helper_turn_protocol_shape.json protects both real
// main-turn persistence and synthetic helper-subagent isolation without live AI
// calls during standing CI runs.
// WARNING: Keep redaction intact; never store personal user paths, raw lease
// tokens, or unredacted session UUIDs in testdata fixtures.
type codexLiveRecordingFixture struct {
	Provenance fixtureProvenance `json:"provenance"`
	Session    struct {
		Harness string `json:"harness"`
		Model   string `json:"model"`
		Effort  string `json:"effort"`
	} `json:"session"`
	Conversation struct {
		TurnID         string `json:"turnId"`
		ProviderTurnID string `json:"providerTurnId"`
		State          string `json:"state"`
		DiffFiles      []struct {
			Path      string `json:"path"`
			Status    string `json:"status"`
			Additions int    `json:"additions"`
			Deletions int    `json:"deletions"`
		} `json:"diffFiles"`
		UserMessage struct {
			ID             string `json:"id"`
			Role           string `json:"role"`
			Origin         string `json:"origin"`
			ProviderItemID string `json:"providerItemId"`
			CriteriaBlock  string `json:"criteriaBlock"`
			Text           string `json:"text"`
		} `json:"userMessage"`
		GuildCriteria []store.HarnessAcceptanceCriterion `json:"guildCriteria"`
		Activities    []struct {
			Sequence    int    `json:"sequence"`
			Kind        string `json:"kind"`
			Status      string `json:"status"`
			Summary     string `json:"summary"`
			Server      string `json:"server"`
			ToolName    string `json:"toolName"`
			ExitCode    int    `json:"exitCode"`
			Output      string `json:"output"`
			ReportState string `json:"reportState"`
		} `json:"activities"`
		AssistantMessage struct {
			ID             string `json:"id"`
			Role           string `json:"role"`
			Origin         string `json:"origin"`
			ProviderItemID string `json:"providerItemId"`
			Text           string `json:"text"`
		} `json:"assistantMessage"`
	} `json:"conversation"`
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

	test.Run("codex real recording main turn settlement and criteria parity", func(test *testing.T) {
		rawBytes, readError := os.ReadFile(filepath.Join("testdata", "codex_live_turn_recording.json"))
		require.NoError(test, readError)
		rawFixtureText := string(rawBytes)
		for _, forbiddenToken := range []string{"C:\\Users\\", "C:/Users/", "aoa_", "Bearer ", "HARNESS_LEASE_TOKEN"} {
			require.NotContains(test, rawFixtureText, forbiddenToken)
		}

		liveFixture := loadPipelineFixture[codexLiveRecordingFixture](test, "codex_live_turn_recording.json")
		require.Equal(test, "real_recording", liveFixture.Provenance.Source)
		require.Equal(test, "codex", liveFixture.Provenance.Vendor)
		require.Equal(test, "gpt-5.6-luna", liveFixture.Provenance.Model)
		require.Equal(test, "medium", liveFixture.Session.Effort)
		require.NotEmpty(test, liveFixture.Provenance.RedactionNote)
		recordedTimestamp, parseError := time.Parse(time.RFC3339, liveFixture.Provenance.RecordedAt)
		require.NoError(test, parseError)
		require.False(test, recordedTimestamp.IsZero())

		require.Equal(test, "completed", liveFixture.Conversation.State)
		require.Equal(test, "user", liveFixture.Conversation.UserMessage.Role)
		require.Equal(test, "automation", liveFixture.Conversation.UserMessage.Origin)
		require.Empty(test, liveFixture.Conversation.UserMessage.ProviderItemID)
		require.NotEmpty(test, liveFixture.Conversation.GuildCriteria)
		require.NotEmpty(test, liveFixture.Conversation.DiffFiles)
		require.Equal(test, "alpha.txt", liveFixture.Conversation.DiffFiles[0].Path)

		formattedCriteriaBlock := review.FormatAcceptanceCriteria(
			harnessloop.ReviewAcceptanceCriteria(liveFixture.Conversation.GuildCriteria),
		)
		require.Equal(test, liveFixture.Conversation.UserMessage.CriteriaBlock, formattedCriteriaBlock)
		require.Contains(test, liveFixture.Conversation.UserMessage.Text, formattedCriteriaBlock)
		require.NotContains(test, formattedCriteriaBlock, "guild.beta")
		require.NotContains(test, formattedCriteriaBlock, "AC-3")

		hasConnectorList := false
		hasFileChange := false
		hasVerificationCommand := false
		hasDoneReport := false
		for _, activityRecord := range liveFixture.Conversation.Activities {
			require.Equal(test, "completed", activityRecord.Status)
			if activityRecord.Kind == "mcp_tool" && activityRecord.Server == "ao" && activityRecord.ToolName == "connector_list" {
				hasConnectorList = true
			}
			if activityRecord.Kind == "file_change" && strings.Contains(activityRecord.Summary, "alpha.txt") {
				hasFileChange = true
			}
			if activityRecord.Kind == "command" && activityRecord.ExitCode == 0 && strings.Contains(activityRecord.Output, "lint ok: 1 check passed") {
				hasVerificationCommand = true
			}
			if activityRecord.Kind == "mcp_tool" && activityRecord.Server == "ao" && activityRecord.ToolName == "report" && activityRecord.ReportState == "done" {
				hasDoneReport = true
			}
		}
		require.True(test, hasConnectorList)
		require.True(test, hasFileChange)
		require.True(test, hasVerificationCommand)
		require.True(test, hasDoneReport)

		project, _ := newPipeline(test)
		requestContext := test.Context()
		startedAt := recordedTimestamp.UTC()
		sessionRecord, sessionError := project.store.CreateSession(requestContext, domain.SessionRecord{
			ProjectID: fullAutoProjectID,
			Kind:      domain.KindWorker,
			Harness:   domain.HarnessCodex,
			Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: startedAt},
			Metadata:  domain.SessionMetadata{Branch: "work", WorkspacePath: project.folder, Model: liveFixture.Session.Model},
			CreatedAt: startedAt,
			UpdatedAt: startedAt,
		})
		require.NoError(test, sessionError)
		conversationRecord, conversationError := project.store.CreateConversation(
			requestContext,
			"conv-codex-live-recording",
			domain.ConversationScopeSession,
			fullAutoProjectID,
			sessionRecord.ID,
			startedAt,
		)
		require.NoError(test, conversationError)

		createdUserTurn, appendError := project.store.AppendUserMessage(requestContext, conversationRecord.ID, sessionRecord.ID, "gen-live-1", domain.ConversationMessage{
			ID:     liveFixture.Conversation.UserMessage.ID,
			Origin: domain.MessageOriginAutomation,
			Text:   liveFixture.Conversation.UserMessage.Text,
		}, liveFixture.Conversation.TurnID, startedAt.Add(time.Second))
		require.NoError(test, appendError)
		require.True(test, createdUserTurn)
		require.NoError(test, project.store.BindTurnToProvider(
			requestContext,
			liveFixture.Conversation.TurnID,
			liveFixture.Conversation.ProviderTurnID,
			startedAt.Add(2*time.Second),
		))
		require.NoError(test, project.store.SettleAssistantMessage(
			requestContext,
			conversationRecord.ID,
			liveFixture.Conversation.AssistantMessage.ProviderItemID,
			liveFixture.Conversation.ProviderTurnID,
			liveFixture.Conversation.AssistantMessage.Text,
			liveFixture.Conversation.AssistantMessage.ID,
			startedAt.Add(3*time.Second),
		))
		require.NoError(test, project.store.SettleTurnByID(
			requestContext,
			liveFixture.Conversation.TurnID,
			domain.TurnStateCompleted,
			"",
			startedAt.Add(4*time.Second),
		))

		latestAnyTurn, latestAnyError := project.store.LatestConversationTurn(requestContext, conversationRecord.ID)
		require.NoError(test, latestAnyError)
		require.Equal(test, liveFixture.Conversation.TurnID, latestAnyTurn.ID)
		require.Equal(test, domain.TurnStateCompleted, latestAnyTurn.State)

		latestMainTurn, latestMainError := project.store.LatestMainConversationTurn(requestContext, conversationRecord.ID)
		require.NoError(test, latestMainError)
		require.Equal(test, liveFixture.Conversation.TurnID, latestMainTurn.ID)
		require.Equal(test, domain.TurnStateCompleted, latestMainTurn.State)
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
