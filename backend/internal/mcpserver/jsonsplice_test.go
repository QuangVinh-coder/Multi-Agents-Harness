package mcpserver

import (
	"encoding/json"
	"math/rand/v2"
	"reflect"
	"strings"
	"testing"
)

func TestCutRemovesMembersAndNothingElse(t *testing.T) {
	for _, one := range []struct{ in, want string }{
		{`{}`, `{}`},
		{`{ "keep" : 1.0 }`, `{ "keep" : 1.0 }`},
		{`{"x":1}`, `{}`},
		{`{ "x" : [1,{"x":2}] , "y":null }`, `{  }`},
		{`{"x":1,"a":"}\"],{"}`, `{"a":"}\"],{"}`},
		{`{"a":1, "x":{"y":[]}, "b":2}`, `{"a":1, "b":2}`},
		{`{"a":1 , "x":"\\", "y":3 }`, `{"a":1 }`},
		{`{"x":0,"a":1,"y":2,"b":-0.0,"\u0078":3}`, `{"a":1,"b":-0.0}`},
		{`{"y":NaN,"a":Infinity}`, `{"a":Infinity}`},
	} {
		b := []byte(one.in)
		members, ok := objectMembers(b, span{0, len(b)})
		if !ok {
			t.Fatalf("%s was not read", one.in)
		}
		got := string(apply(b, cut(spans(members), func(i int) bool { return members[i].key == "x" || members[i].key == "y" })))
		if got != one.want {
			t.Errorf("%s\n got %s\nwant %s", one.in, got, one.want)
		}
		if string(b) != one.in {
			t.Errorf("the original changed: %s", b)
		}
	}
}

func TestObjectMembersRefusesBrokenText(t *testing.T) {
	for _, in := range []string{``, `{`, `{"a"`, `{"a":`, `{"a":1`, `{"a":1,`, `{"a":1,}`, `{"a" 1}`, `{a:1}`, `{"a":1 "b":2}`, `{"a":"b}`, `{"a":"b\"}`, `{"a":[1}`, `[1]`, `"a"`, `{,}`, `{"\u12":1}`, `{"a":1}}`} {
		if members, ok := objectMembers([]byte(in), span{0, len(in)}); ok {
			t.Errorf("%q was read as %v", in, members)
		}
	}
}

// Random JSON values, cut at random, must equal what decoding and deleting gives.
func TestCutAgreesWithTheJSONPackage(t *testing.T) {
	random := rand.New(rand.NewPCG(2, 2026))
	keys := []string{"x", "y", "a", "b\"", "c\\", "d{", "é"}
	var value func(depth int) any
	value = func(depth int) any {
		switch kind := random.IntN(7); {
		case kind == 0 && depth < 4:
			out := map[string]any{}
			for range random.IntN(5) {
				out[keys[random.IntN(len(keys))]] = value(depth + 1)
			}
			return out
		case kind == 1 && depth < 4:
			out := []any{}
			for range random.IntN(4) {
				out = append(out, value(depth+1))
			}
			return out
		case kind == 2:
			return strings.Repeat(`\"]},{[:`, random.IntN(3))
		case kind == 3:
			return nil
		case kind == 4:
			return true
		default:
			return random.Float64()
		}
	}
	removed := 0
	for range 3000 {
		object := map[string]any{}
		for range random.IntN(6) {
			object[keys[random.IntN(len(keys))]] = value(0)
		}
		var raw []byte
		if random.IntN(2) == 0 {
			raw, _ = json.Marshal(object)
		} else {
			raw, _ = json.MarshalIndent(object, " ", "\t")
		}
		members, ok := objectMembers(raw, span{0, len(raw)})
		if !ok || len(members) != len(object) {
			t.Fatalf("%d of %d members read from %s", len(members), len(object), raw)
		}
		before := len(object)
		delete(object, "x")
		delete(object, "y")
		removed += before - len(object)
		var got map[string]any
		out := apply(raw, cut(spans(members), func(i int) bool { return members[i].key == "x" || members[i].key == "y" }))
		if err := json.Unmarshal(out, &got); err != nil || !reflect.DeepEqual(got, mustDecode(t, object)) {
			t.Fatalf("%v\n from %s\n  got %s", err, raw, out)
		}
	}
	if removed < 1000 {
		t.Fatalf("only %d members were removed", removed)
	}
}

func mustDecode(t *testing.T, object map[string]any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(object)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]any{}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}
