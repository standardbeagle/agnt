package outbox

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"golang.org/x/net/netutil"
)

const (
	hookMaxBody  = 1 << 20
	hookMaxConns = 20
	maxField     = 2000
)

// Hook is the loopback HTTP endpoint an app's server posts its outgoing
// sms, push and chat messages to (or email, when it sends through a provider's
// HTTP API instead of SMTP).
//
// It authenticates by the URL: the path holds a random token that only the
// scripts agnt started are given, in AGNT_OUTBOX_URL. A request without it is
// refused, so another local program, or a web page that guesses the port,
// cannot put messages in the list. Requests from a browser are refused even
// with the token.
type Hook struct {
	box   *Box
	srv   *http.Server
	ln    net.Listener
	token string
}

// ListenHook starts the endpoint on a free loopback port.
func ListenHook(box *Box) (*Hook, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	h := &Hook{box: box, ln: ln, token: hex.EncodeToString(b[:])}
	h.srv = &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       30 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	go h.srv.Serve(netutil.LimitListener(ln, hookMaxConns))
	return h, nil
}

// URL is the address to post to. It is a credential: it goes to the project's
// own scripts only.
func (h *Hook) URL() string { return "http://" + h.ln.Addr().String() + "/" + h.token }

// Close stops the endpoint. It closes the listener too: the server knows it
// only once the Serve goroutine has run.
func (h *Hook) Close() {
	h.srv.Close()
	h.ln.Close()
}

func (h *Hook) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	got := strings.Trim(r.URL.Path, "/")
	if subtle.ConstantTimeCompare([]byte(got), []byte(h.token)) != 1 {
		http.Error(w, "agnt outbox: post to the URL in AGNT_OUTBOX_URL; this path has no valid token", http.StatusForbidden)
		return
	}
	if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
		http.Error(w, "agnt outbox: call this from your server, not from a page", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "agnt outbox: POST a JSON message", http.StatusMethodNotAllowed)
		return
	}
	id, status, err := h.box.AddJSON(http.MaxBytesReader(w, r.Body, hookMaxBody), SourceHook)
	if err != nil {
		http.Error(w, "agnt outbox: "+err.Error(), status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"id": id})
}

// stringList accepts "a" or ["a","b"].
type stringList []string

func (l *stringList) UnmarshalJSON(b []byte) error {
	var one string
	if json.Unmarshal(b, &one) == nil {
		*l = stringList{one}
		return nil
	}
	var many []string
	if err := json.Unmarshal(b, &many); err != nil {
		return errors.New(`"to" must be a string or a list of strings`)
	}
	*l = many
	return nil
}

// posted is the JSON both the hook and the page's notification recorder send.
type posted struct {
	Kind    string     `json:"kind"`
	From    string     `json:"from"`
	To      stringList `json:"to"`
	Title   string     `json:"title"`
	Subject string     `json:"subject"`
	Body    string     `json:"body"`
	Text    string     `json:"text"`
	HTML    string     `json:"html"`
	URL     string     `json:"url"`
	Icon    string     `json:"icon"`
	// Permission is the page's Notification.permission, set by the recorder.
	Permission string `json:"permission"`
}

type bodyReader interface{ Read([]byte) (int, error) }

// AddJSON stores one JSON message and returns its id, or the HTTP status that
// says why not. source is the caller's, never the message's.
func (b *Box) AddJSON(body bodyReader, source string) (id string, status int, err error) {
	var p posted
	dec := json.NewDecoder(body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			b.refuse(fmt.Sprintf("a message over %d KB was posted to the outbox", tooBig.Limit>>10))
			return "", http.StatusRequestEntityTooLarge, fmt.Errorf("the message is over %d KB", tooBig.Limit>>10)
		}
		return "", http.StatusBadRequest, fmt.Errorf("invalid JSON message (%v); fields: kind, from, to, title, subject, body, text, html, url, icon", err)
	}
	fromPage := source == SourceBrowser || source == SourceServiceWorker
	switch {
	case fromPage:
		p.Kind, p.HTML = KindNotification, ""
	case p.Kind == "":
		p.Kind = KindPush
	}
	switch p.Kind {
	case KindEmail, KindNotification, KindSMS, KindPush, KindChat:
	default:
		return "", http.StatusBadRequest, fmt.Errorf("unknown kind %q (want email, sms, push, chat or notification)", clip(p.Kind, 40))
	}
	m := Message{
		Kind: p.Kind, Source: source, From: clip(p.From, maxField), Subject: clip(firstOf(p.Subject, p.Title), maxField),
		Text: firstOf(p.Text, p.Body), HTML: p.HTML, URL: clip(p.URL, maxField), Icon: clip(p.Icon, maxField),
	}
	for _, to := range p.To {
		if len(m.To) == smtpMaxRecipients {
			m.Warnings = append(m.Warnings, fmt.Sprintf("only the first %d recipients are shown", smtpMaxRecipients))
			break
		}
		m.To = append(m.To, clip(to, 320))
	}
	if m.Subject == "" && m.Text == "" && m.HTML == "" {
		return "", http.StatusBadRequest, errors.New("the message is empty: give a title, body or html")
	}
	if fromPage && p.Permission != "" && p.Permission != "granted" {
		m.Warnings = append(m.Warnings, "the browser did not show this notification: permission is "+clip(p.Permission, 20))
	}
	if !b.allow() {
		b.refuse(fmt.Sprintf("messages arrived faster than %d a minute", maxMessagesPerMinute))
		return "", http.StatusTooManyRequests, errors.New("message rate exceeded")
	}
	return b.Add(m), http.StatusOK, nil
}

func firstOf(a, b string) string {
	if a != "" {
		return a
	}
	return b
}
