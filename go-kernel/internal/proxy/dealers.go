package proxy

import (
	"context"
	"sync"
	"time"

	"github.com/go-zeromq/zmq4"
)

// Stores socket -> child per client so that child reply goes back to client
type dealerSet struct {
	ctx     context.Context
	addr    string                           // the child's port for this channel
	onReply func(id []byte, frames [][]byte) // called for each reply from the child

	mu sync.Mutex             // protects m
	m  map[string]zmq4.Socket // client identity -> socket
}

// newDealerSet builds an empty set. A Go map must be created before use.
func newDealerSet(ctx context.Context, addr string, onReply func([]byte, [][]byte)) *dealerSet {
	return &dealerSet{ctx: ctx, addr: addr, onReply: onReply, m: map[string]zmq4.Socket{}}
}

// get returns this client's socket, creating it the first time (probe lines 181-203).
func (s *dealerSet) get(id []byte) (zmq4.Socket, error) {

	s.mu.Lock() // Mutex one go routine at a time
	defer s.mu.Unlock()
	if d, ok := s.m[string(id)]; ok {
		return d, nil // ok: was string in the map?
	}
	idc := append([]byte(nil), id...)
	d := zmq4.NewDealer(s.ctx, zmq4.WithID(zmq4.SocketIdentity(idc)),
		zmq4.WithDialerRetry(100*time.Millisecond))
	if err := d.Dial(s.addr); err != nil {
		return nil, err
	}
	s.m[string(id)] = d // Store address stuff in the map
	go func() {         // Go routine with the recieved in that address
		for {
			msg, err := d.Recv()
			if err != nil {
				return
			}
			s.onReply(idc, msg.Frames)
		}
	}()
	return d, nil

}
