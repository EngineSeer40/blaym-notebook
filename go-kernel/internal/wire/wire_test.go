package wire

import "testing"

// frames is a shortcut: it turns strings into the [][]byte that Split expects.
func frames(parts ...string) [][]byte {
	out := make([][]byte, len(parts))
	for i, p := range parts {
		out[i] = []byte(p)
	}
	return out
}

// A complete message: check every value we later rely on.
func TestSplit(t *testing.T) {
	// routing id, delimiter, signature, header, parent, metadata, content, one buffer
	ids, m, ok := Split(frames("client-1", Delimiter, "sig",
		`{"msg_id":"a1","msg_type":"execute_request"}`, `{"msg_id":"p1"}`,
		`{"cellId":"c1"}`, `{"code":"1+1"}`, "binary"))
	if !ok {
		t.Fatal("not ok")
	}
	if len(ids) != 1 || string(ids[0]) != "client-1" {
		t.Fatalf("ids = %q", ids)
	}
	// Compare two lists item by item.
	got := []string{m.MsgType(), m.MsgID(), m.ParentID(), m.CellID(), string(m.Content)}
	want := []string{"execute_request", "a1", "p1", "c1", `{"code":"1+1"}`}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("got %q, want %q", got[i], want[i])
		}
	}
	if m.Buffers != 1 {
		t.Errorf("Buffers = %d", m.Buffers)
	}
}

// Broken input: nothing at all, no delimiter, and too few frames.
func TestSplitMalformed(t *testing.T) {
	for _, f := range [][][]byte{nil, frames("x"), frames(Delimiter, "sig", "{}")} {
		if _, _, ok := Split(f); ok {
			t.Errorf("Split(%q) should fail", f)
		}
	}
}

// A published HMAC-SHA256 example, split in two to check that parts are joined.
func TestSign(t *testing.T) {
	got := Sign([]byte("key"), []byte("The quick brown fox "), []byte("jumps over the lazy dog"))
	want := "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
	if got != want {
		t.Fatalf("Sign = %s", got)
	}
}
