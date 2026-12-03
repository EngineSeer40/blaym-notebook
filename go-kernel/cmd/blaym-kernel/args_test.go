package main

import "testing"

// A "table-driven test": one list of cases, one loop that checks each of them.
// This is the usual shape of a Go test.
func TestParseRun(t *testing.T) {
	// The table. Each row has a name, an input and whether an error is expected.
	cases := []struct {
		name    string
		args    []string
		wantErr bool
	}{
		{"ok", []string{"--connection-file", "c.json", "--spool-dir", "d", "--", "python", "-m", "x"}, false},
		{"no child", []string{"--connection-file", "c.json", "--spool-dir", "d"}, true},
		{"no spool dir", []string{"--connection-file", "c.json", "--", "python"}, true},
		{"unknown flag", []string{"--nope"}, true},
	}
	// The loop. t.Run gives each row its own name in the test output.
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := parseRun(c.args)
			// Did we get an error exactly when we expected one?
			if (err != nil) != c.wantErr {
				t.Fatalf("err = %v, wantErr = %v", err, c.wantErr)
			}
			// For good input, the child command must start after the "--".
			if !c.wantErr && got.Child[0] != "python" {
				t.Fatalf("Child = %q", got.Child)
			}
		})
	}
}
