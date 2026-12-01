package main

import (
	"fmt"
	"os"
)

// Temporary stand-ins so that main.go compiles. A "stub" has the right name and
// signature but does nothing useful. When you write a real function in its own
// file, DELETE its stub here, or Go reports "redeclared in this block".

// notYet prints a message and returns exit code 3.
func notYet(what string) int {
	fmt.Fprintln(os.Stderr, "blaym-kernel:", what, "is not written yet")
	return 3
}

func cmdRun(args []string) int       { return notYet("run") }       // real one: Part 7
func execPython(args []string) int   { return notYet("-I") }        // real one: Part 8
func cmdInstall(args []string) int   { return notYet("install") }   // real one: Part 9
func cmdUninstall(args []string) int { return notYet("uninstall") } // real one: Part 9
