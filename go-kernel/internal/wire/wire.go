// Package wire reads Jupyter's multipart message format.
package wire

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// Delimiter is the frame that separates the routing ids from the message.
const Delimiter = "<IDS|MSG>"

// Msg is one message, with each part still as raw JSON bytes.
type Msg struct {
	Header, Parent, Metadata, Content []byte
	Buffers                           int // how many binary frames follow
}

func Split(frames [][]byte) (ids [][]byte, msg Msg, ok bool) {
	for i, frame := range frames {
		if string(frame) != Delimiter {
			continue
		}

		rest := frames[i+1:]
		if len(rest) < 5 { // signature + four JSON parts
			return nil, Msg{}, false
		}

		msg := Msg{
			Header:   rest[1], // rest[0] is the signature
			Parent:   rest[2],
			Metadata: rest[3],
			Content:  rest[4],
			Buffers:  len(rest) - 5,
		}
		return frames[:i], msg, true
	}

	return nil, Msg{}, false
}

func field(raw []byte, name string) string {
	var all map[string]json.RawMessage
	if err := json.Unmarshal(raw, &all); err != nil {
		return ""
	}

	var value string
	if err := json.Unmarshal(all[name], &value); err != nil {
		return ""
	}
	return value
}

func (m Msg) MsgType() string  { return field(m.Header, "msg_type") }
func (m Msg) MsgID() string    { return field(m.Header, "msg_id") }
func (m Msg) ParentID() string { return field(m.Parent, "msg_id") }
func (m Msg) CellID() string   { return field(m.Metadata, "cellId") }

// Sign returns the hex HMAC-SHA256 of the parts
func Sign(key []byte, parts ...[]byte) string {
	hmac.New(sha256.New, key)
	if len(key) == 0 {
		return ""
	}
	h := hmac.New(sha256.New, key)

	for _, p := range parts {
		h.Write(p)
	}

	return hex.EncodeToString(h.Sum(nil))

}
