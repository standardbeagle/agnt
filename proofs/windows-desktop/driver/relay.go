// The Windows end of agnt. It starts one app, takes the connection of the
// helper inside it, and speaks JSON lines on its own stdin and stdout. An agnt
// in WSL starts it as it starts any Windows program, so nothing has to listen
// on a network for the two sides to meet.
package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const maxLine = 64 << 10

func main() {
	helper := flag.String("helper", "", "the helper to load into the app; none if empty")
	socket := flag.String("dial", "", "test only: have the app dial this address in place of the relay")
	badToken := flag.Bool("bad-token", false, "test only: answer the app with another token")
	var env []string
	flag.Func("env", "NAME=value for the app", func(s string) error { env = append(env, s); return nil })
	flag.Parse()
	if err := relay(flag.Arg(0), *helper, *socket, *badToken, env); err != nil {
		fmt.Fprintln(os.Stderr, "relay:", err)
		os.Exit(1)
	}
}

func relay(app, helper, dial string, badToken bool, env []string) error {
	var mu sync.Mutex
	say := func(line []byte) { mu.Lock(); defer mu.Unlock(); os.Stdout.Write(append(line, '\n')) }
	tell := func(m map[string]any) { b, _ := json.Marshal(m); say(b) }

	cmd := exec.Command(app)
	cmd.Env = append(os.Environ(), env...)
	connected := make(chan net.Conn, 1)
	if helper != "" {
		dir, err := os.MkdirTemp("", "agnt") // per user on Windows
		if err != nil {
			return err
		}
		defer os.RemoveAll(dir)
		address := filepath.Join(dir, "app.sock")
		listener, err := net.Listen("unix", address)
		if err != nil {
			return err
		}
		defer listener.Close()
		secret := make([]byte, 32)
		rand.Read(secret)
		token := hex.EncodeToString(secret)
		hooks := helper
		if own := os.Getenv("DOTNET_STARTUP_HOOKS"); own != "" { // the user's stay
			hooks = own + string(os.PathListSeparator) + helper
		}
		if dial != "" {
			address = dial
		}
		cmd.Env = append(cmd.Env, "DOTNET_STARTUP_HOOKS="+hooks, "AGNT_APP_SOCKET="+address, "AGNT_APP_TOKEN="+token)
		if badToken {
			token = strings.Repeat("0", len(token))
		}
		go func() {
			conn, err := listener.Accept() // one app, one connection
			listener.Close()
			if err != nil {
				return
			}
			conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			io.WriteString(conn, token+"\n")
			conn.SetWriteDeadline(time.Time{})
			connected <- conn
			lines := bufio.NewScanner(conn)
			lines.Buffer(make([]byte, 4096), maxLine)
			for lines.Scan() {
				// The relay's own words, such as "started", are not the app's to say.
				var m struct{ Op string }
				if json.Unmarshal(lines.Bytes(), &m) == nil && slices.Contains([]string{"hello", "error", "step", "recording", "dropped"}, m.Op) {
					say(append([]byte(nil), lines.Bytes()...))
				}
			}
			tell(map[string]any{"op": "helper-gone", "error": fmt.Sprint(lines.Err())})
		}()
	}

	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	tell(map[string]any{"op": "started", "pid": cmd.Process.Pid})
	go func() {
		// agnt has gone or wants the app closed: either way its input ends.
		requests := make(chan string, 16)
		go func() {
			conn := <-connected
			for r := range requests {
				fmt.Fprintln(conn, r)
			}
		}()
		for in := bufio.NewScanner(os.Stdin); in.Scan(); {
			select {
			case requests <- in.Text():
			default: // nobody takes them; the end of the input must still be seen
			}
		}
		cmd.Process.Kill()
	}()
	for lines := bufio.NewScanner(stderr); lines.Scan(); {
		tell(map[string]any{"op": "stderr", "text": lines.Text()})
	}
	err = cmd.Wait()
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return err
	}
	tell(map[string]any{"op": "exited", "code": cmd.ProcessState.ExitCode()})
	return nil
}
