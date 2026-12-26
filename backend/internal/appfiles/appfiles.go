// Package appfiles hides the files that the app itself puts into a project folder from "git status", so that the user sees
// only work there. It writes their names into .git/info/exclude, which belongs to this computer, and never into a .gitignore,
// which belongs to the project.
package appfiles

import (
	"context"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

// The app's own files, written the way "info/exclude" wants them: a leading slash, counted from the project folder.
const (
	// AttachmentsLine is the folder with the files that the user attached to messages.
	AttachmentsLine = "/.ao/attachments/"
	claudeSettings  = "/.claude/settings.local.json"
	claudeIgnore    = "/.claude/.gitignore"
	agyHooks        = "/.agents/hooks.json"
	agyIgnore       = "/.agents/.gitignore"
	leaseFile       = "/Library/AntigravityBridgeV2/harness_lease.json"
)

// experienceCard is a lesson that a finished run writes for the next one, one file per guild.
var experienceCard = regexp.MustCompile(`^/(?:.*/)?\.harness/experience/[^/*?\[\]\\]+\.md$`)

// hookLines are the settings with which an agent reports to the app, and with which its writes are checked.
var hookLines = []string{claudeSettings, claudeIgnore, agyHooks, agyIgnore}

// excludeFile guards info/exclude: two tasks of one project may start at the same moment.
var excludeFile sync.Mutex

// repository is what Git says about the project folder.
type repository struct {
	folder string
	// excludePath is the info/exclude file that all worktrees of the repository share.
	excludePath string
	// prefix leads from the top of the repository to the project folder, "" when they are the same.
	prefix string
}

// openRepository reports false for a folder without a Git repository, and for a folder that is not there. Nothing has to be
// hidden in them.
//
// WARNING: ask the disk before starting Git. Tasks are also prepared for folders that do not exist yet, under a time limit of
// the caller, and starting a program there only to hear "no" can use up a large part of that time.
func openRepository(requestContext context.Context, folder string) (repository, bool) {
	cleaned := filepath.Clean(strings.TrimSpace(folder))
	if strings.TrimSpace(folder) == "" {
		return repository{}, false
	}
	information, statError := os.Stat(cleaned)
	if statError != nil || !information.IsDir() {
		return repository{}, false
	}
	output, gitError := aoprocess.CommandContext(requestContext, "git", "-C", cleaned, "rev-parse", "--git-common-dir", "--show-prefix").Output()
	if gitError != nil {
		return repository{}, false
	}
	commonDirectory, prefix, _ := strings.Cut(strings.ReplaceAll(string(output), "\r\n", "\n"), "\n")
	commonDirectory = strings.TrimSpace(commonDirectory)
	if commonDirectory == "" {
		return repository{}, false
	}
	if !filepath.IsAbs(commonDirectory) {
		commonDirectory = filepath.Join(cleaned, commonDirectory)
	}
	return repository{
		folder: cleaned, excludePath: filepath.Join(commonDirectory, "info", "exclude"), prefix: strings.TrimSpace(prefix),
	}, true
}

// HideHookSettings hides the settings files that the app writes for the agents.
func HideHookSettings(requestContext context.Context, folder string) error {
	return Hide(requestContext, folder, hookLines...)
}

// HideLeaseFile hides the file that lets the Unity bridge obey a task.
func HideLeaseFile(requestContext context.Context, folder string) error {
	return Hide(requestContext, folder, leaseFile)
}

// HideFile hides one file that the app is about to write into the project folder.
func HideFile(requestContext context.Context, folder, file string) error {
	relativePath, pathError := filepath.Rel(folder, file)
	if pathError != nil {
		return errors.Errorf("name %s inside %s: %w", file, folder, pathError)
	}
	return Hide(requestContext, folder, "/"+filepath.ToSlash(relativePath))
}

// Hide adds lines to info/exclude that are not in it yet. Everything the user wrote there stays as it is. A file that the
// project tracks in Git stays tracked and visible, because Git looks at this list only for files it does not know.
func Hide(requestContext context.Context, folder string, lines ...string) error {
	found, isRepository := openRepository(requestContext, folder)
	if !isRepository || len(lines) == 0 {
		return nil
	}
	excludeFile.Lock()
	defer excludeFile.Unlock()
	existing, readError := os.ReadFile(found.excludePath)
	if readError != nil && !os.IsNotExist(readError) {
		return errors.Errorf("read the local ignore list: %w", readError)
	}
	present := map[string]bool{}
	for _, line := range splitLines(string(existing)) {
		present[line] = true
	}
	var missing []string
	for _, line := range lines {
		inRepository := found.inRepository(line)
		if inRepository != "" && !present[inRepository] {
			missing = append(missing, inRepository)
			present[inRepository] = true
		}
	}
	if len(missing) == 0 {
		return nil
	}
	if createError := os.MkdirAll(filepath.Dir(found.excludePath), 0o750); createError != nil {
		return errors.Errorf("create the folder of the local ignore list: %w", createError)
	}
	file, openError := os.OpenFile(found.excludePath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if openError != nil {
		return errors.Errorf("open the local ignore list: %w", openError)
	}
	addition := strings.Join(missing, "\n") + "\n"
	if len(existing) > 0 && !strings.HasSuffix(string(existing), "\n") {
		addition = "\n" + addition
	}
	_, writeError := file.WriteString(addition)
	closeError := file.Close()
	if writeError != nil || closeError != nil {
		return errors.Errorf("write the local ignore list: %w", errors.Join(writeError, closeError))
	}
	return nil
}

func (found repository) inRepository(line string) string {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" || found.prefix == "" {
		return trimmed
	}
	return "/" + found.prefix + strings.TrimPrefix(trimmed, "/")
}

// StillChecked lists the new files that only the app's own lines hide, as paths inside the folder. The checks of a task saw
// them before these lines existed, so they have to go on seeing them: a worker that changes the settings of its own write
// guard, for example, must not stay unnoticed because the file is hidden from the user.
//
// Attachments are not in the list. They have always been hidden from the checks.
func StillChecked(requestContext context.Context, folder string) ([]string, error) {
	found, isRepository := openRepository(requestContext, folder)
	if !isRepository {
		return nil, nil
	}
	existing, readError := os.ReadFile(found.excludePath)
	if os.IsNotExist(readError) {
		return nil, nil
	}
	if readError != nil {
		return nil, errors.Errorf("read the local ignore list: %w", readError)
	}
	var hidden, ofUser []string
	for _, line := range splitLines(string(existing)) {
		file, isOurs := found.checkedFile(line)
		if !isOurs {
			ofUser = append(ofUser, line)
			continue
		}
		if _, statError := os.Lstat(filepath.Join(found.folder, filepath.FromSlash(file))); statError == nil {
			hidden = append(hidden, file)
		}
	}
	if len(hidden) == 0 {
		return nil, nil
	}
	return found.untrackedWith(requestContext, ofUser, hidden)
}

// checkedFile returns the file that one of the app's lines hides, counted from the project folder.
func (found repository) checkedFile(line string) (string, bool) {
	isOurs := line == found.inRepository(leaseFile) || experienceCard.MatchString(line)
	for _, hookLine := range hookLines {
		if line == found.inRepository(hookLine) {
			isOurs = true
		}
	}
	if !isOurs || !strings.HasPrefix(line, "/"+found.prefix) {
		return "", false
	}
	return path.Clean(strings.TrimPrefix(line, "/"+found.prefix)), true
}

// untrackedWith asks Git which of the files are new and not ignored when the local ignore list holds only the given lines.
func (found repository) untrackedWith(requestContext context.Context, excludeLines, files []string) ([]string, error) {
	directory, createError := os.MkdirTemp("", "harness-exclude-*")
	if createError != nil {
		return nil, createError
	}
	defer func() { _ = os.RemoveAll(directory) }()
	listPath := filepath.Join(directory, "exclude")
	if writeError := os.WriteFile(listPath, []byte(strings.Join(excludeLines, "\n")+"\n"), 0o600); writeError != nil {
		return nil, writeError
	}
	arguments := []string{
		"-C", found.folder, "ls-files", "--others", "-z", "--exclude-per-directory=.gitignore", "--exclude-from=" + listPath,
	}
	if globalList := globalIgnoreList(requestContext, found.folder); globalList != "" {
		arguments = append(arguments, "--exclude-from="+globalList)
	}
	arguments = append(arguments, "--")
	for _, file := range files {
		arguments = append(arguments, ":(literal)"+file)
	}
	output, gitError := aoprocess.CommandContext(requestContext, "git", arguments...).Output()
	if gitError != nil {
		return nil, errors.Errorf("list the files that the app hides: %w", gitError)
	}
	var untracked []string
	for _, file := range strings.Split(string(output), "\x00") {
		if file != "" {
			untracked = append(untracked, file)
		}
	}
	return untracked, nil
}

// globalIgnoreList finds the ignore list that the user keeps for all repositories, "" when there is none.
func globalIgnoreList(requestContext context.Context, folder string) string {
	output, gitError := aoprocess.CommandContext(requestContext, "git", "-C", folder, "config", "--path", "core.excludesFile").Output()
	listPath := strings.TrimSpace(string(output))
	if gitError != nil || listPath == "" {
		configHome := os.Getenv("XDG_CONFIG_HOME")
		if configHome == "" {
			home, homeError := os.UserHomeDir()
			if homeError != nil {
				return ""
			}
			configHome = filepath.Join(home, ".config")
		}
		listPath = filepath.Join(configHome, "git", "ignore")
	}
	if _, statError := os.Stat(listPath); statError != nil {
		return ""
	}
	return listPath
}

func splitLines(content string) []string {
	var lines []string
	for _, line := range strings.Split(content, "\n") {
		lines = append(lines, strings.TrimRight(line, "\r"))
	}
	return lines
}
