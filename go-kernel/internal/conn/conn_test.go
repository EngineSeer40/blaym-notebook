package conn

import (
	"os"
	"testing"
)

// Checks the whole round trip: read the parent file, write a child file, read it back.
func TestWriteChild(t *testing.T) {
	// A test runs inside its package's folder, hence the ../../
	parent, err := Read("../../testdata/conn.json")
	if err != nil {
		t.Fatal(err)
	}
	// t.TempDir is a throw-away folder that Go deletes after the test.
	path, child, err := WriteChild(t.TempDir(), parent)
	if err != nil {
		t.Fatal(err)
	}
	// What is on disk must match what the function said it wrote.
	back, err := Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if back != child {
		t.Fatalf("file holds %+v, returned %+v", back, child)
	}
	// Same secret, different ports.
	if child.Key != parent.Key || child.Scheme != parent.Scheme {
		t.Fatal("key and scheme must be copied")
	}
	if child.Shell == parent.Shell || child.Shell == child.IOPub {
		t.Fatal("the child needs new, different ports")
	}
	// The file holds a secret, so only its owner may read it.
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v, want 0600", st.Mode().Perm())
	}
}

// Checks both kinds of file name.
func TestKernelID(t *testing.T) {
	// A map from input to expected answer.
	cases := map[string]string{"/run/kernel-abc-123.json": "abc-123", "/run/other.json": ""}
	for path, want := range cases {
		if got := KernelID(path); got != want {
			t.Errorf("KernelID(%q) = %q, want %q", path, got, want)
		}
	}
}
