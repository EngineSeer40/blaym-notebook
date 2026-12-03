package main

import (
	"context"
	"time"
)

// watchParent closes the returned channel once our parent process is no longer
// the one we started under. getppid is a parameter so that a test can fake it.
func watchParent(ctx context.Context, original int, getppid func() int, every time.Duration) <-chan struct{} {
	gone := make(chan struct{})
	if getppid() != original {
		close(gone)
		return gone
	}

	go func() {
		tick := time.NewTicker(every)
		defer tick.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if getppid() != original {
					close(gone)
					return
				}
			}
		}
	}()

	return gone
}
