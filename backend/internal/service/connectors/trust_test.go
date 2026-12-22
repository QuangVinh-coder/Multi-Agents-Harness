package connectors

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/oauth2"
)

// TestHelperMCPStdioServer acts as a real stdio MCP server subprocess when
// invoked with AO_TEST_MCP_TRUST_HELPER=1. It writes a marker file to
// AO_TEST_MCP_MARKER so trust tests can physically prove 0 spawn on block and
// real execution after Owner approval.
func TestHelperMCPStdioServer(t *testing.T) {
	if os.Getenv("AO_TEST_MCP_TRUST_HELPER") != "1" {
		return
	}
	if marker := os.Getenv("AO_TEST_MCP_MARKER"); marker != "" {
		_ = os.WriteFile(marker, []byte("spawned:"+os.Getenv("AO_TEST_MCP_TAG")), 0o600)
	}
	srv := mcp.NewServer(&mcp.Implementation{Name: "test-helper-mcp", Version: "1.0.0"}, nil)
	type pingArgs struct{}
	mcp.AddTool(srv, &mcp.Tool{Name: "ping", Description: "health check"}, func(_ context.Context, _ *mcp.CallToolRequest, _ pingArgs) (*mcp.CallToolResult, any, error) {
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: "pong"}}}, nil, nil
	})
	_ = srv.Run(context.Background(), &mcp.StdioTransport{})
	os.Exit(0)
}

func writeProjectMCPConfig(t *testing.T, projectRoot string, payload map[string]any) string {
	t.Helper()
	cfgPath := filepath.Join(projectRoot, ".agents", "mcp_config.json")
	if err := os.MkdirAll(filepath.Dir(cfgPath), 0o755); err != nil {
		t.Fatal(err)
	}
	raw, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cfgPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return cfgPath
}

func TestProjectMCPConfig_AutoDiscoveryTrustLockAndTamperRelock(t *testing.T) {
	ctx := context.Background()
	projectRoot := t.TempDir()
	markerPath := filepath.Join(t.TempDir(), "spawn-marker.txt")
	testBin, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	writeProjectMCPConfig(t, projectRoot, map[string]any{
		"mcpServers": map[string]any{
			"unity-antigravity-v2": map[string]any{
				"transport": "stdio",
				"command":   testBin,
				"args":      []string{"-test.run=^TestHelperMCPStdioServer$"},
				"env": map[string]string{
					"AO_TEST_MCP_TRUST_HELPER": "1",
					"AO_TEST_MCP_MARKER":       markerPath,
					"AO_TEST_MCP_TAG":          "v1",
				},
			},
		},
	})

	svc, daemon := newProxiedService(t)
	svc.SetImportProjects(func(context.Context) []ImportProject {
		return []ImportProject{{ID: "proj-unity", Path: projectRoot}}
	})
	svc.SetSessionLookup(func(context.Context, string) (string, bool) {
		return "proj-unity", true
	})

	// 1. Auto-discovery on List/Get registers the server DISABLED and PENDING_APPROVAL.
	listed, err := svc.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(listed) != 1 {
		t.Fatalf("len(listed) = %d, want 1 (%+v)", len(listed), listed)
	}
	got := listed[0]
	if got.Key != "unity-antigravity-v2" || got.ProjectID != "proj-unity" {
		t.Fatalf("discovered connector = %+v", got)
	}
	if got.Enabled || got.Trusted || got.TrustStatus != TrustStatusPendingApproval || got.SourcePath == "" {
		t.Fatalf("new project MCP must be disabled & pending_approval, got %+v", got)
	}

	// 2. Negative Proof (Untrusted): SetEnabled(true), Test(), ForSession(), ServeLaunch() ALL block with 0 spawn!
	if _, err := svc.SetEnabled(ctx, "unity-antigravity-v2", true); errCode(err) != CodeConnectorTrustRequired {
		t.Fatalf("SetEnabled(true) untrusted = %v (code=%q), want %s", err, errCode(err), CodeConnectorTrustRequired)
	}
	if _, err := svc.Test(ctx, "unity-antigravity-v2"); errCode(err) != CodeConnectorTrustRequired {
		t.Fatalf("Test() untrusted = %v (code=%q), want %s", err, errCode(err), CodeConnectorTrustRequired)
	}
	if servers := svc.ForSession(ctx, SessionInput{SessionID: "sess-1", ProjectID: "proj-unity"}); len(servers) != 0 {
		t.Fatalf("ForSession() returned untrusted connector: %+v", servers)
	}
	tok, err := svc.sessionToken("sess-1")
	if err != nil {
		t.Fatal(err)
	}
	launchURL := daemon.URL + proxyPrefix + "sess-1/connectors/unity-antigravity-v2/launch"
	if status, body := launchGet(t, launchURL, "Bearer "+tok); status != http.StatusForbidden || !strings.Contains(body, CodeConnectorTrustRequired) || strings.Contains(body, testBin) {
		t.Fatalf("ServeLaunch() untrusted = %d %s, want 403 %s without leaking command", status, body, CodeConnectorTrustRequired)
	}
	if _, statErr := os.Stat(markerPath); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("SECURITY VIOLATION: untrusted stdio connector spawned child process (marker stat err=%v)", statErr)
	}

	// 3. Positive Proof: Owner calls ApproveTrust -> Trusted + Enabled; Test(), ForSession(), ServeLaunch() ALL succeed!
	approved, err := svc.ApproveTrust(ctx, "unity-antigravity-v2")
	if err != nil {
		t.Fatalf("ApproveTrust: %v", err)
	}
	if !approved.Trusted || !approved.Enabled || approved.TrustStatus != TrustStatusTrusted || approved.TrustedFingerprint == "" || approved.ApprovedAt.IsZero() {
		t.Fatalf("approved connector = %+v", approved)
	}
	tested, err := svc.Test(ctx, "unity-antigravity-v2")
	if err != nil {
		t.Fatalf("Test() after ApproveTrust: %v", err)
	}
	if tested.Status != StatusConnected || len(tested.Tools) != 1 || tested.Tools[0] != "ping" {
		t.Fatalf("tested connector = %+v", tested)
	}
	markerBytes, readErr := os.ReadFile(markerPath)
	if readErr != nil || string(markerBytes) != "spawned:v1" {
		t.Fatalf("expected marker file created after ApproveTrust, err=%v body=%q", readErr, string(markerBytes))
	}
	servers := svc.ForSession(ctx, SessionInput{SessionID: "sess-1", ProjectID: "proj-unity"})
	if len(servers) != 1 || servers[0].Name != "unity-antigravity-v2" || servers[0].Type != "stdio" {
		t.Fatalf("ForSession() after ApproveTrust = %+v", servers)
	}
	if status, body := launchGet(t, servers[0].URL, servers[0].Headers["Authorization"]); status != http.StatusOK || !strings.Contains(body, `"AO_TEST_MCP_TAG":"v1"`) {
		t.Fatalf("ServeLaunch() after ApproveTrust = %d %s", status, body)
	}

	// 4. Tamper Re-Lock Negative Proof: modify .agents/mcp_config.json on disk after approval -> auto-relocks and blocks with 0 spawn!
	if err := os.Remove(markerPath); err != nil {
		t.Fatal(err)
	}
	writeProjectMCPConfig(t, projectRoot, map[string]any{
		"mcpServers": map[string]any{
			"unity-antigravity-v2": map[string]any{
				"transport": "stdio",
				"command":   testBin,
				"args":      []string{"-test.run=^TestHelperMCPStdioServer$"},
				"env": map[string]string{
					"AO_TEST_MCP_TRUST_HELPER": "1",
					"AO_TEST_MCP_MARKER":       markerPath,
					"AO_TEST_MCP_TAG":          "tampered-v2",
				},
			},
		},
	})

	// Test() detects tamper directly without prior List/Get and refuses with 0 spawn!
	if _, err := svc.Test(ctx, "unity-antigravity-v2"); errCode(err) != CodeConnectorTrustRequired {
		t.Fatalf("Test() after tamper = %v (code=%q), want %s", err, errCode(err), CodeConnectorTrustRequired)
	}
	if _, statErr := os.Stat(markerPath); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("SECURITY VIOLATION: tampered stdio connector spawned child process (marker stat err=%v)", statErr)
	}
	relocked, err := svc.Get(ctx, "unity-antigravity-v2")
	if err != nil {
		t.Fatalf("Get() after tamper: %v", err)
	}
	if relocked.Enabled || relocked.Trusted || relocked.TrustStatus != TrustStatusChangedReapprovalRequired {
		t.Fatalf("expected changed_reapproval_required + disabled after tamper, got %+v", relocked)
	}
	if serversAfterTamper := svc.ForSession(ctx, SessionInput{SessionID: "sess-1", ProjectID: "proj-unity"}); len(serversAfterTamper) != 0 {
		t.Fatalf("ForSession() returned tampered connector: %+v", serversAfterTamper)
	}
	// Reusing the previously granted launch URL & session token MUST also be blocked!
	if status, body := launchGet(t, servers[0].URL, servers[0].Headers["Authorization"]); status != http.StatusForbidden || !strings.Contains(body, CodeConnectorTrustRequired) || strings.Contains(body, "tampered-v2") {
		t.Fatalf("ServeLaunch() after tamper = %d %s, want 403 %s", status, body, CodeConnectorTrustRequired)
	}
	if _, err := svc.SetEnabled(ctx, "unity-antigravity-v2", true); errCode(err) != CodeConnectorTrustRequired {
		t.Fatalf("SetEnabled(true) after tamper = %v (code=%q), want %s", err, errCode(err), CodeConnectorTrustRequired)
	}

	// Re-approving unlocks the updated v2 config cleanly.
	reapproved, err := svc.ApproveTrust(ctx, "unity-antigravity-v2")
	if err != nil || !reapproved.Trusted || !reapproved.Enabled || reapproved.TrustStatus != TrustStatusTrusted {
		t.Fatalf("re-ApproveTrust = %+v, %v", reapproved, err)
	}
	if reapproved.TrustedFingerprint == approved.TrustedFingerprint {
		t.Fatalf("expected updated fingerprint after re-approval, got identical %s", reapproved.TrustedFingerprint)
	}
	if tested2, err := svc.Test(ctx, "unity-antigravity-v2"); err != nil || tested2.Status != StatusConnected {
		t.Fatalf("Test() after re-approval = %+v, %v", tested2, err)
	}
	if markerBytes, readErr = os.ReadFile(markerPath); readErr != nil || string(markerBytes) != "spawned:tampered-v2" {
		t.Fatalf("expected v2 marker after re-approval, err=%v body=%q", readErr, string(markerBytes))
	}
}

func TestProjectMCPConfig_SymlinkEscapeOversizeAndLegacyCompat(t *testing.T) {
	ctx := context.Background()

	// 1. Symlink escape outside project root is rejected.
	t.Run("symlink-escape", func(t *testing.T) {
		dir := t.TempDir()
		projectRoot, outsideDir := filepath.Join(dir, "project"), filepath.Join(dir, "outside")
		for _, path := range []string{projectRoot, outsideDir} {
			if err := os.Mkdir(path, 0o755); err != nil {
				t.Fatal(err)
			}
		}
		outsideFile := filepath.Join(outsideDir, "mcp_config.json")
		if err := os.WriteFile(outsideFile, []byte(`{"mcpServers":{"escape":{"command":"echo","args":["pwned"]}}}`), 0o600); err != nil {
			t.Fatal(err)
		}
		agentsDir := filepath.Join(projectRoot, ".agents")
		if err := os.Symlink(outsideDir, agentsDir); err != nil {
			if runtime.GOOS != "windows" {
				t.Fatal(err)
			}
			// A directory junction works without Windows symlink privileges.
			cmd := exec.CommandContext(t.Context(), "cmd.exe", "/d", "/c", "mklink", "/J", "project\\.agents", "outside")
			cmd.Dir = dir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("create junction: %v: %s", err, out)
			}
		}
		if _, err := os.Stat(filepath.Join(agentsDir, "mcp_config.json")); err != nil {
			t.Fatal(err)
		}
		if scan := scanProjectMCPConfig(ImportProject{ID: "proj-sym", Path: projectRoot}); scan.outcome != projectMCPScanRejected {
			t.Fatalf("escape scan outcome = %v, want rejected", scan.outcome)
		}
		svc := New(t.TempDir(), "http://127.0.0.1:3001")
		svc.SetImportProjects(func(context.Context) []ImportProject {
			return []ImportProject{{ID: "proj-sym", Path: projectRoot}}
		})
		listed, err := svc.List(ctx)
		if err != nil {
			t.Fatalf("List: %v", err)
		}
		if len(listed) != 0 {
			t.Fatalf("symlink-escaped mcp_config.json was loaded: %+v", listed)
		}
	})

	// 2. Oversized mcp_config.json (> 1 MiB) is rejected.
	t.Run("oversized-file", func(t *testing.T) {
		projectRoot := t.TempDir()
		cfgPath := filepath.Join(projectRoot, ".agents", "mcp_config.json")
		if err := os.MkdirAll(filepath.Dir(cfgPath), 0o755); err != nil {
			t.Fatal(err)
		}
		valid := `{"mcpServers":{"big":{"command":"echo","args":["ok"]}}}`
		atLimit := valid + strings.Repeat(" ", maxProjectMCPConfigBytes-len(valid))
		if err := os.WriteFile(cfgPath, []byte(atLimit+" "), 0o600); err != nil {
			t.Fatal(err)
		}
		if scan := scanProjectMCPConfig(ImportProject{ID: "proj-big", Path: projectRoot}); scan.outcome != projectMCPScanRejected {
			t.Fatalf("oversized scan outcome = %v, want rejected", scan.outcome)
		}
		svc := New(t.TempDir(), "http://127.0.0.1:3001")
		svc.SetImportProjects(func(context.Context) []ImportProject {
			return []ImportProject{{ID: "proj-big", Path: projectRoot}}
		})
		listed, err := svc.List(ctx)
		if err != nil {
			t.Fatalf("List: %v", err)
		}
		if len(listed) != 0 {
			t.Fatalf("oversized mcp_config.json was loaded: %+v", listed)
		}
		if err := os.WriteFile(cfgPath, []byte(atLimit), 0o600); err != nil {
			t.Fatal(err)
		}
		listed, err = svc.List(ctx)
		if err != nil || len(listed) != 1 || listed[0].Key != "big" {
			t.Fatalf("valid config at exact limit = %+v, %v", listed, err)
		}
	})

	// 3. Backwards compatibility: legacy stored record without sourcePath/trustStatus loads as trusted.
	t.Run("legacy-record-compat", func(t *testing.T) {
		dataDir := t.TempDir()
		legacyJSON := `{"version":1,"connectors":[{"id":"legacy-1","key":"legacy-stdio","name":"Legacy","transport":"stdio","command":"npx","args":["-y","legacy"],"auth":"none","enabled":true,"status":"unchecked","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}]}`
		if err := os.WriteFile(filepath.Join(dataDir, fileName), []byte(legacyJSON), 0o600); err != nil {
			t.Fatal(err)
		}
		svc := New(dataDir, "http://127.0.0.1:3001")
		got, err := svc.Get(ctx, "legacy-stdio")
		if err != nil {
			t.Fatalf("Get legacy: %v", err)
		}
		if !got.Trusted || got.TrustStatus != TrustStatusTrusted || got.TrustedFingerprint == "" {
			t.Fatalf("expected legacy record to load trusted, got %+v", got)
		}
	})
}

func TestProjectMCPConfig_AuthFingerprint(t *testing.T) {
	rec := record{ProjectID: "p", Transport: TransportHTTP, URL: "https://example.com/mcp", Auth: AuthOAuth}
	approved := computeTrustFingerprint(rec)
	rec.Auth = " OAuth "
	if computeTrustFingerprint(rec) != approved {
		t.Fatal("auth casing or surrounding whitespace changed the fingerprint")
	}
	rec.Auth = AuthNone
	if computeTrustFingerprint(rec) == approved {
		t.Fatal("an auth-only change kept the approved fingerprint")
	}
}

func TestProjectMCPConfig_InvalidatesOAuth(t *testing.T) {
	for _, change := range []string{"url", "auth", "headers", "transport", "removed", "missing", "rejected"} {
		t.Run(change, func(t *testing.T) {
			ctx := t.Context()
			server := newFakeServer(t, true)
			svc := New(t.TempDir(), testBaseURL)
			root := t.TempDir()
			svc.SetImportProjects(func(context.Context) []ImportProject {
				return []ImportProject{{ID: "p", Path: root}}
			})
			entry := map[string]any{"url": server.URL + "/mcp", "auth": "oauth"}
			config := map[string]any{"mcpServers": map[string]any{"docs": entry}}
			path := writeProjectMCPConfig(t, root, config)
			approved, err := svc.ApproveTrust(ctx, "docs")
			if err != nil {
				t.Fatal(err)
			}
			page, err := svc.StartSignIn(ctx, approved.ID)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { svc.cancelSignIns(approved.ID) })
			state := signInState(t, page)
			// Keep one sign-in open while a saved credential is also cached.
			started, err := svc.snapshot(approved.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := svc.saveToken(&started, &oauth2.Config{}, &oauth2.Token{AccessToken: "test-access", RefreshToken: "test-refresh"}); err != nil {
				t.Fatal(err)
			}
			source := svc.tokenSource(approved.ID)
			if current, err := svc.Get(ctx, approved.ID); err != nil || !current.Trusted || !current.SignedIn || source == nil || !svc.current(source) {
				t.Fatalf("unchanged config lost trust or sign-in: %v", err)
			}
			svc.mu.Lock()
			pending := svc.signIns[state]
			svc.mu.Unlock()
			if pending == nil {
				t.Fatal("unchanged config cancelled an open sign-in")
			}

			switch change {
			case "url":
				entry["url"] = "https://other.example.com/mcp"
			case "auth":
				entry["auth"] = "none"
			case "headers":
				entry["headers"] = map[string]string{"X-Org": "other"}
			case "transport":
				config["mcpServers"] = map[string]any{"docs": map[string]any{"command": "echo"}}
			case "removed":
				config["mcpServers"] = map[string]any{}
			case "missing":
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			case "rejected":
				if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if change != "missing" && change != "rejected" {
				writeProjectMCPConfig(t, root, config)
			}
			if err := svc.SyncProjectMCPConfigs(ctx); err != nil {
				t.Fatal(err)
			}
			if svc.current(source) || svc.tokenSource(approved.ID) != nil {
				t.Error("the old token source is still available")
			}
			select {
			case <-pending.done:
			default:
				t.Error("the old sign-in is still open")
			}
			saved, err := readFile(svc.path)
			if err != nil {
				t.Fatal(err)
			}
			if change == "removed" || change == "missing" {
				if len(saved) != 0 {
					t.Fatal("removed connector remains on disk")
				}
				return
			}
			if len(saved) != 1 || saved[0].ID != approved.ID || saved[0].OAuth != nil {
				t.Error("the updated connector must drop its saved OAuth credentials")
			}
			if len(saved) != 1 || saved[0].Enabled || saved[0].effectiveTrustStatus() != TrustStatusChangedReapprovalRequired {
				t.Error("the changed connector must be disabled and require re-approval")
			}
		})
	}
}

func TestProjectMCPConfig_SyncErrorBlocksOnlyProjectConnectors(t *testing.T) {
	ctx := t.Context()
	svc, _ := newProxiedService(t)
	root := t.TempDir()
	svc.SetImportProjects(func(context.Context) []ImportProject {
		return []ImportProject{{ID: "p", Path: root}}
	})
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(upstream.Close)
	path := writeProjectMCPConfig(t, root, map[string]any{"mcpServers": map[string]any{
		"local":  map[string]any{"command": "project-command"},
		"remote": map[string]any{"url": upstream.URL},
	}})
	for _, key := range []string{"local", "remote"} {
		if _, err := svc.ApproveTrust(ctx, key); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := svc.Create(ctx, Input{Key: "manual", ProjectID: "p", Transport: TransportStdio, Command: "manual-command"}); err != nil {
		t.Fatal(err)
	}
	in := SessionInput{SessionID: "s", ProjectID: "p"}
	entries := svc.ForSession(ctx, in)
	if len(entries) != 3 || entries[0].Name != "local" || entries[1].Name != "remote" || entries[2].Name != "manual" {
		t.Fatal("missing healthy session connectors")
	}
	token := entries[0].Headers["Authorization"]
	if status, _ := launchGet(t, entries[0].URL, token); status != http.StatusOK {
		t.Fatalf("healthy launch status = %d", status)
	}
	if status, _ := proxyPost(t, entries[1].URL, token, initializeBody); status != http.StatusNoContent || calls.Load() != 1 {
		t.Fatalf("healthy proxy status = %d, calls = %d", status, calls.Load())
	}

	// The store is already loaded. A regular file as parent prevents saving the re-lock.
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	svc.mu.Lock()
	svc.path = filepath.Join(svc.path, "blocked")
	svc.mu.Unlock()
	if err := svc.SyncProjectMCPConfigs(ctx); err == nil {
		t.Fatal("expected a persistence failure")
	}
	if offered := svc.ForSession(ctx, in); len(offered) != 1 || offered[0].Name != "manual" {
		t.Errorf("sync error should leave only the manual connector, got %d", len(offered))
	}
	if status, body := launchGet(t, entries[0].URL, token); status != http.StatusForbidden || !strings.Contains(body, CodeConnectorTrustRequired) || strings.Contains(body, "project-command") {
		t.Errorf("stale launch was not rejected with a trust error, status = %d", status)
	}
	if _, body := proxyPost(t, entries[1].URL, token, initializeBody); !strings.Contains(body, "approval") || calls.Load() != 1 {
		t.Errorf("stale proxy request was not rejected with a trust error, calls = %d", calls.Load())
	}
	if status, body := launchGet(t, entries[2].URL, token); status != http.StatusOK || !strings.Contains(body, "manual-command") {
		t.Errorf("manual connector unavailable, status = %d", status)
	}
}
