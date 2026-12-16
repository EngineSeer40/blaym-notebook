package spool

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

// Four goroutines write at once. No line may be broken or silently lost.
// Run it with -race to catch unsafe sharing between goroutines.
func TestConcurrentWrites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	w, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	// A WaitGroup waits until every goroutine has called Done.
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 2500 {
				w.Write("message", Record{"n": i})
			}
		}()
	}
	wg.Wait()
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	w.Write("late", nil) // after Close: must not panic

	// Read the file back one line at a time; each line must be valid JSON.
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	lines := 0
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var r map[string]any
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			t.Fatalf("line %d: %v", lines+1, err)
		}
		if r["kind"] != "message" || r["t"] == nil {
			t.Fatalf("bad record %v", r)
		}
		lines++
	}
	// 10000 writes plus the late one: each was either written or counted as dropped.
	if got := int64(lines) + w.Dropped(); got != 10001 {
		t.Fatalf("lines %d + dropped %d, want 10001", lines, w.Dropped())
	}
}

// The spool holds your code and outputs, so only you may read it.
func TestFileIsPrivate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	w, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v", st.Mode().Perm())
	}
}
