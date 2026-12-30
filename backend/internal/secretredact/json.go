package secretredact

import (
	"encoding/json"
	"io"
	"strings"
)

// JSON masks secrets inside a JSON document and keeps it valid: strings are
// masked after decoding, and numbers keep their exact text. A credential that
// one field gives away is masked in all of them. A document without secrets is
// returned unchanged; text that is not one JSON document is masked as plain text.
func JSON(raw string) string {
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	var doc any
	if err := dec.Decode(&doc); err != nil {
		return String(raw)
	}
	if _, err := dec.Token(); err != io.EOF {
		return String(raw)
	}
	var r redactor
	r.learn(raw, patternSpans(raw))
	r.learnValue(doc, "")
	doc, changed := r.value(doc, "")
	// Decoding drops all but the last of duplicate keys, so a document that
	// looks clean is returned as is only when its text is clean as well.
	if !changed && r.mask(raw) == raw {
		return raw
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		return String(raw)
	}
	return string(encoded)
}

// learnValue remembers the credentials in a decoded value. key is the closest
// object key.
func (r *redactor) learnValue(value any, key string) {
	switch v := value.(type) {
	case string:
		if start, end, ok := fieldCredential(key, v); ok {
			r.add(v[start:end])
		}
		r.learn(v, patternSpans(v))
	case []any:
		for _, item := range v {
			r.learnValue(item, key)
		}
	case map[string]any:
		for name, item := range v {
			r.learn(name, patternSpans(name))
			r.learnValue(item, name)
		}
	}
}

// value masks secrets in a decoded value. key is the closest object key.
func (r *redactor) value(value any, key string) (any, bool) {
	switch v := value.(type) {
	case string:
		out := r.field(key, v)
		return out, out != v
	case json.Number:
		if isPasswordKey(key) || r.mask(v.String()) != v.String() {
			return Placeholder, true
		}
	case []any:
		changed := false
		for i, item := range v {
			out, itemChanged := r.value(item, key)
			v[i], changed = out, changed || itemChanged
		}
		return v, changed
	case map[string]any:
		changed := false
		out := make(map[string]any, len(v))
		for name, item := range v {
			masked, itemChanged := r.value(item, name)
			maskedName := r.mask(name)
			out[maskedName] = masked
			changed = changed || itemChanged || maskedName != name
		}
		return out, changed
	}
	return value, false
}

// field masks one string, using its key as context the way the text patterns
// use the characters around a value.
func (r *redactor) field(key, value string) string {
	if start, end, ok := fieldCredential(key, value); ok {
		value = value[:start] + Placeholder + value[end:]
	}
	return r.mask(value)
}

// fieldCredential locates the credential that key announces in value.
func fieldCredential(key, value string) (start, end int, ok bool) {
	switch {
	case strings.TrimSpace(value) == "" || value == Placeholder:
		return 0, 0, false
	case isPasswordKey(key):
		// The value of pwd can be a working directory.
		return 0, len(value), !strings.EqualFold(key, "pwd") || !isPathLike(value)
	case strings.HasSuffix(strings.ToLower(key), "authorization"):
		return credentialRange(value, 0, true)
	}
	return 0, 0, false
}

func isPasswordKey(key string) bool {
	key = strings.ToLower(key)
	for _, suffix := range []string{"password", "passphrase", "passwd"} {
		if strings.HasSuffix(key, suffix) {
			return true
		}
	}
	return key == "pwd" || strings.HasSuffix(key, "_pwd")
}
