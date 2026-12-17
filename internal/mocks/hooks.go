package mocks

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// Event is something a service tells the app about.
type Event struct {
	ID      string
	Service string
	Type    string
	URL     string // "" = nowhere to send it
	Body    []byte
	CType   string
	// AnswerDeadline limits a single attempt. Zero uses the client timeout.
	AnswerDeadline time.Duration
	SuccessStatus  int // zero accepts any 2xx
	// Sign returns the headers of one attempt. It runs per attempt, because
	// signatures carry a timestamp.
	Sign func(body []byte, at time.Time) map[string]string
	// Retry, when set, are the provider's own delays between attempts
	// (compressed in time; the delivery log says so).
	Retry []time.Duration
	// RetryOn, when set, says which refusals are retried: a provider that
	// drops an event on a 4xx does not try again. A failed connection is
	// always retried.
	RetryOn func(status int) bool
	// Headers adds headers to an attempt, given how many retries remain.
	Headers func(remaining int) map[string]string
	// tries counts the attempts made, for an event whose retries are
	// scheduled (Retry set) rather than waited out by the worker.
	tries int
}

func (h *Hooks) delays(e *Event) []time.Duration {
	if e.Retry != nil {
		return e.Retry
	}
	return h.retry
}

// Delivery is one attempt, or the reason there was none.
type Delivery struct {
	At       string  `json:"at"`
	Service  string  `json:"service"`
	EventID  string  `json:"event_id"`
	Type     string  `json:"type"`
	URL      string  `json:"url,omitempty"`
	State    string  `json:"state"` // delivered, refused, failed, held, dropped, no_url
	Status   int     `json:"status,omitempty"`
	Attempt  int     `json:"attempt,omitempty"`
	AnswerMS float64 `json:"answer_ms,omitempty"`
	Response string  `json:"response,omitempty"`
	Error    string  `json:"error,omitempty"`
}

// Hooks delivers events. Outside a playbook each service's events go out in
// order, as they happen. A playbook can hold them and decide.
type Hooks struct {
	set    *Set
	client *http.Client
	retry  []time.Duration
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu      sync.Mutex
	queues  map[string]chan *Event
	log     []Delivery
	holding bool
	held    []*Event
	kept    []*Event
	gen     int // bumped by reset: older events are not sent
	timers  []*time.Timer
	idle    *sync.Cond
	busy    int
}

const (
	maxDeliveries = 500
	maxKept       = 200 // events that can be sent again
)

func (h *Hooks) find(service, id string) *Event {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, e := range h.kept {
		if e.Service == service && e.ID == id {
			return e
		}
	}
	return nil
}

func newHooks(s *Set) *Hooks {
	ctx, cancel := context.WithCancel(context.Background())
	h := &Hooks{set: s, ctx: ctx, cancel: cancel, queues: map[string]chan *Event{}, retry: []time.Duration{time.Second, 5 * time.Second}}
	h.idle = sync.NewCond(&h.mu)
	dial := &net.Dialer{Timeout: 5 * time.Second}
	h.client = &http.Client{
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			Proxy: nil,
			// The name was checked when it was configured; the address is
			// checked now.
			DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
				c, err := dial.DialContext(ctx, network, addr)
				if err != nil {
					return nil, err
				}
				if a, ok := c.RemoteAddr().(*net.TCPAddr); !ok || !a.IP.IsLoopback() {
					c.Close()
					return nil, errors.New("agnt mock: webhooks go only to this machine")
				}
				return c, nil
			},
		},
	}
	return h
}

func (h *Hooks) note(d Delivery) {
	d.At = h.set.Now().UTC().Format(time.RFC3339Nano)
	h.mu.Lock()
	h.log = append(h.log, d)
	if len(h.log) > maxDeliveries {
		h.log = append([]Delivery(nil), h.log[len(h.log)-maxDeliveries:]...)
	}
	h.mu.Unlock()
	h.set.changed()
}

// subscribed reports whether the service's webhook takes events of this
// type: a webhook that lists events gets only those, as a Postmark webhook
// gets only the record types it subscribes to.
func (h *Hooks) subscribed(e *Event) bool {
	srv := h.set.servers[e.Service]
	if srv == nil || len(srv.cfg.Events) == 0 {
		return true
	}
	return slices.ContainsFunc(srv.cfg.Events, func(t string) bool { return strings.EqualFold(t, e.Type) })
}

// Emit hands over an event. It never blocks on the app.
func (h *Hooks) Emit(e *Event) {
	d := Delivery{Service: e.Service, EventID: e.ID, Type: e.Type, URL: redactedURL(e.URL)}
	if e.URL != "" && !h.subscribed(e) {
		d.State, d.Error = "not_subscribed", "the webhook's events list does not name "+e.Type
		h.note(d)
		return
	}
	h.mu.Lock()
	h.kept = append(h.kept, e)
	if len(h.kept) > maxKept {
		h.kept = append([]*Event(nil), h.kept[len(h.kept)-maxKept:]...)
	}
	h.mu.Unlock()
	if e.URL == "" {
		d.State = "no_url"
		h.note(d)
		return
	}
	h.mu.Lock()
	if h.holding {
		h.held = append(h.held, e)
		h.mu.Unlock()
		d.State = "held"
		h.note(d)
		return
	}
	h.mu.Unlock()
	h.enqueue(e)
}

// enqueue puts an event on its service's delivery queue, and reports false
// when the queue was full and the event was dropped (logged).
func (h *Hooks) enqueue(e *Event) (queued bool) {
	d := Delivery{Service: e.Service, EventID: e.ID, Type: e.Type, URL: redactedURL(e.URL)}
	h.mu.Lock()
	q := h.queues[e.Service]
	if q == nil {
		q = make(chan *Event, 1000)
		h.queues[e.Service] = q
		h.wg.Add(1)
		go h.run(q, h.gen)
	}
	h.busy++
	h.mu.Unlock()
	select {
	case q <- e:
		return true
	default:
		h.done()
		d.State, d.Error = "dropped", "1000 deliveries are already waiting"
		h.note(d)
		return false
	}
}

func (h *Hooks) done() {
	h.mu.Lock()
	h.busy--
	h.idle.Broadcast()
	h.mu.Unlock()
}

func (h *Hooks) run(q chan *Event, gen int) {
	defer h.wg.Done()
	for {
		select {
		case <-h.ctx.Done():
			return
		case e := <-q:
			h.mu.Lock()
			stale := gen != h.gen
			h.mu.Unlock()
			if stale {
				h.done()
				return
			}
			if e.Retry != nil {
				// A provider schedule: one attempt now, the retry later, so
				// newer events are not held behind a failing one (as on the
				// provider, which retries each event on its own).
				h.tryScheduled(e, gen)
				h.done()
				continue
			}
			delays := h.delays(e)
			for i := 0; ; i++ {
				d := h.attempt(e, i+1)
				if d.State == "delivered" || i >= len(delays) {
					break
				}
				if d.State == "refused" && e.RetryOn != nil && !e.RetryOn(d.Status) {
					d.State, d.Error = "dropped", "not retried: the provider drops an event the app answers with this status"
					h.note(d)
					break
				}
				select {
				case <-h.ctx.Done():
					h.done()
					return
				case <-time.After(delays[i]):
				}
				// A reset while waiting means the event belongs to state
				// that is gone: it is not sent again.
				h.mu.Lock()
				stale := gen != h.gen
				h.mu.Unlock()
				if stale {
					break
				}
			}
			h.done()
		}
	}
}

// tryScheduled makes one attempt at an event with a provider retry schedule
// and, if it is to be retried, schedules the retry. A reset in between means
// the event belongs to state that is gone: it is not sent again.
func (h *Hooks) tryScheduled(e *Event, gen int) {
	e.tries++
	d := h.attempt(e, e.tries)
	if d.State == "delivered" || e.tries > len(e.Retry) {
		return
	}
	if d.State == "refused" && e.RetryOn != nil && !e.RetryOn(d.Status) {
		d.State, d.Error = "dropped", "not retried: the provider drops an event the app answers with this status"
		h.note(d)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if gen != h.gen || h.ctx.Err() != nil {
		return // reset or closed during the attempt
	}
	h.busy++
	h.timers = append(h.timers, time.AfterFunc(e.Retry[e.tries-1], func() {
		h.mu.Lock()
		stale := gen != h.gen || h.ctx.Err() != nil
		h.mu.Unlock()
		if !stale {
			h.tryScheduled(e, gen)
		}
		h.done()
	}))
}

// attempt is Send for the delivery workers: a bug in signing or sending is
// reported and logged as a failed attempt, and the worker carries on.
func (h *Hooks) attempt(e *Event, n int) (d Delivery) {
	defer func() {
		if p := recover(); p != nil {
			d = Delivery{Service: e.Service, EventID: e.ID, Type: e.Type, URL: redactedURL(e.URL), Attempt: n, State: "failed", Error: fmt.Sprintf("agnt mock bug: the delivery crashed: %v", p)}
			h.note(d)
			h.set.opts.Warn(e.Service, d.Error)
		}
	}()
	return h.Send(e, n)
}

// Send makes one attempt now and records it.
func (h *Hooks) Send(e *Event, attempt int) Delivery { return h.sendCtx(h.ctx, e, attempt) }

// sendCtx is Send that also ends with ctx: a playbook's attempt stops when the
// run is stopped, instead of holding Close for the client's whole timeout.
func (h *Hooks) sendCtx(ctx context.Context, e *Event, attempt int) Delivery {
	if ctx != h.ctx {
		var stop context.CancelFunc
		ctx, stop = context.WithCancel(ctx)
		defer stop()
		defer context.AfterFunc(h.ctx, stop)()
	}
	d := Delivery{Service: e.Service, EventID: e.ID, Type: e.Type, URL: redactedURL(e.URL), Attempt: attempt}
	if e.URL == "" {
		d.State = "no_url"
		h.note(d)
		return d
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.URL, bytes.NewReader(e.Body))
	if err == nil {
		req.Header.Set("Content-Type", e.CType)
		req.Header.Set("User-Agent", "agnt-mock/"+e.Service)
		if e.Headers != nil {
			for k, v := range e.Headers(len(h.delays(e)) - (attempt - 1)) {
				req.Header.Set(k, v)
			}
		}
		if e.Sign != nil {
			// Real time, not the mocks' clock: a receiver checks a signature's
			// age against its own clock, and a playbook may have moved ours.
			for k, v := range e.Sign(e.Body, time.Now()) {
				// An empty value leaves the header out: a playbook's forgery
				// that has no signature at all.
				if v != "" {
					req.Header.Set(k, v)
				}
			}
		}
		start := time.Now()
		if e.AnswerDeadline > 0 {
			attemptCtx, cancel := context.WithDeadline(ctx, start.Add(e.AnswerDeadline))
			defer cancel()
			req = req.WithContext(attemptCtx)
		}
		var resp *http.Response
		if resp, err = h.client.Do(req); err == nil {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
			resp.Body.Close()
			d.Status, d.Response = resp.StatusCode, redactClip(string(b), 500)
			d.State = "refused"
			if resp.StatusCode == e.SuccessStatus || (e.SuccessStatus == 0 && resp.StatusCode >= 200 && resp.StatusCode < 300) {
				d.State = "delivered"
			}
		}
		elapsed := time.Since(start)
		d.AnswerMS = float64(elapsed) / float64(time.Millisecond)
		if e.AnswerDeadline > 0 && elapsed > e.AnswerDeadline {
			err = context.DeadlineExceeded
		}
	}
	if err != nil {
		d.State, d.Error = "failed", err.Error()
	}
	h.note(d)
	return d
}

// hold starts keeping events back; take returns and clears what is held.
func (h *Hooks) hold(on bool) {
	h.mu.Lock()
	h.holding = on
	h.mu.Unlock()
}

func (h *Hooks) take() []*Event {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := h.held
	h.held = nil
	return out
}

// settle waits until no delivery is queued or in progress.
func (h *Hooks) settle(ctx context.Context) error {
	stop := context.AfterFunc(ctx, func() { h.mu.Lock(); h.idle.Broadcast(); h.mu.Unlock() })
	defer stop()
	h.mu.Lock()
	defer h.mu.Unlock()
	for h.busy > 0 {
		if ctx.Err() != nil {
			return fmt.Errorf("%d webhook deliveries are still waiting", h.busy)
		}
		h.idle.Wait()
	}
	return nil
}

// Deliveries returns the newest first.
func (h *Hooks) Deliveries(service string, limit int) []Delivery {
	h.mu.Lock()
	defer h.mu.Unlock()
	if limit <= 0 || limit > maxDeliveries {
		limit = 50
	}
	var out []Delivery
	for i := len(h.log) - 1; i >= 0 && len(out) < limit; i-- {
		if service == "" || h.log[i].Service == service {
			out = append(out, h.log[i])
		}
	}
	return out
}

// reset forgets the log and anything waiting.
func (h *Hooks) reset() {
	h.mu.Lock()
	h.log, h.kept, h.held, h.holding = nil, nil, nil, false
	h.gen++
	for _, t := range h.timers {
		if t.Stop() {
			h.busy-- // its callback, which would have balanced it, never runs
		}
	}
	h.timers = nil
	for _, q := range h.queues {
		for drained := false; !drained; {
			select {
			case <-q:
				h.busy--
			default:
				drained = true
			}
		}
		// Wake the worker so it sees it is stale and leaves.
		h.busy++
		q <- &Event{}
	}
	h.queues = map[string]chan *Event{}
	h.idle.Broadcast()
	h.mu.Unlock()
}

func (h *Hooks) close() {
	h.cancel()
	h.wg.Wait()
}

// release sends held events, now or after delay, and returns the ids that
// were queued and those dropped because the queue was full. A reset before a
// delayed release cancels it.
func (h *Hooks) release(events []*Event, delay time.Duration) (queued, dropped []string) {
	send := func() (q, d []string) {
		for _, e := range events {
			if h.enqueue(e) {
				q = append(q, e.Service+":"+e.ID)
			} else {
				d = append(d, e.Service+":"+e.ID)
			}
		}
		return q, d
	}
	if delay == 0 {
		return send()
	}
	h.mu.Lock()
	gen := h.gen
	h.busy++ // settle waits for a scheduled release
	h.timers = append(h.timers, time.AfterFunc(delay, func() {
		h.mu.Lock()
		stale := gen != h.gen
		h.mu.Unlock()
		if !stale {
			send()
		}
		h.done()
	}))
	h.mu.Unlock()
	for _, e := range events {
		queued = append(queued, e.Service+":"+e.ID)
	}
	return queued, nil
}
