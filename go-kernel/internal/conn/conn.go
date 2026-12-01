package conn

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
)

type Info struct {
	IP        string `json:"ip"`
	Transport string `json:"transport"`
	Shell     int    `json:"shell_port"`
	IOPub     int    `json:"iopub_port"`
	Stdin     int    `json:"stdin_port"`
	Control   int    `json:"control_port"`
	HB        int    `json:"hb_port"`
	Key       string `json:"key"`
	Scheme    string `json:"signature_scheme"`
	Kernel    string `json:"kernel_name,omitempty"`
}

func (i Info) Addr(port int) string {
	return fmt.Sprintf("%s://%s:%d", i.Transport, i.IP, port)
}

func Read(path string) (Info, error) {
	data, err := os.ReadFile(path)

	if err != nil {
		return Info{}, fmt.Errorf("read connection file: %w", err)
	}

	var info Info
	if err := json.Unmarshal(data, &info); err != nil {
		return Info{}, fmt.Errorf("decoding connection file: %w", err)
	}

	if info.Scheme != "" && info.Scheme != "hmac-sha256" {
		return info, fmt.Errorf("unsupported signature scheme %q", info.Scheme)
	}

	return info, nil

}

func freePorts(n int) ([]int, error) {
	ports := make([]int, 0, n)

	for range n {
		l, err := net.Listen("tcp", "127.0.0.1:0") // asks the OS to open a TCP listener on any available port
		if err != nil {
			return nil, fmt.Errorf("find free port: %w", err)
		}
		defer l.Close()

		port := l.Addr().(*net.TCPAddr).Port // gets the chosen port number and asserts it is a TCP address

		ports = append(ports, port)

	}

	return ports, nil

}

func WriteChild(dir string, parent Info) (string, Info, error) {
	child := parent
	ports, err := freePorts(5)
	child.IP, child.Transport = "127.0.0.1", "tcp"
	child.Shell, child.IOPub, child.Stdin = ports[0], ports[1], ports[2]
	child.Control, child.HB = ports[3], ports[4]

	data, err := json.Marshal(child)

	f, err := os.CreateTemp(dir, "child-*.json")

	if err != nil {
		return "", Info{}, err
	}
	defer f.Close()

	_, err = f.Write(data)

	if err != nil {
		return "", Info{}, err
	}

	return f.Name(), child, nil

}

func KernelID(path string) string {
	name := filepath.Base(path)

	pf := strings.HasPrefix(name, "kernel-")
	sf := strings.HasSuffix(name, ".json")

	if !pf || !sf {
		return ""
	}

	name = strings.TrimPrefix(name, "kernel-")
	name = strings.TrimSuffix(name, ".json")

	return name
}
