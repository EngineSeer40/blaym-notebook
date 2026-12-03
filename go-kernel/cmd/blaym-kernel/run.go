package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/conn"
	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/proc"
	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/proxy"
	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/spool"
)

// placeholder is replaced in the child's command with the child's connection file.
const placeholder = "@CHILD_CONNECTION_FILE@"

// cmdRun handles "blaym-kernel run" and chooses the exit code.
func cmdRun(args []string) int {
	// 1. parseRun. On error: print it to os.Stderr and return 2.
	// 2. exit, err := run(opts). On error: print it and return 3.
	// 3. If exit.Signal is not 0, end the same way the child did, so Jupyter sees
	//    the same thing as with a plain kernel (probe lines 246-251):
	//      signal.Reset(exit.Signal)
	//      syscall.Kill(os.Getpid(), exit.Signal)
	//      time.Sleep(200 * time.Millisecond)
	//      return 128 + int(exit.Signal)   // only reached if we survived
	// 4. Otherwise return exit.Code.
	// imports: "fmt", "os", "os/signal", "syscall", "time"
	opts, err := parseRun(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "blaym-kernel:", err)
		return 2
	}
	exit, err := run(opts)
	if err != nil {
		fmt.Fprintln(os.Stderr, "blaym-kernel:", err)
		return 3
	}
	if exit.Signal != 0 {
		signal.Reset(exit.Signal)
		_ = syscall.Kill(os.Getpid(), exit.Signal)
		time.Sleep(200 * time.Millisecond)
		return 128 + int(exit.Signal)
	}
	return exit.Code
}

// run does the whole job: it connects the pieces you have already built.
// It is separate from cmdRun so that all its deferred clean-up happens first.
func run(opts runOptions) (proc.Exit, error) {
	// Capture the parent before startup work. If the editor exits while the proxy's
	// subscription gate is still starting, a watcher created later must still see
	// that the wrapper has already been reparented.
	parentPID := os.Getppid()
	// Whenever a step fails, return the error. "defer" the clean-up right after
	// each thing is created. Deferred calls run in reverse order.
	//
	// --- Setup ---
	// 1. conn.Read the connection file (probe lines 272-285).
	// 2. os.MkdirAll the spool folder with mode 0o700.
	// 3. Open the spool. File name: <name>-<time.Now().UnixNano()>.jsonl, where
	//    name is conn.KernelID(file), or "pid-<os.Getpid()>" if that is "".
	//    defer w.Close()
	// 4. Write "spool_started" (fields in the Part 6 table; v is 1).
	//
	// --- The child's settings ---
	// 5. conn.WriteChild(os.TempDir(), parent). defer os.Remove the file.
	// 6. Copy opts.Child, replacing placeholder with the file's path in each item.
	//
	// --- Start ---
	// 7. BEFORE starting the child, catch signals, so that none can kill us and
	//    leave it behind. Use a channel with room for 8, then
	//    signal.Notify(ch, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	// 8. env := os.Environ() plus "JPY_PARENT_PID=<our pid>".
	//    ipykernel exits by itself if that process stops being its parent, so it
	//    cannot outlive us even if we are killed with kill -9. Add it at the END:
	//    the later entry wins over the one Jupyter set for us.
	// 9. proc.Start. defer kid.KillGroup(). Write "child_started" with its pid.
	// 10. context.WithCancel, and defer cancel(). Make a &recorder{w: w}, then
	//     proxy.Start(ctx, parent, child, rec.observe)
	//
	// --- Wait ---
	// 11. Loop for ever around a select with these cases:
	//     - a signal arrived: SIGINT -> kid.Interrupt();
	//       anything else -> kid.Terminate(3 * time.Second)
	//     - <-kid.Done(): call writeExit, sleep 150ms so the last outputs get
	//       sent, and return kid.Exit()
	//     (Part 8 adds one more case.)
	//
	// Syntax, step by step (imports: "context", "fmt", "os", "os/signal",
	// "path/filepath", "strings", "syscall", "time", and the conn, proc, proxy and
	// spool packages):
	parent, err := conn.Read(opts.ConnectionFile)
	if err != nil {
		return proc.Exit{}, err
	} // the same after every step
	if err := os.MkdirAll(opts.SpoolDir, 0o700); err != nil {
		return proc.Exit{}, fmt.Errorf("create spool directory: %w", err)
	}
	if err := os.Chmod(opts.SpoolDir, 0o700); err != nil {
		return proc.Exit{}, fmt.Errorf("secure spool directory: %w", err)
	}
	name := conn.KernelID(opts.ConnectionFile)
	if name == "" {
		name = fmt.Sprintf("pid-%d", os.Getpid())
	}
	file := fmt.Sprintf("%s-%d.jsonl", name, time.Now().UnixNano())
	w, err := spool.Open(filepath.Join(opts.SpoolDir, file))
	if err != nil {
		return proc.Exit{}, fmt.Errorf("open spool: %w", err)
	}
	defer w.Close()
	w.Write("spool_started", spool.Record{"v": 1, "wrapper_version": version,
		"pid": os.Getpid(), "kernel_id": conn.KernelID(opts.ConnectionFile),
		"kernel_name": parent.Kernel,
		"child_argv":  opts.Child})
	childFile, child, err := conn.WriteChild(os.TempDir(), parent)
	if err != nil {
		return proc.Exit{}, fmt.Errorf("write child connection file: %w", err)
	}
	defer os.Remove(childFile)
	argv := make([]string, len(opts.Child))
	for i, a := range opts.Child {
		argv[i] = strings.ReplaceAll(a, placeholder, childFile)
	}
	sigs := make(chan os.Signal, 8)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(sigs)
	env := append(os.Environ(), fmt.Sprintf("JPY_PARENT_PID=%d", os.Getpid()))
	kid, err := proc.Start(argv, env)
	if err != nil {
		return proc.Exit{}, fmt.Errorf("start child kernel: %w", err)
	}
	defer kid.KillGroup()
	w.Write("child_started", spool.Record{"pid": kid.PID})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	rec := &recorder{w: w}
	if _, err = proxy.Start(ctx, parent, child, rec.observe); err != nil {
		return proc.Exit{}, fmt.Errorf("start kernel proxy: %w", err)
	}
	var orphan <-chan struct{}
	if opts.ExitWithParent {
		orphan = watchParent(ctx, parentPID, os.Getppid, 2*time.Second)
	}
	orphaned := false
	for {
		select {
		case s := <-sigs:
			if s == syscall.SIGINT {
				_ = kid.Interrupt()
			} else {
				kid.Terminate(3 * time.Second)
			}
		case <-kid.Done():
			writeExit(w, rec, kid.Exit(), orphaned)
			time.Sleep(150 * time.Millisecond)
			return kid.Exit(), nil
		case <-orphan:
			orphaned = true
			orphan = nil // disable this case after the parent has disappeared
			kid.Terminate(3 * time.Second)
		}
	}

}

func writeExit(w *spool.Writer, rec *recorder, exit proc.Exit, orphaned bool) {
	seen, restart := rec.shutdown()
	reason, sig := "exited", ""
	if exit.Signal != 0 {
		reason, sig = "signalled", exit.Signal.String() // "exited", or "signalled" if exit.Signal is not 0
	}
	if orphaned {
		reason = "orphaned"
	}
	w.Write("exit_record", spool.Record{"code": exit.Code, "signal": sig,
		"shutdown_seen": seen, "restart": restart, "maxrss_kb": exit.MaxRSSKB,
		"dropped": w.Dropped(), "reason": reason})
	w.Write("wrapper_exit", spool.Record{"code": exit.Code, "by_signal": int(exit.Signal)})
}
