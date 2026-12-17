package outbox

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"net/textproto"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	maxMIMEDepth = 12
	maxMIMEParts = 200
	// maxRenderedHTML bounds a body after its cid images are inlined: one
	// image referenced many times would otherwise multiply.
	maxRenderedHTML = 16 << 20
	maxHeaders      = 200
	maxHeaderValue  = 4096
)

// ParseEmail decodes a raw RFC 5322 message. envFrom and envTo are the SMTP
// envelope: a recipient no header names is a Bcc, and the envelope stands in
// for missing From and To headers. A message that cannot be parsed at all is
// returned as plain text with a warning, so a caught email is never lost.
func ParseEmail(raw []byte, envFrom string, envTo []string) Message {
	m := Message{Kind: KindEmail, Source: SourceSMTP, Size: len(raw)}
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		m.From, m.To = envFrom, envTo
		m.Text = strings.ToValidUTF8(string(raw), "�")
		m.Warnings = append(m.Warnings, fmt.Sprintf("the message headers could not be read (%v); the raw message is shown as text", err))
		return m
	}
	p := &mimeParser{msg: &m, cids: map[string]string{}}
	p.headers(raw)
	m.Subject = p.decodeHeader(msg.Header.Get("Subject"))
	m.MessageID = strings.TrimSpace(msg.Header.Get("Message-Id"))
	m.From = first(p.addresses(msg.Header, "From"), envFrom)
	m.ReplyTo = first(p.addresses(msg.Header, "Reply-To"), "")
	m.To = p.addresses(msg.Header, "To")
	m.Cc = p.addresses(msg.Header, "Cc")
	m.Bcc = bccOf(envTo, m.To, m.Cc)
	if len(m.To) == 0 && len(m.Cc) == 0 {
		m.To, m.Bcc = m.Bcc, nil
	}
	p.part(textproto.MIMEHeader(msg.Header), msg.Body, 0)
	m.Text = strings.Join(p.text, "\n")
	m.HTML = p.inlineImages(strings.Join(p.html, "\n"))
	m.CIDImages = p.cidImages
	return m
}

func first(list []string, fallback string) string {
	if len(list) > 0 {
		return list[0]
	}
	return fallback
}

// bccOf returns the envelope recipients no header names.
func bccOf(env, to, cc []string) []string {
	named := map[string]bool{}
	for _, list := range [][]string{to, cc} {
		for _, a := range list {
			named[bareAddress(a)] = true
		}
	}
	var out []string
	for _, a := range env {
		if key := bareAddress(a); !named[key] {
			named[key] = true
			out = append(out, a)
		}
	}
	return out
}

func bareAddress(s string) string {
	if a, err := mail.ParseAddress(s); err == nil {
		s = a.Address
	}
	return strings.ToLower(strings.Trim(strings.TrimSpace(s), "<>"))
}

type mimeParser struct {
	msg   *Message
	parts int
	html  []string
	text  []string
	cids  map[string]string // content id -> data: URL
	// cidImages counts the cid: references replaced by data: URLs.
	cidImages int
}

func (p *mimeParser) warn(format string, args ...any) {
	if len(p.msg.Warnings) < 20 {
		p.msg.Warnings = append(p.msg.Warnings, fmt.Sprintf(format, args...))
	}
}

var wordDecoder = mime.WordDecoder{CharsetReader: func(charset string, in io.Reader) (io.Reader, error) {
	b, err := io.ReadAll(in)
	if err != nil {
		return nil, err
	}
	s, ok := decodeCharset(charset, b)
	if !ok {
		return nil, fmt.Errorf("unsupported charset %q", charset)
	}
	return strings.NewReader(s), nil
}}

func (p *mimeParser) decodeHeader(v string) string {
	d, err := wordDecoder.DecodeHeader(v)
	if err != nil {
		p.warn("a header is not decoded: %v", err)
		d = v
	}
	return strings.ToValidUTF8(d, "�")
}

func (p *mimeParser) addresses(h mail.Header, name string) []string {
	raw := h.Get(name)
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	list, err := (&mail.AddressParser{WordDecoder: &wordDecoder}).ParseList(raw)
	if err != nil {
		// The app's own mistake is worth seeing: keep what it wrote.
		p.warn("the %s header is not a valid address list (%v)", name, err)
		return []string{p.decodeHeader(raw)}
	}
	out := make([]string, len(list))
	for i, a := range list {
		out[i] = a.Address
		if a.Name != "" {
			out[i] = a.Name + " <" + a.Address + ">"
		}
	}
	return out
}

// headers keeps the header block in the order it was sent.
func (p *mimeParser) headers(raw []byte) {
	end := bytes.Index(raw, []byte("\r\n\r\n"))
	if lf := bytes.Index(raw, []byte("\n\n")); end < 0 || (lf >= 0 && lf < end) {
		end = lf
	}
	if end < 0 {
		end = len(raw)
	}
	for _, line := range strings.Split(strings.ReplaceAll(string(raw[:end]), "\r\n", "\n"), "\n") {
		if line == "" {
			continue
		}
		if line[0] == ' ' || line[0] == '\t' {
			if n := len(p.msg.Headers); n > 0 && len(p.msg.Headers[n-1].Value) < maxHeaderValue {
				p.msg.Headers[n-1].Value += " " + strings.TrimSpace(line)
			}
			continue
		}
		name, value, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		if len(p.msg.Headers) >= maxHeaders {
			p.warn("only the first %d headers are kept", maxHeaders)
			break
		}
		p.msg.Headers = append(p.msg.Headers, Header{Name: strings.TrimSpace(name), Value: strings.TrimSpace(value)})
	}
	for i := range p.msg.Headers {
		h := &p.msg.Headers[i]
		h.Name = strings.ToValidUTF8(h.Name, "�")
		h.Value = p.decodeHeader(h.Value)
		if len(h.Value) > maxHeaderValue {
			h.Value = strings.ToValidUTF8(h.Value[:maxHeaderValue], "") + "…"
		}
	}
}

// part walks one MIME entity.
func (p *mimeParser) part(h textproto.MIMEHeader, body io.Reader, depth int) {
	p.parts++
	if p.parts > maxMIMEParts || depth > maxMIMEDepth {
		if p.parts == maxMIMEParts+1 || depth == maxMIMEDepth+1 {
			p.warn("the message has too many parts; the rest is not shown")
		}
		return
	}
	ct := h.Get("Content-Type")
	if ct == "" {
		ct = "text/plain; charset=us-ascii"
	}
	mediaType, params, err := mime.ParseMediaType(ct)
	if err != nil && mediaType == "" {
		p.warn("a part has an unreadable Content-Type %q; read as text", clip(ct, 80))
		mediaType = "text/plain"
	}
	disposition, dparams, _ := mime.ParseMediaType(h.Get("Content-Disposition"))
	name := p.decodeHeader(dparams["filename"])
	if name == "" {
		name = p.decodeHeader(params["name"])
	}

	if strings.HasPrefix(mediaType, "multipart/") && disposition != "attachment" {
		if params["boundary"] == "" {
			p.warn("a %s part has no boundary; its content is not shown", mediaType)
			return
		}
		mr := multipart.NewReader(body, params["boundary"])
		for {
			// NextRawPart: the transfer encoding is decoded below, once, for
			// both this and a single-part message.
			sub, err := mr.NextRawPart()
			if err != nil {
				if !errors.Is(err, io.EOF) {
					p.warn("a %s part is malformed: %v", mediaType, err)
				}
				return
			}
			p.part(sub.Header, sub, depth+1)
			if p.parts > maxMIMEParts {
				return
			}
		}
	}

	data, err := decodeTransfer(h.Get("Content-Transfer-Encoding"), body)
	if err != nil {
		p.warn("a %s part is not valid %s: %v", mediaType, h.Get("Content-Transfer-Encoding"), err)
	}
	cid := strings.Trim(strings.TrimSpace(h.Get("Content-Id")), "<>")
	isText := mediaType == "text/html" || mediaType == "text/plain"
	if isText && disposition != "attachment" && (name == "" || disposition == "inline") {
		s, ok := decodeCharset(params["charset"], data)
		if !ok {
			p.warn("charset %q is not supported; some characters of the %s part are shown as �", clip(params["charset"], 40), mediaType)
		}
		if mediaType == "text/html" {
			p.html = append(p.html, s)
		} else {
			p.text = append(p.text, strings.ReplaceAll(s, "\r\n", "\n"))
		}
		return
	}
	inline := cid != "" && inlineImageType.MatchString(mediaType)
	if inline {
		p.cids[cid] = "data:" + mediaType + ";base64," + base64.StdEncoding.EncodeToString(data)
	}
	if name == "" {
		name = "(unnamed)"
	}
	p.msg.Attachments = append(p.msg.Attachments, Attachment{Name: clip(name, 200), Type: clip(mediaType, 100), Size: len(data), Inline: inline})
}

// inlineImageType is what may become a data: URL. The type is written into
// the document, so it is matched whole.
var inlineImageType = regexp.MustCompile(`^image/[a-z0-9.+-]{1,40}$`)

var cidRef = regexp.MustCompile(`(?i)cid:([^"'\s)>&]+)`)

// inlineImages replaces cid: references with the image data.
func (p *mimeParser) inlineImages(doc string) string {
	if !strings.Contains(strings.ToLower(doc), "cid:") {
		return doc
	}
	size := len(doc)
	var out strings.Builder
	last := 0
	missed := map[string]bool{}
	for _, loc := range cidRef.FindAllStringSubmatchIndex(doc, -1) {
		id := doc[loc[2]:loc[3]]
		if un, err := url.PathUnescape(id); err == nil {
			id = un
		}
		data, ok := p.cids[id]
		if !ok {
			missed[id] = true
			continue
		}
		if size+len(data) > maxRenderedHTML {
			p.warn("the inline images are too large to show in full")
			break
		}
		size += len(data)
		p.cidImages++
		out.WriteString(doc[last:loc[0]])
		out.WriteString(data)
		last = loc[1]
	}
	out.WriteString(doc[last:])
	ids := make([]string, 0, len(missed))
	for id := range missed {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		p.warn("the HTML uses image cid:%s, which is not attached", clip(id, 80))
	}
	return out.String()
}

func decodeTransfer(encoding string, r io.Reader) ([]byte, error) {
	switch strings.ToLower(strings.TrimSpace(encoding)) {
	case "base64":
		return io.ReadAll(base64.NewDecoder(base64.StdEncoding, &base64Filter{r: r}))
	case "quoted-printable":
		return io.ReadAll(quotedprintable.NewReader(r))
	default:
		return io.ReadAll(r)
	}
}

// base64Filter drops the whitespace RFC 2045 allows inside base64 (the
// decoder itself skips only newlines).
type base64Filter struct{ r io.Reader }

func (f *base64Filter) Read(p []byte) (int, error) {
	for {
		n, err := f.r.Read(p)
		kept := 0
		for _, c := range p[:n] {
			if c != ' ' && c != '\t' {
				p[kept] = c
				kept++
			}
		}
		if kept > 0 || err != nil || n == 0 {
			return kept, err
		}
	}
}

func clip(s string, max int) string {
	if r := []rune(s); len(r) > max {
		return string(r[:max]) + "…"
	}
	return s
}

// windows1252 maps 0x80–0x9F; every other byte is its own code point.
var windows1252 = [32]rune{
	'€', 0x81, '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', 0x8D, 'Ž', 0x8F,
	0x90, '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', 0x9D, 'ž', 'Ÿ',
}

// decodeCharset converts b to UTF-8. The Unicode and Western charsets are
// supported; anything else comes back with its non-ASCII bytes replaced and
// ok false. (The full charset tables are a dependency this does not warrant:
// current mail libraries send UTF-8.)
func decodeCharset(charset string, b []byte) (s string, ok bool) {
	switch strings.ToLower(strings.TrimSpace(charset)) {
	case "", "utf-8", "utf8", "us-ascii", "ascii":
		if utf8.Valid(b) {
			return string(b), true
		}
		if charset == "" || strings.Contains(strings.ToLower(charset), "ascii") {
			return singleByte(b, 0), true
		}
		return strings.ToValidUTF8(string(b), "�"), false
	case "iso-8859-1", "latin1", "windows-1252", "cp1252":
		// Browsers read both as windows-1252.
		return singleByte(b, 0), true
	case "iso-8859-15", "latin9":
		return singleByte(b, 15), true
	case "utf-16", "utf-16be", "utf-16le":
		return decodeUTF16(b, strings.HasSuffix(strings.ToLower(charset), "le")), true
	}
	return strings.ToValidUTF8(string(b), "�"), false
}

func singleByte(b []byte, part int) string {
	var sb strings.Builder
	sb.Grow(len(b))
	for _, c := range b {
		r := rune(c)
		if part == 15 {
			switch c {
			case 0xA4:
				r = '€'
			case 0xA6:
				r = 'Š'
			case 0xA8:
				r = 'š'
			case 0xB4:
				r = 'Ž'
			case 0xB8:
				r = 'ž'
			case 0xBC:
				r = 'Œ'
			case 0xBD:
				r = 'œ'
			case 0xBE:
				r = 'Ÿ'
			}
		} else if c >= 0x80 && c < 0xA0 {
			r = windows1252[c-0x80]
		}
		sb.WriteRune(r)
	}
	return sb.String()
}

func decodeUTF16(b []byte, little bool) string {
	if len(b) >= 2 {
		switch {
		case b[0] == 0xFF && b[1] == 0xFE:
			little, b = true, b[2:]
		case b[0] == 0xFE && b[1] == 0xFF:
			little, b = false, b[2:]
		}
	}
	u := make([]uint16, 0, len(b)/2)
	for i := 0; i+1 < len(b); i += 2 {
		if little {
			u = append(u, uint16(b[i])|uint16(b[i+1])<<8)
		} else {
			u = append(u, uint16(b[i])<<8|uint16(b[i+1]))
		}
	}
	return string(utf16.Decode(u))
}
