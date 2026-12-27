package processenv

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestMergeWindowsPATHExecutesBundledAO(t *testing.T) {
	// WARNING: each copy of this program learns from its command line what it has to do, and never from the environment. The
	// environment comes from Merge, which is what this test checks: if a broken Merge lost the word, every copy would start the
	// next one, without an end.
	switch flag.Arg(0) {
	case "identity":
		exe, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		fmt.Println("AO_IDENTITY=" + exe)
		return
	case "merge":
		bundle := os.Getenv("AO_TEST_BUNDLE_DIR")
		cmd := exec.CommandContext(context.Background(), os.Getenv("ComSpec"), "/d", "/c", "ao.exe", "-test.run=^TestMergeWindowsPATHExecutesBundledAO$", "identity")
		cmd.Dir = t.TempDir()
		cmd.Env = Merge(map[string]string{
			"PATH": bundle + ";" + os.Getenv("Path"),
			"Path": os.Getenv("AO_TEST_FOREIGN_DIR") + ";" + os.Getenv("Path"),
		})
		output, err := cmd.CombinedOutput()
		if err != nil || !strings.Contains(strings.ToLower(string(output)), strings.ToLower("AO_IDENTITY="+filepath.Join(bundle, "ao.exe"))) {
			t.Fatalf("bundled AO identity: %v\n%s", err, output)
		}
		return
	}

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	binary, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	bundle, foreign := t.TempDir(), t.TempDir()
	for _, dir := range []string{bundle, foreign} {
		if err := os.WriteFile(filepath.Join(dir, "ao.exe"), binary, 0o700); err != nil { //nolint:gosec // executable test fixture
			t.Fatal(err)
		}
	}
	cmd := exec.CommandContext(context.Background(), exe, "-test.run=^TestMergeWindowsPATHExecutesBundledAO$", "merge")
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if !strings.EqualFold(key, "PATH") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Env = append(cmd.Env, "Path="+foreign+";"+os.Getenv("PATH"), "AO_TEST_BUNDLE_DIR="+bundle, "AO_TEST_FOREIGN_DIR="+foreign)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("mixed-case environment process: %v\n%s", err, output)
	}
}
