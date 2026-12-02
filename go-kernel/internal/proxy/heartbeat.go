package proxy

import (
	"time"

	"github.com/go-zeromq/zmq4"
)

// dialHeartbeat makes a new REQ socket to the child's heartbeat port.
func (p *Proxy) dialHeartbeat() zmq4.Socket {
	req := zmq4.NewReq(p.ctx, zmq4.WithTimeout(3*time.Second))
	_ = req.Dial(p.child.Addr(p.child.HB))
	return req

}

// forwardHeartbeat relays heartbeat requests from the parent to the child
// kernel, then relays the child's response back to the parent
func (p *Proxy) forwardHeartbeat() {

	req := p.dialHeartbeat()
	for p.ctx.Err() == nil { // Loop while
		ping, err := p.hb.Recv() // Receive the parent's ping
		if err != nil {
			return
		} // If error, then exit
		if err := req.Send(ping); err != nil {
			req.Close()
			req = p.dialHeartbeat() // If cant send, then close and get a new socket
			continue
		}
		pong, err := req.Recv() // Receive the child's response
		if err != nil {
			req.Close()
			req = p.dialHeartbeat() // If no recieve, then close and get a new socket
			continue
		}
		_ = p.hb.Send(pong) // Return it to the parent
	}

}
