package harnessloop

import "path"

// folderChange is the difference between two notes of a folder: which files have to be read again, and which questions Git has
// to answer again.
type folderChange struct {
	// names are the files that changed, came, or went.
	names map[string]bool
	// places are folders, links, and repositories that came, went, or became something else. Everything below them is read again.
	places map[string]bool
	// hasNewFolders: Git has to say whether it ignores them before anybody opens them.
	hasNewFolders bool
	// changesCommit: the files that name the checked-out commit were touched.
	changesCommit bool
	// changesIgnoreRules: files that Git took so far may be ignored now, and the other way round.
	changesIgnoreRules bool
	// changesContentRules: Git may store files differently whose names, sizes, and times are the same, for example with other
	// line endings. Only a complete look can tell.
	changesContentRules bool
}

func (change folderChange) isNone() bool {
	return len(change.names) == 0 && len(change.places) == 0 && !change.hasNewFolders && !change.changesCommit &&
		!change.changesIgnoreRules && !change.changesContentRules
}

// changeSince compares the notes with earlier ones. A file that does not belong to the folder, because Git ignores it, may
// change and go without a trace here; a new name always counts, because nobody has asked Git about it yet.
func (notes *folderNotes) changeSince(earlier *folderNotes, members folderMembers, place gitPlace) folderChange {
	change := folderChange{names: map[string]bool{}, places: map[string]bool{}}
	for name, kind := range notes.names {
		earlierKind := earlier.names[name]
		if earlierKind == kind {
			continue
		}
		change.names[name] = true
		if kind == kindFolder {
			change.hasNewFolders = true
		}
		if kind != kindFile || (earlierKind != 0 && earlierKind != kindFile) {
			change.places[name] = true
		}
	}
	for name := range earlier.names {
		_, isMember := members[name]
		if isMember && notes.names[name] == 0 {
			change.names[name] = true
		}
	}
	for name := range earlier.stamps {
		if notes.stamps[name] != earlier.stamps[name] {
			change.names[name] = true
			if notes.names[name] == kindLink {
				change.places[name] = true
			}
		}
	}
	for name, isFile := range members {
		_, wasThere := earlier.stamps[name]
		_, isThere := notes.stamps[name]
		if isFile && wasThere != isThere {
			change.names[name] = true
		}
	}
	for name := range earlier.unsettled {
		if _, isGitFile := earlier.gitStamps[name]; !isGitFile {
			change.names[name] = true
		}
	}
	for name := range change.names {
		change.changesIgnoreRules = change.changesIgnoreRules || isIgnoreRuleFile(name)
		change.changesContentRules = change.changesContentRules || isContentRuleFile(name)
	}
	change.changesCommit = notes.differIn(place.commitFiles, earlier)
	change.changesIgnoreRules = change.changesIgnoreRules || notes.differIn(place.ignoreFiles, earlier)
	change.changesContentRules = change.changesContentRules || notes.differIn(place.settingFiles, earlier)
	return change
}

// differIn reports whether one of Git's own files was touched, came, or went.
func (notes *folderNotes) differIn(gitFiles []string, earlier *folderNotes) bool {
	for _, gitFile := range gitFiles {
		now, isThere := notes.gitStamps[gitFile]
		before, wasThere := earlier.gitStamps[gitFile]
		if isThere != wasThere || now != before || earlier.unsettled[gitFile] {
			return true
		}
	}
	return false
}

// covers reports whether the file itself, or a folder or link above it, changed.
func (change folderChange) covers(name string) bool {
	if change.names[name] {
		return true
	}
	if len(change.places) == 0 {
		return false
	}
	for folder := path.Dir(name); folder != "."; folder = path.Dir(folder) {
		if change.places[folder] {
			return true
		}
	}
	return false
}
