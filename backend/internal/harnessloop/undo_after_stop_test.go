package harnessloop

import "testing"

// TestWhyRejected_LeavesTheWorkerOut: the undo of a task keeps its reason for good. The part about a worker that could not be
// stopped would stay on the card after the worker has ended, so only the reason of the rejection may be kept.
func TestWhyRejected_LeavesTheWorkerOut(test *testing.T) {
	const whyNotStopped = "its chat host (process 7224) is still alive (wait: deadline | exceeded)"
	const marked = " | The worker could not be stopped: " + whyNotStopped
	cases := map[string]struct{ reason, want string }{
		"behind a question":           {"[INIT] Red or green?" + marked, "[INIT] Red or green?"},
		"between two parts":           {"lint failed" + marked + " | QA root cause: wrong price", "lint failed | QA root cause: wrong price"},
		"the state had no other part": {"lint failed | " + whyNotStopped + " | NEEDS_YOU", "lint failed | NEEDS_YOU"},
		"at the very beginning":       {whyNotStopped + " | QA root cause: wrong price", "QA root cause: wrong price"},
		"nothing else to say":         {whyNotStopped, "the review ended without a verdict"},
		"not about the worker at all": {"QA root cause: wrong price | and more", "QA root cause: wrong price | and more"},
	}
	for name, example := range cases {
		got := whyRejected(example.reason, whyNotStopped)
		if got != example.want {
			test.Errorf("%s: %q; want %q", name, got, example.want)
		}
	}
	// The check at startup has not looked at the lock yet, so nobody knows why the worker could not be stopped.
	got := whyRejected("QA root cause: wrong price | and more", "")
	if got != "QA root cause: wrong price | and more" {
		test.Errorf("without a known reason: %q; want the text as it was", got)
	}
}
