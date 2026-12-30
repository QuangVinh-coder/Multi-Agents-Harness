package writefolders

import (
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// alwaysWritingTools are the file tools of Claude Code and Antigravity, in small letters. Each names the file it changes; one
// that does not is refused, because then nobody can tell where it would write.
var alwaysWritingTools = map[string]bool{
	"write": true, "edit": true, "multiedit": true, "notebookedit": true,
	"write_file": true, "edit_file": true,
}

// writingWords mark the other tools that may change a file, for example one of a tool server, or one that a later version of
// the agent brings.
var writingWords = []string{"write", "edit", "replace", "create", "delete", "remove", "move", "rename", "patch"}

// pathArguments are the names under which tools pass a file, in small letters and without underscores.
var pathArguments = map[string]bool{
	"path": true, "paths": true, "file": true, "files": true, "filepath": true, "filename": true, "notebookpath": true,
	"absolutepath": true, "targetfile": true, "targetpath": true, "target": true, "source": true, "sourcepath": true,
	"destination": true, "destinationpath": true, "oldpath": true, "newpath": true,
}

// codexPatchTool is the file tool of Codex, in small letters. It passes no file by name; its one argument is a patch that names
// all the files it changes.
const codexPatchTool = "apply_patch"

// patchFileMarkers start the lines of a Codex patch that name a file. Every line of the changed text itself starts with "+",
// "-", or a space, so no text that is being written can be taken for one of them.
var patchFileMarkers = []string{"*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "}

// RefuseToolCall returns the reason why the worker may not make this tool call, or nil when it may: the tool does not change
// files, or it changes them only inside the worker's folders. workingFolder has the meaning it has for Refuse.
//
// Shell tools are not judged here. What a command will write cannot be read from its text.
func (folders Folders) RefuseToolCall(toolName string, arguments map[string]any, workingFolder string) error {
	name := strings.ToLower(strings.TrimSpace(toolName))
	if !mayChangeFiles(name) {
		return nil
	}
	targets := PathsIn(arguments)
	if name == codexPatchTool {
		patch, isText := arguments["command"].(string)
		if isText {
			targets = PathsInPatch(patch)
		}
	}
	if len(targets) == 0 && alwaysWritingTools[name] {
		return errors.Errorf("AO refused this write: the call names no file. Create and change files only inside %s.", folders.Folder)
	}
	return folders.RefuseAny(targets, workingFolder)
}

// RefuseAny returns the reason why the worker may not write one of the targets, or nil when it may write them all.
func (folders Folders) RefuseAny(targets []string, workingFolder string) error {
	for _, target := range targets {
		refusal := folders.Refuse(target, workingFolder)
		if refusal != nil {
			return refusal
		}
	}
	return nil
}

func mayChangeFiles(name string) bool {
	for _, word := range writingWords {
		if strings.Contains(name, word) {
			return true
		}
	}
	return false
}

// PathsInPatch returns the files that a patch of Codex creates, changes, deletes, or moves something to.
func PathsInPatch(patch string) []string {
	var paths []string
	for _, line := range strings.Split(patch, "\n") {
		for _, marker := range patchFileMarkers {
			if strings.HasPrefix(line, marker) {
				paths = append(paths, strings.TrimSpace(strings.TrimPrefix(line, marker)))
			}
		}
	}
	return paths
}

// PathsIn returns the files that the arguments of a tool call name.
func PathsIn(arguments map[string]any) []string {
	var paths []string
	for name, value := range arguments {
		if !pathArguments[strings.ReplaceAll(strings.ToLower(name), "_", "")] {
			continue
		}
		switch typed := value.(type) {
		case string:
			paths = append(paths, typed)
		case []any:
			for _, entry := range typed {
				if text, isText := entry.(string); isText {
					paths = append(paths, text)
				}
			}
		}
	}
	return paths
}
