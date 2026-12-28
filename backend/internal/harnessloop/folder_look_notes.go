package harnessloop

import (
	"io/fs"
	"os"
	"path"
	"strings"
	"time"
)

const (
	// clockStep is longer than one step of the clock that Windows writes into file times (at most about 16 ms). Two writes
	// within one step leave the same time behind, so a file has to be older than this before its times can be trusted.
	clockStep = 50 * time.Millisecond
	// unreadableFileSize stands for a file that is there but whose size and times cannot be read.
	unreadableFileSize = -1
)

// watchedStamp is what the disk says about one file without reading it.
type watchedStamp struct {
	fileStamp
	// number is the number under which the disk knows the file, see statFileWithNumber.
	number uint64
}

// nameKind says what a name in a watched folder stands for. When the kind of a name changes, everything below it is read
// again.
type nameKind int

const (
	kindFile nameKind = iota + 1
	kindFolder
	// kindLink is a symbolic link or a junction. The folder behind it is not listed: it can lead back to where it lies.
	kindLink
	// kindIgnoredFolder is a folder that Git ignores, such as node_modules. It is not listed.
	kindIgnoredFolder
	// kindRepository is a folder with a Git repository of its own. For the outer one it is a single entry.
	kindRepository
)

// folderMembers are the names that belong to a folder in the eyes of Git: those of the last commit and those that the last look
// found. The value is true for a file, whose size and times count, and false for a repository inside the folder, of which only
// the presence counts.
type folderMembers map[string]bool

// folderNotes is what the names, sizes, and times in a folder were at one moment. Two notes that are equal mean that nothing
// has to be read again.
//
// The notes cannot see two things: files behind a link that came after the last look, and commits in a submodule. The
// complete look finds them. Outside Windows the change time of a file is missing, so there they also miss a file whose
// content was replaced by as many bytes and whose write time was put back; again the complete look finds it.
type folderNotes struct {
	// names holds every name in the folders that Git looks into, counted from the top of the repository.
	names map[string]nameKind
	// stamps holds size and times of the files that belong to the folder. One without a stamp was not there.
	stamps map[string]watchedStamp
	// gitStamps is the same for files of Git itself, by their full path.
	gitStamps map[string]watchedStamp
	// ignoredFolders are the folders that Git ignores, as it named them last.
	ignoredFolders map[string]bool
	// unsettled names files that were written in the very moment of the note. A second write in that moment would not show in
	// their times, so the next comparison counts them as changed.
	unsettled map[string]bool
}

// folderNoteTaker lists a folder and reads sizes and times, and nothing else: no content, and no Git process.
type folderNoteTaker struct {
	place gitPlace
	// ignoreGlobs is empty when the ignore list has no effect, see knownFolder.ignoreGlobsInEffect.
	ignoreGlobs    []string
	ignoredFolders map[string]bool
	// members are asked for also where no folder is listed: a file of the last commit can lie in a folder that Git ignores.
	members folderMembers
	// earlier is the note to compare with. Without one every name counts as new.
	earlier *folderNotes
	// opensNewFolders is set when Git has just named the ignored folders. Until then a new folder stays closed, because it can
	// be one with a hundred thousand files that Git ignores.
	opensNewFolders bool
}

// takeNotes notes the folder as it is now.
func (taker folderNoteTaker) takeNotes() *folderNotes {
	notes := &folderNotes{
		names: map[string]nameKind{}, stamps: map[string]watchedStamp{}, gitStamps: map[string]watchedStamp{},
		ignoredFolders: taker.ignoredFolders, unsettled: map[string]bool{},
	}
	for _, gitFile := range taker.place.ownFiles() {
		if stamp, isThere := stampOf(gitFile); isThere {
			notes.gitStamps[gitFile] = stamp
		}
	}
	taker.listFolder(notes, "")
	taker.readStamps(notes)
	return notes
}

// listFolder adds the names below one folder. A folder that cannot be read adds none; that shows up as a change, and Git
// then says what it finds there.
func (taker folderNoteTaker) listFolder(notes *folderNotes, folder string) {
	items, readError := os.ReadDir(diskPath(onDisk(taker.place.top, folder)))
	if readError != nil {
		return
	}
	if folder != "" && holdsRepository(items) {
		notes.names[folder] = kindRepository
		return
	}
	for _, item := range items {
		if strings.EqualFold(item.Name(), ".git") {
			continue
		}
		name := path.Join(folder, item.Name())
		kind := taker.kindOf(name, item)
		earlierKind := nameKind(0)
		if taker.earlier != nil {
			earlierKind = taker.earlier.names[name]
		}
		if earlierKind == 0 && taker.isLeftOut(name, kind) {
			continue
		}
		notes.names[name] = kind
		wasOpen := earlierKind == kindFolder || earlierKind == kindRepository
		if kind == kindFolder && (wasOpen || taker.opensNewFolders) {
			taker.listFolder(notes, name)
		}
	}
}

func holdsRepository(items []os.DirEntry) bool {
	for _, item := range items {
		if strings.EqualFold(item.Name(), ".git") {
			return true
		}
	}
	return false
}

func (taker folderNoteTaker) kindOf(name string, item os.DirEntry) nameKind {
	mode := item.Type()
	if mode&(fs.ModeSymlink|fs.ModeIrregular) != 0 && isLinkMode(onDisk(taker.place.top, name), mode) {
		return kindLink
	}
	if !mode.IsDir() {
		return kindFile
	}
	if taker.ignoredFolders[name] {
		return kindIgnoredFolder
	}
	return kindFolder
}

// isLeftOut reports names that the ignore list takes out of every look. A file with rules for Git stays in, because it
// decides about other files.
func (taker folderNoteTaker) isLeftOut(name string, kind nameKind) bool {
	if len(taker.ignoreGlobs) == 0 {
		return false
	}
	if kind == kindFile {
		return !isIgnoreRuleFile(name) && !isContentRuleFile(name) && MatchesAnyIgnoreGlob(name, taker.ignoreGlobs)
	}
	return MatchesAnyIgnoreGlob(name, wholeFolderGlobs(taker.ignoreGlobs))
}

// readStamps reads size and times of every file that belongs to the folder and of every name that is new. Files that Git is
// known to ignore are left out: a log file may grow all day without a look.
func (taker folderNoteTaker) readStamps(notes *folderNotes) {
	asked := make([]string, 0, len(taker.members))
	for name, isFile := range taker.members {
		if isFile {
			asked = append(asked, name)
		}
	}
	for name, kind := range notes.names {
		if taker.members[name] || (kind != kindFile && kind != kindLink) {
			continue
		}
		isNew := taker.earlier == nil || taker.earlier.names[name] != kind
		if isNew || kind == kindLink || isIgnoreRuleFile(name) || isContentRuleFile(name) {
			asked = append(asked, name)
		}
	}
	notes.readAgain(taker.place.top, asked)
}

// readAgain replaces the stamps of these names by what they are now.
func (notes *folderNotes) readAgain(top string, names []string) {
	stamps := make([]watchedStamp, len(names))
	isThere := make([]bool, len(names))
	severalAtOnce(len(names), func(index int) error {
		stamps[index], isThere[index] = stampOf(onDisk(top, names[index]))
		return nil
	})
	for index, name := range names {
		delete(notes.stamps, name)
		if isThere[index] {
			notes.stamps[name] = stamps[index]
		}
	}
}

// stampOf reads size and times of one file, and false when nothing is there.
func stampOf(fullPath string) (watchedStamp, bool) {
	stamp, number, statError := statFileWithNumber(fullPath)
	if statError == nil {
		return watchedStamp{fileStamp: stamp, number: number}, true
	}
	if _, lookupError := os.Lstat(diskPath(fullPath)); lookupError != nil {
		return watchedStamp{}, false
	}
	return watchedStamp{fileStamp: fileStamp{Size: unreadableFileSize}}, true
}

// isIgnoreRuleFile reports files that decide which files belong to the repository.
func isIgnoreRuleFile(name string) bool { return strings.EqualFold(path.Base(name), ".gitignore") }

// isContentRuleFile reports files that decide how Git changes content before it stores it, for example line endings.
func isContentRuleFile(name string) bool { return strings.EqualFold(path.Base(name), ".gitattributes") }

// wasTouchedSince reports whether the file may have been written after the moment. The change time moves with every write, so
// it is taken where there is one. The write time stands in elsewhere, and some disks count it in steps of two seconds.
func wasTouchedSince(stamp watchedStamp, moment time.Time) bool {
	touched, step := stamp.CTime, clockStep
	if stamp.CTime == 0 {
		touched, step = stamp.MTime, settledFor
	}
	// A time in the future comes from a clock that was set back. The next write gets a different one, so it can be trusted.
	isFuture := touched > time.Now().Add(step).UnixNano()
	return touched >= moment.Add(-step).UnixNano() && !isFuture
}

// settle makes the notes of the given names trustworthy: files written in this very moment are noted a second time a moment
// later. What is still being written then is remembered as unsettled.
//
// WARNING: call it before Git reads the folder. Notes taken after the reading would hide a write that came in between.
func (notes *folderNotes) settle(top string, names []string) {
	young := notes.touchedLately(names)
	needsPause := false
	for _, name := range young {
		if notes.stamps[name].CTime != 0 {
			needsPause = true
		}
	}
	if needsPause {
		time.Sleep(clockStep)
		notes.readAgain(top, young)
		young = notes.touchedLately(young)
	}
	for _, name := range young {
		notes.unsettled[name] = true
	}
}

func (notes *folderNotes) touchedLately(names []string) []string {
	now := time.Now()
	var young []string
	for _, name := range names {
		if stamp, isThere := notes.stamps[name]; isThere && wasTouchedSince(stamp, now) {
			young = append(young, name)
		}
	}
	return young
}

// doubtRulesSince marks the ignore rules as unsettled when one of their files was written since Git was asked which folders
// it ignores. Git may have answered by the older rules, and a new file in a folder that they still name would go unnoticed.
func (notes *folderNotes) doubtRulesSince(place gitPlace, askedAt time.Time) {
	for name, stamp := range notes.stamps {
		if isIgnoreRuleFile(name) && wasTouchedSince(stamp, askedAt) {
			notes.unsettled[name] = true
		}
	}
	for _, ruleFile := range place.ignoreFiles {
		if stamp, isThere := notes.gitStamps[ruleFile]; isThere && wasTouchedSince(stamp, askedAt) {
			notes.unsettled[ruleFile] = true
		}
	}
}

func (notes *folderNotes) hasLinks() bool {
	for _, kind := range notes.names {
		if kind == kindLink {
			return true
		}
	}
	return false
}

// keepOnly drops the stamps of files that turned out not to belong to the folder. Links stay: one that is made to point
// somewhere else changes every file behind it.
func (notes *folderNotes) keepOnly(members folderMembers) {
	for name := range notes.stamps {
		isKept := members[name] || notes.names[name] == kindLink || isIgnoreRuleFile(name) || isContentRuleFile(name)
		if !isKept {
			delete(notes.stamps, name)
			delete(notes.unsettled, name)
		}
	}
}
