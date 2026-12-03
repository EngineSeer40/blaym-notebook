package main

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/proc"
	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/spool"
)

// We cannot kill the test's real parent, so we pass in a fake "who is my parent?".
func TestWatchParent(t *testing.T) {
	// atomic, because the test changes it while another goroutine reads it.
	var ppid atomic.Int64
	ppid.Store(100)
	gone := watchParent(context.Background(), 100, func() int { return int(ppid.Load()) }, time.Millisecond)

	// While the parent is unchanged, nothing may happen.
	select {
	case <-gone:
		t.Fatal("fired while the parent was alive")
	case <-time.After(20 * time.Millisecond):
	}

	ppid.Store(1) // the parent died and the system gave us a new one
	select {
	case <-gone:
	case <-time.After(time.Second):
		t.Fatal("did not notice")
	}

	// If the parent dies during proxy startup, the watcher starts after reparenting.
	// It must compare against the pid captured when run began, not its own start time.
	alreadyGone := watchParent(context.Background(), 100, func() int { return 1 }, time.Millisecond)
	select {
	case <-alreadyGone:
	case <-time.After(time.Second):
		t.Fatal("did not notice that the parent was already gone")
	}
}

func TestWriteExitMarksOrphan(t *testing.T) {
	path := filepath.Join(t.TempDir(), "spool.jsonl")
	w, err := spool.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	writeExit(w, &recorder{w: w}, proc.Exit{Signal: 15}, true)
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	scan := bufio.NewScanner(f)
	for scan.Scan() {
		var record map[string]any
		if err := json.Unmarshal(scan.Bytes(), &record); err != nil {
			t.Fatal(err)
		}
		if record["kind"] == "exit_record" && record["reason"] == "orphaned" {
			return
		}
	}
	if err := scan.Err(); err != nil {
		t.Fatal(err)
	}
	t.Fatal("orphaned exit record not written")
}
