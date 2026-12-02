package main

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// We cannot kill the test's real parent, so we pass in a fake "who is my parent?".
func TestWatchParent(t *testing.T) {
	// atomic, because the test changes it while another goroutine reads it.
	var ppid atomic.Int64
	ppid.Store(100)
	gone := watchParent(context.Background(), func() int { return int(ppid.Load()) }, time.Millisecond)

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
}
