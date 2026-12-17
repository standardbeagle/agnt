package outbox

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"mime"
	"net"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// spamTimeout bounds one spamc run.
const spamTimeout = 8 * time.Second

// maxSpamBytes is the size spamc is told to accept (its default is 500 KB,
// past which it skips the message and reports nothing).
const maxSpamBytes = 8 << 20

// SpamCheckOptions says how to reach SpamAssassin. agnt never sends a message
// anywhere but the local spamc it is pointed at.
type SpamCheckOptions struct {
	// Spamc is the spamc program: "" looks it up on PATH, "off" turns the
	// check off.
	Spamc string
	// Spamd is spamd's address (host:port). It must be loopback; empty uses
	// spamc's own default (localhost:783).
	Spamd string
}

// SpamRule is one SpamAssassin rule that matched.
type SpamRule struct {
	Points      float64 `json:"points"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
}

// SpamReport is SpamAssassin's verdict on one message, or why there is none.
type SpamReport struct {
	Available bool `json:"available"`
	// Reason says why the check did not run. Never a guessed score.
	Reason    string     `json:"reason,omitempty"`
	Score     float64    `json:"score"`
	Threshold float64    `json:"threshold"`
	Spam      bool       `json:"spam"`
	Rules     []SpamRule `json:"rules,omitempty"`
}

// CheckSpam runs m through the local SpamAssassin.
func CheckSpam(ctx context.Context, m *Message, opts SpamCheckOptions) SpamReport {
	if strings.EqualFold(opts.Spamc, "off") {
		return SpamReport{Reason: "spam check is off (spamc \"off\" in the outbox block)"}
	}
	prog := opts.Spamc
	if prog == "" {
		prog = "spamc"
	}
	path, err := exec.LookPath(prog)
	if err != nil {
		return SpamReport{Reason: "spam check unavailable: install SpamAssassin (spamc, with spamd running) to score messages"}
	}
	args := []string{"-R", "-x", "-s", strconv.Itoa(maxSpamBytes)}
	if opts.Spamd != "" {
		host, port, err := net.SplitHostPort(opts.Spamd)
		if err != nil || !loopbackHost(host) {
			return SpamReport{Reason: fmt.Sprintf("spam check unavailable: spamd %q must be a loopback host:port; agnt sends messages to no other machine", opts.Spamd)}
		}
		args = append(args, "-d", host, "-p", port)
	}
	ctx, cancel := context.WithTimeout(ctx, spamTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Stdin = bytes.NewReader(RebuildRFC822(m))
	var out, errOut bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errOut
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		// spamc -R exits 1 when the message is spam: that is a verdict.
		if !(errors.As(err, &exit) && exit.ExitCode() == 1 && out.Len() > 0) {
			why := strings.TrimSpace(errOut.String())
			if ctx.Err() != nil {
				why = fmt.Sprintf("no answer within %s", spamTimeout)
			}
			if why == "" {
				why = err.Error()
			}
			return SpamReport{Reason: "spam check unavailable: spamc could not score the message (is spamd running? start it with `spamd -d`): " + oneLineText(why, 200)}
		}
	}
	return parseSpamReport(out.String())
}

func loopbackHost(h string) bool {
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

var (
	spamScore = regexp.MustCompile(`^\s*(-?[\d.]+)\s*/\s*(-?[\d.]+)\s*$`)
	spamRow   = regexp.MustCompile(`^\s*(-?\d+(?:\.\d+)?)\s+([A-Z0-9_]+)\s+(.*)$`)
)

// parseSpamReport reads spamc -R output: "score/threshold", a blank line,
// then SpamAssassin's report with its rule table.
func parseSpamReport(s string) SpamReport {
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	if len(lines) == 0 {
		return SpamReport{Reason: "spam check unavailable: spamc gave no answer"}
	}
	m := spamScore.FindStringSubmatch(lines[0])
	if m == nil {
		return SpamReport{Reason: "spam check unavailable: spamc's answer was not a score: " + oneLineText(lines[0], 80)}
	}
	rep := SpamReport{Available: true}
	rep.Score, _ = strconv.ParseFloat(m[1], 64)
	rep.Threshold, _ = strconv.ParseFloat(m[2], 64)
	rep.Spam = rep.Score >= rep.Threshold
	// The rule table starts after its own heading (" pts rule name ...")
	// and the dashes under it. The report quotes the message itself in its
	// "Content preview", so a line of dashes in the body must not start a
	// table, and the body cannot add rules of its own.
	inTable, heading := false, false
	for _, l := range lines[1:] {
		t := strings.TrimSpace(l)
		if !inTable {
			if strings.HasPrefix(t, "pts") && strings.Contains(t, "rule name") {
				heading = true
				continue
			}
			if heading && strings.HasPrefix(t, "----") {
				inTable = true
			}
			heading = heading && t == ""
			continue
		}
		if t == "" {
			continue
		}
		if r := spamRow.FindStringSubmatch(l); r != nil {
			pts, _ := strconv.ParseFloat(r[1], 64)
			rep.Rules = append(rep.Rules, SpamRule{Points: pts, Name: r[2], Description: strings.TrimSpace(r[3])})
		} else if n := len(rep.Rules); n > 0 {
			rep.Rules[n-1].Description += " " + strings.TrimSpace(l)
		}
	}
	return rep
}

// RebuildRFC822 writes m back as a MIME message: its own headers (but the
// ones describing the body, which is rebuilt), then its text and HTML as
// multipart/alternative. The outbox keeps decoded parts, not the bytes sent,
// so this is what SpamAssassin scores: the same headers and content.
func RebuildRFC822(m *Message) []byte {
	var b bytes.Buffer
	have := map[string]bool{}
	for _, h := range m.Headers {
		name := strings.ToLower(h.Name)
		switch name {
		case "content-type", "content-transfer-encoding", "mime-version", "content-length":
			continue
		}
		have[name] = true
		fmt.Fprintf(&b, "%s: %s\r\n", h.Name, oneHeaderLine(h.Value))
	}
	add := func(name, value string) {
		if !have[strings.ToLower(name)] && value != "" {
			fmt.Fprintf(&b, "%s: %s\r\n", name, oneHeaderLine(value))
		}
	}
	add("From", m.From)
	add("To", strings.Join(m.To, ", "))
	add("Cc", strings.Join(m.Cc, ", "))
	add("Reply-To", m.ReplyTo)
	add("Subject", mime.QEncoding.Encode("utf-8", m.Subject))
	add("Message-ID", m.MessageID)
	if !m.ReceivedAt.IsZero() {
		add("Date", m.ReceivedAt.Format(time.RFC1123Z))
	}
	b.WriteString("MIME-Version: 1.0\r\n")
	switch {
	case m.HTML != "" && m.Text != "":
		// A boundary in either decoded part could cut the message short.
		var boundary string
		for {
			var buf [16]byte
			rand.Read(buf[:])
			boundary = hex.EncodeToString(buf[:])
			if !strings.Contains(m.Text, boundary) && !strings.Contains(m.HTML, boundary) {
				break
			}
		}
		b.WriteString("Content-Type: multipart/alternative; boundary=\"" + boundary + "\"\r\n\r\n")
		b.WriteString("--" + boundary + "\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n" + m.Text + "\r\n")
		b.WriteString("--" + boundary + "\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n" + m.HTML + "\r\n")
		b.WriteString("--" + boundary + "--\r\n")
	case m.HTML != "":
		b.WriteString("Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n" + m.HTML + "\r\n")
	default:
		b.WriteString("Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n" + m.Text + "\r\n")
	}
	return b.Bytes()
}

// oneHeaderLine keeps a header value on one line, so a value cannot add a
// header of its own.
func oneHeaderLine(v string) string {
	return strings.NewReplacer("\r", " ", "\n", " ").Replace(v)
}
