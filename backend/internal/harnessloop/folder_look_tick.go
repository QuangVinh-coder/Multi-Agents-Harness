package harnessloop

import (
	"context"
	"sort"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// WatcherTick is one round of the watcher that takes an approval back when somebody changed the folder after it. In one round
// every folder is looked at once, no matter how many accepted tasks it has.
type WatcherTick struct {
	snapshots *TaskSnapshots
	// running holds the sessions with a run of their own at work, by their folder.
	running  map[string][]domain.SessionID
	folders  map[*watchedFolder]*folderOfTick
	folderOf map[domain.SessionID]*folderOfTick
}

type folderOfTick struct {
	watched  *watchedFolder
	accepted []domain.SessionID
	isLooked bool
	seen     FolderRevision
	isKnown  bool
}

// otherWorkAnswer is a stored answer of onlyOtherTasksChangedFolder. It stays true for the same files as long as no task notes
// new work.
type otherWorkAnswer struct {
	tree         string
	workVersion  uint64
	onlyByOthers bool
}

// BeginWatcherTick starts a round. running maps every session whose run is at work to its folder.
func (snapshots *TaskSnapshots) BeginWatcherTick(running map[domain.SessionID]string) *WatcherTick {
	tick := &WatcherTick{
		snapshots: snapshots, running: map[string][]domain.SessionID{},
		folders: map[*watchedFolder]*folderOfTick{}, folderOf: map[domain.SessionID]*folderOfTick{},
	}
	for sessionID, root := range running {
		folder, folderError := canonicalFolder(root)
		if folderError == nil {
			tick.running[foldName(folder)] = append(tick.running[foldName(folder)], sessionID)
		}
	}
	return tick
}

// AddAcceptedTask puts an accepted task into the round. Add all of them before the first Look: who else writes in a folder
// depends on whose approval is watched there.
func (tick *WatcherTick) AddAcceptedTask(session domain.SessionRecord, ignoreGlobs []string) error {
	folder, folderError := canonicalFolder(session.Metadata.WorkspacePath)
	if folderError != nil {
		return folderError
	}
	watched := tick.snapshots.folderLooks().folderFor(folder, ignoreGlobs)
	if tick.folders[watched] == nil {
		tick.folders[watched] = &folderOfTick{watched: watched}
	}
	tick.folders[watched].accepted = append(tick.folders[watched].accepted, session.ID)
	tick.folderOf[session.ID] = tick.folders[watched]
	return nil
}

// Look returns what the folder of an accepted task looks like now. The first task of a folder pays for the look, the others
// get the same answer. The second result is false when nothing is known in this round: the folder could not be read, or
// another task is writing there and the folder was read a short time ago.
//
// WARNING: an unknown folder is neither changed nor unchanged. A caller that takes it for one of the two would drop an
// approval without a reason, or forget a change that it has seen once.
func (tick *WatcherTick) Look(requestContext context.Context, sessionID domain.SessionID) (FolderRevision, bool) {
	folder := tick.folderOf[sessionID]
	if folder == nil {
		return FolderRevision{}, false
	}
	if !folder.isLooked {
		seen, isKnown, lookError := folder.watched.lookBeside(requestContext, tick.otherWritersIn(folder))
		folder.isLooked, folder.seen, folder.isKnown = true, seen, isKnown && lookError == nil
	}
	return folder.seen, folder.isKnown
}

// otherWritersIn names the tasks that write in the folder now beside the accepted ones: the one that has the folder turn, and
// every session with a run at work. It is empty when nobody writes, and also when the only writer is an accepted task itself,
// for example one whose first turn goes on after its own review: then no other task is in the way of a look.
func (tick *WatcherTick) otherWritersIn(folder *folderOfTick) string {
	writers := map[string]bool{}
	onlyWriter := domain.SessionID("")
	if holder := tick.snapshots.writerIn(folder.watched.folder); holder != nil {
		onlyWriter = holder.SessionID
		if holder.SessionID == "" {
			writers["run "+holder.BatchID+" "+holder.Name] = true
		} else {
			writers[string(holder.SessionID)] = true
		}
	}
	for _, sessionID := range tick.running[foldName(folder.watched.folder)] {
		onlyWriter = sessionID
		writers[string(sessionID)] = true
	}
	if len(writers) == 1 && onlyWriter != "" {
		for _, accepted := range folder.accepted {
			if accepted == onlyWriter {
				return ""
			}
		}
	}
	names := make([]string, 0, len(writers))
	for name := range writers {
		names = append(names, name)
	}
	sort.Strings(names)
	return strings.Join(names, "\n")
}

// OnlyOtherTasksChanged reports whether other tasks alone made the difference between the folder as Look returned it and the
// folder as this accepted task left it. The answer is remembered, so a folder in which nothing happens costs no Git process.
func (tick *WatcherTick) OnlyOtherTasksChanged(requestContext context.Context, sessionID domain.SessionID) bool {
	folder := tick.folderOf[sessionID]
	if folder == nil || !folder.isKnown {
		return false
	}
	if turnError := folder.watched.takeTurn(requestContext); turnError != nil {
		return false
	}
	defer folder.watched.leaveTurn()
	// WARNING: read the version before the records. A task that notes its work in between then makes the answer outdated, and
	// the next round asks again.
	workVersion := tick.snapshots.workVersion.Load()
	known, isAnswered := folder.watched.otherWork[sessionID]
	if isAnswered && known.tree == folder.seen.Tree && known.workVersion == workVersion {
		return known.onlyByOthers
	}
	onlyByOthers := tick.snapshots.onlyOtherTasksChangedFolder(requestContext, folder.watched.folder, sessionID, folder.seen.Tree)
	if requestContext.Err() == nil {
		folder.watched.otherWork[sessionID] = otherWorkAnswer{tree: folder.seen.Tree, workVersion: workVersion, onlyByOthers: onlyByOthers}
	}
	return onlyByOthers
}

// End removes what was kept for folders that no longer have an accepted task.
func (tick *WatcherTick) End() {
	needed := map[*watchedFolder]bool{}
	for watched := range tick.folders {
		needed[watched] = true
	}
	tick.snapshots.folderLooks().keepOnly(needed)
}
