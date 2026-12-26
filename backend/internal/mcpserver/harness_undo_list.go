package mcpserver

import (
	"encoding/json"
	"net/http"
)

// undoListRoom is how many characters of one answer the undone tasks may fill. The rest of maxToolResultChars is for the
// brackets and field names around them: an answer over that limit reaches the AI as an error.
const undoListRoom = 36_000

// harnessUndoListTool lets an orchestrator tell the Owner what the Harness took back. It only reads.
// WARNING: do not add a tool that restores. Restoring overwrites files in the Owner's folder, and only the Owner may decide that.
var harnessUndoListTool = routed("harness_undo_list", "List undone and restored tasks",
	"Lists the tasks whose files the Harness took back after a rejected check (state UNDONE), brought back at the Owner's request (RESTORED), "+
		"or could not finish because a file is locked (UNDO_UNFINISHED, RESTORE_UNFINISHED). Per task: files removed, files put back, files not put back "+
		"(no copy exists: secret or ignored files), files left because of a secret's name, locked files, and commits left behind. Names only, never contents. "+
		"notShown counts names that did not fit; the app shows all of them. "+
		"You cannot restore a task: only the Owner can, with the button \"Khôi phục\" beside the task's title, right above the message box of the "+
		"orchestrator's chat. A task of an older run has it in the Trace sheet there, once that run is chosen. The Board has no such button. "+
		"Tell the Owner where the button is; do not rebuild the files yourself instead. "+
		"canRestore false means there is no such button now. A review started for an undone task gives it to its worker first.", false,
	map[string]any{
		"projectId": stringProp("Project id. Defaults to this session's project; another project is refused."),
		"batchId":   stringProp("Only the tasks of this run. Without it, all runs of the project."),
	}, nil,
	routeTool{method: http.MethodGet, path: "projects/{projectId}/harness-task-undos", query: []string{"batchId"}, pick: pickHarnessUndoList})

// The tool joins the catalog when the program starts. The catalog's own list picks its Studio tools by their number.
func init() { catalog = append(catalog, harnessUndoListTool) }

// undoNameLists are the lists of a task in the order in which they get the room of an answer: first what the Owner has to
// know because it is not as before.
var undoNameLists = []string{"filesNotPutBack", "filesLeft", "filesUnfinished", "commitsLeftBehind", "filesRemoved", "filesPutBack"}

// pickHarnessUndoList shortens long lists of names until the answer fits, and says how many names are missing.
func pickHarnessUndoList(m map[string]any) any {
	room, tasksNotShown, tasks := undoListRoom, 0, []any{}
	source, _ := m["tasks"].([]any)
	var shown []map[string]any
	for _, item := range source {
		status, _ := item.(map[string]any)
		task := keep(status, "batchId", "nodeId", "sessionId", "title", "state", "reason", "changedAt", "canRestore", "copiesExpired")
		size := encodedSize(task)
		if size > room {
			tasksNotShown++
			continue
		}
		room -= size
		shown = append(shown, status)
		tasks = append(tasks, task)
	}
	for i, status := range shown {
		task, notShown := tasks[i].(map[string]any), map[string]any{}
		for _, list := range undoNameLists {
			names, _ := status[list].([]any)
			fits := 0
			for fits < len(names) && encodedSize(names[fits]) <= room {
				room -= encodedSize(names[fits])
				fits++
			}
			if fits > 0 {
				task[list] = names[:fits]
			}
			if fits < len(names) {
				notShown[list] = len(names) - fits
			}
		}
		if len(notShown) > 0 {
			task["notShown"] = notShown
		}
	}
	out := keep(m, "projectId")
	out["tasks"] = tasks
	if tasksNotShown > 0 {
		out["tasksNotShown"] = tasksNotShown
	}
	return out
}

// encodedSize is the room a value takes in the answer, with the comma after it.
func encodedSize(value any) int {
	raw, _ := json.Marshal(value)
	return len(raw) + 1
}
