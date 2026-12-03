package proxy

import (
	"strings"
	"time"

	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/wire"
	"github.com/go-zeromq/zmq4"
)

// probePrefix starts the id of every message the wrapper sends for itself.
const probePrefix = "blaym-probe-"

// forwardIOPub passes outputs and status from the child to the editor (probe lines 458-485).
func (p *Proxy) forwardIOPub() {

	sub := zmq4.NewSub(p.ctx, zmq4.WithDialerRetry(50*time.Millisecond))
	sub.SetOption(zmq4.OptionSubscribe, "") // socket receives nothing until it subscribes. "" means everything

	if err := sub.Dial(p.child.Addr(p.child.IOPub)); err != nil {
		return
	} // Dial the child's iopub port

	for {
		msg, err := sub.Recv()
		if err != nil {
			return
		}
		_, m, ok := wire.Split(msg.Frames)
		// ParentID starts with probePrefix, this answers our start-up message
		if ok && strings.HasPrefix(m.ParentID(), probePrefix) {
			if m.MsgType() == "status" { //  "status" then we signal probe is seen
				select {
				case p.probeSeen <- struct{}{}: // struct{}{} is an empty value
				default:
				}
			}
			continue
		}
		if ok {
			p.observe("iopub", false, m)
		} // Otherwise continue to send the frame on iopub
		p.send(p.iopub, msg.Frames)
	}

}
