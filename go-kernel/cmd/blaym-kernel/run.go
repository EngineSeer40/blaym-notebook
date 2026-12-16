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
		// The child died from a signal: die from the same one, so Jupyter sees
		// the same thing as with a plain kernel. The return is only reached if
		// we survive the signal.
		signal.Reset(exit.Signal)
		_ = syscall.Kill(os.Getpid(), exit.Signal)
		time.Sleep(200 * time.Millisecond)
		return 128 + int(exit.Signal)
	}
	return exit.Code
}

// run starts the child kernel, proxies its sockets and records what passes.
// It is separate from cmdRun so that all its deferred clean-up happens first.
func run(opts runOptions) (proc.Exit, error) {
	// Capture the parent before startup work. If the editor exits while the proxy's
	// subscription gate is still starting, a watcher created later must still see
	// that the wrapper has already been reparented.
	parentPID := os.Getppid()
	// Clean-up is deferred right after each resource is created.
	parent, err := conn.Read(opts.ConnectionFile)
	if err != nil {
		return proc.Exit{}, err
	}
	// The spool holds recorded kernel traffic, so keep it private.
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
	// The child gets its own connection file; the proxy sits between it and
	// the parent's sockets.
	childFile, child, err := conn.WriteChild(os.TempDir(), parent)
	if err != nil {
		return proc.Exit{}, fmt.Errorf("write child connection file: %w", err)
	}
	defer os.Remove(childFile)
	argv := make([]string, len(opts.Child))
	for i, a := range opts.Child {
		argv[i] = strings.ReplaceAll(a, placeholder, childFile)
	}
	// Catch signals before starting the child, so none can kill us and leave
	// it behind.
	sigs := make(chan os.Signal, 8)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(sigs)
	// ipykernel exits by itself if JPY_PARENT_PID stops being its parent, so
	// the child cannot outlive us even if we are killed with kill -9. It is
	// appended last so it wins over the entry Jupyter set for us.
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
	// Forward signals to the child until it exits.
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
			// Give the proxy time to forward the last outputs.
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
		reason, sig = "signalled", exit.Signal.String()
	}
	if orphaned {
		reason = "orphaned"
	}
	w.Write("exit_record", spool.Record{"code": exit.Code, "signal": sig,
		"shutdown_seen": seen, "restart": restart, "maxrss_kb": exit.MaxRSSKB,
		"dropped": w.Dropped(), "reason": reason})
	w.Write("wrapper_exit", spool.Record{"code": exit.Code, "by_signal": int(exit.Signal)})
}
