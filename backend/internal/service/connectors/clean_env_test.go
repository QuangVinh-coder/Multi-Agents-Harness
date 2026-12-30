package connectors

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// The test below starts this test binary as a tool server that writes down its
// environment.
func init() {
	path := os.Getenv("REPORT_ENV_TO")
	if path == "" {
		return
	}
	_ = os.WriteFile(path, []byte(strings.Join(os.Environ(), "\n")), 0o600)
	server := mcp.NewServer(&mcp.Implementation{Name: "env", Version: "1"}, nil)
	mcp.AddTool(server, &mcp.Tool{Name: "ping"}, func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, any, error) {
		return &mcp.CallToolResult{}, nil, nil
	})
	_ = server.Run(context.Background(), &mcp.StdioTransport{})
	os.Exit(0)
}

func TestConnectionTestStartsTheServerInACleanEnvironment(t *testing.T) {
	foreign := map[string]string{
		"HARNESS_LEASE_TOKEN": "hlt_fake", "AO_DATA_DIR": t.TempDir(), "AO_TOKEN": "aoa_fake", "OPENAI_API_KEY": "sk-fake-1", "NODE_OPTIONS": "--title=x", "SOME_FOREIGN_NAME": "yes",
	}
	for name, value := range foreign {
		t.Setenv(name, value)
	}
	report := filepath.Join(t.TempDir(), "env")
	svc := New(t.TempDir(), "http://127.0.0.1:1")
	created, err := svc.Create(context.Background(), Input{
		Name: "env", Transport: TransportStdio, Command: os.Args[0],
		Env: map[string]string{"REPORT_ENV_TO": report, "PROVIDER_KEY": "declared-by-the-owner"},
	})
	if err != nil {
		t.Fatal(err)
	}
	tested, err := svc.Test(context.Background(), created.ID)
	if err != nil || tested.Status != StatusConnected {
		t.Fatalf("connection test = %+v, %v", tested, err)
	}
	body, err := os.ReadFile(report)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for line := range strings.Lines(string(body)) {
		name, value, _ := strings.Cut(strings.TrimSpace(line), "=")
		got[strings.ToUpper(name)] = value
	}
	if got["PATH"] == "" || got["PROVIDER_KEY"] != "declared-by-the-owner" {
		t.Fatalf("a usable environment needs PATH and the declared values: %v", got)
	}
	for name := range got {
		if _, isForeign := foreign[name]; isForeign || strings.HasPrefix(name, "AO_") {
			t.Errorf("%s of the daemon reached the tool server", name)
		}
	}
}
