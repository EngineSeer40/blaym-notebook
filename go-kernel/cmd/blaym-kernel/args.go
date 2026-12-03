package main

import (
	"errors"
	"flag"
)

type runOptions struct {
	ConnectionFile string
	SpoolDir       string
	ExitWithParent bool
	Child          []string
}

func parseRun(args []string) (runOptions, error) {

	var o runOptions

	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	fs.StringVar(&o.ConnectionFile, "connection-file", "default", "jupyter file output")
	fs.StringVar(&o.SpoolDir, "spool-dir", "", "ingest file directory")
	fs.BoolVar(&o.ExitWithParent, "exit-with-parent", true, "stop if the process that started the wrapper disappears")

	if err := fs.Parse(args); err != nil {
		return o, err
	}

	o.Child = fs.Args()

	if o.ConnectionFile == "" || o.SpoolDir == "" || len(o.Child) == 0 {
		return o, errors.New("connection file, spool directory, and child command are required")
	}

	return o, nil

}
