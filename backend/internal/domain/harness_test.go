package domain

import "testing"

func TestCoreHarnessesAreKnown(t *testing.T) {
	want := []AgentHarness{HarnessClaudeCode, HarnessCodex, HarnessAgy}
	if len(AllHarnesses) != len(want) {
		t.Fatalf("len(AllHarnesses) = %d, want %d (%v)", len(AllHarnesses), len(want), AllHarnesses)
	}
	for _, h := range want {
		if !h.IsKnown() {
			t.Fatalf("%q.IsKnown() = false, want true", h)
		}
		if h.ChatOnly() {
			t.Fatalf("%q.ChatOnly() = true, want false", h)
		}
	}
	if HarnessFake.IsKnown() {
		t.Fatal("HarnessFake.IsKnown() = true, want false")
	}
}
