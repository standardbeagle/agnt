// Package outbox catches the messages an app under development sends: email
// over SMTP, browser notifications, and messages its server posts to a local
// hook (sms, push, chat). Nothing is delivered or relayed, and nothing is
// written to disk.
//
// One Box holds one project's messages. The daemon owns it
// (internal/daemon/outbox.go); the proxy serves it to the panel
// (internal/proxy/outbox.go) and the `outbox` MCP tool reads it over IPC.
package outbox

import (
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Limits on what one project's outbox holds. Memory only: a message over the
// size cap is refused to its sender, and the oldest message is dropped when
// either the count or the byte total is reached.
const (
	MaxMessages     = 200
	MaxTotalBytes   = 64 << 20
	MaxMessageBytes = 10 << 20
)

// Message kinds.
const (
	KindEmail        = "email"
	KindNotification = "notification"
	KindSMS          = "sms"
	KindPush         = "push"
	KindChat         = "chat"
)

// Where a message was caught.
const (
	SourceSMTP          = "smtp"
	SourceHook          = "hook"
	SourceBrowser       = "browser"
	SourceServiceWorker = "service-worker"
)

// Header is one header line, in the order it was sent.
type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Attachment describes an attached file. Its bytes are not kept.
type Attachment struct {
	Name   string `json:"name"`
	Type   string `json:"type"`
	Size   int    `json:"size"`
	Inline bool   `json:"inline,omitempty"`
}

// Message is one caught message. A stored Message is never modified.
type Message struct {
	ID         string    `json:"id"`
	Kind       string    `json:"kind"`
	Source     string    `json:"source"`
	ReceivedAt time.Time `json:"received_at"`

	From    string   `json:"from,omitempty"`
	To      []string `json:"to,omitempty"`
	Cc      []string `json:"cc,omitempty"`
	Bcc     []string `json:"bcc,omitempty"`
	ReplyTo string   `json:"reply_to,omitempty"`
	Subject string   `json:"subject"`
	// MessageID is the email's own Message-ID header.
	MessageID string `json:"message_id,omitempty"`

	// HTML has its cid: image references replaced by data: URLs.
	HTML        string       `json:"html,omitempty"`
	Text        string       `json:"text,omitempty"`
	Headers     []Header     `json:"headers,omitempty"`
	Attachments []Attachment `json:"attachments,omitempty"`
	// URL is where a notification leads, Icon its image.
	URL  string `json:"url,omitempty"`
	Icon string `json:"icon,omitempty"`
	// CIDImages counts the cid: images inlined into HTML as data: URLs, so
	// the compatibility check does not count them as base64 images.
	CIDImages int `json:"cid_images,omitempty"`
	// Warnings names what could not be decoded or was left out.
	Warnings []string `json:"warnings,omitempty"`
	Size     int      `json:"size"`

	seq uint64
}

// Summary is a list row.
type Summary struct {
	ID         string    `json:"id"`
	Kind       string    `json:"kind"`
	Source     string    `json:"source"`
	ReceivedAt time.Time `json:"received_at"`
	From       string    `json:"from,omitempty"`
	To         []string  `json:"to,omitempty"`
	Subject    string    `json:"subject"`
	Preview    string    `json:"preview,omitempty"`
	HasHTML    bool      `json:"has_html,omitempty"`
	Unread     bool      `json:"unread,omitempty"`
	// PreviousID is the newest earlier message that looks like the same
	// template (see templateKey), or empty.
	PreviousID  string `json:"previous_id,omitempty"`
	Attachments int    `json:"attachments,omitempty"`
}

// State is what the panel's tab shows before it asks for the list.
type State struct {
	Active bool   `json:"active"`
	Count  int    `json:"count"`
	Unread int    `json:"unread"`
	Latest string `json:"latest,omitempty"`
	// Refused counts messages the outbox turned away (too big, over the rate
	// cap, malformed) and LastRefusal says why the last one was.
	Refused     int    `json:"refused,omitempty"`
	LastRefusal string `json:"last_refusal,omitempty"`
	SMTPAddr    string `json:"smtp_addr,omitempty"`
}

// Box is one project's caught messages.
type Box struct {
	mu          sync.Mutex
	msgs        []*Message
	unread      map[string]bool
	bytes       int
	seq         uint64
	refused     int
	lastRefusal string
	smtpAddr    string
	checks      CheckSettings
	onChange    func()

	// limiter is shared by every way in, so the cap is per project.
	limiter *rateLimiter
}

// New returns an empty Box. onChange (may be nil) is called, outside the
// box's lock, after every change to the list or the unread count.
func New(onChange func()) *Box {
	return &Box{unread: map[string]bool{}, onChange: onChange, limiter: newRateLimiter(maxMessagesPerMinute, messageBurst)}
}

func (b *Box) changed() {
	if b.onChange != nil {
		b.onChange()
	}
}

// Add stores m, stamping its id and time, and returns the id.
func (b *Box) Add(m Message) string {
	if m.Size == 0 {
		m.Size = len(m.HTML) + len(m.Text)
	}
	held := m.held()
	b.mu.Lock()
	b.seq++
	m.seq = b.seq
	m.ID = fmt.Sprintf("m%d", b.seq)
	if m.ReceivedAt.IsZero() {
		m.ReceivedAt = time.Now()
	}
	b.msgs = append(b.msgs, &m)
	b.unread[m.ID] = true
	b.bytes += held
	for len(b.msgs) > 1 && (len(b.msgs) > MaxMessages || b.bytes > MaxTotalBytes) {
		old := b.msgs[0]
		b.msgs[0] = nil
		b.msgs = b.msgs[1:]
		b.bytes -= old.held()
		delete(b.unread, old.ID)
	}
	b.mu.Unlock()
	b.changed()
	return m.ID
}

// held approximates the memory a message keeps.
func (m *Message) held() int {
	n := len(m.HTML) + len(m.Text) + len(m.Subject) + 512
	for _, h := range m.Headers {
		n += len(h.Name) + len(h.Value)
	}
	return n
}

// refuse records a message that was turned away, so the panel and the AI can
// say why an expected email is not in the list.
func (b *Box) refuse(reason string) {
	b.mu.Lock()
	b.refused++
	b.lastRefusal = reason
	b.mu.Unlock()
	b.changed()
}

// allow applies the project's message-rate cap.
func (b *Box) allow() bool { return b.limiter.allow(time.Now()) }

// Get returns a message by id.
func (b *Box) Get(id string) (*Message, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, m := range b.msgs {
		if m.ID == id {
			return m, true
		}
	}
	return nil, false
}

// MarkRead clears a message's unread mark (the panel opened it).
func (b *Box) MarkRead(id string) {
	b.mu.Lock()
	was := b.unread[id]
	delete(b.unread, id)
	b.mu.Unlock()
	if was {
		b.changed()
	}
}

// Clear empties the box and returns how many messages it dropped.
func (b *Box) Clear() int {
	b.mu.Lock()
	n := len(b.msgs)
	b.msgs, b.bytes = nil, 0
	b.unread = map[string]bool{}
	b.refused, b.lastRefusal = 0, ""
	b.mu.Unlock()
	b.changed()
	return n
}

// SetSMTPAddr records the catcher's address for State.
func (b *Box) SetSMTPAddr(addr string) {
	b.mu.Lock()
	b.smtpAddr = addr
	b.mu.Unlock()
	b.changed()
}

// State returns the counts.
func (b *Box) State() State {
	b.mu.Lock()
	defer b.mu.Unlock()
	st := State{Active: true, Count: len(b.msgs), Unread: len(b.unread), Refused: b.refused, LastRefusal: b.lastRefusal, SMTPAddr: b.smtpAddr}
	if n := len(b.msgs); n > 0 {
		st.Latest = b.msgs[n-1].ID
	}
	return st
}

// List returns the messages, newest first, limited to limit when positive and
// to one kind when kind is not empty.
func (b *Box) List(kind string, limit int) []Summary {
	b.mu.Lock()
	defer b.mu.Unlock()
	// Oldest first, so each message's predecessor is already in the map.
	latest := make(map[string]string, len(b.msgs))
	all := make([]Summary, 0, len(b.msgs))
	for _, m := range b.msgs {
		key := m.templateKey()
		s := Summary{
			ID: m.ID, Kind: m.Kind, Source: m.Source, ReceivedAt: m.ReceivedAt, From: m.From, To: m.To,
			Subject: m.Subject, Preview: m.preview(), HasHTML: m.HTML != "", Unread: b.unread[m.ID],
			PreviousID: latest[key], Attachments: len(m.Attachments),
		}
		latest[key] = m.ID
		if kind == "" || m.Kind == kind {
			all = append(all, s)
		}
	}
	for i, j := 0, len(all)-1; i < j; i, j = i+1, j-1 {
		all[i], all[j] = all[j], all[i]
	}
	if limit > 0 && len(all) > limit {
		all = all[:limit]
	}
	return all
}

// preview is the first words of the message's text.
func (m *Message) preview() string {
	const max = 140
	t := m.Text
	if t == "" {
		t = htmlText(m.HTML, 4*max)
	}
	if len(t) > 8*max {
		t = t[:8*max]
	}
	t = strings.ToValidUTF8(strings.Join(strings.Fields(t), " "), "")
	if r := []rune(t); len(r) > max {
		return string(r[:max]) + "…"
	}
	return t
}

var (
	subjectAddr  = regexp.MustCompile(`\S+@\S+`)
	subjectToken = regexp.MustCompile(`\S*\d\S*`)
)

// templateKey groups messages that look like the same template sent again:
// the same kind, sender, recipients and subject, where a word of the subject
// that contains a digit or is an address counts as a variable. It is a guess. A
// correction that rewords the subject starts a new group, and two templates
// with the same subject share one.
func (m *Message) templateKey() string {
	s := strings.ToLower(m.Subject)
	s = subjectAddr.ReplaceAllString(s, "#")
	s = subjectToken.ReplaceAllString(s, "#")
	s = strings.Join(strings.Fields(s), " ")
	return strings.Join([]string{m.Kind, strings.ToLower(m.From), strings.ToLower(strings.Join(m.To, ",")), s}, "\x00")
}

// Message-rate cap per project. A test suite that mails in a loop fits in it;
// a runaway loop does not.
const (
	maxMessagesPerMinute = 600
	messageBurst         = 200
)

// rateLimiter is a token bucket.
type rateLimiter struct {
	mu     sync.Mutex
	perSec float64
	burst  float64
	tokens float64
	last   time.Time
}

func newRateLimiter(perMinute, burst int) *rateLimiter {
	return &rateLimiter{perSec: float64(perMinute) / 60, burst: float64(burst), tokens: float64(burst)}
}

func (l *rateLimiter) allow(now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.last.IsZero() {
		l.tokens = min(l.burst, l.tokens+now.Sub(l.last).Seconds()*l.perSec)
	}
	l.last = now
	if l.tokens < 1 {
		return false
	}
	l.tokens--
	return true
}
