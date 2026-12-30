package mcpserver

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

const undoListPath = "/api/v1/projects/proj-1/harness-task-undos"

// The orchestrator reads the same lists as the Owner's card, for its own project, and nothing else about the task.
func TestHarnessUndoList_ShowsTheListsOfTheCard(t *testing.T) {
	daemon := startFakeDaemon(t, map[string]func() (int, string){
		"GET /api/v1/sessions/ao-1": fixed(200, `{"session":{"id":"ao-1","projectId":"proj-1"}}`),
		"GET " + undoListPath: fixed(200, `{"projectId":"proj-1","tasks":[{"projectId":"proj-1","batchId":"b-1","nodeId":"n-1","sessionId":"ao-2",
			"title":"Shop","state":"UNDONE","reason":"tests failed","changedAt":"2026-12-24T10:00:00Z","filesRemoved":["src/new.js"],"filesPutBack":["src/price.js"],
			"filesNotPutBack":[".env.local"],"filesLeft":["token.txt"],"filesUnfinished":[],"commitsLeftBehind":["abc123"],"canRestore":true,"copiesExpired":false,
			"later":"a field the tool does not know"}]}`),
	})
	text, isError := callTool(t, "harness_undo_list", map[string]any{"batchId": "b-1"})
	if isError {
		t.Fatal(text)
	}
	for _, want := range []string{
		`"state":"UNDONE"`, `"filesRemoved":["src/new.js"]`, `"filesPutBack":["src/price.js"]`, `"filesNotPutBack":[".env.local"]`,
		`"filesLeft":["token.txt"]`, `"commitsLeftBehind":["abc123"]`, `"canRestore":true`, `"reason":"tests failed"`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %s in %s", want, text)
		}
	}
	for _, wrong := range []string{"notShown", "tasksNotShown", "does not know"} {
		if strings.Contains(text, wrong) {
			t.Errorf("%q in %s", wrong, text)
		}
	}
	if got := daemon.last(t, http.MethodGet, undoListPath).query; got != "batchId=b-1" {
		t.Errorf("query = %q", got)
	}
}

// Thousands of names do not turn the answer into an error. What does not fit is counted, never dropped in silence.
func TestHarnessUndoList_CountsTheNamesThatDoNotFit(t *testing.T) {
	const tasks, filesPerTask = 3, 2_000
	list := make([]map[string]any, tasks)
	for i := range list {
		names := make([]string, filesPerTask)
		for j := range names {
			names[j] = fmt.Sprintf("Assets/Generated/Level %d/Thư mục/%04d.prefab", i, j)
		}
		list[i] = map[string]any{"batchId": "b-1", "nodeId": fmt.Sprintf("n-%d", i), "title": "Big", "state": "UNDONE",
			"filesRemoved": names, "filesNotPutBack": []string{".env.local"}, "canRestore": true}
	}
	body, err := json.Marshal(map[string]any{"projectId": "proj-1", "tasks": list})
	if err != nil {
		t.Fatal(err)
	}
	startFakeDaemon(t, map[string]func() (int, string){"GET " + undoListPath: fixed(200, string(body))})
	text, isError := callTool(t, "harness_undo_list", map[string]any{"projectId": "proj-1"})
	if isError || len(text) > maxToolResultChars {
		t.Fatalf("isError = %v, %d characters", isError, len(text))
	}
	var got struct {
		Tasks []struct {
			FilesRemoved    []string       `json:"filesRemoved"`
			FilesNotPutBack []string       `json:"filesNotPutBack"`
			NotShown        map[string]int `json:"notShown"`
		} `json:"tasks"`
	}
	if err := json.Unmarshal([]byte(text), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Tasks) != tasks || len(got.Tasks[0].FilesRemoved) == 0 {
		t.Fatalf("%d tasks, the first with %d names", len(got.Tasks), len(got.Tasks[0].FilesRemoved))
	}
	for i, task := range got.Tasks {
		if n := len(task.FilesRemoved) + task.NotShown["filesRemoved"]; n != filesPerTask {
			t.Errorf("task %d: %d names shown or counted, want %d", i, n, filesPerTask)
		}
		if n := len(task.FilesNotPutBack) + task.NotShown["filesNotPutBack"]; n != 1 {
			t.Errorf("task %d: the file that was not put back is missing", i)
		}
	}
}

// The tool reads. It tells the AI that only the Owner restores, and where; and no tool of the server restores a task.
func TestHarnessUndoList_IsReadOnlyAndNoToolRestores(t *testing.T) {
	found := false
	for _, tool := range catalog {
		if tool.route != nil && strings.Contains(tool.route.path, "/nodes/{nodeId}/") {
			t.Errorf("%s reaches a task's undo or Restore: %s", tool.name, tool.route.path)
		}
		if tool.name != "harness_undo_list" {
			continue
		}
		found = true
		if tool.act || tool.route.method != http.MethodGet {
			t.Errorf("act = %v, method = %s", tool.act, tool.route.method)
		}
		if !strings.Contains(tool.desc, "only the Owner can") || !strings.Contains(tool.desc, "Khôi phục") || len(tool.desc) > 2048 {
			t.Errorf("description (%d characters): %s", len(tool.desc), tool.desc)
		}
	}
	if !found {
		t.Fatal("harness_undo_list is not in the catalog")
	}
}
