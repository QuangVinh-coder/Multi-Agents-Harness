package daemon

import "testing"

func TestHarnessQAParseBlockedVerdict(t *testing.T) {
	result, err := parseHarnessQAVerdict(`{"status":"QA_BLOCKED","summary":"Owner must supply a staging test account","findings":[]}`)
	if err != nil || result.Status != "QA_BLOCKED" || result.Summary != "Owner must supply a staging test account" {
		t.Fatalf("parse blocked QA verdict: result = %#v, err = %v", result, err)
	}

	for _, malformed := range []string{
		`{"status":"QA_BLOCKED","summary":""}`,
		`{"status":"QA_BLOCKED","summary":"Missing fixture","findings":[{"message":"Defect reproduced"}]}`,
	} {
		if _, err := parseHarnessQAVerdict(malformed); err == nil {
			t.Fatalf("accepted invalid blocked verdict %s", malformed)
		}
	}
}
