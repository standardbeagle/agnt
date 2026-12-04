package beagleterm

import (
	"context"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
)

func ctlName() string {
	if runtime.GOOS == "windows" {
		return "beaglectl.exe"
	}
	return "beaglectl"
}

// Options selects which BeagleTerm surfaces a Bridge drives. The zero value
// drives none; callers build it from `.agnt.kdl` (config.BeagleTermConfig).
type Options struct {
	// BrowserPanel opens started proxies in a BeagleTerm browser panel.
	BrowserPanel bool
	// Activity mirrors agnt's agent-activity monitor to the dock state.
	Activity bool
	// Notify raises a BeagleTerm notification for each alert batch the
	// canonical queue delivers to the agent.
	Notify bool
	// Mailbox, when non-empty, is the BeagleTerm address each delivered alert
	// batch is also queued for (another agent, a lead pane, ...).
	Mailbox string
	// ProcessPanes opens one pane per autostarted process, following its
	// output with `agnt monitor`.
	ProcessPanes bool
}

// Bridge runs BeagleTerm calls on a single background worker, in order.
// Methods never block on beaglectl: a full queue drops the call and reports
// it once through OnError. Activity is deduplicated so only transitions are
// sent.
type Bridge struct {
	client *Client
	opts   Options
	// OnError receives the first failure of each call kind ("open", "activity",
	// "notify", "mailbox", "pane", "queue"). Later failures of the same kind
	// are counted, not repeated, so a missing BeagleTerm costs one line.
	onError func(kind string, err error)

	jobs     chan job
	stopOnce sync.Once
	done     chan struct{}
	ctx      context.Context
	cancel   context.CancelFunc

	lastActivity atomic.Value // Activity
	reported     sync.Map     // kind -> struct{}
}

type job struct {
	kind string
	fn   func(context.Context) error
}

// queueDepth bounds pending calls. Calls are tiny and rare (state
// transitions, alert batches, a handful of opens at startup); a full queue
// means beaglectl is hung, and dropping is right.
const queueDepth = 64

// NewBridge starts the worker. onError may be nil.
func NewBridge(client *Client, opts Options, onError func(kind string, err error)) *Bridge {
	ctx, cancel := context.WithCancel(context.Background())
	b := &Bridge{
		client:  client,
		opts:    opts,
		onError: onError,
		jobs:    make(chan job, queueDepth),
		done:    make(chan struct{}),
		ctx:     ctx,
		cancel:  cancel,
	}
	go b.loop()
	return b
}

// Options returns the surfaces this bridge drives.
func (b *Bridge) Options() Options {
	if b == nil {
		return Options{}
	}
	return b.opts
}

func (b *Bridge) loop() {
	defer close(b.done)
	for {
		select {
		case <-b.ctx.Done():
			return
		case j := <-b.jobs:
			if err := j.fn(b.ctx); err != nil && b.ctx.Err() == nil {
				b.fail(j.kind, err)
			}
		}
	}
}

func (b *Bridge) fail(kind string, err error) {
	if _, dup := b.reported.LoadOrStore(kind, struct{}{}); dup {
		return
	}
	if b.onError != nil {
		b.onError(kind, err)
	}
}

func (b *Bridge) submit(kind string, fn func(context.Context) error) {
	if b == nil {
		return
	}
	select {
	case <-b.ctx.Done():
		return
	default:
	}
	select {
	case b.jobs <- job{kind: kind, fn: fn}:
	default:
		b.fail("queue", errQueueFull)
	}
}

type queueFullError struct{}

func (queueFullError) Error() string {
	return "beaglectl calls are backing up (BeagleTerm not answering); dropping updates"
}

var errQueueFull error = queueFullError{}

// Activity mirrors the agent's working/idle state to the dock. Only changes
// are sent.
func (b *Bridge) Activity(working bool) {
	if b == nil || !b.opts.Activity {
		return
	}
	a := ActivityIdle
	if working {
		a = ActivityWorking
	}
	if prev, _ := b.lastActivity.Swap(a).(Activity); prev == a {
		return
	}
	b.submit("activity", func(ctx context.Context) error { return b.client.ReportActivity(ctx, a) })
}

// OpenPanel opens url in the browser panel.
func (b *Bridge) OpenPanel(url string) {
	if b == nil || !b.opts.BrowserPanel || url == "" {
		return
	}
	b.submit("open", func(ctx context.Context) error { return b.client.OpenPanel(ctx, url) })
}

// OpenPane opens argv in a new pane.
func (b *Bridge) OpenPane(argv []string) {
	if b == nil || !b.opts.ProcessPanes || len(argv) == 0 {
		return
	}
	argv = append([]string(nil), argv...)
	b.submit("pane", func(ctx context.Context) error { return b.client.OpenPane(ctx, argv) })
}

// maxNotifyLen bounds a notification body; the full text reaches the agent
// through the PTY, the notification only has to say what arrived.
const maxNotifyLen = 240

// Alert reports one alert batch the canonical queue delivered to the agent:
// a notification (summary) and, when a mailbox is configured, the full text.
// count is the number of matches in the batch.
func (b *Bridge) Alert(text string, count int) {
	if b == nil || text == "" {
		return
	}
	if b.opts.Notify {
		title := "agnt"
		if count > 1 {
			title = "agnt: " + strconv.Itoa(count) + " alerts"
		}
		body := argSafe(Summarize(text, maxNotifyLen))
		b.submit("notify", func(ctx context.Context) error { return b.client.Notify(ctx, title, body) })
	}
	if to := b.opts.Mailbox; to != "" {
		msg := "[agnt] " + text
		b.submit("mailbox", func(ctx context.Context) error { return b.client.SendMessage(ctx, to, msg) })
	}
}

// Close reports the terminal idle (when Activity is on), waits for every
// queued call to finish or ctx to end, and stops the worker. Jobs run in
// order, so a sentinel job finishing means everything before it has run.
func (b *Bridge) Close(ctx context.Context) {
	if b == nil {
		return
	}
	b.stopOnce.Do(func() {
		defer func() {
			b.cancel()
			<-b.done
		}()
		if b.opts.Activity {
			if prev, _ := b.lastActivity.Swap(ActivityIdle).(Activity); prev != "" && prev != ActivityIdle {
				select {
				case b.jobs <- job{kind: "activity", fn: func(c context.Context) error { return b.client.ReportActivity(c, ActivityIdle) }}:
				case <-ctx.Done():
					return
				}
			}
		}
		finished := make(chan struct{})
		select {
		case b.jobs <- job{kind: "close", fn: func(context.Context) error { close(finished); return nil }}:
		case <-ctx.Done():
			return
		}
		select {
		case <-finished:
		case <-ctx.Done():
		}
	})
}

// Summarize reduces text to its first non-empty line, bounded to max runes.
func Summarize(text string, max int) string {
	line := ""
	for _, l := range strings.Split(text, "\n") {
		if t := strings.TrimSpace(l); t != "" {
			line = t
			break
		}
	}
	r := []rune(line)
	if max > 0 && len(r) > max {
		return string(r[:max-1]) + "…"
	}
	return line
}

// argSafe keeps free text from being read as a beaglectl flag (or as "-",
// which msg send takes as "read stdin"): text starting with '-' gets a
// leading space.
func argSafe(s string) string {
	if strings.HasPrefix(s, "-") {
		return " " + s
	}
	return s
}
