// Command blaym-kernel wraps a Jupyter kernel and records what passes through.
package main

import (
	"fmt" // printing
	"os"  // arguments, standard error, exit
)

// version is a variable, not a constant, so a release build can overwrite it (Part 11).
var version = "dev"

// main only turns dispatch's result into the process exit code. os.Exit stops the
// program at once and skips deferred clean-up, so it is called here and nowhere else.
func main() {
	os.Exit(dispatch(os.Args[1:])) // os.Args[0] is the program's own name
}

// dispatch picks the subcommand and returns the exit code:
// 0 = success, 2 = bad arguments, 3 = could not do the job.
func dispatch(args []string) int {
	// No subcommand at all: explain how to call us.
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: blaym-kernel run|install|uninstall|version")
		return 2
	}
	// args[1:] means "everything after the first item".
	switch args[0] {
	case "-I": // VS Code asking "are you Python?" (Part 8)
		return execPython(args)
	case "run": // wrap a kernel (Part 7)
		return cmdRun(args[1:])
	case "install": // register the kernel with Jupyter (Part 9)
		return cmdInstall(args[1:])
	case "uninstall":
		return cmdUninstall(args[1:])
	case "version":
		fmt.Println(version)
		return 0
	}
	// Go cases do not fall through, so we only get here if nothing matched.
	fmt.Fprintln(os.Stderr, "blaym-kernel: unknown command", args[0])
	return 2
}
