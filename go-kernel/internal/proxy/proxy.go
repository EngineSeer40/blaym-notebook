// Package proxy forwards the five Jupyter channels between the editor and the child kernel.
package proxy

import (
	"context"
	"fmt"
	"sync"

	"github.com/go-zeromq/zmq4"

	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/conn"
	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/wire"
)

// Observer is told about every message that is forwarded. It must not block.
// The proxy does not know about the spool: it just calls this function.
type Observer func(channel string, fromClient bool, m wire.Msg)

// Proxy holds everything the forwarding goroutines share.
type Proxy struct {
	ctx     context.Context // cancelling it stops all sockets
	child   conn.Info       // where the real kernel listens
	observe Observer

	// client-facing sockets: to the editor, we are the kernel
	shell, control, stdin, iopub, hb zmq4.Socket

	sendMu sync.Mutex // one send at a time on the client-facing sockets

	ready     chan struct{} // closed when shell traffic may flow
	probeSeen chan struct{} // signalled when our start-up test message comes back
}

// Start listens on the parent's ports and begins forwarding to the child's ports.
func Start(ctx context.Context, parent, child conn.Info, observe Observer) (*Proxy, error) {
	// PUB broadcasts, REP answers one request at a time.
	p := &Proxy{
		ctx: ctx, child: child, observe: observe,
		shell: zmq4.NewRouter(ctx), control: zmq4.NewRouter(ctx), stdin: zmq4.NewRouter(ctx),
		iopub: zmq4.NewPub(ctx), hb: zmq4.NewRep(ctx),
		ready: make(chan struct{}), probeSeen: make(chan struct{}, 1),
	}
	// Open the ports before anything else; give up if one is taken.
	if err := p.listen(parent); err != nil {
		return nil, err
	}
	// Start one forwarder per job. Each "go" line runs alongside the others.
	p.forwardRequests()
	go p.forwardIOPub()
	go p.forwardHeartbeat()
	go p.openGate([]byte(child.Key))
	return p, nil
}

// listen opens the five client-facing ports (step 7a).
func (p *Proxy) listen(parent conn.Info) error {
	// Pair each socket with its parent port, then loop over the pairs and call
	// socket.Listen(parent.Addr(port)). Return the first error, saying which port.
	// A slice of small structs works well:
	pairs := []struct {
		s    zmq4.Socket
		port int
	}{{p.shell, parent.Shell}, {p.control, parent.Control}, {p.stdin, parent.Stdin},
		{p.iopub, parent.IOPub}, {p.hb, parent.HB}}

	for _, x := range pairs {
		if err := x.s.Listen(parent.Addr(x.port)); err != nil {
			return fmt.Errorf("listen on port %d: %w", x.port, err)
		}
	}
	return nil
	// return fmt.Errorf("listen: not written yet") // replace this line
}
