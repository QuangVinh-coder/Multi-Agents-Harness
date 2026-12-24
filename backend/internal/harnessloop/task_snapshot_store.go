package harnessloop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

const (
	taskSnapshotDirName          = "harness-task-snapshots"
	defaultSnapshotMaxFileBytes  = int64(500) << 20
	defaultSnapshotMaxTotalBytes = int64(5) << 30
	defaultSnapshotKeep          = 14 * 24 * time.Hour
	defaultLockedFileWait        = 5 * time.Second
	snapshotCleanupEvery         = 24 * time.Hour
)

// Where a task stands in its folder. Every status but taskUndone means that the changes of the task are in the folder.
const (
	taskRunning    = "running"
	taskOpen       = "open" // blocked or stopped: not accepted, not undone
	taskAccepted   = "accepted"
	taskSuperseded = "superseded" // the same task began anew; what this attempt left counts as older files since
	taskUndoing    = "undoing"
	taskUndone     = "undone"
	taskRestoring  = "restoring"
	taskRestored   = "restored"
)

// TaskSnapshots keeps, outside of every project, what a folder looked like before each task and what an undone
// task had left in it. Files are stored as raw bytes under their SHA-256; no Git filter ever sees them.
type TaskSnapshots struct {
	Dir            string
	MaxFileBytes   int64
	MaxTotalBytes  int64
	Keep           time.Duration
	LockedFileWait time.Duration
	Now            func() time.Time

	mu          sync.Mutex
	folderLocks map[string]chan struct{}
	lastCleanup time.Time
	placing     sync.Mutex
	// inUse is held for reading while files are stored that no record names yet, and for writing by the clean-up.
	inUse sync.RWMutex
	// recordFiles is held for writing while a record.json is replaced or removed. The Owner's screen reads the records at
	// any time, also in the middle of an undo.
	// WARNING: on Windows a file cannot be replaced while somebody reads it. Without this lock a screen that refreshes at
	// the wrong moment would make an undo fail.
	recordFiles sync.RWMutex
}

// taskRecord is one start of one task in one folder. Seq grows with every start in the folder, which decides
// what "newest first" means.
type taskRecord struct {
	Seq          int              `json:"seq"`
	Status       string           `json:"status"`
	Folder       string           `json:"folder"`
	ProjectID    domain.ProjectID `json:"projectId"`
	SessionID    domain.SessionID `json:"sessionId,omitempty"`
	Nodes        []taskNodeRef    `json:"nodes"`
	GrantKey     string           `json:"grantKey,omitempty"`
	BaseRevision string           `json:"baseRevision,omitempty"`
	BaseTreeSHA  string           `json:"baseTreeSha,omitempty"`
	IgnoreGlobs  []string         `json:"ignoreGlobs,omitempty"`
	// EndState is the folder as the task's last turn left it; empty while a turn runs or after the daemon died in one.
	EndState     string `json:"endState,omitempty"`
	RestoredFrom int    `json:"restoredFrom,omitempty"`
	// MergeHead is the commit the accepted work of other folders was merged into before the integration task began to write.
	MergeHead string          `json:"mergeHead,omitempty"`
	Undo      *TaskUndoReport `json:"undo,omitempty"`
	// Reason is why this attempt was rejected, for the Owner and the orchestrator who ask later.
	Reason string `json:"reason,omitempty"`
	// Restore is set on the record that a Restore began: what it put back, and what it could not change yet.
	Restore   *TaskRestoreReport `json:"restore,omitempty"`
	CreatedAt time.Time          `json:"createdAt"`
	UpdatedAt time.Time          `json:"updatedAt"`

	dir string
}

type taskNodeRef struct {
	BatchID string `json:"batchId"`
	NodeID  string `json:"nodeId"`
}

func (r *taskRecord) hasNode(batchID, nodeID string) bool {
	for _, n := range r.Nodes {
		if n.BatchID == batchID && n.NodeID == nodeID {
			return true
		}
	}
	return false
}

// start is the folder as it was before the task.
func (r *taskRecord) start() (*folderManifest, error) {
	m := &folderManifest{}
	if err := readJSONFile(filepath.Join(r.dir, "start.json"), m); err != nil {
		return nil, fmt.Errorf("starting snapshot of task %s: %w", r.label(), err)
	}
	return m, nil
}

// rejected is what the task had left when it was undone; empty as long as it was not.
func (r *taskRecord) rejected() (*rejectedVersion, error) {
	v := &rejectedVersion{}
	if err := readJSONFile(filepath.Join(r.dir, "rejected.json"), v); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("rejected version of task %s: %w", r.label(), err)
	}
	return v, nil
}

func (r *taskRecord) label() string {
	if len(r.Nodes) == 0 {
		return string(r.SessionID)
	}
	return r.Nodes[len(r.Nodes)-1].NodeID
}

var taskSnapshotsByDir sync.Map

// OpenTaskSnapshots returns the one TaskSnapshots of dir, so that all callers in the process share its folder locks.
func OpenTaskSnapshots(dir string) *TaskSnapshots {
	created := &TaskSnapshots{
		Dir: filepath.Clean(dir), MaxFileBytes: defaultSnapshotMaxFileBytes, MaxTotalBytes: defaultSnapshotMaxTotalBytes,
		Keep: defaultSnapshotKeep, LockedFileWait: defaultLockedFileWait, Now: func() time.Time { return time.Now().UTC() },
		folderLocks: map[string]chan struct{}{},
	}
	shared, _ := taskSnapshotsByDir.LoadOrStore(foldName(created.Dir), created)
	return shared.(*TaskSnapshots)
}

// TaskSnapshotsForStore finds the snapshots that belong to the daemon data folder st lives in.
func TaskSnapshotsForStore(ctx context.Context, st any) (*TaskSnapshots, error) {
	located, ok := st.(interface {
		HarnessDataDir(ctx context.Context) (string, error)
	})
	if !ok {
		return nil, errors.New("task snapshots need a store that knows its data folder")
	}
	dir, err := located.HarnessDataDir(ctx)
	if err != nil {
		return nil, fmt.Errorf("locate task snapshots: %w", err)
	}
	return OpenTaskSnapshots(filepath.Join(dir, taskSnapshotDirName)), nil
}

func foldName(name string) string {
	if foldFileNames {
		return strings.ToLower(name)
	}
	return name
}

// canonicalFolder follows links in the path of the folder itself, so that two names of one folder share one lock.
func canonicalFolder(root string) (string, error) {
	if strings.TrimSpace(root) == "" {
		return "", ErrWorktreeMissing // never the folder the daemon happens to stand in
	}
	abs, err := filepath.Abs(strings.TrimSpace(root))
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrWorktreeMissing, err)
	}
	return filepath.Clean(real), nil
}

func (t *TaskSnapshots) folderLock(folder string) chan struct{} {
	t.mu.Lock()
	defer t.mu.Unlock()
	key := foldName(folder)
	if t.folderLocks[key] == nil {
		t.folderLocks[key] = make(chan struct{}, 1)
	}
	return t.folderLocks[key]
}

func (t *TaskSnapshots) tryLockFolder(folder string) (func(), bool) {
	lock := t.folderLock(folder)
	select {
	case lock <- struct{}{}:
		return func() { <-lock }, true
	default:
		return nil, false
	}
}

// lockFolder waits until no other task works in the folder, or until stopWait after a stop was asked for.
func (t *TaskSnapshots) lockFolder(ctx context.Context, folder string, shouldStop func() bool, stopWait time.Duration) (func(), error) {
	var stopped time.Time
	poll := time.NewTicker(100 * time.Millisecond)
	defer poll.Stop()
	for {
		if unlock, ok := t.tryLockFolder(folder); ok {
			return unlock, nil
		}
		if stopped.IsZero() && shouldStop != nil && shouldStop() {
			stopped = time.Now()
		}
		if !stopped.IsZero() && time.Since(stopped) >= stopWait {
			return nil, ErrCutoffReached
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-poll.C:
		}
	}
}

func (t *TaskSnapshots) folderDir(folder string) string {
	sum := sha256.Sum256([]byte(foldName(folder)))
	return filepath.Join(t.Dir, "folders", hex.EncodeToString(sum[:16]))
}

// records lists the tasks of a folder, oldest first. A folder without a readable record.json is half a snapshot
// left by a crash: its task never began.
func (t *TaskSnapshots) records(folder string) ([]*taskRecord, error) {
	t.recordFiles.RLock()
	defer t.recordFiles.RUnlock()
	return readTaskRecords(filepath.Join(t.folderDir(folder), "tasks"))
}

func readTaskRecords(tasksDir string) ([]*taskRecord, error) {
	entries, err := os.ReadDir(tasksDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []*taskRecord
	for _, e := range entries {
		rec := &taskRecord{dir: filepath.Join(tasksDir, e.Name())}
		if err := readJSONFile(filepath.Join(rec.dir, "record.json"), rec); errors.Is(err, fs.ErrNotExist) {
			continue
		} else if err != nil {
			return nil, fmt.Errorf("task record %s: %w", rec.dir, err)
		}
		out = append(out, rec)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out, nil
}

// allRecords reads the tasks of every folder that a run has worked in; within one folder the oldest comes first.
func (t *TaskSnapshots) allRecords() ([]*taskRecord, error) {
	t.recordFiles.RLock()
	defer t.recordFiles.RUnlock()
	dirs, err := t.allTaskFolders()
	if err != nil {
		return nil, err
	}
	var out []*taskRecord
	for _, dir := range dirs {
		recs, err := readTaskRecords(dir)
		if err != nil {
			return nil, err
		}
		out = append(out, recs...)
	}
	return out, nil
}

func (t *TaskSnapshots) allTaskFolders() ([]string, error) {
	folders, err := os.ReadDir(filepath.Join(t.Dir, "folders"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	out := make([]string, 0, len(folders))
	for _, f := range folders {
		out = append(out, filepath.Join(t.Dir, "folders", f.Name(), "tasks"))
	}
	return out, err
}

// newTaskDir reserves the next number of the folder. Numbers of crashed starts are not used again.
func (t *TaskSnapshots) newTaskDir(folder string) (int, string, error) {
	tasksDir := filepath.Join(t.folderDir(folder), "tasks")
	if err := os.MkdirAll(tasksDir, 0o700); err != nil {
		return 0, "", err
	}
	entries, err := os.ReadDir(tasksDir)
	if err != nil {
		return 0, "", err
	}
	next := 1
	for _, e := range entries {
		if n, err := strconv.Atoi(e.Name()); err == nil && n >= next {
			next = n + 1
		}
	}
	dir := filepath.Join(tasksDir, fmt.Sprintf("%08d", next))
	return next, dir, os.Mkdir(dir, 0o700)
}

// saveRecord stores where a task stands. The Owner's card, Restore, and the next start of the task read it, also after a
// restart of the daemon. The time set here says when a task was undone or restored; the card shows the latest one first.
func (t *TaskSnapshots) saveRecord(rec *taskRecord) error {
	rec.UpdatedAt = t.Now()
	t.recordFiles.Lock()
	defer t.recordFiles.Unlock()
	return writeJSONFile(filepath.Join(rec.dir, "record.json"), rec)
}

// removeRecord makes a task unknown. What else is stored for it counts as half a snapshot from then on.
func (t *TaskSnapshots) removeRecord(rec *taskRecord) error {
	t.recordFiles.Lock()
	defer t.recordFiles.Unlock()
	return os.Remove(filepath.Join(rec.dir, "record.json"))
}

func readJSONFile(path string, into any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, into)
}

func writeJSONFile(path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return writeFileSafely(path, data)
}

// writeFileSafely leaves either the old file or the whole new one, also when the power fails.
func writeFileSafely(path string, data []byte) error {
	tmp := path + "." + uuid.NewString()[:8] + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = replaceFile(tmp, path)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}

func (t *TaskSnapshots) objectPath(hash string) string {
	return filepath.Join(t.Dir, "objects", hash[:2], hash)
}

func (t *TaskSnapshots) hasObject(hash string, size int64) bool {
	info, err := os.Stat(t.objectPath(hash))
	return err == nil && info.Size() == size
}

func hashFile(path string) (string, int64, error) {
	f, err := os.Open(diskPath(path))
	if err != nil {
		return "", 0, err
	}
	defer f.Close() //nolint:errcheck // read-only
	h := sha256.New()
	n, err := io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), n, err
}

// lostObject reports a stored copy that is gone for good. A store that cannot be read right now is an error instead,
// so that the undo is tried again.
func (t *TaskSnapshots) lostObject(hash string) (bool, error) {
	if hash == "" {
		return false, nil
	}
	err := t.checkObject(hash)
	if errors.Is(err, errObjectDamaged) {
		return true, nil
	}
	if errors.Is(err, fs.ErrNotExist) {
		if _, listErr := os.ReadDir(filepath.Join(t.Dir, "objects")); listErr == nil {
			return true, nil
		}
	}
	return false, err
}

// storeFile copies the file into the store and returns the hash of exactly the bytes that were stored.
func (t *TaskSnapshots) storeFile(path string) (string, int64, error) {
	f, err := os.Open(diskPath(path))
	if err != nil {
		return "", 0, err
	}
	defer f.Close() //nolint:errcheck // read-only
	return t.storeStream(f)
}

func (t *TaskSnapshots) storeStream(r io.Reader) (string, int64, error) {
	objects := filepath.Join(t.Dir, "objects")
	if err := os.MkdirAll(objects, 0o700); err != nil {
		return "", 0, err
	}
	tmp, err := os.CreateTemp(objects, "new-*.tmp")
	if err != nil {
		return "", 0, err
	}
	defer os.Remove(tmp.Name()) //nolint:errcheck // gone after the rename
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), r)
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", 0, err
	}
	hash := hex.EncodeToString(h.Sum(nil))
	// One at a time: files with the same content would replace each other's copy while it is read.
	t.placing.Lock()
	defer t.placing.Unlock()
	if t.checkObject(hash) == nil {
		return hash, n, nil
	}
	if err := os.MkdirAll(filepath.Dir(t.objectPath(hash)), 0o700); err != nil {
		return "", 0, err
	}
	if err := replaceFile(tmp.Name(), t.objectPath(hash)); err != nil && !t.hasObject(hash, n) {
		return "", 0, err
	}
	return hash, n, nil
}

var errObjectDamaged = errors.New("the stored copy is damaged")

// checkObject reads the stored bytes again: nothing is removed from a folder on the word of a file name.
func (t *TaskSnapshots) checkObject(hash string) error {
	got, _, err := hashFile(t.objectPath(hash))
	if err != nil {
		return fmt.Errorf("stored copy %s: %w", hash, err)
	}
	if got != hash {
		return fmt.Errorf("%w: %s", errObjectDamaged, hash)
	}
	return nil
}
