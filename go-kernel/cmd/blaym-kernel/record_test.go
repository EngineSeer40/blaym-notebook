package main

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/spool"
	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/wire"
)

func TestRecorderKeepsExecuteInputCount(t *testing.T) {
	path := filepath.Join(t.TempDir(), "spool.jsonl")
	w, err := spool.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	rec := &recorder{w: w}
	rec.observe("iopub", false, wire.Msg{
		Header:  []byte(`{"msg_type":"execute_input"}`),
		Parent:  []byte(`{"msg_id":"run-1"}`),
		Content: []byte(`{"execution_count":7,"code":"print(7)"}`),
	})
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	scan := bufio.NewScanner(f)
	for scan.Scan() {
		var got map[string]any
		if err := json.Unmarshal(scan.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if got["kind"] == "message" && got["msg_type"] == "execute_input" {
			content := got["content"].(map[string]any)
			if content["execution_count"] != float64(7) {
				t.Fatalf("execute_input content = %#v", content)
			}
			return
		}
	}
	if err := scan.Err(); err != nil {
		t.Fatal(err)
	}
	t.Fatal("execute_input was not recorded")
}
