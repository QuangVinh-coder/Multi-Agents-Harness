package httpd

import "testing"

// The workplace names folders of this computer: other devices do not get it.
func TestLANListener_HidesTheWorkplace(test *testing.T) {
	for _, path := range []string{"/api/v1/projects/shop/harness-workplace", "/api/v1/projects/shop/harness-workplace/"} {
		if !isLANControlBlockedPath(path) {
			test.Errorf("%s is open to other devices", path)
		}
	}
	for _, path := range []string{"/api/v1/projects/shop/harness-dag", "/api/v1/projects/harness-workplace"} {
		if isLANControlBlockedPath(path) {
			test.Errorf("%s is no longer open", path)
		}
	}
}
