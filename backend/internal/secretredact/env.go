package secretredact

import (
	"net/url"
	"strings"
)

// sensitiveNameParts mark a variable as secret wherever they appear in its name
// once separators are removed; sensitiveNameWords only as a whole word, so that
// KEYBOARD_LAYOUT or COMPASS_DIR do not match.
var (
	sensitiveNameParts = []string{
		"TOKEN", "SECRET", "PASSWORD", "PASSWD", "PASSPHRASE", "CREDENTIAL", "APIKEY", "ACCESSKEY", "PRIVATEKEY",
		"CONNECTIONSTRING", "CONNSTR", "UNITYSERIAL", "UNITYLICENSE",
	}
	sensitiveNameWords = map[string]bool{
		"KEY": true, "KEYS": true, "PWD": true, "PASS": true, "AUTH": true, "PAT": true, "DSN": true,
		"DBPASS": true, "PW": true, "SK": true, "WEBHOOK": true,
	}
	// sensitiveLastWords count only at the end: JWT_ISSUER is a plain setting.
	sensitiveLastWords = map[string]bool{"JWT": true, "COOKIE": true}
)

// SensitiveName reports whether an environment variable's name suggests that
// its value is a secret. Names of locations, such as TLS_KEY_FILE, do not.
func SensitiveName(name string) bool {
	upper := strings.ToUpper(strings.TrimSpace(name))
	if upper == "PWD" || upper == "OLDPWD" {
		return false
	}
	words := strings.FieldsFunc(upper, func(r rune) bool { return r == '_' || r == '-' || r == '.' || r == ':' })
	if len(words) == 0 {
		return false
	}
	last := words[len(words)-1]
	switch last {
	case "FILE", "PATH", "DIR":
		return false
	}
	if sensitiveLastWords[last] {
		return true
	}
	joined := strings.Join(words, "")
	for _, part := range sensitiveNameParts {
		if strings.Contains(joined, part) {
			return true
		}
	}
	for _, word := range words {
		if sensitiveNameWords[word] {
			return true
		}
	}
	return false
}

// EnvSecrets returns the values worth registering from NAME=value entries:
// values of sensitive names, connection strings and URLs that embed a password,
// and that password on its own.
func EnvSecrets(env []string) []string {
	var out []string
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok || strings.TrimSpace(value) == "" {
			continue
		}
		embedded := embeddedSecrets(value)
		if len(embedded) > 0 || SensitiveName(name) {
			out = append(out, value)
		}
		out = append(out, embedded...)
	}
	return out
}

// embeddedSecrets returns the credentials inside value, such as the password of
// a URL, as they are and without their URL encoding, and the key of an Azure
// connection string.
func embeddedSecrets(value string) []string {
	var out []string
	for part := range strings.SplitSeq(value, ";") {
		if name, key, found := strings.Cut(part, "="); found && part != value && strings.HasSuffix(strings.ToLower(name), "key") {
			out = append(out, key)
		}
	}
	for _, s := range patternSpans(value) {
		secret := value[s.start:s.end]
		out = append(out, secret)
		if decoded, err := url.PathUnescape(secret); err == nil && decoded != secret {
			out = append(out, decoded)
		}
	}
	return out
}
