package outbox

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/textproto"
	"strconv"
	"strings"
	"sync"
	"time"
)

// SMTP limits. The listener is loopback-only, but any local process (and, with
// a POST, any page the developer visits) can reach it, so everything a client
// controls is bounded.
const (
	smtpMaxConns       = 20
	smtpMaxRecipients  = 100
	smtpMaxLine        = 4096
	smtpMaxCommands    = 1000
	smtpCommandTimeout = 60 * time.Second
	smtpDataTimeout    = 60 * time.Second
	// smtpDrain bounds what is read and discarded past the size cap, so a
	// client that ignores SIZE still gets its 552 instead of a reset.
	smtpDrain = 4 * MaxMessageBytes
)

// SMTPServer accepts mail on loopback and puts it in a Box. It never relays:
// there is no code here that opens an outgoing connection.
type SMTPServer struct {
	box *Box
	ln  net.Listener
	ctx context.Context
	end context.CancelFunc
	wg  sync.WaitGroup

	mu    sync.Mutex
	conns map[net.Conn]struct{}
}

// ListenSMTP starts the catcher on 127.0.0.1:port (0 picks a free port).
func ListenSMTP(box *Box, port int) (*SMTPServer, error) {
	ln, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &SMTPServer{box: box, ln: ln, ctx: ctx, end: cancel, conns: map[net.Conn]struct{}{}}
	s.wg.Add(1)
	go s.accept()
	return s, nil
}

// Port is the bound port.
func (s *SMTPServer) Port() int { return s.ln.Addr().(*net.TCPAddr).Port }

// Addr is the bound host:port.
func (s *SMTPServer) Addr() string { return s.ln.Addr().String() }

// Close stops the listener, closes every open connection and waits for them.
func (s *SMTPServer) Close() {
	s.end()
	s.ln.Close()
	s.mu.Lock()
	for c := range s.conns {
		c.Close()
	}
	s.mu.Unlock()
	s.wg.Wait()
}

func (s *SMTPServer) accept() {
	defer s.wg.Done()
	for {
		c, err := s.ln.Accept()
		if err != nil {
			if s.ctx.Err() != nil {
				return
			}
			// Out of descriptors or similar: wait rather than spin.
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(100 * time.Millisecond):
			}
			continue
		}
		s.mu.Lock()
		if s.ctx.Err() != nil || len(s.conns) >= smtpMaxConns {
			s.mu.Unlock()
			c.SetWriteDeadline(time.Now().Add(time.Second))
			io.WriteString(c, "421 4.3.2 agnt outbox: too many connections, try again\r\n")
			c.Close()
			continue
		}
		s.conns[c] = struct{}{}
		s.wg.Add(1)
		s.mu.Unlock()
		go func() {
			defer s.wg.Done()
			defer func() {
				s.mu.Lock()
				delete(s.conns, c)
				s.mu.Unlock()
				c.Close()
			}()
			(&smtpSession{box: s.box, c: c, r: bufio.NewReaderSize(c, smtpMaxLine)}).serve()
		}()
	}
}

type smtpSession struct {
	box     *Box
	c       net.Conn
	r       *bufio.Reader
	greeted bool
	mail    bool
	from    string
	rcpt    []string
}

func (s *smtpSession) reply(code int, text string) bool {
	s.c.SetWriteDeadline(time.Now().Add(10 * time.Second))
	_, err := fmt.Fprintf(s.c, "%d %s\r\n", code, text)
	return err == nil
}

// line reads one command line. A line over the cap ends the session.
func (s *smtpSession) line() (string, bool) {
	s.c.SetReadDeadline(time.Now().Add(smtpCommandTimeout))
	b, err := s.r.ReadSlice('\n')
	if err != nil {
		if errors.Is(err, bufio.ErrBufferFull) {
			s.reply(500, "5.5.2 line too long")
		}
		return "", false
	}
	return strings.TrimRight(string(b), "\r\n"), true
}

func (s *smtpSession) reset() { s.mail, s.from, s.rcpt = false, "", nil }

func (s *smtpSession) serve() {
	if !s.reply(220, "agnt outbox ESMTP (catches mail, never delivers it)") {
		return
	}
	for range smtpMaxCommands {
		line, ok := s.line()
		if !ok {
			return
		}
		verb, arg, _ := strings.Cut(line, " ")
		arg = strings.TrimSpace(arg)
		verb = strings.ToUpper(verb)
		switch verb {
		case "EHLO":
			s.greeted = true
			s.reset()
			s.c.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if _, err := fmt.Fprintf(s.c, "250-agnt outbox\r\n250-PIPELINING\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE %d\r\n", MaxMessageBytes); err != nil {
				return
			}
			continue
		case "HELO":
			s.greeted = true
			s.reset()
			ok = s.reply(250, "agnt outbox")
		case "NOOP":
			ok = s.reply(250, "2.0.0 ok")
		case "RSET":
			s.reset()
			ok = s.reply(250, "2.0.0 ok")
		case "QUIT":
			s.reply(221, "2.0.0 bye")
			return
		default:
			if !s.greeted {
				// Not a mail client. A web page can make the browser POST
				// here, and the body of that request could spell out SMTP
				// commands; its first line is "POST / HTTP/1.1", so the
				// session ends before the body is read.
				s.reply(421, "5.5.1 expected EHLO")
				return
			}
			var end bool
			if ok, end = s.command(verb, arg); end {
				return
			}
		}
		if !ok {
			return
		}
	}
	s.reply(421, "4.7.0 too many commands")
}

// command handles the verbs allowed after the greeting.
func (s *smtpSession) command(verb, arg string) (ok, end bool) {
	switch verb {
	case "AUTH":
		return s.auth(arg)
	case "STARTTLS":
		return s.reply(454, "4.7.0 the agnt outbox does not offer TLS"), false
	case "VRFY":
		return s.reply(252, "2.5.0 accepted"), false
	case "MAIL":
		addr, params, valid := pathArg(arg, "FROM:")
		if !valid {
			return s.reply(501, "5.5.4 expected MAIL FROM:<address>"), false
		}
		if size := sizeParam(params); size > MaxMessageBytes {
			return s.tooBig(size), false
		}
		s.reset()
		s.mail, s.from = true, addr
		return s.reply(250, "2.1.0 ok"), false
	case "RCPT":
		if !s.mail {
			return s.reply(503, "5.5.1 MAIL first"), false
		}
		addr, _, valid := pathArg(arg, "TO:")
		if !valid || addr == "" {
			return s.reply(501, "5.5.4 expected RCPT TO:<address>"), false
		}
		if len(s.rcpt) >= smtpMaxRecipients {
			return s.reply(452, "4.5.3 too many recipients"), false
		}
		s.rcpt = append(s.rcpt, addr)
		return s.reply(250, "2.1.5 ok"), false
	case "DATA":
		if len(s.rcpt) == 0 {
			return s.reply(503, "5.5.1 RCPT first"), false
		}
		return s.data()
	}
	return s.reply(502, "5.5.1 command not supported"), false
}

// auth accepts any credentials. They are read off the wire so the dialogue
// stays in step, and dropped: never logged, never stored.
func (s *smtpSession) auth(arg string) (ok, end bool) {
	mech, initial, _ := strings.Cut(arg, " ")
	prompts := 0
	switch strings.ToUpper(mech) {
	case "LOGIN":
		prompts = 2
		if initial != "" {
			prompts = 1
		}
	case "PLAIN":
		if initial == "" {
			prompts = 1
		}
	default:
		return s.reply(504, "5.5.4 use AUTH PLAIN or LOGIN"), false
	}
	for i := range prompts {
		challenge := ""
		if strings.EqualFold(mech, "LOGIN") {
			challenge = "VXNlcm5hbWU6" // Username:
			if i == prompts-1 {
				challenge = "UGFzc3dvcmQ6" // Password:
			}
		}
		if !s.reply(334, challenge) {
			return false, true
		}
		if _, ok := s.line(); !ok {
			return false, true
		}
	}
	return s.reply(235, "2.7.0 accepted (the agnt outbox checks no credentials)"), false
}

func (s *smtpSession) tooBig(size int) bool {
	reason := fmt.Sprintf("an email to the outbox was over the %d MB message limit", MaxMessageBytes>>20)
	if size > 0 {
		reason = fmt.Sprintf("an email of %d bytes was over the %d MB message limit", size, MaxMessageBytes>>20)
	}
	s.box.refuse(reason)
	return s.reply(552, "5.3.4 message is over the agnt outbox limit")
}

func (s *smtpSession) data() (ok, end bool) {
	if !s.box.allow() {
		s.box.refuse(fmt.Sprintf("email arrived faster than %d messages a minute", maxMessagesPerMinute))
		s.reset()
		return s.reply(451, "4.7.1 agnt outbox: message rate exceeded"), false
	}
	if !s.reply(354, "end with <CRLF>.<CRLF>") {
		return false, true
	}
	// One deadline for the whole message: a sender that trickles bytes
	// cannot hold the connection.
	s.c.SetReadDeadline(time.Now().Add(smtpDataTimeout))
	dot := textproto.NewReader(s.r).DotReader()
	raw, err := io.ReadAll(io.LimitReader(dot, MaxMessageBytes+1))
	if err != nil {
		s.box.refuse("an email was cut off before it was complete")
		return false, true
	}
	if len(raw) > MaxMessageBytes {
		n, err := io.Copy(io.Discard, io.LimitReader(dot, smtpDrain))
		ok := s.tooBig(0)
		// Past the drain cap the rest of the message would be read as
		// commands, so the session ends here.
		return ok, err != nil || n >= smtpDrain
	}
	from, rcpt := s.from, s.rcpt
	s.reset()
	id := s.box.Add(ParseEmail(raw, from, rcpt))
	return s.reply(250, "2.0.0 caught as "+id), false
}

// pathArg parses "FROM:<addr> PARAMS" (a space after the colon is common).
func pathArg(arg, prefix string) (addr string, params []string, ok bool) {
	if len(arg) < len(prefix) || !strings.EqualFold(arg[:len(prefix)], prefix) {
		return "", nil, false
	}
	rest := strings.TrimSpace(arg[len(prefix):])
	if strings.HasPrefix(rest, "<") {
		i := strings.IndexByte(rest, '>')
		if i < 0 {
			return "", nil, false
		}
		return strings.ToValidUTF8(rest[1:i], "�"), strings.Fields(rest[i+1:]), true
	}
	f := strings.Fields(rest)
	if len(f) == 0 {
		return "", nil, false
	}
	return strings.ToValidUTF8(f[0], "�"), f[1:], true
}

func sizeParam(params []string) int {
	for _, p := range params {
		if k, v, _ := strings.Cut(p, "="); strings.EqualFold(k, "SIZE") {
			if n, err := strconv.Atoi(v); err == nil {
				return n
			}
			return MaxMessageBytes + 1
		}
	}
	return 0
}
