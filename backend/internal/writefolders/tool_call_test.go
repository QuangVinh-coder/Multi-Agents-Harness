package writefolders

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

func TestAFileToolMayWriteOnlyInsideTheFolders(test *testing.T) {
	shop := newSample(test)
	inside := filepath.Join(shop.project, "src", "cart.js")
	outside := filepath.Join(shop.parent, "Shop2", "cart.js")
	for _, example := range []struct {
		tool string
		call func(path string) map[string]any
	}{
		{"Write", func(path string) map[string]any { return map[string]any{"file_path": path, "content": "x"} }},
		{"Edit", func(path string) map[string]any { return map[string]any{"file_path": path, "old_string": "a"} }},
		{"MultiEdit", func(path string) map[string]any { return map[string]any{"file_path": path} }},
		{"NotebookEdit", func(path string) map[string]any { return map[string]any{"notebook_path": path} }},
		{"write_file", func(path string) map[string]any { return map[string]any{"Path": path, "Content": "x"} }},
		{"edit_file", func(path string) map[string]any { return map[string]any{"TargetFile": path} }},
		{"mcp__files__move_file", func(path string) map[string]any { return map[string]any{"source": inside, "destination": path} }},
		{"mcp__files__delete_files", func(path string) map[string]any { return map[string]any{"paths": []any{inside, path}} }},
		{"apply_patch", func(path string) map[string]any {
			return map[string]any{"command": "*** Begin Patch\n*** Update File: src/cart.js\n+*** Add File: only text\n*** Move to: " + path + "\n*** End Patch\n"}
		}},
	} {
		test.Run(example.tool, func(test *testing.T) {
			if refusal := shop.folders.RefuseToolCall(example.tool, example.call(inside), ""); refusal != nil {
				test.Errorf("a write inside was refused: %v", refusal)
			}
			refusal := shop.folders.RefuseToolCall(example.tool, example.call(outside), "")
			var outsideError *OutsideError
			if !errors.As(refusal, &outsideError) || outsideError.Target != outside || outsideError.Folder != shop.project {
				test.Errorf("a write outside got %v; want a refusal that names the file and the folder", refusal)
			}
		})
	}
}

func TestAFileToolThatNamesNoFileIsRefused(test *testing.T) {
	shop := newSample(test)
	for _, tool := range []string{"Write", "Edit", "write_file"} {
		if refusal := shop.folders.RefuseToolCall(tool, map[string]any{"content": "x"}, ""); refusal == nil {
			test.Errorf("%s without a file was let through", tool)
		}
	}
}

func TestAPatchNamesItsFiles(test *testing.T) {
	patch := "*** Begin Patch\r\n*** Add File: a.txt\r\n+*** Add File: text.txt\r\n*** Update File: b c.txt\r\n*** Move to: d.txt\r\n@@\r\n-old\r\n+new\r\n*** Delete File: e.txt\r\n*** End Patch"
	wanted := []string{"a.txt", "b c.txt", "d.txt", "e.txt"}
	if paths := PathsInPatch(patch); !slices.Equal(paths, wanted) {
		test.Errorf("the patch names %q, want %q", paths, wanted)
	}
}

func TestARefusedCommandIsFollowedByTheFolder(test *testing.T) {
	shop := newSample(test)
	for name, output := range map[string]string{
		"PowerShell": "Set-Content : Access to the path 'D:\\out.txt' is denied.", "PowerShell in another language": "+ CategoryInfo : PermissionDenied: (D:\\out.txt:String)",
		"Node": "Error: EPERM: operation not permitted, open 'D:\\out.txt'", "Unix shell": "sh: /out.txt: Permission denied", "Python": "PermissionError: [Errno 13]",
	} {
		if reminder := shop.folders.ReminderAfterCommand(output); !strings.Contains(reminder, shop.project) {
			test.Errorf("%s: the reminder %q does not name the folder", name, reminder)
		}
	}
	for _, output := range []string{"", "12 tests passed", "src/cart.js"} {
		if reminder := shop.folders.ReminderAfterCommand(output); reminder != "" {
			test.Errorf("after %q the agent reads %q", output, reminder)
		}
	}
}

// Reading outside is allowed, and what a shell command writes cannot be read from its text.
func TestToolsThatDoNotWriteFilesAreLeftAlone(test *testing.T) {
	shop := newSample(test)
	outside := filepath.Join(shop.parent, "Shop2", "cart.js")
	for tool, arguments := range map[string]map[string]any{
		"Read": {"file_path": outside}, "Grep": {"path": outside}, "Bash": {"command": "npm test"}, "view_file": {"Path": outside},
		"mcp__browser__create_tab": {"url": "http://127.0.0.1:5173"},
	} {
		if refusal := shop.folders.RefuseToolCall(tool, arguments, ""); refusal != nil {
			test.Errorf("%s was refused: %v", tool, refusal)
		}
	}
}
