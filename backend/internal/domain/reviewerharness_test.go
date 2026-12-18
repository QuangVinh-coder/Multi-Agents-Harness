package domain

import "testing"

func TestCoreReviewerHarnessesAreKnown(t *testing.T) {
	want := []ReviewerHarness{ReviewerClaudeCode, ReviewerCodex, ReviewerAgy}
	if len(AllReviewerHarnesses) != len(want) {
		t.Fatalf("len(AllReviewerHarnesses) = %d, want %d (%v)", len(AllReviewerHarnesses), len(want), AllReviewerHarnesses)
	}
	for _, harness := range want {
		if !harness.IsKnown() {
			t.Fatalf("%q.IsKnown() = false, want true", harness)
		}
	}
}
