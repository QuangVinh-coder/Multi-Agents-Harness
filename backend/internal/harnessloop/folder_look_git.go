package harnessloop

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// gitPlace says where Git keeps what decides about a folder. The files are watched by their times, so that a new commit or a
// new ignore rule is noticed without starting Git.
type gitPlace struct {
	// top is the top folder of the repository. A look always covers all of it, also when the project is a folder below.
	top string
	// isProjectAtTop is false for a project in a folder below the top.
	isProjectAtTop bool
	// branch is the full name of the checked-out branch, or "HEAD" when none is checked out.
	branch string
	// commitFiles name the checked-out commit.
	commitFiles []string
	// ignoreFiles say what Git ignores, beside the .gitignore files in the folder itself.
	ignoreFiles []string
	// settingFiles can change what Git stores for a file that nobody touched, for example its line endings.
	settingFiles []string
}

func (place gitPlace) ownFiles() []string {
	files := append([]string(nil), place.commitFiles...)
	files = append(files, place.ignoreFiles...)
	return append(files, place.settingFiles...)
}

// checkedOutCommit is the commit that a folder stands on.
type checkedOutCommit struct {
	commit string
	tree   string
	branch string
}

// noBranchName is what Git answers instead of a branch when none is checked out.
const noBranchName = "HEAD"

// readGitPlace asks Git where the files are that decide about the folder. Only a complete look asks: settings that move these
// files elsewhere are rare.
func readGitPlace(requestContext context.Context, folder string) (gitPlace, error) {
	output, gitError := runGitCommand(requestContext, folder, "rev-parse", "--show-toplevel", "--show-prefix", "--absolute-git-dir",
		"--git-common-dir", "--git-path", "info/exclude", "--git-path", "info/attributes", "--symbolic-full-name", "HEAD")
	if gitError != nil {
		return gitPlace{}, fmt.Errorf("find the repository of %s: %w", folder, gitError)
	}
	lines := strings.Split(strings.TrimRight(strings.ReplaceAll(string(output), "\r\n", "\n"), "\n"), "\n")
	const linesOfTheAnswer = 7
	if len(lines) != linesOfTheAnswer {
		return gitPlace{}, fmt.Errorf("find the repository of %s: Git answered %q", folder, output)
	}
	place := gitPlace{top: fullPathIn(folder, lines[0]), isProjectAtTop: lines[1] == "", branch: lines[6]}
	directory, commonDirectory := fullPathIn(folder, lines[2]), fullPathIn(folder, lines[3])
	place.commitFiles = []string{
		filepath.Join(directory, "HEAD"), filepath.Join(commonDirectory, "packed-refs"),
		filepath.Join(directory, "reftable", "tables.list"), filepath.Join(commonDirectory, "reftable", "tables.list"),
	}
	if place.branch != noBranchName {
		place.commitFiles = append(place.commitFiles, filepath.Join(commonDirectory, filepath.FromSlash(place.branch)))
	}
	place.ignoreFiles = []string{fullPathIn(folder, lines[4])}
	place.settingFiles = []string{fullPathIn(folder, lines[5])}
	settingsError := place.addUserSettings(requestContext)
	return place, settingsError
}

// addUserSettings adds the settings files of Git and the lists that they name. A settings file that is created later is found
// by the next complete look.
func (place *gitPlace) addUserSettings(requestContext context.Context) error {
	origins, gitError := runGitCommand(requestContext, place.top, "config", "--list", "--show-origin", "--name-only", "-z")
	if gitError != nil {
		return fmt.Errorf("find the settings of Git for %s: %w", place.top, gitError)
	}
	isAdded := map[string]bool{}
	for _, part := range strings.Split(string(origins), "\x00") {
		file, isFile := strings.CutPrefix(part, "file:")
		if isFile && !isAdded[file] {
			isAdded[file] = true
			place.settingFiles = append(place.settingFiles, fullPathIn(place.top, file))
		}
	}
	ignoreList, attributeList := defaultUserLists()
	// Git answers with an exit code when neither is set. Then its own default places count.
	lists, _ := runGitCommand(requestContext, place.top, "config", "-z", "--path", "--get-regexp", `^core\.(excludesfile|attributesfile)$`)
	for _, part := range strings.Split(string(lists), "\x00") {
		setting, file, hasValue := strings.Cut(part, "\n")
		if hasValue && setting == "core.excludesfile" {
			ignoreList = fullPathIn(place.top, file)
		}
		if hasValue && setting == "core.attributesfile" {
			attributeList = fullPathIn(place.top, file)
		}
	}
	if ignoreList != "" {
		place.ignoreFiles = append(place.ignoreFiles, ignoreList)
	}
	if attributeList != "" {
		place.settingFiles = append(place.settingFiles, attributeList)
	}
	return nil
}

// defaultUserLists returns where Git looks for the user's own ignore list and attribute list when no setting names them.
func defaultUserLists() (ignoreList, attributeList string) {
	settingsHome := os.Getenv("XDG_CONFIG_HOME")
	if settingsHome == "" {
		home := os.Getenv("HOME")
		if home == "" {
			userHome, homeError := os.UserHomeDir()
			if homeError != nil {
				return "", ""
			}
			home = userHome
		}
		settingsHome = filepath.Join(home, ".config")
	}
	return filepath.Join(settingsHome, "git", "ignore"), filepath.Join(settingsHome, "git", "attributes")
}

func fullPathIn(folder, answered string) string {
	file := filepath.FromSlash(answered)
	if !filepath.IsAbs(file) {
		file = filepath.Join(folder, file)
	}
	return filepath.Clean(file)
}

func readCheckedOutCommit(requestContext context.Context, top string) (checkedOutCommit, error) {
	output, gitError := runGitCommand(requestContext, top, "rev-parse", "HEAD", "HEAD^{tree}", "--symbolic-full-name", "HEAD")
	if gitError != nil {
		return checkedOutCommit{}, fmt.Errorf("read the commit of %s: %w", top, gitError)
	}
	words := strings.Fields(string(output))
	const wordsOfTheAnswer = 3
	if len(words) != wordsOfTheAnswer {
		return checkedOutCommit{}, fmt.Errorf("read the commit of %s: Git answered %q", top, output)
	}
	return checkedOutCommit{commit: words[0], tree: words[1], branch: words[2]}, nil
}

// listIgnoredFolders asks Git for every folder that one of its ignore rules names. unusedIndex is a path where no file is: with
// an empty staging area Git also names an ignored folder that holds a file of the last commit.
func listIgnoredFolders(requestContext context.Context, top, unusedIndex string) (map[string]bool, error) {
	environment := []string{"GIT_INDEX_FILE=" + unusedIndex, "GIT_OPTIONAL_LOCKS=0"}
	output, gitError := runGitCommandWithEnv(requestContext, top, environment,
		"-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all")
	if gitError != nil {
		return nil, fmt.Errorf("list the ignored folders of %s: %w", top, gitError)
	}
	ignoredFolders := map[string]bool{}
	for _, entry := range strings.Split(string(output), "\x00") {
		name, isIgnored := strings.CutPrefix(entry, "!! ")
		folder, isFolder := strings.CutSuffix(name, "/")
		if isIgnored && isFolder {
			ignoredFolders[folder] = true
		}
	}
	return ignoredFolders, nil
}

// readCommitEntries maps every file of a commit to its mode, kind, and content id, in the words that "git update-index" reads.
func readCommitEntries(requestContext context.Context, top, commit string) (map[string]string, error) {
	output, gitError := runGitCommand(requestContext, top, "ls-tree", "-r", "-z", "--full-tree", commit)
	if gitError != nil {
		return nil, fmt.Errorf("list the files of commit %s: %w", commit, gitError)
	}
	return entriesByName(output), nil
}

// entriesByName reads the lines "<mode> <more>\t<name>" of "git ls-tree" and "git ls-files -s".
func entriesByName(output []byte) map[string]string {
	entries := map[string]string{}
	for _, line := range strings.Split(string(output), "\x00") {
		entry, name, isEntry := strings.Cut(line, "\t")
		if isEntry {
			entries[name] = entry
		}
	}
	return entries
}

// keptIndex is a staging area that belongs to the app and is kept from one look to the next, so that Git reads only the files
// that changed. It is never the staging area of the user.
type keptIndex struct {
	// folder holds the two files below and nothing else.
	folder string
}

// file is what "git add -A" makes of the last commit and the files on disk.
func (index keptIndex) file() string { return filepath.Join(index.folder, "index") }

// finishedFile is a copy of file on which the last steps of a look are done.
func (index keptIndex) finishedFile() string { return filepath.Join(index.folder, "finished-index") }

// unusedFile is a path at which no staging area is ever written.
func (index keptIndex) unusedFile() string { return filepath.Join(index.folder, "no-index") }

// run starts Git with the kept staging area. The settings turned off here would keep a part of a staging area elsewhere: in the
// user's .git folder, where Git throws old parts away, or in a program that watches the disk.
func (index keptIndex) run(requestContext context.Context, top string, input []byte, arguments ...string) error {
	withSettings := append([]string{
		"-c", "core.splitIndex=false", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
	}, arguments...)
	_, gitError := runGitCommandWithInput(requestContext, top, []string{"GIT_INDEX_FILE=" + index.file()}, input, withSettings...)
	return gitError
}

// fill begins with the files of the commit. Git then reads every file on disk once.
func (index keptIndex) fill(requestContext context.Context, top, commit string) error {
	if readError := index.run(requestContext, top, nil, "read-tree", commit); readError != nil {
		return fmt.Errorf("git read-tree %s: %w", commit, readError)
	}
	return nil
}

// forget puts the named files back to how the commit has them and forgets their sizes and times, so that Git reads them again.
//
// WARNING: do not leave this to Git. It compares size and write time only and misses an edit that keeps the size and puts the
// time back. And do not merely make it read the file again: with automatic line endings Git asks what the staging area held
// before, so a file must start from the version of the commit, as in a complete look. Otherwise the same files get two
// different revisions.
func (index keptIndex) forget(requestContext context.Context, top string, names map[string]bool, checkedOut checkedOutCommit, commitEntries map[string]string) error {
	if len(names) == 0 {
		return nil
	}
	noEntry := "0 " + strings.Repeat("0", len(checkedOut.commit)) + "\t"
	var removals, additions bytes.Buffer
	for name := range names {
		removals.WriteString(noEntry + name + "\x00")
		if entry := commitEntries[name]; entry != "" {
			additions.WriteString(entry + "\t" + name + "\x00")
		}
	}
	// Remove first and add then: where a file became a folder of the same name, Git refuses to have both at once.
	changes := append(removals.Bytes(), additions.Bytes()...)
	if updateError := index.run(requestContext, top, changes, "update-index", "-z", "--index-info"); updateError != nil {
		return fmt.Errorf("git update-index: %w", updateError)
	}
	return nil
}

// takeFolder reads what changed on disk and returns the Git tree of the folder and the names in it.
func (index keptIndex) takeFolder(requestContext context.Context, place gitPlace, folder, commit string, ignoreGlobs []string) (string, map[string]string, error) {
	if addError := index.run(requestContext, place.top, nil, "add", "-A"); addError != nil {
		return "", nil, fmt.Errorf("git add -A: %w", addError)
	}
	content, readError := os.ReadFile(index.file())
	if readError != nil {
		return "", nil, readError
	}
	if writeError := os.WriteFile(index.finishedFile(), content, 0o600); writeError != nil {
		return "", nil, writeError
	}
	environment := []string{"GIT_INDEX_FILE=" + index.finishedFile()}
	tree, finishError := finishFolderTree(requestContext, folder, environment, commit, ignoreGlobs)
	if finishError != nil {
		return "", nil, finishError
	}
	listed, listError := runGitCommandWithEnv(requestContext, place.top, environment, "ls-files", "-s", "-z")
	if listError != nil {
		return "", nil, fmt.Errorf("git ls-files: %w", listError)
	}
	return tree, entriesByName(listed), nil
}

// newKeptIndex makes an empty folder with a name that was never used.
//
// WARNING: never go back to a fixed name. A Git process that was cut off can leave its lock file behind, or even still run, and
// with a fixed name every later look would fail on that lock.
func newKeptIndex(directory string) (keptIndex, error) {
	if createError := os.MkdirAll(directory, 0o700); createError != nil {
		return keptIndex{}, createError
	}
	folder, createError := os.MkdirTemp(directory, "index-*")
	return keptIndex{folder: folder}, createError
}

// remove deletes the files of a kept staging area and then its folder. A link in the way is removed itself, never what it
// points to, and a folder that somebody else put there stays.
func (index keptIndex) remove() error {
	information, statError := os.Lstat(diskPath(index.folder))
	if errors.Is(statError, os.ErrNotExist) {
		return nil
	}
	if statError != nil {
		return statError
	}
	if information.IsDir() && !isLinkMode(index.folder, information.Mode()) {
		items, listError := os.ReadDir(index.folder)
		if listError != nil {
			return listError
		}
		for _, item := range items {
			if removeError := os.Remove(filepath.Join(index.folder, item.Name())); removeError != nil {
				return removeError
			}
		}
	}
	return os.Remove(index.folder)
}
