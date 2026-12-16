package proxy

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/go-zeromq/zmq4"

	"github.com/EngineSeer40/blaym-notebook/go-kernel/internal/wire"
)

// openGate holds shell requests until a probe response arrives over IOPub,
// or until the bounded probe exits. It always opens the gate on exit, so a
// failed probe does not leave the editor blocked forever.
func (p *Proxy) openGate(key []byte) {
	defer close(p.ready)

	d := zmq4.NewDealer(
		p.ctx,
		zmq4.WithID(zmq4.SocketIdentity("blaym-probe")),
		zmq4.WithDialerRetry(50*time.Millisecond),
	)
	defer d.Close()
	if err := d.Dial(p.child.Addr(p.child.Shell)); err != nil {
		return
	}

	go func() {
		for {
			if _, err := d.Recv(); err != nil {
				return
			}
		}
	}()

	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	giveUp := time.After(15 * time.Second)
	empty := []byte("{}")

	for n := 0; ; n++ {
		header, err := json.Marshal(map[string]any{
			"msg_id":   fmt.Sprintf("%s%d", probePrefix, n),
			"session":  "blaym-probe",
			"username": "blaym",
			"date":     time.Now().UTC().Format(time.RFC3339Nano),
			"msg_type": "kernel_info_request",
			"version":  "5.3",
		})
		if err != nil {
			return
		}

		signature := wire.Sign(key, header, empty, empty, empty)
		_ = d.SendMulti(zmq4.NewMsgFrom(
			[]byte(wire.Delimiter), []byte(signature),
			header, empty, empty, empty,
		))

		select {
		case <-p.probeSeen:
			return
		case <-giveUp:
			return
		case <-p.ctx.Done():
			return
		case <-tick.C:
		}
	}
}
