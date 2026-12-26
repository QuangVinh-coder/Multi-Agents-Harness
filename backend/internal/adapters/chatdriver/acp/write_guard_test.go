package acp

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"path/filepath"
	"testing"

	acpsdk "github.com/coder/acp-go-sdk"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// openGuardedChat opens a chat with Full Access. The policy of its agent allows everything, as the one of Antigravity does.
func openGuardedChat(test *testing.T, folder, pinnedFolders string) *conversation {
	test.Helper()
	driver := New(Config{
		Harness: domain.HarnessAgy, Capabilities: ports.ChatCapabilities{ports.ChatCapabilityApprovals: true},
		Probe:  func(context.Context) error { return nil },
		Launch: func(context.Context, LaunchConfig) (Launch, error) { return Launch{Command: "fake"}, nil },
		PermissionPolicy: func(_ ports.PermissionMode, request acpsdk.RequestPermissionRequest) (acpsdk.PermissionOptionId, bool) {
			return request.Options[0].OptionId, true
		},
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	driver.useTestProcess(fakeSpawn(&fakeAgent{promptNoPermission: true}))
	chat, startError := driver.Start(context.Background(), ports.ChatStartConfig{
		WorkspacePath: folder, Permissions: ports.PermissionModeBypassPermissions, Env: map[string]string{"AO_WRITE_FOLDERS": pinnedFolders},
	})
	if startError != nil {
		test.Fatal(startError)
	}
	test.Cleanup(func() { _ = chat.Close() })
	return chat.(*conversation)
}

func answerTo(test *testing.T, chat *conversation, call acpsdk.ToolCallUpdate) string {
	test.Helper()
	call.ToolCallId = "tool-1"
	answer, requestError := chat.RequestPermission(context.Background(), acpsdk.RequestPermissionRequest{
		ToolCall: call,
		Options: []acpsdk.PermissionOption{
			{OptionId: "allow", Name: "Allow", Kind: acpsdk.PermissionOptionKindAllowOnce},
			{OptionId: "reject", Name: "Reject", Kind: acpsdk.PermissionOptionKindRejectOnce},
		},
	})
	if requestError != nil {
		test.Fatal(requestError)
	}
	if answer.Outcome.Selected == nil {
		return "cancelled"
	}
	return string(answer.Outcome.Selected.OptionId)
}

func TestAPermissionToWriteOutsideTheFolderIsRefusedAtOnce(test *testing.T) {
	folder := test.TempDir()
	inside, outside := filepath.Join(folder, "cart.js"), filepath.Join(test.TempDir(), "cart.js")
	pinned, encodeError := json.Marshal(map[string]any{"folder": folder})
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	chat := openGuardedChat(test, folder, string(pinned))
	edit, remove, read := acpsdk.Ptr(acpsdk.ToolKindEdit), acpsdk.Ptr(acpsdk.ToolKindDelete), acpsdk.Ptr(acpsdk.ToolKindRead)
	difference := func(path string) []acpsdk.ToolCallContent {
		return []acpsdk.ToolCallContent{acpsdk.ToolDiffContent(path, "new")}
	}
	for name, example := range map[string]struct {
		call acpsdk.ToolCallUpdate
		want string
	}{
		"edit inside":                    {acpsdk.ToolCallUpdate{Kind: edit, Locations: []acpsdk.ToolCallLocation{{Path: inside}}}, "allow"},
		"edit outside":                   {acpsdk.ToolCallUpdate{Kind: edit, Locations: []acpsdk.ToolCallLocation{{Path: outside}}}, "reject"},
		"one of two files outside":       {acpsdk.ToolCallUpdate{Kind: edit, Locations: []acpsdk.ToolCallLocation{{Path: inside}, {Path: outside}}}, "reject"},
		"outside only in the difference": {acpsdk.ToolCallUpdate{Kind: edit, Content: difference(outside)}, "reject"},
		"outside only in the arguments":  {acpsdk.ToolCallUpdate{Kind: remove, RawInput: map[string]any{"Path": outside}}, "reject"},
		"edit without a file":            {acpsdk.ToolCallUpdate{Kind: edit}, "reject"},
		"read outside":                   {acpsdk.ToolCallUpdate{Kind: read, Locations: []acpsdk.ToolCallLocation{{Path: outside}}}, "allow"},
	} {
		if answer := answerTo(test, chat, example.call); answer != example.want {
			test.Errorf("%s: the answer is %q, want %q", name, answer, example.want)
		}
	}
}

func TestADamagedFolderSettingRefusesEveryWrite(test *testing.T) {
	folder := test.TempDir()
	chat := openGuardedChat(test, folder, "damaged")
	call := acpsdk.ToolCallUpdate{Kind: acpsdk.Ptr(acpsdk.ToolKindEdit), Locations: []acpsdk.ToolCallLocation{{Path: filepath.Join(folder, "cart.js")}}}
	if answer := answerTo(test, chat, call); answer != "reject" {
		test.Errorf("the answer is %q", answer)
	}
}

func TestAChatWithoutPinnedFoldersKeepsItsPolicy(test *testing.T) {
	chat := openGuardedChat(test, test.TempDir(), "")
	call := acpsdk.ToolCallUpdate{Kind: acpsdk.Ptr(acpsdk.ToolKindEdit), Locations: []acpsdk.ToolCallLocation{{Path: filepath.Join(test.TempDir(), "cart.js")}}}
	if answer := answerTo(test, chat, call); answer != "allow" {
		test.Errorf("the answer is %q", answer)
	}
}
