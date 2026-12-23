package harnessloop

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// HarnessLeaseRelPath is the canonical signed lease path consumed by Wave 2 Unity & Blender bridges.
	HarnessLeaseRelPath = "Library/AntigravityBridgeV2/harness_lease.json"
	// OperationJournalRelPath is the Unity Antigravity Bridge v2 undo/operation journal path.
	OperationJournalRelPath = "Library/AntigravityBridgeV2/operation_journal.jsonl"

	HarnessLeaseEnvToken = "HARNESS_LEASE_TOKEN"
	HarnessLeaseEnvFile  = "HARNESS_LEASE_FILE"
	HarnessLeaseEnvID    = "HARNESS_LEASE_ID"

	HarnessLeaseSchemaVersion = 1
)

var (
	// ErrInvalidHarnessLease is returned when a harness_lease.json file or token fails verification.
	ErrInvalidHarnessLease = errors.New("invalid or expired harness lease")
	// ErrDetachedHeadLease is returned when attempting an in-place branch lease on a detached Git HEAD.
	ErrDetachedHeadLease = errors.New("in-place branch lease requires a named non-protected git branch (HEAD is detached)")
)

// WorkspaceLeaseStore is the subset of sqlite store.Store methods required by WorkspaceLeaseManager.
type WorkspaceLeaseStore interface {
	GetHarnessProjectPolicy(ctx context.Context, projectID domain.ProjectID) (store.HarnessProjectPolicy, error)
	AcquireHarnessResourceLease(ctx context.Context, in store.AcquireHarnessResourceLeaseInput) (store.HarnessResourceLease, error)
	RenewHarnessResourceLease(ctx context.Context, resourceKey string, holderSessionID domain.SessionID, holderRunID string, ttl time.Duration) (store.HarnessResourceLease, error)
	ReleaseHarnessResourceLease(ctx context.Context, resourceKey string, holderSessionID domain.SessionID, holderRunID string) (bool, error)
	ReleaseHarnessResourceLeasesForRun(ctx context.Context, holderSessionID domain.SessionID, holderRunID string) (int, error)
	ReapExpiredHarnessResourceLeases(ctx context.Context, now time.Time) ([]store.HarnessResourceLease, error)
	ListAllActiveHarnessResourceLeases(ctx context.Context) ([]store.HarnessResourceLease, error)
}

// HarnessLeasePayload is the shared signed JSON contract written to
// <workspaceRoot>/Library/AntigravityBridgeV2/harness_lease.json.
type HarnessLeasePayload struct {
	Version           int      `json:"version"`
	LeaseID           string   `json:"leaseId"`
	ProjectID         string   `json:"projectId"`
	SessionID         string   `json:"sessionId"`
	RunID             string   `json:"runId"`
	GuildID           string   `json:"guildId"`
	WorkspaceRoot     string   `json:"workspaceRoot"`
	BranchName        string   `json:"branchName"`
	ProtectedBranches []string `json:"protectedBranches"`
	AutonomyMode      string   `json:"autonomyMode"`
	TokenSHA256       string   `json:"tokenSha256"`
	AcquiredAt        string   `json:"acquiredAt"`
	ExpiresAt         string   `json:"expiresAt"`
}

// AcquireWorkspaceLeaseRequest configures an InPlaceBranchLease + sequential HardwareResourceMutex acquisition.
type AcquireWorkspaceLeaseRequest struct {
	ProjectID         domain.ProjectID
	SessionID         domain.SessionID
	RunID             string
	BatchID           string // the unified run the lease is for, so that its Stop finds it
	GuildID           string
	WorkspaceRoot     string
	WorkspaceMode     string
	AutonomyMode      string
	ProtectedBranches []string
	IgnoreGlobs       []string
	RequiredMutexKeys []string
	NeedsUnityMutex   bool
	HolderPID         int
	TTL               time.Duration
	WaitTimeout       time.Duration
	PollInterval      time.Duration
	RenewInterval     time.Duration
}

type journalBackupEntry struct {
	originalPath string
	backupPath   string
}

// ActiveWorkspaceLease represents a live InPlaceBranchLease and held HardwareResourceMutex set.
type ActiveWorkspaceLease struct {
	LeaseID         string
	ProjectID       domain.ProjectID
	SessionID       domain.SessionID
	RunID           string
	GuildID         string
	WorkspaceRoot   string
	WorkspaceMode   string
	AutonomyMode    string
	BranchName      string
	PreLeaseHeadSHA string
	PreLeaseTreeSHA string
	RawToken        string
	TokenSHA256     string
	LeaseFilePath   string
	ResourceKeys    []string
	AcquiredAt      time.Time
	ExpiresAt       time.Time
	Payload         HarnessLeasePayload

	mgr            *WorkspaceLeaseManager
	journalDir     string
	journalBackups []journalBackupEntry
	unmaskToken    func()
	stopRenew      context.CancelFunc
	renewWG        sync.WaitGroup
	mu             sync.Mutex
	released       bool
}

// EnvVars returns the worker environment variable pairs exposing the lease ID and signed lease file path.
// Only ZERO_TOUCH_DEV_LEASE also exposes the raw lease token: under MANUAL_GRANTS a bridge must see
// no token at all to ask the Owner for approval, since it rejects a token that does not verify.
func (l *ActiveWorkspaceLease) EnvVars() []string {
	if l == nil || l.RawToken == "" {
		return nil
	}
	vars := make([]string, 0, 3)
	if l.AutonomyMode == store.HarnessAutonomyZeroTouchDevLease {
		vars = append(vars, HarnessLeaseEnvToken+"="+l.RawToken)
	}
	vars = append(vars, HarnessLeaseEnvID+"="+l.LeaseID)
	if strings.TrimSpace(l.LeaseFilePath) != "" {
		vars = append(vars, HarnessLeaseEnvFile+"="+l.LeaseFilePath)
	}
	return vars
}

// HasJournalBackup reports whether an existing operation_journal.jsonl was snapshotted prior to execution.
func (l *ActiveWorkspaceLease) HasJournalBackup() bool {
	return l != nil && len(l.journalBackups) > 0
}

// RestoreJournalBackup restores backed-up operation_journal.jsonl file(s) if an aborted turn corrupted the journal.
func (l *ActiveWorkspaceLease) RestoreJournalBackup() error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	backups := append([]journalBackupEntry(nil), l.journalBackups...)
	l.mu.Unlock()

	for _, b := range backups {
		if err := copyFileAtomic(b.backupPath, b.originalPath, 0o644); err != nil {
			return fmt.Errorf("restore journal backup %s: %w", b.originalPath, err)
		}
	}
	return nil
}

// Release immediately revokes and deletes Library/AntigravityBridgeV2/harness_lease.json,
// cleans up temporary journal backups, stops background renewal, and releases all held SQLite mutexes.
// Safe to call multiple times via defer.
func (l *ActiveWorkspaceLease) Release(ctx context.Context) error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	if l.released {
		l.mu.Unlock()
		return nil
	}
	l.released = true
	stopRenew := l.stopRenew
	leaseFile := l.LeaseFilePath
	journalDir := l.journalDir
	keys := append([]string(nil), l.ResourceKeys...)
	mgr := l.mgr
	sid := l.SessionID
	rid := l.RunID
	l.mu.Unlock()
	workspaceLeases.release(l)

	if l.unmaskToken != nil {
		time.AfterFunc(secretRedactionGrace, l.unmaskToken)
	}
	if stopRenew != nil {
		stopRenew()
	}
	l.renewWG.Wait()

	var errs []error
	if strings.TrimSpace(leaseFile) != "" {
		if err := os.Remove(leaseFile); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, fmt.Errorf("remove harness lease file %s: %w", leaseFile, err))
		}
	}
	if strings.TrimSpace(journalDir) != "" {
		_ = os.RemoveAll(journalDir)
	}

	if mgr != nil && mgr.Store != nil {
		releaseCtx := ctx
		if releaseCtx == nil {
			releaseCtx = context.Background()
		} else {
			releaseCtx = context.WithoutCancel(releaseCtx)
		}
		// Release keys in reverse acquisition order, then ensure run cleanup.
		for i := len(keys) - 1; i >= 0; i-- {
			if _, err := mgr.Store.ReleaseHarnessResourceLease(releaseCtx, keys[i], sid, rid); err != nil {
				errs = append(errs, err)
			}
		}
		if _, err := mgr.Store.ReleaseHarnessResourceLeasesForRun(releaseCtx, sid, rid); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// WorkspaceLeaseManager coordinates InPlaceBranchLease safety, sequential HardwareResourceMutex
// acquisition, signed harness_lease.json lifecycle, and startup crash recovery.
type WorkspaceLeaseManager struct {
	Store WorkspaceLeaseStore
	NowFn func() time.Time
}

func (m *WorkspaceLeaseManager) now() time.Time {
	if m != nil && m.NowFn != nil {
		return m.NowFn().UTC()
	}
	return time.Now().UTC()
}

// EnsureProtectedBranches merges caller-supplied protected branches with mandatory "main" and "master".
func EnsureProtectedBranches(branches []string) []string {
	seen := make(map[string]struct{}, len(branches)+2)
	out := make([]string, 0, len(branches)+2)
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		key := strings.ToLower(trimmed)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	add("main")
	add("master")
	for _, b := range branches {
		add(b)
	}
	return out
}

// IsProtectedBranch reports whether branchName matches main, master, or any entry in protectedBranches.
func IsProtectedBranch(branchName string, protectedBranches []string) bool {
	clean := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(branchName), "refs/heads/"))
	if clean == "" {
		return true
	}
	for _, pb := range EnsureProtectedBranches(protectedBranches) {
		if strings.EqualFold(clean, pb) {
			return true
		}
	}
	return false
}

// ResolveCurrentGitBranch resolves the active named Git branch of workspaceRoot,
// returning ErrDetachedHeadLease if HEAD is detached.
func ResolveCurrentGitBranch(ctx context.Context, workspaceRoot string) (string, error) {
	symOut, symErr := runGitCommand(ctx, workspaceRoot, "symbolic-ref", "--short", "-q", "HEAD")
	if symErr == nil {
		if branch := strings.TrimSpace(string(symOut)); branch != "" && branch != "HEAD" {
			return branch, nil
		}
	}
	revOut, revErr := runGitCommand(ctx, workspaceRoot, "rev-parse", "--abbrev-ref", "HEAD")
	if revErr != nil {
		return "", fmt.Errorf("resolve git branch in %s: %w", workspaceRoot, revErr)
	}
	branch := strings.TrimSpace(string(revOut))
	if branch == "" || branch == "HEAD" {
		return "", fmt.Errorf("%w in %s", ErrDetachedHeadLease, workspaceRoot)
	}
	return branch, nil
}

// NormalizeWorkspaceMutexRoot normalizes a workspace path for cross-caller mutex key identity.
func NormalizeWorkspaceMutexRoot(workspaceRoot string) string {
	trimmed := strings.TrimSpace(workspaceRoot)
	if trimmed == "" {
		return ""
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		abs = filepath.Clean(trimmed)
	}
	norm := filepath.ToSlash(filepath.Clean(abs))
	if runtime.GOOS == "windows" {
		norm = strings.ToLower(norm)
	}
	return norm
}

// CanonicalizeMutexKeys expands <root> placeholders, adds mandatory workspace/unity keys when applicable,
// deduplicates, and sorts keys in strict deadlock-free acquisition order:
// 1. gpu:host -> 2. blender:host -> 3. unity:<root> -> 4. workspace:<root> -> 5. other keys lexicographically.
func CanonicalizeMutexKeys(workspaceRoot, workspaceMode string, requested []string, needsUnityMutex bool) []string {
	normRoot := NormalizeWorkspaceMutexRoot(workspaceRoot)
	rawList := make([]string, 0, len(requested)+2)
	rawList = append(rawList, requested...)
	if needsUnityMutex && normRoot != "" {
		rawList = append(rawList, store.HarnessResourceKeyUnityWorkspace(normRoot))
	}
	if strings.EqualFold(strings.TrimSpace(workspaceMode), store.HarnessWorkspaceModeInPlaceBranchLease) && normRoot != "" {
		rawList = append(rawList, store.HarnessResourceKeyWorkspace(normRoot))
	}

	seen := make(map[string]struct{}, len(rawList))
	keys := make([]string, 0, len(rawList))
	for _, raw := range rawList {
		k := expandMutexKeyPlaceholders(raw, normRoot)
		if k == "" {
			continue
		}
		if _, ok := seen[k]; ok {
			continue
		}
		seen[k] = struct{}{}
		keys = append(keys, k)
	}

	sort.Slice(keys, func(i, j int) bool {
		pi, pj := mutexKeyPriority(keys[i]), mutexKeyPriority(keys[j])
		if pi != pj {
			return pi < pj
		}
		return keys[i] < keys[j]
	})
	return keys
}

func expandMutexKeyPlaceholders(raw, normRoot string) string {
	k := strings.TrimSpace(raw)
	if k == "" {
		return ""
	}
	lower := strings.ToLower(k)
	switch {
	case lower == store.HarnessResourceKeyGPUHost:
		return store.HarnessResourceKeyGPUHost
	case lower == store.HarnessResourceKeyBlenderHost:
		return store.HarnessResourceKeyBlenderHost
	case lower == "unity:<root>" || lower == "unity:{root}" || lower == "unity:{workspace}" || lower == "unity":
		if normRoot == "" {
			return ""
		}
		return store.HarnessResourceKeyUnityWorkspace(normRoot)
	case lower == "workspace:<root>" || lower == "workspace:{root}" || lower == "workspace:{workspace}" || lower == "workspace":
		if normRoot == "" {
			return ""
		}
		return store.HarnessResourceKeyWorkspace(normRoot)
	case strings.HasPrefix(lower, "unity:"):
		rest := strings.TrimSpace(k[len("unity:"):])
		return store.HarnessResourceKeyUnityWorkspace(NormalizeWorkspaceMutexRoot(rest))
	case strings.HasPrefix(lower, "workspace:"):
		rest := strings.TrimSpace(k[len("workspace:"):])
		return store.HarnessResourceKeyWorkspace(NormalizeWorkspaceMutexRoot(rest))
	default:
		return k
	}
}

func mutexKeyPriority(key string) int {
	switch {
	case key == store.HarnessResourceKeyGPUHost:
		return 1
	case key == store.HarnessResourceKeyBlenderHost:
		return 2
	case strings.HasPrefix(key, "unity:"):
		return 3
	case strings.HasPrefix(key, "workspace:"):
		return 4
	default:
		return 5
	}
}

func generateLeaseToken() (rawToken string, tokenSHA256 string, err error) {
	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", "", fmt.Errorf("generate lease token entropy: %w", err)
	}
	rawToken = "hlt_" + hex.EncodeToString(buf[:])
	tokenSHA256 = sha256Hex(rawToken)
	return rawToken, tokenSHA256, nil
}

func writeSignedHarnessLeaseFile(leaseFilePath string, payload HarnessLeasePayload) error {
	dir := filepath.Dir(leaseFilePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create harness lease directory %s: %w", dir, err)
	}
	encoded, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal harness_lease.json: %w", err)
	}
	encoded = append(encoded, '\n')
	tmpFile, err := os.CreateTemp(dir, "harness_lease.*.tmp")
	if err != nil {
		return fmt.Errorf("create temp harness_lease.json: %w", err)
	}
	tmpPath := tmpFile.Name()
	if _, err := tmpFile.Write(encoded); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("write temp harness_lease.json: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close temp harness_lease.json: %w", err)
	}
	if err := os.Rename(tmpPath, leaseFilePath); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("commit harness_lease.json: %w", err)
	}
	return nil
}

func backupOperationJournals(absRoot string) (string, []journalBackupEntry, error) {
	candidates := []string{
		filepath.Join(absRoot, filepath.FromSlash(OperationJournalRelPath)),
		filepath.Join(absRoot, "operation_journal.jsonl"),
	}
	var existing []string
	for _, p := range candidates {
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() {
			existing = append(existing, p)
		}
	}
	if len(existing) == 0 {
		return "", nil, nil
	}
	backupDir, err := os.MkdirTemp("", "harness-opjournal-backup-*")
	if err != nil {
		return "", nil, fmt.Errorf("create operation_journal backup dir: %w", err)
	}
	backups := make([]journalBackupEntry, 0, len(existing))
	for i, src := range existing {
		dst := filepath.Join(backupDir, fmt.Sprintf("journal_%d_%s", i, filepath.Base(src)))
		if err := copyFileAtomic(src, dst, 0o600); err != nil {
			_ = os.RemoveAll(backupDir)
			return "", nil, fmt.Errorf("backup %s: %w", src, err)
		}
		backups = append(backups, journalBackupEntry{
			originalPath: src,
			backupPath:   dst,
		})
	}
	return backupDir, backups, nil
}

func copyFileAtomic(src, dst string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".copy-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := io.Copy(tmp, in); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	_ = os.Chmod(tmpPath, perm)
	if err := os.Rename(tmpPath, dst); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}
