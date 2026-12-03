//o: build unix

package proc

import (
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"
)

type Exit struct {
	Code     int
	Signal   syscall.Signal
	MaxRSSKB int64
}

type Child struct {
	PID  int
	done chan struct{}
	exit Exit
	term sync.Once
}

func Start(argv, env []string) (*Child, error) {
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env = env
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} // Give the child its OWN process group
	err := cmd.Start()
	if err != nil {
		return nil, err
	}

	c := &Child{PID: cmd.Process.Pid, done: make(chan struct{})}

	go func() {
		cmd.Wait()
		state := cmd.ProcessState      // Captures process state
		c.exit.Code = state.ExitCode() // How it ended

		if status, ok := state.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			c.exit.Signal = status.Signal() // If a signal SITERM, SIGKILL ended and which one
		}

		if usage, ok := state.SysUsage().(*syscall.Rusage); ok {
			c.exit.MaxRSSKB = int64(usage.Maxrss) // Gets memory usage
		}

		close(c.done)

	}()

	return c, nil

}

// Done is closed when the child has ended. Any number of goroutines may wait on it.
// A closed channel can be received from again and again; a value sent on a
// channel can be received only once. That is why we close instead of send.
func (c *Child) Done() <-chan struct{} {
	return c.done
}

// Exit is only valid after Done is closed.
func (c *Child) Exit() Exit {
	return c.exit
}

// Interrupt sends SIGINT to the child's pid only (a positive number).
// This is what stops a running cell.
func (c *Child) Interrupt() error {
	return syscall.Kill(c.PID, syscall.SIGINT)
}

// Terminate asks the child to stop, and forces it if it takes too long.
func (c *Child) Terminate(grace time.Duration) {
	// Terminate itself must return at once.
	c.term.Do(func() {
		_ = syscall.Kill(c.PID, syscall.SIGTERM) // Send SIGTERM to c.PID
		go func() {                              // wait for c.done OR time.After(grace)
			select {
			case <-c.done: // ended in time
			case <-time.After(grace): // did not so send SIGKILL
				_ = syscall.Kill(c.PID, syscall.SIGKILL)
			}
		}()
	})
}

// KillGroup removes anything the child left running.
// A NEGATIVE pid means "every process in this group".
func (c *Child) KillGroup() {
	_ = syscall.Kill(-c.PID, syscall.SIGKILL)
}
