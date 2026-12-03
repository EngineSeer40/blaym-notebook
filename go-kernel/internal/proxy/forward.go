package proxy

import (
	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/wire"
	"github.com/go-zeromq/zmq4"
)

// send writes to a client-facing socket, one goroutine at a time.
func (p *Proxy) send(s zmq4.Socket, frames [][]byte) {
	// Lock p.sendMu, defer the unlock, then s.SendMulti(zmq4.NewMsgFrom(frames...)).
	p.sendMu.Lock()
	defer p.sendMu.Unlock()
	_ = s.SendMulti(zmq4.NewMsgFrom(frames...)) // frames... = list as separate arguments
}

// note reports a message to the observer. It only looks; it never changes frames.
func (p *Proxy) note(channel string, fromClient bool, frames [][]byte) {
	// If wire.Split succeeds, call p.observe with the message.
	if _, m, ok := wire.Split(frames); ok {
		p.observe(channel, fromClient, m)
	}
}

// replies returns a function (to use as onReply) for one channel.
func (p *Proxy) replies(channel string, to zmq4.Socket) func([]byte, [][]byte) {
	// Return a
	return func(id []byte, frames [][]byte) {
		p.note(channel, false, frames)
		p.send(to, append([][]byte{id}, frames...))
	}
}

// forwardRequests sets up the three request channels (probe lines 406-455).
func (p *Proxy) forwardRequests() {
	shell := newDealerSet(p.ctx, p.child.Addr(p.child.Shell), p.replies("shell", p.shell))
	control := newDealerSet(p.ctx, p.child.Addr(p.child.Control), p.replies("control", p.control))
	stdin := newDealerSet(p.ctx, p.child.Addr(p.child.Stdin), p.replies("stdin", p.stdin))
	go p.forward("shell", p.shell, shell, func(id []byte) {
		<-p.ready            // waits for the start-up gate before running
		_, _ = stdin.get(id) // So only send to an identity that is already connected
	})
	go p.forward("control", p.control, control, nil)
	go p.forward("stdin", p.stdin, stdin, nil)
}

// forward moves requests from one client-facing socket to the child, until it closes.
func (p *Proxy) forward(channel string, from zmq4.Socket, to *dealerSet, before func(id []byte)) {

	for {
		msg, err := from.Recv()
		if err != nil {
			return
		}
		if len(msg.Frames) < 2 { // Skip it if it has fewer than 2 frames
			continue
		}
		id, rest := msg.Frames[0], msg.Frames[1:] // ROUTER must put the sender's id first
		if before != nil {
			before(id)
		} // Apply pre function is its passed
		d, err := to.get(id) // Get dealers address
		if err != nil {
			continue
		}
		p.note(channel, true, rest)
		_ = d.SendMulti(zmq4.NewMsgFrom(rest...)) // Forward content to the child
	}
}
