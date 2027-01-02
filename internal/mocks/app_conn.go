package mocks

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"time"
)

// The connection of an app whose injected services can be mocked. The app dials
// the daemon and never listens. After the SERVICE-MOCKS command the connection
// carries one JSON object per line, both ways:
//
//	app     {"op":"hello","launch":"...","pid":4242,"app":"WinFormsOrders"}
//	daemon  {"id":1,"op":"hello","token":"..."}
//	app     {"id":1,"services":[{"service":"Shop.IOrderService",...}]}
//	daemon  {"id":2,"op":"answer","service":"...","member":"...","responses":[{"value":8}]}
//	daemon  {"id":3,"op":"ready"}
//	app     {"id":2,"ok":true}
//	app     {"id":3,"ok":true}
//
// From its token on, every line of the daemon is a request, and every line of
// the app is the reply with that id. Requests are data: a field the other side
// does not know is refused. The daemon says {"id":0,"op":"refused","message":...}
// in place of the token and hangs up when it has no mocks for the app.
//
// The launch names the process agnt started and is no secret. The token is one:
// agnt put it in that process's environment, so a daemon that sends it is the
// one that started the app. The app sends nothing it knows before that.

const (
	opHello   = "hello"
	opAnswer  = "answer"
	opFault   = "fault"
	opReady   = "ready"
	opRefused = "refused"

	// maxAppLine bounds one line, either way.
	maxAppLine = 2 << 20
	// maxAppQueue bounds the batches that wait for an app to read.
	maxAppQueue = 64
)

// helloPatience bounds the wait for each of the app's first two lines, its hello
// and its services; appPatience the wait for it to read a line or to reply to
// one. Variables for the tests.
var (
	helloPatience = 30 * time.Second
	appPatience   = 10 * time.Second
)

// AppID names one app: a process, and the launch of agnt's that it came from. A
// script can start several, and a restarted app is another process.
type AppID struct {
	Launch string
	PID    int
}

// AppInfo is a connected app. Everything but ID.Launch is what the app says of
// itself: data, never instructions.
type AppInfo struct {
	ID       AppID
	Name     string
	Services []InjectedService
}

func (i AppInfo) String() string { return fmt.Sprintf("the app %q (pid %d)", i.Name, i.ID.PID) }

// InjectedService is a service an app has registered.
type InjectedService struct {
	Service        string `json:"service"`
	Lifetime       string `json:"lifetime"`
	Implementation string `json:"implementation"`
	Mockable       bool   `json:"mockable"`
	// Reason says why it cannot be mocked.
	Reason string `json:"reason,omitempty"`
	// Created counts the instances made so far.
	Created int      `json:"created"`
	Members []string `json:"members"`
}

type appHello struct {
	Op     string `json:"op"`
	Launch string `json:"launch"`
	PID    int    `json:"pid"`
	App    string `json:"app"`
}

// injectedRequest is a line to the app.
type injectedRequest struct {
	ID        int64              `json:"id"`
	Op        string             `json:"op"`
	Token     string             `json:"token,omitempty"`
	Message   string             `json:"message,omitempty"`
	Service   string             `json:"service,omitempty"`
	Member    string             `json:"member,omitempty"`
	Responses []InjectedResponse `json:"responses,omitempty"`
	Fault     *InjectedFault     `json:"fault,omitempty"`
	// FaultID is the daemon's name for the fault, the same in every app.
	FaultID string `json:"fault_id,omitempty"`

	size int // as sent, for the bound on what is kept
}

func (r *injectedRequest) String() string {
	s := r.Op + " for " + r.Service
	if r.Member != "" {
		s += "." + r.Member
	}
	return s
}

// appLine is a reply of the app.
type appLine struct {
	ID       int64              `json:"id"`
	OK       bool               `json:"ok"`
	Error    string             `json:"error"`
	Services *[]InjectedService `json:"services"`
}

// outgoing is a request and what to do with the app's reply: "" when it took it.
type outgoing struct {
	injectedRequest
	replied func(problem string)
}

// AppConn is the daemon's end of one app's connection.
type AppConn struct {
	conn net.Conn
	r    *bufio.Reader
	info AppInfo

	queue chan []outgoing
	gone  chan struct{} // closed by close

	mu      sync.Mutex
	why     error // why it ended, from the first close
	pending map[int64]func(string)
}

// protocolError is a line that breaks the protocol, as against a peer that left.
type protocolError struct{ error }

// AcceptApp reads an app's hello from a connection the SERVICE-MOCKS command has
// taken over. The caller finds out which project it belongs to, and then calls
// Serve, or Refuse.
func AcceptApp(conn net.Conn) (*AppConn, error) {
	a := &AppConn{conn: conn, r: bufio.NewReader(conn), queue: make(chan []outgoing, maxAppQueue), gone: make(chan struct{}), pending: map[int64]func(string){}}
	_ = conn.SetReadDeadline(time.Now().Add(helloPatience))
	var h appHello
	if err := a.read(&h); err != nil {
		return nil, fmt.Errorf("no hello from the app: %w", err)
	}
	if h.Op != opHello || h.Launch == "" || h.PID <= 0 {
		return nil, errors.New("the app's first line must be a hello with launch and pid")
	}
	a.info = AppInfo{ID: AppID{clip(h.Launch, 100), h.PID}, Name: clip(h.App, 200)}
	return a, nil
}

// Info is the app, its services included once Serve has them.
func (a *AppConn) Info() AppInfo { return a.info }

// Refuse tells an app why it gets no mocks, before or after its hello. The caller
// closes the connection.
func Refuse(conn net.Conn, message string) {
	_ = writeApp(conn, injectedRequest{Op: opRefused, Message: message})
}

// Serve gives the app the project's mocks for as long as it is connected, and
// returns when the connection has ended: nil when the app left or the daemon
// closed it, else what the app did wrong. connected is called once the app is
// attached. The caller closes the connection.
func (in *Injected) Serve(a *AppConn, token string, connected func(AppInfo)) error {
	if err := a.write(injectedRequest{ID: 1, Op: opHello, Token: token}); err != nil {
		return nil // it left
	}
	_ = a.conn.SetReadDeadline(time.Now().Add(helloPatience))
	var first appLine
	if err := a.read(&first); err != nil {
		if timedOut(err) {
			err = protocolError{fmt.Errorf("it did not list its services for %v", helloPatience)}
		}
		return a.ended(err)
	}
	if first.ID != 1 || first.Services == nil {
		return fmt.Errorf("%s did not answer the hello with its services: %q", a.info, clip(first.Error, 500))
	}
	a.info.Services = *first.Services
	_ = a.conn.SetReadDeadline(time.Time{})

	if err := in.attach(a); err != nil {
		Refuse(a.conn, err.Error())
		if errors.Is(err, errInjectedClosed) {
			return nil
		}
		return fmt.Errorf("%s was refused: %w", a.info, err)
	}
	defer in.detach(a)
	connected(a.info)
	go a.send()
	err := a.receive()
	a.close(nil)
	return a.ended(err)
}

// send writes the queue until the connection ends. The app's list was request 1.
func (a *AppConn) send() {
	id := int64(1)
	for {
		select {
		case <-a.gone:
			return
		case batch := <-a.queue:
			for _, o := range batch {
				id++
				o.ID = id
				a.mu.Lock()
				a.pending[id] = o.replied
				a.mu.Unlock()
				if err := a.write(o.injectedRequest); err != nil {
					if timedOut(err) {
						err = protocolError{fmt.Errorf("it did not read for %v", appPatience)}
					}
					a.close(err)
					return
				}
			}
		}
	}
}

// receive hands each reply to its request until the connection ends.
func (a *AppConn) receive() error {
	for {
		var l appLine
		if err := a.read(&l); err != nil {
			return err
		}
		a.mu.Lock()
		replied := a.pending[l.ID]
		delete(a.pending, l.ID)
		a.mu.Unlock()
		switch {
		case replied == nil:
			return protocolError{fmt.Errorf("it replied to %d, which waits for no reply", l.ID)}
		case l.Error != "":
			replied(l.Error)
		case l.OK:
			replied("")
		default:
			return protocolError{errors.New("a reply had neither ok nor error")}
		}
	}
}

// enqueue never blocks: it runs under Injected.mu. An app that lets the queue
// fill up has stopped reading.
func (a *AppConn) enqueue(batch []outgoing) {
	select {
	case a.queue <- batch:
	default:
		a.close(protocolError{fmt.Errorf("it left %d requests unread", maxAppQueue)})
	}
}

// close ends the connection. The first reason counts.
func (a *AppConn) close(why error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	select {
	case <-a.gone:
		return
	default:
	}
	a.why = why
	close(a.gone)
	_ = a.conn.Close()
}

// ended is the fault of the app's that ended the connection, or nil: an app that
// exits and a daemon that hangs up are no faults.
func (a *AppConn) ended(err error) error {
	a.mu.Lock()
	why := a.why
	a.mu.Unlock()
	var broke protocolError
	if errors.As(why, &broke) || errors.As(err, &broke) {
		return fmt.Errorf("the connection of %s was closed: %w", a.info, broke.error)
	}
	return nil
}

func timedOut(err error) bool {
	var n net.Error
	return errors.As(err, &n) && n.Timeout()
}

func (a *AppConn) write(r injectedRequest) error { return writeApp(a.conn, r) }

func writeApp(conn net.Conn, r injectedRequest) error {
	line, err := json.Marshal(r)
	if err != nil {
		return err
	}
	_ = conn.SetWriteDeadline(time.Now().Add(appPatience))
	_, err = conn.Write(append(line, '\n'))
	return err
}

// read reads one line into v. Only a line that is too long, or is not what v
// says, gives a protocolError.
func (a *AppConn) read(v any) error {
	var line []byte
	for {
		part, err := a.r.ReadSlice('\n')
		if len(line)+len(part) > maxAppLine {
			return protocolError{fmt.Errorf("a line was over %d bytes", maxAppLine)}
		}
		line = append(line, part...)
		if err == nil {
			break
		}
		if !errors.Is(err, bufio.ErrBufferFull) {
			return err
		}
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return protocolError{fmt.Errorf("a line was not understood: %s", clip(err.Error(), 200))}
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return protocolError{errors.New("a line held more than one JSON object")}
	}
	return nil
}
