package harnessloop

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func init() {
	// TestRunLintTest_TimeoutKillsProcessTree steers its helper process through
	// these two variables. They are test controls, not part of the product list.
	hostEnvAllowlist["HARNESSLOOP_HELPER_MODE"] = true
	hostEnvAllowlist["HARNESSLOOP_CHILD_PID_FILE"] = true
}

// TestHelperVerificationCommand is the project command run by the tests below.
// Its instructions arrive the way a project's own variables do.
func TestHelperVerificationCommand(t *testing.T) {
	if slices.Contains(os.Args, "print-dev-vars") {
		data, _ := os.ReadFile(".dev.vars")
		fmt.Printf("the file says %s", data)
		os.Exit(1)
	}
	secret := os.Getenv("PROJECT_API_TOKEN")
	switch os.Getenv("PROJECT_HELPER") {
	case "":
		return
	case "print":
		lines := []string{
			"flag=" + os.Getenv("PROJECT_FLAG"), "lease=" + os.Getenv(HarnessLeaseEnvID), "rev=" + os.Getenv("AO_TARGET_REVISION"),
			"raw=" + secret, "url=" + url.QueryEscape(secret), "basic=" + base64.StdEncoding.EncodeToString([]byte("me:"+secret)),
			"lease token=" + os.Getenv(HarnessLeaseEnvToken),
		}
		// Two writes on two streams split the secret in the middle.
		fmt.Fprint(os.Stdout, strings.Join(lines, "\n"), "\nsplit=", secret[:9])
		time.Sleep(50 * time.Millisecond)
		fmt.Fprint(os.Stderr, secret[9:], "\n")
		if dir := os.Getenv("AO_HARNESS_EVIDENCE_DIR"); dir != "" {
			_ = os.WriteFile(filepath.Join(dir, "run.log"), []byte(strings.Join(lines, "\n")), 0o600)
			_ = os.WriteFile(filepath.Join(dir, "shot.png"), []byte("\x89PNG "+secret), 0o600)
		}
	case "long":
		// The secret starts 5 bytes before the output limit.
		fmt.Print(strings.Repeat(".", maxLintTestOutputBytes-5), secret, strings.Repeat(".", 4096))
	}
	if os.Getenv("PROJECT_HELPER_EXIT") != "" {
		os.Exit(1)
	}
	os.Exit(0)
}

func helperCommand(t *testing.T) string {
	t.Helper()
	exe, err := os.Executable()
	require.NoError(t, err)
	return `"` + filepath.ToSlash(exe) + `" -test.run=TestHelperVerificationCommand`
}

func TestRunLintTest_InheritsOnlyAllowlistedHostEnv(t *testing.T) {
	canaries := map[string]string{
		"SLICE1_CANARY_TOKEN": "canary-value-1", "GITHUB_TOKEN": "canary-value-2", "AWS_SECRET_ACCESS_KEY": "canary-value-3",
		"AO_CANARY_PORT": "canary-value-4", "HTTPS_PROXY": "http://u:canary-value-5@127.0.0.1:9", "GOFLAGS": "-tags=canary-value-6",
		"NODE_OPTIONS": "--title=canary-value-7", "HARNESS_LEASE_TOKEN": "canary-value-8", "PATHOLOGICAL": "canary-value-9",
	}
	for name, value := range canaries {
		t.Setenv(name, value)
	}
	listEnv := "env"
	if runtime.GOOS == "windows" {
		listEnv = "cmd /C set"
	}
	for _, overrides := range [][]string{nil, {"OWNER_DECLARED=yes"}} {
		res, err := RunLintTestWithEnv(context.Background(), t.TempDir(), "", listEnv, overrides, time.Minute, nil)
		require.NoError(t, err)
		require.True(t, res.Passed)
		// The output lists this machine's environment, so failures name variables only.
		if strings.Contains(res.Output, "canary-value") {
			t.Errorf("overrides=%v: a host variable outside the allowlist reached the command", overrides)
		}
		seen := 0
		for line := range strings.Lines(res.Output) {
			name, _, ok := strings.Cut(line, "=")
			// The shell itself adds these.
			if !ok || slices.Contains([]string{"PROMPT", "PWD", "SHLVL", "_", "OLDPWD", "OWNER_DECLARED"}, name) {
				continue
			}
			seen++
			if !hostEnvAllowlist[strings.ToUpper(name)] {
				t.Errorf("overrides=%v: unexpected variable %s", overrides, name)
			}
		}
		if seen < 5 {
			t.Errorf("overrides=%v: command saw only %d host variables, want a usable environment", overrides, seen)
		}
		if got := strings.Contains(res.Output, "OWNER_DECLARED=yes"); got != (overrides != nil) {
			t.Errorf("overrides=%v: override present = %v", overrides, got)
		}
	}
}

func TestRunLintTest_RealToolchainsStillRun(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module example.com/slice1\n\ngo 1.21\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "main_test.go"), []byte("package main\n\nimport (\n\t\"fmt\"\n\t\"testing\"\n)\n\nfunc TestX(t *testing.T) { fmt.Println(\"built and ran\") }\n"), 0o644))
	commands := []string{"go version", "go test -count=1 -v ."}
	if _, err := exec.LookPath("node"); err == nil {
		commands = append(commands, "node --version")
	}
	for _, command := range commands {
		res, err := RunLintTest(context.Background(), dir, "", command, 3*time.Minute, nil)
		require.NoError(t, err, command)
		require.True(t, res.Passed, "%s: %s", command, res.Output)
		require.NotEmpty(t, strings.TrimSpace(res.Output), command)
	}
}

func TestHostEnvAllowlist_HoldsNoCredentialOrHarnessNames(t *testing.T) {
	require.Greater(t, len(hostEnvAllowlist), 50)
	for name := range hostEnvAllowlist {
		if secretredact.SensitiveName(name) || strings.HasPrefix(name, "AO_") || strings.Contains(name, "PROXY") ||
			strings.HasSuffix(name, "_OPTIONS") || strings.HasSuffix(name, "FLAGS") {
			t.Errorf("%s must not be inherited", name)
		}
	}
	require.True(t, hostEnvAllowlist["HARNESS_ENABLE_AGY_ACCOUNTS"], "POL-02 must reach child processes")
}

func TestComposeVerificationEnv_Precedence(t *testing.T) {
	env := composeVerificationEnv(
		map[string]string{"B": "project", "SHARED": "project", "AO_DATA_DIR": "forged", "harness_lease_id": "forged"},
		[]string{"SHARED=harness", "HARNESS_LEASE_ID=real"},
	)
	require.Equal(t, []string{"B=project", "SHARED=harness", "HARNESS_LEASE_ID=real"}, env)
}

func TestRunLintTest_MasksSecretAtTheOutputLimit(t *testing.T) {
	var digests []string
	for _, secret := range []string{"limit-Secret-0123456789", "other-Secret-abcdefghij"} {
		env := []string{"PROJECT_HELPER=long", "PROJECT_HELPER_EXIT=1", "PROJECT_API_TOKEN=" + secret}
		res, err := RunLintTestWithEnv(context.Background(), t.TempDir(), "", helperCommand(t), env, time.Minute, nil)
		require.NoError(t, err)
		require.False(t, res.Passed)
		body, truncated := strings.CutSuffix(res.Output, "\n... [truncated]")
		require.True(t, truncated)
		require.LessOrEqual(t, len(body), maxLintTestOutputBytes)
		require.Equal(t, "[REDA", strings.Trim(body, "."), "only a piece of the placeholder may precede the cut")
		require.Equal(t, sha256Hex(res.Output), res.Digest)
		digests = append(digests, res.Digest)
	}
	require.Equal(t, digests[0], digests[1], "the digest must not depend on the secret")
}

func TestLimitedBuffer_KeepsOldSemanticsWithoutSecrets(t *testing.T) {
	for _, tc := range []struct{ size, maxBytes int }{{0, 10}, {9, 10}, {10, 10}, {11, 10}, {500_000, 10}, {5, 0}} {
		text := strings.Repeat("0123456789", tc.size/10+1)[:tc.size]
		buf := &limitedBuffer{maxBytes: tc.maxBytes}
		for i := 0; i < len(text); i += 4096 {
			chunk := text[i:min(len(text), i+4096)]
			n, err := buf.Write([]byte(chunk))
			require.NoError(t, err)
			require.Equal(t, len(chunk), n)
		}
		want := text
		if tc.maxBytes == 0 {
			want = ""
		} else if len(text) > tc.maxBytes {
			want = text[:tc.maxBytes] + "\n... [truncated]"
		}
		require.Equal(t, want, buf.String())
		require.LessOrEqual(t, buf.buf.Len(), tc.maxBytes+secretredact.Lookahead, "memory must stay bounded")
	}
}

func TestRunLintTest_MasksStartError(t *testing.T) {
	const secret = "start-Secret-0123456789"
	// A file that exists but cannot run: the start error then quotes its path.
	broken := filepath.Join(t.TempDir(), secret, "tool.exe")
	require.NoError(t, os.MkdirAll(filepath.Dir(broken), 0o755))
	require.NoError(t, os.WriteFile(broken, []byte("not a program"), 0o755))
	command := `"` + filepath.ToSlash(broken) + `"`

	_, err := RunLintTestWithEnv(context.Background(), t.TempDir(), "", command, []string{"MY_TOKEN=" + secret}, time.Minute, nil)
	require.ErrorContains(t, err, "start test command")
	require.ErrorContains(t, err, secretredact.Placeholder)
	require.ErrorContains(t, err, "tool.exe", "the rest of the error must stay readable")
	require.NotContains(t, err.Error(), secret)
}

type verificationFixture struct {
	store   *store.Store
	dir     string
	project domain.ProjectID
	session domain.SessionID
}

// newVerificationFixture seeds a project with its own variables, a session on
// an approved Grant, and a Git workspace on a dev branch.
func newVerificationFixture(t *testing.T, autonomy string, projectEnv map[string]string) verificationFixture {
	t.Helper()
	ctx := context.Background()
	f := verificationFixture{store: sqlitetest.MustOpen(t), dir: t.TempDir(), project: "proj-slice1"}
	runGit(t, f.dir, "init", "-b", "dev-slice1")
	runGit(t, f.dir, "config", "user.email", "slice1@example.com")
	runGit(t, f.dir, "config", "user.name", "Slice One")
	require.NoError(t, os.WriteFile(filepath.Join(f.dir, "app.txt"), []byte("v1\n"), 0o644))
	runGit(t, f.dir, "add", ".")
	runGit(t, f.dir, "commit", "-m", "init")

	now := time.Now().UTC().Truncate(time.Second)
	require.NoError(t, f.store.UpsertProject(ctx, domain.ProjectRecord{
		ID: string(f.project), Path: f.dir, RegisteredAt: now, Config: domain.ProjectConfig{Env: projectEnv},
	}))
	require.NoError(t, f.store.SetProjectHarnessCommands(ctx, f.project, "", helperCommand(t)))
	_, err := f.store.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: f.project, AutonomyMode: autonomy, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileGeneric,
	})
	require.NoError(t, err)
	sess, err := f.store.CreateSession(ctx, domain.SessionRecord{
		ProjectID: f.project, DisplayName: "Slice 1 Worker", Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "dev-slice1", WorkspacePath: f.dir, Model: "gpt-6.2-sol"},
		CreatedAt: now, UpdatedAt: now,
	})
	require.NoError(t, err)
	f.session = sess.ID
	_, err = f.store.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: f.session, Scope: "app.txt", Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-SLICE1",
		Phase: store.HarnessPhase2, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
	})
	require.NoError(t, err)
	baseRev, _, err := ComputeWorktreeRevision(ctx, f.dir)
	require.NoError(t, err)
	_, err = f.store.ApproveHarnessGrantWithBaseRevision(ctx, f.session, "ok", baseRev)
	require.NoError(t, err)
	return f
}

func (f verificationFixture) trigger(coord *Coordinator, in TriggerReviewInput) (store.HarnessReviewSnapshot, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	in.SessionID, in.WorktreePath = f.session, f.dir
	in.ExecutorProvider, in.ExecutorModel = "codex", "gpt-6.2-sol"
	in.ReviewerProvider, in.ReviewerModel = "agy", "gemini-4-carbon-high"
	if in.Timeout == 0 {
		in.Timeout = 30 * time.Second
	}
	return coord.TriggerReview(ctx, in)
}

const projectSecret = "project/Secret+0123456789=="

func requireNoProjectSecret(t *testing.T, label, text string) {
	t.Helper()
	encoded := base64.StdEncoding.EncodeToString([]byte("me:" + projectSecret))
	for _, form := range []string{projectSecret, projectSecret[:9], url.QueryEscape(projectSecret), encoded, encoded[4:20]} {
		if strings.Contains(text, form) {
			t.Errorf("%s still holds the project secret as %q", label, form)
		}
	}
	require.Contains(t, text, secretredact.Placeholder, label)
}

func TestCoordinatorLint_ProjectEnvReachesCommandButNotOutputOrPrompts(t *testing.T) {
	f := newVerificationFixture(t, store.HarnessAutonomyZeroTouchDevLease, map[string]string{
		"PROJECT_HELPER": "print", "PROJECT_HELPER_EXIT": "1", "PROJECT_FLAG": "flag-from-settings", "PROJECT_API_TOKEN": projectSecret,
		"HARNESS_LEASE_ID": "forged-lease",
	})
	var fix FixRequest
	coord := &Coordinator{
		Store: f.store,
		DefaultAutoFixFn: func(_ context.Context, req FixRequest) error {
			fix = req
			return errors.New("stop after the first attempt")
		},
	}
	_, err := f.trigger(coord, TriggerReviewInput{})
	require.NoError(t, err)
	require.Contains(t, fix.Output, "flag=flag-from-settings", "project settings must reach the command")
	require.Contains(t, fix.Output, "lease=")
	require.NotContains(t, fix.Output, "forged-lease")
	requireNoProjectSecret(t, "output handed to the Executor", fix.Output)
	require.Contains(t, fix.Output, "lease token=\n", "a project command gets no lease token")

	require.NotEmpty(t, fix.LeaseEnvVars)
	prompted := strings.Join(fix.LeaseEnvVars, "\n")
	require.NotContains(t, prompted, "PROJECT_", "project variables must never join the prompted lease variables")

	snap, err := f.store.GetHarnessReviewSnapshot(context.Background(), f.session)
	require.NoError(t, err)
	stored := fmt.Sprintf("%+v", snap)
	require.Contains(t, stored, "flag-from-settings")
	requireNoProjectSecret(t, "stored review rounds", stored)
}

type brokenProjectStore struct{ *store.Store }

func (brokenProjectStore) GetProject(context.Context, string) (domain.ProjectRecord, bool, error) {
	return domain.ProjectRecord{}, false, errors.New("disk I/O error")
}

func TestCoordinatorLint_SurfacesUnreadableProjectEnv(t *testing.T) {
	f := newVerificationFixture(t, store.HarnessAutonomyManualGrants, nil)
	_, err := f.trigger(&Coordinator{Store: brokenProjectStore{f.store}}, TriggerReviewInput{})
	require.ErrorContains(t, err, "read project environment for verification: disk I/O error")
}

func TestSpecialistLintAndHoldout_UseProjectEnvAndMaskEvidence(t *testing.T) {
	ctx := context.Background()
	f := newVerificationFixture(t, store.HarnessAutonomyZeroTouchDevLease, map[string]string{
		"PROJECT_HELPER": "print", "PROJECT_FLAG": "flag-from-settings", "PROJECT_API_TOKEN": projectSecret,
		"AO_TARGET_REVISION": "forged-revision",
	})
	o := &StudioDAGOrchestrator{Store: f.store}
	lease, err := o.leaseManager().Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID: f.project, SessionID: f.session, RunID: "run-1", WorkspaceRoot: f.dir,
	})
	require.NoError(t, err)
	defer func() { _ = lease.Release(ctx) }()

	var report StudioNodeExecutionReport
	res, _, err := o.runSpecialistLintAndHoldout(ctx, StudioDAGRunRequest{
		ProjectID: f.project, WorkspaceRoot: f.dir, TestCmd: helperCommand(t),
		HoldoutVerificationDir: t.TempDir(), HoldoutVerificationCmd: helperCommand(t),
	}, store.HarnessProjectPolicy{}, StudioSpecialistContext{}, f.session, "run-1", f.dir, "rev-1", lease, &report)
	require.NoError(t, err)
	require.True(t, res.Passed, res.Output)
	require.Contains(t, res.Output, "flag=flag-from-settings")
	require.Contains(t, res.Output, "lease="+lease.LeaseID)
	requireNoProjectSecret(t, "specialist output", res.Output)
	require.NotContains(t, res.Output, lease.RawToken)

	require.Len(t, report.RegisteredArts, 3)
	checked := 0
	for _, art := range report.RegisteredArts {
		t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(filepath.FromSlash(art.FilePath))) })
		sum, err := computeFileSHA256Hex(filepath.FromSlash(art.FilePath))
		require.NoError(t, err)
		require.Equal(t, sum, art.SHA256, "%s must be hashed after masking", art.FilePath)
		data, err := os.ReadFile(filepath.FromSlash(art.FilePath))
		require.NoError(t, err)
		switch filepath.Base(art.FilePath) {
		case "run.log":
			checked++
			require.Contains(t, string(data), "flag=flag-from-settings", "project settings must reach the holdout command")
			require.Contains(t, string(data), "rev=rev-1")
			requireNoProjectSecret(t, "holdout run.log", string(data))
			require.NotContains(t, string(data), lease.RawToken)
		case "shot.png":
			checked++
			require.Equal(t, "\x89PNG "+projectSecret, string(data), "images must stay byte for byte")
		}
	}
	require.Equal(t, 2, checked)
}
