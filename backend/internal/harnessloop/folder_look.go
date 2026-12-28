package harnessloop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

const (
	// completeLookEvery is how often a watched folder is read from the beginning, with a new staging area. It finds what the
	// comparison of names, sizes, and times cannot see: new files behind a junction, and commits in a submodule.
	completeLookEvery = 10 * time.Minute
	// lookPauseWhileOthersWrite is the shortest time between two looks while another task writes in the folder. Its files change
	// all the time then, and each look reads them again.
	lookPauseWhileOthersWrite = 30 * time.Second
	// folderLooksDirName is the folder in the app's data folder for the staging areas of the watcher.
	folderLooksDirName = "folder-looks"
	keptIndexPrefix    = "index-"
)

var (
	// errFolderMoved ends a look during which another branch or commit was checked out. The next look sees the new one.
	errFolderMoved = errors.New("another commit was checked out while the folder was read")
	// errOnlyCompletely ends a small look that cannot give the right answer. The folder is then read from the beginning.
	errOnlyCompletely = errors.New("the folder has to be read from the beginning")
)

// FolderRevision is what a look found out about a folder. Both values are the same as a complete reading of the folder gives.
type FolderRevision struct {
	// Revision is the value that a review is bound to, see ComputeWorktreeRevisionWithOptions.
	Revision string
	// Tree is the Git tree with every file as it was at the look.
	Tree string
}

// folderLooks remembers the last look at every watched folder, so that a folder in which nothing changed is not read again.
// There is one for each data folder of the app; the watcher of accepted tasks and the watch during a review share it.
type folderLooks struct {
	// directory holds the staging areas of the looks.
	directory string
	now       func() time.Time

	// mutex guards the fields below, and users of every watchedFolder.
	mutex   sync.Mutex
	watched map[string]*watchedFolder
	// unremoved are staging areas that another program held open when they should go.
	unremoved []keptIndex
}

// watchedFolder is one folder together with one ignore list. Another ignore list gives another revision, so it has a look of
// its own.
type watchedFolder struct {
	looks       *folderLooks
	folder      string
	ignoreGlobs []string
	// users counts the reviews that watch the folder now.
	users int

	// turn holds one element while somebody looks at the folder.
	// WARNING: the staging area allows one Git process at a time; a second one fails on its lock file. The watcher of accepted
	// tasks and the watch during a review both come here, so every look has to take the turn first.
	turn chan struct{}
	// The fields below belong to whoever has the turn. known is nil before the first look and after one that failed.
	known         *knownFolder
	lastLookEnded time.Time
	numberOfLooks int
	// writersAtLastLook names the tasks that wrote in the folder when the watcher last looked, "" when there were none.
	writersAtLastLook string
	// otherWork remembers for each accepted task whether only other tasks changed the folder.
	otherWork map[domain.SessionID]otherWorkAnswer
}

// knownFolder is everything that the last look learned.
type knownFolder struct {
	index          keptIndex
	place          gitPlace
	checkedOut     checkedOutCommit
	commitEntries  map[string]string
	members        folderMembers
	notes          *folderNotes
	revision       FolderRevision
	completeLookAt time.Time
}

func newFolderLooks(directory string, now func() time.Time) *folderLooks {
	return &folderLooks{directory: directory, now: now, watched: map[string]*watchedFolder{}}
}

// folderLooks returns the looks that belong to this data folder.
func (snapshots *TaskSnapshots) folderLooks() *folderLooks {
	snapshots.beginLooks.Do(func() {
		snapshots.looks = newFolderLooks(filepath.Join(snapshots.Dir, folderLooksDirName), func() time.Time { return snapshots.Now() })
		snapshots.looks.removeLeftovers()
	})
	return snapshots.looks
}

// removeLeftovers deletes the staging areas of an earlier start of the app. Nobody uses them again: the first look after a
// start is a complete one.
//
// WARNING: only folders with the name of a staging area, directly in a real folder. A junction could lead the clean-up out of
// the app's data folder and into files of the user.
func (looks *folderLooks) removeLeftovers() {
	information, statError := os.Lstat(looks.directory)
	if statError != nil || !information.IsDir() || isLinkMode(looks.directory, information.Mode()) {
		return
	}
	items, listError := os.ReadDir(looks.directory)
	if listError != nil {
		return
	}
	for _, item := range items {
		if strings.HasPrefix(item.Name(), keptIndexPrefix) {
			looks.discard(keptIndex{folder: filepath.Join(looks.directory, item.Name())})
		}
	}
}

// discard deletes a staging area. What cannot be deleted now is tried again at the end of a later tick.
func (looks *folderLooks) discard(index keptIndex) {
	if index.remove() == nil {
		return
	}
	looks.mutex.Lock()
	defer looks.mutex.Unlock()
	looks.unremoved = append(looks.unremoved, index)
}

// removeDirectory deletes everything that a watch without a data folder has kept.
func (looks *folderLooks) removeDirectory() {
	_ = retryLocked(settledFor, func() error {
		looks.keepOnly(nil)
		return os.Remove(looks.directory)
	})
}

// folderFor finds or begins the watch of a folder with an ignore list. folder is a canonical path.
func (looks *folderLooks) folderFor(folder string, ignoreGlobs []string) *watchedFolder {
	looks.mutex.Lock()
	defer looks.mutex.Unlock()
	return looks.findOrBegin(folder, ignoreGlobs)
}

func (looks *folderLooks) findOrBegin(folder string, ignoreGlobs []string) *watchedFolder {
	key := foldName(folder) + "\x00" + strings.Join(ignoreGlobs, "\x00")
	if looks.watched[key] == nil {
		looks.watched[key] = &watchedFolder{
			looks: looks, folder: folder, ignoreGlobs: append([]string(nil), ignoreGlobs...),
			turn: make(chan struct{}, 1), otherWork: map[domain.SessionID]otherWorkAnswer{},
		}
	}
	return looks.watched[key]
}

// holdFolder is folderFor for a review. Until the returned function is called, the staging area stays although no accepted
// task needs it.
func (looks *folderLooks) holdFolder(folder string, ignoreGlobs []string) (*watchedFolder, func()) {
	looks.mutex.Lock()
	defer looks.mutex.Unlock()
	held := looks.findOrBegin(folder, ignoreGlobs)
	held.users++
	return held, func() {
		looks.mutex.Lock()
		defer looks.mutex.Unlock()
		held.users--
	}
}

// keepOnly forgets every folder that is not in the list and that no review watches, together with its staging area.
func (looks *folderLooks) keepOnly(needed map[*watchedFolder]bool) {
	looks.mutex.Lock()
	discarded := looks.unremoved
	looks.unremoved = nil
	for key, folder := range looks.watched {
		if needed[folder] || folder.users > 0 || !folder.tryTurn() {
			continue
		}
		delete(looks.watched, key)
		if folder.known != nil {
			discarded = append(discarded, folder.known.index)
			folder.known = nil
		}
		folder.leaveTurn()
	}
	looks.mutex.Unlock()
	for _, index := range discarded {
		looks.discard(index)
	}
}

func (folder *watchedFolder) tryTurn() bool {
	select {
	case folder.turn <- struct{}{}:
		return true
	default:
		return false
	}
}

func (folder *watchedFolder) takeTurn(requestContext context.Context) error {
	select {
	case folder.turn <- struct{}{}:
		return nil
	case <-requestContext.Done():
		return requestContext.Err()
	}
}

func (folder *watchedFolder) leaveTurn() { <-folder.turn }

// lookFreely returns the present revision of the folder. The watch during a review uses it: there the folder must not change
// at all, so a change has to be seen at once.
func (folder *watchedFolder) lookFreely(requestContext context.Context) (FolderRevision, error) {
	if turnError := folder.takeTurn(requestContext); turnError != nil {
		return FolderRevision{}, turnError
	}
	defer folder.leaveTurn()
	revision, _, lookError := folder.look(requestContext, true)
	return revision, lookError
}

// lookBeside returns the present revision of the folder for the watcher of accepted tasks. otherWriters names the tasks that
// write in the folder now. While the same ones write, the folder is read at most every lookPauseWhileOthersWrite; the second
// result is false when it changed and may not be read yet, so that nothing is known about it.
func (folder *watchedFolder) lookBeside(requestContext context.Context, otherWriters string) (FolderRevision, bool, error) {
	if turnError := folder.takeTurn(requestContext); turnError != nil {
		return FolderRevision{}, false, turnError
	}
	defer folder.leaveTurn()
	mayRead := otherWriters == "" || otherWriters != folder.writersAtLastLook ||
		folder.looks.now().Sub(folder.lastLookEnded) >= lookPauseWhileOthersWrite
	looksBefore := folder.numberOfLooks
	revision, isKnown, lookError := folder.look(requestContext, mayRead)
	if folder.numberOfLooks != looksBefore {
		folder.writersAtLastLook = otherWriters
	}
	return revision, isKnown, lookError
}

// look compares names, sizes, and times with the last look and lets Git read only when something is different, or when a
// complete look is due. The caller has the turn.
func (folder *watchedFolder) look(requestContext context.Context, mayRead bool) (FolderRevision, bool, error) {
	if folder.known != nil {
		known := folder.known
		notes := known.noteTaker(folder.ignoreGlobs).takeNotes()
		change := notes.changeSince(known.notes, known.members, known.place)
		isCompleteLookDue := folder.looks.now().Sub(known.completeLookAt) >= completeLookEvery
		if change.isNone() && (!isCompleteLookDue || !mayRead) {
			known.notes.names = notes.names // ignored files that are gone; when they come back they count as new
			return known.revision, true, nil
		}
		if mayRead && !isCompleteLookDue && !change.changesContentRules {
			next, readError := known.readChanges(requestContext, folder, notes, change)
			if readError == nil {
				folder.endLook(next)
				return next.revision, true, nil
			}
			// WARNING: the staging area may be half done now. It must not be used again, so the folder is read completely.
			folder.forgetKnown()
			if requestContext.Err() != nil {
				return FolderRevision{}, false, readError
			}
		}
	}
	if !mayRead {
		return FolderRevision{}, false, nil
	}
	known, readError := folder.readEverything(requestContext)
	folder.forgetKnown()
	folder.endLook(known)
	if readError != nil {
		return FolderRevision{}, false, readError
	}
	return known.revision, true, nil
}

// endLook keeps what a look learned, nil when it failed. A failed look counts too: it has cost as much as another one.
func (folder *watchedFolder) endLook(learned *knownFolder) {
	folder.known, folder.lastLookEnded = learned, folder.looks.now()
	folder.numberOfLooks++
}

func (folder *watchedFolder) forgetKnown() {
	if folder.known != nil {
		folder.looks.discard(folder.known.index)
		folder.known = nil
	}
}

// readEverything is the complete look: Git reads every file into a new staging area.
func (folder *watchedFolder) readEverything(requestContext context.Context) (*knownFolder, error) {
	index, createError := newKeptIndex(folder.looks.directory)
	if createError != nil {
		return nil, createError
	}
	known := &knownFolder{index: index}
	readError := known.readAll(requestContext, folder)
	if readError == nil && known.notes.hasLinks() {
		known, readError = known.readBehindLinks(requestContext, folder)
	}
	if readError != nil {
		folder.looks.discard(index)
		return nil, readError
	}
	known.completeLookAt = folder.looks.now()
	return known, nil
}

// readBehindLinks notes the files behind links, whose names are known only from the answer of Git, and reads them once more: a
// write between the first reading and the note would stay unnoticed.
func (known *knownFolder) readBehindLinks(requestContext context.Context, folder *watchedFolder) (*knownFolder, error) {
	notes := known.noteTaker(folder.ignoreGlobs).takeNotes()
	change := notes.changeSince(known.notes, known.members, known.place)
	if change.isNone() {
		return known, nil
	}
	return known.readChanges(requestContext, folder, notes, change)
}

// readAll fills a new knownFolder.
//
// WARNING: the notes come before Git reads the files. A file that is written in between then differs from its note, and the
// next comparison sees it. The other way round the write would stay unnoticed for minutes.
func (known *knownFolder) readAll(requestContext context.Context, folder *watchedFolder) error {
	place, placeError := readGitPlace(requestContext, folder.folder)
	if placeError != nil {
		return placeError
	}
	known.place = place
	checkedOut, commitError := readCheckedOutCommit(requestContext, place.top)
	if commitError != nil {
		return commitError
	}
	entries, entriesError := readCommitEntries(requestContext, place.top, checkedOut.commit)
	if entriesError != nil {
		return entriesError
	}
	known.commitEntries = entries
	known.members = known.membersOf(nil, folder.ignoreGlobs)
	askedAt := time.Now()
	ignoredFolders, listError := listIgnoredFolders(requestContext, place.top, known.index.unusedFile())
	if listError != nil {
		return listError
	}
	known.notes = known.noteAfterAsking(folder.ignoreGlobs, ignoredFolders, askedAt)
	allNames := make([]string, 0, len(known.notes.stamps))
	for name := range known.notes.stamps {
		allNames = append(allNames, name)
	}
	known.notes.settle(place.top, allNames)
	checkedOutNow, commitError := readCheckedOutCommit(requestContext, place.top)
	if commitError != nil {
		return commitError
	}
	if checkedOutNow != checkedOut || checkedOut.branch != place.branch {
		return errFolderMoved
	}
	known.checkedOut = checkedOut
	if fillError := known.index.fill(requestContext, place.top, checkedOut.commit); fillError != nil {
		return fillError
	}
	return known.takeFolder(requestContext, folder)
}

// readChanges is the small look: Git reads only the files that changed since the last one. It returns a new knownFolder and
// leaves the old one as it was, but both have the same staging area.
func (known *knownFolder) readChanges(requestContext context.Context, folder *watchedFolder, notes *folderNotes, change folderChange) (*knownFolder, error) {
	next := *known
	if change.hasNewFolders || change.changesIgnoreRules {
		if change.changesIgnoreRules {
			time.Sleep(clockStep) // the rules must be older than the question, or doubtRulesSince makes the next look ask again
		}
		askedAt, rulesChanged := time.Now(), change.changesIgnoreRules
		ignoredFolders, listError := listIgnoredFolders(requestContext, known.place.top, known.index.unusedFile())
		if listError != nil {
			return nil, listError
		}
		notes = known.noteAfterAsking(folder.ignoreGlobs, ignoredFolders, askedAt)
		change = notes.changeSince(known.notes, known.members, known.place)
		change.changesIgnoreRules = change.changesIgnoreRules || rulesChanged
	}
	changedNames := make([]string, 0, len(change.names))
	for name := range change.names {
		changedNames = append(changedNames, name)
	}
	notes.settle(known.place.top, changedNames)
	next.notes = notes
	checkedOut, commitError := readCheckedOutCommit(requestContext, known.place.top)
	if commitError != nil {
		return nil, commitError
	}
	if checkedOut.branch != known.place.branch || change.changesContentRules {
		return nil, errOnlyCompletely // other files name the commit now, or Git may store every file differently
	}
	next.checkedOut = checkedOut
	if checkedOut.commit != known.checkedOut.commit {
		entries, entriesError := readCommitEntries(requestContext, known.place.top, checkedOut.commit)
		if entriesError != nil {
			return nil, entriesError
		}
		next.commitEntries = entries
	}
	isSameCommit := checkedOut.commit == known.checkedOut.commit
	if isSameCommit && len(change.names) == 0 && !change.changesIgnoreRules {
		return &next, nil // Git only moved its own files, for example when it packed the names of the branches
	}
	outdated := known.outdatedNames(next.commitEntries, change)
	if forgetError := known.index.forget(requestContext, known.place.top, outdated, checkedOut, next.commitEntries); forgetError != nil {
		return nil, forgetError
	}
	if takeError := next.takeFolder(requestContext, folder); takeError != nil {
		return nil, takeError
	}
	return &next, nil
}

// outdatedNames lists what the staging area must not trust any more: files that changed on disk, files that the new commit has
// in another version, and after a change of the ignore rules every file that no commit holds, because Git may ignore it now.
func (known *knownFolder) outdatedNames(commitEntries map[string]string, change folderChange) map[string]bool {
	outdated := map[string]bool{}
	for name := range known.members {
		mayBeIgnoredNow := change.changesIgnoreRules && commitEntries[name] == ""
		if change.covers(name) || mayBeIgnoredNow {
			outdated[name] = true
		}
	}
	for name, entry := range commitEntries {
		if known.commitEntries[name] != entry {
			outdated[name] = true
		}
	}
	for name := range known.commitEntries {
		if commitEntries[name] == "" {
			outdated[name] = true
		}
	}
	return outdated
}

// takeFolder lets Git read and notes what belongs to the folder.
func (known *knownFolder) takeFolder(requestContext context.Context, folder *watchedFolder) error {
	tree, listed, takeError := known.index.takeFolder(requestContext, known.place, folder.folder, known.checkedOut.commit, folder.ignoreGlobs)
	if takeError != nil {
		return takeError
	}
	known.members = known.membersOf(listed, folder.ignoreGlobs)
	known.notes.keepOnly(known.members)
	snapshot := newWorktreeSnapshot(known.checkedOut.commit, known.checkedOut.tree, tree)
	known.revision = FolderRevision{Revision: snapshot.Revision, Tree: snapshot.TreeSHA}
	return nil
}

// membersOf joins the files of the commit with those that the look found. A file of the commit that is missing on disk stays a
// member, because its return is a change.
func (known *knownFolder) membersOf(listed map[string]string, ignoreGlobs []string) folderMembers {
	const modeOfARepository = "160000 "
	inEffect := known.ignoreGlobsInEffect(ignoreGlobs)
	members := folderMembers{}
	for _, entries := range []map[string]string{known.commitEntries, listed} {
		for name, entry := range entries {
			if !MatchesAnyIgnoreGlob(name, inEffect) {
				members[name] = !strings.HasPrefix(entry, modeOfARepository)
			}
		}
	}
	return members
}

// ignoreGlobsInEffect returns the ignore list, or nothing for a project below the top of its repository. Git reads the names of
// the ignored files there as if they were counted from the project folder, finds none, and so every change counts.
func (known *knownFolder) ignoreGlobsInEffect(ignoreGlobs []string) []string {
	if !known.place.isProjectAtTop {
		return nil
	}
	return ignoreGlobs
}

func (known *knownFolder) noteTaker(ignoreGlobs []string) folderNoteTaker {
	return folderNoteTaker{
		place: known.place, ignoreGlobs: known.ignoreGlobsInEffect(ignoreGlobs), members: known.members,
		earlier: known.notes, ignoredFolders: known.notes.ignoredFolders,
	}
}

// noteAfterAsking takes notes right after Git named the folders that it ignores, so that new folders can be opened.
func (known *knownFolder) noteAfterAsking(ignoreGlobs []string, ignoredFolders map[string]bool, askedAt time.Time) *folderNotes {
	taker := folderNoteTaker{
		place: known.place, ignoreGlobs: known.ignoreGlobsInEffect(ignoreGlobs), members: known.members,
		earlier: known.notes, ignoredFolders: ignoredFolders, opensNewFolders: true,
	}
	notes := taker.takeNotes()
	notes.doubtRulesSince(known.place, askedAt)
	return notes
}
