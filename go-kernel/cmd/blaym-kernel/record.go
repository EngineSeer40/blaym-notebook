package main

import (
	"encoding/json"
	"sync"

	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/spool"
	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/wire"
)

// recorder turns forwarded messages into spool records.
// It is the only place that decides WHAT gets recorded.
type recorder struct {
	w                     *spool.Writer
	mu                    sync.Mutex // observe is called from several goroutines
	shutdownSeen, restart bool       // remembered for the exit record
}

// keep lists the kernel's message types worth recording.
var keep = map[string]bool{
	"status": true, "stream": true, "display_data": true, "update_display_data": true,
	"execute_result": true, "error": true, "clear_output": true, "execute_reply": true,
	"execute_input": true,
}

// shutdown returns what we saw of a shutdown request.
func (r *recorder) shutdown() (seen, restart bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.shutdownSeen, r.restart
}

// observe matches the proxy.Observer type. It must be quick.
func (r *recorder) observe(channel string, fromClient bool, m wire.Msg) {
	// Records user cell runs (not silent housekeeping requests), shutdown
	// requests, and the kept kernel outputs. Content is copied because the
	// spool writer uses it after this call returns.
	switch {
	case fromClient && channel == "shell" && m.MsgType() == "execute_request":
		var c struct {
			Code   string `json:"code"`
			Silent bool   `json:"silent"`
		}
		_ = json.Unmarshal(m.Content, &c)
		r.w.Write("execute_request", spool.Record{"msg_id": m.MsgID(),
			"cellId": m.CellID(), "code": c.Code, "silent": c.Silent})
	case fromClient && m.MsgType() == "shutdown_request":
		var c struct {
			Restart bool `json:"restart"`
		}
		_ = json.Unmarshal(m.Content, &c)
		r.mu.Lock()
		r.shutdownSeen, r.restart = true, c.Restart
		r.mu.Unlock()
		r.w.Write("shutdown_request", spool.Record{"restart": c.Restart})
	case !fromClient && keep[m.MsgType()] && json.Valid(m.Content):
		r.w.Write("message", spool.Record{"channel": channel, "msg_type": m.MsgType(),
			"parent": m.ParentID(), "buffers": m.Buffers,
			"content": json.RawMessage(append([]byte(nil), m.Content...))})
	}
}
