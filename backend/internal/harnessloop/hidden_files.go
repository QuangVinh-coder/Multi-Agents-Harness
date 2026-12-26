package harnessloop

import (
	"bytes"
	"context"
	"fmt"

	"github.com/aoagents/agent-orchestrator/backend/internal/appfiles"
)

// listNewFiles lists the files that Git does not know yet and does not ignore, each one followed by a zero byte. The app hides
// some of its own files from "git status"; the checks of a task see these all the same.
func listNewFiles(requestContext context.Context, folder string) ([]byte, error) {
	listed, gitError := runGitCommand(requestContext, folder, "ls-files", "--others", "--exclude-standard", "-z")
	if gitError != nil {
		return nil, gitError
	}
	hidden, hiddenError := appfiles.StillChecked(requestContext, folder)
	if hiddenError != nil {
		return nil, hiddenError
	}
	all := append([]byte(nil), listed...)
	for _, file := range hidden {
		all = append(all, file...)
		all = append(all, 0)
	}
	return all, nil
}

// addHiddenAppFiles puts these files into a snapshot of the folder as well. environment names the staging area of the
// snapshot, never the one of the user.
func addHiddenAppFiles(requestContext context.Context, folder string, environment []string) error {
	hidden, hiddenError := appfiles.StillChecked(requestContext, folder)
	if hiddenError != nil || len(hidden) == 0 {
		return hiddenError
	}
	var names bytes.Buffer
	for _, file := range hidden {
		names.WriteString(":(literal)" + file)
		names.WriteByte(0)
	}
	_, addError := runGitCommandWithInput(requestContext, folder, environment, names.Bytes(),
		"add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul")
	if addError != nil {
		return fmt.Errorf("take the app's own files into the snapshot: %w", addError)
	}
	return nil
}

// seeHiddenAppFiles takes these files out of the ones that count as ignored.
func seeHiddenAppFiles(requestContext context.Context, folder string, ignored map[string]bool) {
	hidden, hiddenError := appfiles.StillChecked(requestContext, folder)
	if hiddenError != nil {
		return // as for every question that Git does not answer here
	}
	for _, file := range hidden {
		delete(ignored, foldName(file))
	}
}
