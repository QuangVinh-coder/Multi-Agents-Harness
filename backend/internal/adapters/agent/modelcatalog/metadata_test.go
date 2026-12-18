package modelcatalog

import (
	"reflect"
	"testing"
)

func TestCatalogMetadataUsesOnlyReportedValues(t *testing.T) {
	rich := map[string]any{"contextWindow": float64(200000), "input": []any{"text", "image", "audio", "text"}}
	if got := catalogContextWindow(rich); got != 200000 {
		t.Fatalf("rich contextWindow = %d, want 200000", got)
	}
	if got := catalogInputs(rich); !reflect.DeepEqual(got, []string{"text", "image"}) {
		t.Fatalf("rich inputs = %+v, want [text image]", got)
	}

	nested := map[string]any{
		"limit":      map[string]any{"context": float64(1000000)},
		"modalities": map[string]any{"input": []any{"text"}},
	}
	if got := catalogContextWindow(nested); got != 1000000 {
		t.Fatalf("nested contextWindow = %d, want 1000000", got)
	}
	if got := catalogInputs(nested); !reflect.DeepEqual(got, []string{"text"}) {
		t.Fatalf("nested inputs = %+v, want [text]", got)
	}

	invalid := map[string]any{"contextWindow": float64(-1), "inputs": []any{"audio"}}
	if got := catalogContextWindow(invalid); got != 0 {
		t.Fatalf("invalid contextWindow = %d, want 0", got)
	}
	if got := catalogInputs(invalid); len(got) != 0 {
		t.Fatalf("invalid inputs = %+v, want empty", got)
	}
}

func TestCatalogTokenUnits(t *testing.T) {
	for _, tc := range []struct {
		value any
		want  int64
	}{
		{"1.0M", 1000000}, {"272K", 272000}, {float64(200000), 200000}, {"unknown", 0}, {"Infinity", 0}, {"NaN", 0}, {-1.0, 0}, {"200.5", 0},
	} {
		if got := catalogTokenCount(tc.value); got != tc.want {
			t.Fatalf("%v: %d, want %d", tc.value, got, tc.want)
		}
	}
}
