package proxy

// Temporary stand-ins. Delete each one when you write the real method.

func (p *Proxy) forwardHeartbeat()   {}                 // step 7d: "are you alive?"
func (p *Proxy) openGate(key []byte) { close(p.ready) } // step 7e: for now, simply open
