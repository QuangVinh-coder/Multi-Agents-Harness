package harnessloop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// turnSpan is one time in which a session had the folder for itself outside a run: its first turn after it was filed, or a
// review with the repairs that the review asked for. Both values are Git trees of the whole folder.
type turnSpan struct {
	StartTree string `json:"startTree"`
	// EndTree is empty while the turn runs, and after the daemon died in it.
	EndTree string `json:"endTree,omitempty"`
}

// sessionTurns remembers what a session did in the project folder outside a run. All tasks and the user's own uncommitted
// files share that folder. Without this memory a review would take all of them for the work of the one task it checks.
type sessionTurns struct {
	SessionID domain.SessionID `json:"sessionId"`
	Folder    string           `json:"folder"`
	Turns     []turnSpan       `json:"turns"`
	UpdatedAt time.Time        `json:"updatedAt"`
}

func (snapshots *TaskSnapshots) sessionTurnsDir() string {
	return filepath.Join(snapshots.Dir, "session-turns")
}

func (snapshots *TaskSnapshots) sessionTurnsFile(sessionID domain.SessionID) string {
	return filepath.Join(snapshots.sessionTurnsDir(), sha256Hex(string(sessionID))+".json")
}

// turnsOf reads the memory of one session. A session that never had a turn outside a run has an empty one.
func (snapshots *TaskSnapshots) turnsOf(sessionID domain.SessionID) (sessionTurns, error) {
	snapshots.recordFiles.RLock()
	defer snapshots.recordFiles.RUnlock()
	turns := sessionTurns{SessionID: sessionID}
	readError := readJSONFile(snapshots.sessionTurnsFile(sessionID), &turns)
	if errors.Is(readError, fs.ErrNotExist) {
		return turns, nil
	}
	return turns, readError
}

func (snapshots *TaskSnapshots) saveTurns(turns sessionTurns) error {
	turns.UpdatedAt = snapshots.Now()
	snapshots.recordFiles.Lock()
	defer snapshots.recordFiles.Unlock()
	if createError := os.MkdirAll(snapshots.sessionTurnsDir(), 0o700); createError != nil {
		return createError
	}
	return writeJSONFile(snapshots.sessionTurnsFile(turns.SessionID), turns)
}

// allTurns reads the memory of every session that worked in the folder.
func (snapshots *TaskSnapshots) allTurns(folder string) ([]sessionTurns, error) {
	every, readError := snapshots.everyTurns()
	if readError != nil {
		return nil, readError
	}
	var ofFolder []sessionTurns
	for _, turns := range every {
		if foldName(turns.Folder) == foldName(folder) {
			ofFolder = append(ofFolder, turns)
		}
	}
	return ofFolder, nil
}

// everyTurns reads the memory of every session.
func (snapshots *TaskSnapshots) everyTurns() ([]sessionTurns, error) {
	snapshots.recordFiles.RLock()
	defer snapshots.recordFiles.RUnlock()
	files, listError := filepath.Glob(filepath.Join(snapshots.sessionTurnsDir(), "*.json"))
	if listError != nil {
		return nil, listError
	}
	var found []sessionTurns
	for _, file := range files {
		var turns sessionTurns
		content, readError := os.ReadFile(file)
		if readError != nil {
			return nil, readError
		}
		if parseError := json.Unmarshal(content, &turns); parseError != nil {
			return nil, fmt.Errorf("read %s: %w", file, parseError)
		}
		found = append(found, turns)
	}
	return found, nil
}

// dropOldTurns forgets the turns of sessions that nothing has touched for the keeping time.
func (snapshots *TaskSnapshots) dropOldTurns() error {
	snapshots.recordFiles.Lock()
	defer snapshots.recordFiles.Unlock()
	files, listError := filepath.Glob(filepath.Join(snapshots.sessionTurnsDir(), "*.json"))
	if listError != nil {
		return listError
	}
	for _, file := range files {
		var turns sessionTurns
		if readError := readJSONFile(file, &turns); readError != nil || snapshots.Now().Sub(turns.UpdatedAt) <= snapshots.Keep {
			continue
		}
		if removeError := os.Remove(file); removeError != nil {
			return removeError
		}
	}
	return nil
}

// BeginWork remembers what the folder looks like before the session writes there. Call it right after the turn was granted.
func (turn *FolderTurn) BeginWork(requestContext context.Context, sessionID domain.SessionID, ignoreGlobs []string) error {
	snapshot, captureError := captureWorktreeSnapshotWithOptions(requestContext, turn.folder, ignoreGlobs)
	if captureError != nil {
		return captureError
	}
	turns, readError := turn.snapshots.turnsOf(sessionID)
	if readError != nil {
		return readError
	}
	turns.Folder = turn.folder
	turns.Turns = append(turns.Turns, turnSpan{StartTree: snapshot.TreeSHA})
	return turn.snapshots.saveTurns(turns)
}

// NoteStart remembers what the folder looks like for a session that opens without a task: an empty turn. What the session
// writes later, when the user talks to it, then shows up as its own work, and the older files of the user do not.
func (snapshots *TaskSnapshots) NoteStart(requestContext context.Context, root string, sessionID domain.SessionID, ignoreGlobs []string) error {
	folder, folderError := canonicalFolder(root)
	if folderError != nil {
		return folderError
	}
	snapshot, captureError := captureWorktreeSnapshotWithOptions(requestContext, folder, ignoreGlobs)
	if captureError != nil {
		return captureError
	}
	turns, readError := snapshots.turnsOf(sessionID)
	if readError != nil {
		return readError
	}
	turns.Folder = folder
	turns.Turns = append(turns.Turns, turnSpan{StartTree: snapshot.TreeSHA, EndTree: snapshot.TreeSHA})
	return snapshots.saveTurns(turns)
}

// EndWork remembers what the folder looks like now that the turn of the session has ended. A turn that BeginWork never saw,
// and one that is closed already, are left as they are.
//
// WARNING: call it before Release. The next task writes as soon as the folder is free, and its files would count as work of
// this session.
func (turn *FolderTurn) EndWork(requestContext context.Context, sessionID domain.SessionID, ignoreGlobs []string) error {
	turns, readError := turn.snapshots.turnsOf(sessionID)
	if readError != nil {
		return readError
	}
	last := len(turns.Turns) - 1
	if last < 0 || turns.Turns[last].EndTree != "" {
		return nil
	}
	snapshot, captureError := captureWorktreeSnapshotWithOptions(requestContext, turn.folder, ignoreGlobs)
	if captureError != nil {
		return captureError
	}
	turns.Turns[last].EndTree = snapshot.TreeSHA
	return turn.snapshots.saveTurns(turns)
}

// ownWorkBase returns a Git tree to compare the folder with, so that only the work of this session shows up as changed: the
// folder as it is now, but with the session's own files as they were before the session touched them. The second result is
// false when nothing is known about the session's turns.
//
// Its own files are those that changed in its turns, and those in its scope that changed later without a turn, for example
// because the user wrote to the worker once more. Files of other tasks and older files of the user do not count.
func (snapshots *TaskSnapshots) ownWorkBase(requestContext context.Context, folder string, sessionID domain.SessionID, scope string, options DiffScopeOptions) (string, bool, error) {
	turns, readError := snapshots.turnsOf(sessionID)
	if readError != nil || len(turns.Turns) == 0 || foldName(turns.Folder) != foldName(folder) {
		return "", false, readError
	}
	if !isTree(requestContext, folder, turns.Turns[0].StartTree) {
		return "", false, nil // Git has cleaned the old tree up
	}
	now, captureError := captureWorktreeSnapshotWithOptions(requestContext, folder, options.IgnoreGlobs)
	if captureError != nil {
		return "", false, captureError
	}
	versionBefore := map[string]string{} // file name -> the tree that holds the file as it was before the session
	for _, span := range turns.Turns {
		endTree := firstNonEmptyStr(span.EndTree, now.TreeSHA)
		changed, compareError := changedBetweenTrees(requestContext, folder, span.StartTree, endTree)
		if compareError != nil {
			return "", false, compareError
		}
		for _, name := range changed {
			if versionBefore[name] == "" {
				versionBefore[name] = span.StartTree
			}
		}
	}
	later, laterError := snapshots.changedInScopeLater(requestContext, folder, turns, now.TreeSHA, scope, options)
	if laterError != nil {
		return "", false, laterError
	}
	for _, name := range later {
		if versionBefore[name] == "" {
			versionBefore[name] = turns.Turns[0].StartTree
		}
	}
	base, buildError := treeWithEarlierFiles(requestContext, folder, now.TreeSHA, versionBefore)
	return base, buildError == nil, buildError
}

// changedInScopeLater lists the files in the session's scope that changed since its first turn and that no other task is
// known to have written. When a run has worked in the folder since, nobody can tell any more, and the list is empty.
func (snapshots *TaskSnapshots) changedInScopeLater(requestContext context.Context, folder string, turns sessionTurns, nowTree, scope string, options DiffScopeOptions) ([]string, error) {
	records, recordsError := snapshots.records(folder)
	if recordsError != nil {
		return nil, recordsError
	}
	for _, record := range records {
		if record.SessionID != turns.SessionID {
			return nil, nil
		}
	}
	all, turnsError := snapshots.allTurns(folder)
	if turnsError != nil {
		return nil, turnsError
	}
	ofOthers := map[string]bool{}
	for _, other := range all {
		if other.SessionID == turns.SessionID {
			continue
		}
		for _, span := range other.Turns {
			changed, compareError := changedBetweenTrees(requestContext, folder, span.StartTree, firstNonEmptyStr(span.EndTree, nowTree))
			if compareError != nil {
				continue // the trees of an old session may be gone, and then its files are older files for everybody
			}
			for _, name := range changed {
				ofOthers[name] = true
			}
		}
	}
	changed, compareError := changedBetweenTrees(requestContext, folder, turns.Turns[0].StartTree, nowTree)
	if compareError != nil {
		return nil, compareError
	}
	var mine []string
	for _, name := range changed {
		outsideScope := CheckAllowedFilesWithOptions([]string{name}, ParseAllowedFiles(scope), options)
		if !ofOthers[name] && len(outsideScope) == 0 {
			mine = append(mine, name)
		}
	}
	return mine, nil
}

// folderWork is what one session did in a folder, in its turns outside a run and as a task of a run.
type folderWork struct {
	sessionID domain.SessionID
	spans     []turnSpan
	// lastTree is the Git tree that the latest work left in the folder. It is empty when nobody noted it.
	lastTree string
	lastTime time.Time
}

// workIn lists what every session did in the folder, the latest work first. What was undone is left out: nothing of it is
// there any more.
func (snapshots *TaskSnapshots) workIn(folder string) ([]*folderWork, error) {
	everyTurn, turnsError := snapshots.allTurns(folder)
	if turnsError != nil {
		return nil, turnsError
	}
	records, recordsError := snapshots.records(folder)
	if recordsError != nil {
		return nil, recordsError
	}
	bySession := map[domain.SessionID]*folderWork{}
	workOf := func(sessionID domain.SessionID) *folderWork {
		if bySession[sessionID] == nil {
			bySession[sessionID] = &folderWork{sessionID: sessionID}
		}
		return bySession[sessionID]
	}
	for _, turns := range everyTurn {
		if len(turns.Turns) == 0 {
			continue
		}
		work := workOf(turns.SessionID)
		work.spans = append(work.spans, turns.Turns...)
		work.lastTree, work.lastTime = turns.Turns[len(turns.Turns)-1].EndTree, turns.UpdatedAt
	}
	for _, record := range records {
		if record.Status == taskUndone {
			continue
		}
		work := workOf(record.SessionID)
		work.spans = append(work.spans, turnSpan{StartTree: record.BaseTreeSHA, EndTree: record.EndTree})
		if record.UpdatedAt.After(work.lastTime) {
			work.lastTree, work.lastTime = record.EndTree, record.UpdatedAt
		}
	}
	all := make([]*folderWork, 0, len(bySession))
	for _, work := range bySession {
		all = append(all, work)
	}
	sort.Slice(all, func(first, second int) bool { return all[first].lastTime.After(all[second].lastTime) })
	return all, nil
}

// filesWritten names the files that changed in the spans. A span without an end is still going on, or the daemon died in it;
// it is compared with nowTree. The second result is false when Git has cleaned up one of the trees, so that files may miss.
func filesWritten(requestContext context.Context, folder string, spans []turnSpan, nowTree string) (map[string]bool, bool) {
	written, isComplete := map[string]bool{}, true
	for _, span := range spans {
		changed, compareError := changedBetweenTrees(requestContext, folder, span.StartTree, firstNonEmptyStr(span.EndTree, nowTree))
		if compareError != nil {
			isComplete = false
			continue
		}
		for _, name := range changed {
			written[name] = true
		}
	}
	return written, isComplete
}

// OnlyOtherTasksChangedFolder reports whether everything that changed in the folder since the latest work of this session was
// written by other tasks, and none of it is a file of this session. An accepted task then stays accepted: all tasks of a
// project work in one folder, and the next one would otherwise take back the approval of every task before it.
//
// WARNING: a change that no task made, for example by hand in an editor, must give false. Nobody has checked the folder with
// that change, so the approval has to fall.
func OnlyOtherTasksChangedFolder(requestContext context.Context, storeOfRuns any, session domain.SessionRecord, ignoreGlobs []string) bool {
	folder, folderError := canonicalFolder(session.Metadata.WorkspacePath)
	if folderError != nil {
		return false
	}
	snapshots, openError := TaskSnapshotsForStore(requestContext, storeOfRuns)
	if openError != nil {
		return false
	}
	all, workError := snapshots.workIn(folder)
	if workError != nil {
		return false
	}
	var own *folderWork
	for _, work := range all {
		if work.sessionID == session.ID {
			own = work
		}
	}
	if own == nil || !isTree(requestContext, folder, own.lastTree) {
		return false
	}
	now, captureError := captureWorktreeSnapshotWithOptions(requestContext, folder, ignoreGlobs)
	if captureError != nil {
		return false
	}
	changedSince, compareError := changedBetweenTrees(requestContext, folder, own.lastTree, now.TreeSHA)
	if compareError != nil {
		return false
	}
	ownFiles, isComplete := filesWritten(requestContext, folder, own.spans, now.TreeSHA)
	if !isComplete {
		return false
	}
	unexplained := map[string]bool{}
	for _, name := range changedSince {
		if ownFiles[name] {
			return false
		}
		unexplained[name] = true
	}
	for _, work := range all {
		if len(unexplained) == 0 {
			break
		}
		if work == own {
			continue
		}
		filesOfOther, _ := filesWritten(requestContext, folder, work.spans, now.TreeSHA)
		for name := range filesOfOther {
			delete(unexplained, name)
		}
	}
	return len(unexplained) == 0
}

func changedBetweenTrees(requestContext context.Context, folder, before, after string) ([]string, error) {
	output, gitError := snapshotGit(requestContext, folder, nil, "diff-tree", "-r", "--no-renames", "--name-only", "-z", before, after)
	if gitError != nil {
		return nil, fmt.Errorf("compare two states of %s: %w", folder, gitError)
	}
	var names []string
	for _, name := range bytes.Split(output, []byte{0}) {
		if len(name) > 0 {
			names = append(names, string(name))
		}
	}
	return names, nil
}

// treeWithEarlierFiles writes a copy of nowTree in which every named file has the version of the tree given for it; a file
// that was not there yet is left out. It works on a staging area of its own and never touches the one of the user.
func treeWithEarlierFiles(requestContext context.Context, folder, nowTree string, versionBefore map[string]string) (string, error) {
	entries := map[string]map[string]string{}
	var removals, additions bytes.Buffer
	for name, tree := range versionBefore {
		if entries[tree] == nil {
			filesOfTree, listError := treeEntries(requestContext, folder, tree)
			if listError != nil {
				return "", listError
			}
			entries[tree] = filesOfTree
		}
		fmt.Fprintf(&removals, "0 %s\t%s\x00", strings.Repeat("0", len(nowTree)), name)
		if entry := entries[tree][name]; entry != "" {
			fmt.Fprintf(&additions, "%s\t%s\x00", entry, name)
		}
	}
	directory, createError := os.MkdirTemp("", "harness-git-index-*")
	if createError != nil {
		return "", createError
	}
	defer os.RemoveAll(directory)
	environment := []string{"GIT_INDEX_FILE=" + filepath.Join(directory, "index")}
	if _, readError := runGitCommandWithEnv(requestContext, folder, environment, "read-tree", nowTree); readError != nil {
		return "", fmt.Errorf("read the present state of %s: %w", folder, readError)
	}
	// WARNING: remove first and add then. Where the session turned a file into a folder of the same name, Git refuses to
	// have both at once.
	changes := append(removals.Bytes(), additions.Bytes()...)
	if _, updateError := runGitCommandWithInput(requestContext, folder, environment, changes, "update-index", "-z", "--index-info"); updateError != nil {
		return "", fmt.Errorf("put the earlier files of %s together: %w", folder, updateError)
	}
	tree, writeError := runGitCommandWithEnv(requestContext, folder, environment, "write-tree")
	if writeError != nil {
		return "", fmt.Errorf("write the earlier state of %s: %w", folder, writeError)
	}
	return strings.TrimSpace(string(tree)), nil
}

// treeEntries maps every file of a Git tree to its mode, kind, and content id, in the words that "git update-index" reads.
func treeEntries(requestContext context.Context, folder, tree string) (map[string]string, error) {
	output, gitError := snapshotGit(requestContext, folder, nil, "ls-tree", "-r", "-z", tree)
	if gitError != nil {
		return nil, fmt.Errorf("list the files of an earlier state of %s: %w", folder, gitError)
	}
	entries := map[string]string{}
	for _, line := range strings.Split(string(output), "\x00") {
		entry, name, isEntry := strings.Cut(line, "\t")
		if isEntry {
			entries[name] = entry
		}
	}
	return entries, nil
}
