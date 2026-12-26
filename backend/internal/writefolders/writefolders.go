// Package writefolders knows where one worker may create and change files, and refuses every other place.
//
// The daemon pins the folders into the environment of the agent's process when it starts it. Everything that guards a write
// reads them from there: the sandbox settings of Codex, and the check that Claude Code and Antigravity ask before each of their
// file tools. A process without them is not confined. That is the case for the Orchestrator, for reviewers, which cannot
// write anyway, and for an agent that the user runs without the app.
package writefolders

import (
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/fspath"
)

// EnvironmentVariable carries the folders of a worker, as JSON, to the processes of its agent.
const EnvironmentVariable = "AO_WRITE_FOLDERS"

// Folders are the places in which one worker may create and change files.
type Folders struct {
	// Folder is the workplace of the task: the project folder, or its own copy.
	Folder string `json:"folder"`
	// Besides are the few places outside it that every task needs: its artifact and evidence folders and the system folder
	// for temporary files.
	Besides []string `json:"besides,omitempty"`
}

// EnvironmentValue writes the folders the way FromEnvironment reads them.
func (folders Folders) EnvironmentValue() string {
	encoded, encodeError := json.Marshal(folders)
	if encodeError != nil {
		// Not empty on purpose: an empty value would mean "not confined", an unreadable one refuses every write.
		return "unreadable"
	}
	return string(encoded)
}

// FromEnvironment reads the folders of the worker that a process belongs to. isConfined is false when none are pinned.
//
// WARNING: a value that cannot be read still means "confined", with an error. The caller must then refuse; letting the write
// pass would switch the guard off by damaging the variable.
func FromEnvironment(value string) (folders Folders, isConfined bool, readError error) {
	if strings.TrimSpace(value) == "" {
		return Folders{}, false, nil
	}
	if decodeError := json.Unmarshal([]byte(value), &folders); decodeError != nil {
		return Folders{}, true, errors.Errorf("read the folders of this session: %w", decodeError)
	}
	if !filepath.IsAbs(folders.Folder) {
		return Folders{}, true, errors.Errorf("the folder of this session is not a full path: %q", folders.Folder)
	}
	return folders, true, nil
}

// OutsideError refuses a write outside the folders of a worker. Its text goes to the agent.
type OutsideError struct {
	Target string
	Folder string
}

// Error names the refused file and the folder in which the agent may work.
func (refusal *OutsideError) Error() string {
	return "AO refused this write: " + refusal.Target + " is outside the folder of this session, " + refusal.Folder +
		". Create and change files only inside that folder. Do not look for another way to write there."
}

// Refuse returns the reason why the worker may not write the target, or nil when it may. A target that is not a full path
// counts from workingFolder, or from the worker's own folder when workingFolder is empty.
//
// It compares the places on the disk, not the texts. "D:\Shop2" is not inside "D:\Shop", "d:/shop/../secret" is not inside it
// either, and a folder link inside it that leads out is outside.
func (folders Folders) Refuse(target, workingFolder string) error {
	refusal := &OutsideError{Target: target, Folder: folders.Folder}
	if strings.TrimSpace(target) == "" {
		return refusal
	}
	if strings.TrimSpace(workingFolder) == "" {
		workingFolder = folders.Folder
	}
	allowedPlaces := folders.realPlaces()
	for _, reading := range readingsOf(target, workingFolder) {
		realTarget, resolveError := realPath(reading)
		if resolveError != nil || !isInsideOne(realTarget, allowedPlaces) {
			return refusal
		}
	}
	return nil
}

func (folders Folders) realPlaces() []string {
	var places []string
	for _, place := range append([]string{folders.Folder}, folders.Besides...) {
		if !filepath.IsAbs(place) {
			continue
		}
		resolved, resolveError := realPath(filepath.Clean(place))
		if resolveError == nil {
			places = append(places, resolved)
		}
	}
	return places
}

// readingsOf returns every file that the target may mean. Agents read some spellings differently: "~" is the home folder for
// one and a normal name for another, "/d/Shop" is drive D for a Unix shell on Windows and a folder "d" for Windows itself. The
// write is allowed only when each reading lies inside, so the check does not have to know which agent asks.
func readingsOf(target, workingFolder string) []string {
	spelled := withoutLongPathPrefix(strings.TrimSpace(target))
	written := filepath.FromSlash(spelled)
	if !filepath.IsAbs(written) {
		// WARNING: joined as text. filepath.Join would drop the ".." before the disk was asked about a folder link in front
		// of it. A drive without a slash ("D:file") and a path from the root of the drive ("\file") have to stay whole; the
		// operating system completes them below.
		if filepath.VolumeName(written) == "" && !os.IsPathSeparator(written[0]) {
			written = workingFolder + string(filepath.Separator) + written
		}
	}
	readings := []string{written}
	if spelled == "~" || strings.HasPrefix(spelled, "~/") || strings.HasPrefix(spelled, `~\`) {
		home, homeError := os.UserHomeDir()
		if homeError == nil {
			readings = append(readings, filepath.Join(home, strings.TrimLeft(spelled[1:], `/\`)))
		}
	}
	if drivePath := unixShellDrivePath(spelled); runtime.GOOS == "windows" && drivePath != "" {
		readings = append(readings, drivePath)
	}
	var complete []string
	for _, reading := range readings {
		absolute, absoluteError := filepath.Abs(reading)
		if absoluteError != nil {
			return []string{""} // no such place: refused by realPath
		}
		complete = append(complete, absolute)
		if filepath.IsAbs(reading) {
			// The same path once more, with each ".." applied after the folder link in front of it was followed.
			complete = append(complete, fspath.ResolveInOrder(reading))
		}
	}
	return complete
}

// withoutLongPathPrefix removes the Windows prefix for long paths, so that `\\?\D:\Shop\a.txt` is compared like D:\Shop\a.txt.
func withoutLongPathPrefix(target string) string {
	const longPathPrefix = `\\?\`
	if runtime.GOOS != "windows" || !strings.HasPrefix(filepath.FromSlash(target), longPathPrefix) {
		return target
	}
	rest := target[len(longPathPrefix):]
	if len(rest) >= len(`D:\`) && rest[1] == ':' {
		return rest
	}
	return target
}

// unixShellDrivePath turns "/d/Shop/a.txt" into "D:\Shop\a.txt", and returns "" for every other spelling.
func unixShellDrivePath(target string) string {
	if len(target) < len("/d/") || target[0] != '/' || target[2] != '/' {
		return ""
	}
	letter := strings.ToUpper(target[1:2])
	if letter < "A" || letter > "Z" {
		return ""
	}
	return letter + ":" + filepath.FromSlash(target[2:])
}

// realPath follows every folder link and short name in a path whose last parts may not exist yet, because the write is about to
// create them.
func realPath(absolute string) (string, error) {
	if !filepath.IsAbs(absolute) {
		return "", errors.Errorf("not a full path: %q", absolute)
	}
	existing := filepath.Clean(absolute)
	notYetThere := ""
	for {
		// WARNING: Lstat, not Stat. A link to a place that does not exist is there itself, and a write through it lands
		// outside. It has to reach fspath.Resolved, which fails on it.
		_, statError := os.Lstat(existing)
		if statError == nil {
			break
		}
		if !errors.Is(statError, fs.ErrNotExist) {
			return "", statError
		}
		parent := filepath.Dir(existing)
		if parent == existing {
			return "", statError
		}
		notYetThere = filepath.Join(filepath.Base(existing), notYetThere)
		existing = parent
	}
	resolved, resolveError := fspath.Resolved(existing)
	if resolveError != nil {
		return "", resolveError
	}
	return filepath.Join(resolved, notYetThere), nil
}

func isInsideOne(target string, places []string) bool {
	for _, place := range places {
		relative, relativeError := filepath.Rel(place, target)
		if relativeError != nil {
			continue // another drive
		}
		if relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			return true
		}
	}
	return false
}
