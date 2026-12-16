// Package spool appends records to a JSON Lines file without ever blocking the caller

package spool

import (
	"encoding/json"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

type Record map[string]any

type Writer struct {
	ch      chan Record // the queue
	done    chan struct{}
	f       *os.File
	mu      sync.RWMutex
	closed  bool
	dropped atomic.Int64
	err     error
}

func Open(path string) (*Writer, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	wrt := &Writer{ch: make(chan Record, 8192), f: f, done: make(chan struct{})}
	go wrt.run()
	return wrt, nil

}

func (w *Writer) run() {
	defer close(w.done)
	enc := json.NewEncoder(w.f)

	for r := range w.ch {
		if err := enc.Encode(r); err != nil {
			w.dropped.Add(1)
			w.err = err
		}
	}
}

func (w *Writer) Write(kind string, fields Record) {
	r := Record{}
	for k, v := range fields {
		r[k] = v

	}
	r["kind"] = kind
	r["t"] = time.Now().UTC().Format(time.RFC3339Nano)
	w.mu.RLock()
	defer w.mu.RUnlock()

	if w.closed {
		w.dropped.Add(1)
		return
	}
	select {
	case w.ch <- r: // Indicates sent
	default:
		w.dropped.Add(1) // Queue is full
	}
}

// Dropped reports how many records were lost, so the exit record can say so
func (w *Writer) Dropped() int64 {
	return w.dropped.Load()
}

// Close writes out what is still queued, then closes the file.
func (w *Writer) Close() error {

	w.mu.Lock() // Lock (the write lock)

	if w.closed { // If already closed, unlock and return nil
		w.mu.Unlock()
		return nil
	}
	w.closed = true
	close(w.ch)
	w.mu.Unlock() // Writers can now see "closed" and return promptly.

	<-w.done                           // waits for the writing goroutine
	if err := w.f.Sync(); err != nil { // forces the data to disk. Then close the file
		_ = w.f.Close()
		return err
	}
	if err := w.f.Close(); err != nil { // Return the first error you meet, else w.err
		return err
	}
	return w.err

}
