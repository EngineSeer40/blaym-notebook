//go:build unix

package proc

import (
	"os"
	"syscall"
	"testing"
	"time"
)

// wait is a helper for the tests below: wait for the child, but never for ever.
// t.Helper makes failures point at the test that called it.
func wait(t *testing.T, c *Child) Exit {
	t.Helper()
	select {
	case <-c.Done():
		return c.Exit()
	case <-time.After(5 * time.Second):
		c.KillGroup()
		t.Fatal("child did not end")
		return Exit{}
	}
}

// A normal exit: we get the child's exit code and no signal.
func TestExitCode(t *testing.T) {
	c, err := Start([]string{"sh", "-c", "exit 7"}, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if e := wait(t, c); e.Code != 7 || e.Signal != 0 {
		t.Fatalf("exit = %+v", e)
	}
}

// Interrupt must reach the child. "sleep" stands in for a busy kernel.
func TestInterrupt(t *testing.T) {
	c, err := Start([]string{"sleep", "30"}, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Interrupt(); err != nil {
		t.Fatal(err)
	}
	if e := wait(t, c); e.Signal != syscall.SIGINT {
		t.Fatalf("exit = %+v", e)
	}
}

// Terminate must end the child with SIGTERM.
func TestTerminate(t *testing.T) {
	c, err := Start([]string{"sleep", "30"}, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	c.Terminate(time.Second)
	if e := wait(t, c); e.Signal != syscall.SIGTERM {
		t.Fatalf("exit = %+v", e)
	}
}
