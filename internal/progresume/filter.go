package progresume

import "bytes"

// Filter takes the OSC 7577 sequences out of a program's terminal output and
// leaves every other byte as it is. A sequence may be spread over any number of
// Writes. It keeps at most MaxBody bytes of one, and a longer one is dropped
// whole, so what a program prints cannot make it grow.
//
// It also follows the other sequences far enough to know when the output is at
// a boundary, where a sequence of another origin can be written.
type Filter struct {
	state   filterState
	held    []byte // the start of what may become a 7577 sequence
	body    []byte
	tooLong bool
	utf8    int // continuation bytes still due
}

type filterState int

const (
	ground filterState = iota
	escape
	csi
	str        // OSC, DCS, SOS, PM or APC: up to ST (or BEL)
	prefix     // held is a proper prefix of introducer
	resume     // inside 7577
	resumeEsc  // ESC inside 7577: ST, or the start of something else
	escapeRest // ESC and intermediates
)

var introducer = []byte("\x1b]7577;")

// Next filters p. It returns what the terminal should get, and the bodies of
// the sequences that ended in p.
func (f *Filter) Next(p []byte) (out []byte, bodies []string) {
	out = make([]byte, 0, len(p)+len(f.held))
	for _, c := range p {
		switch f.state {
		case prefix:
			f.held = append(f.held, c)
			switch {
			case len(f.held) == len(introducer) && bytes.Equal(f.held, introducer):
				f.held, f.body, f.tooLong, f.state = nil, nil, false, resume
			case bytes.HasPrefix(introducer, f.held):
			default:
				held := f.held
				f.held = nil
				f.state = ground
				for _, h := range held[:len(held)-1] {
					out = append(out, h)
					f.follow(h)
				}
				out = f.plain(out, c)
			}
		case resume, resumeEsc:
			if f.state == resumeEsc {
				f.state = ground
				if c == '\\' {
					bodies = f.finish(bodies)
					continue
				}
				// The ESC broke the sequence off and began another.
				f.body = nil
				f.held = []byte{0x1b}
				f.state = prefix
				rest, more := f.Next([]byte{c})
				out, bodies = append(out, rest...), append(bodies, more...)
				continue
			}
			switch c {
			case 0x07:
				f.state = ground
				bodies = f.finish(bodies)
			case 0x18, 0x1a: // CAN, SUB
				f.state, f.body = ground, nil
			case 0x1b:
				f.state = resumeEsc
			default:
				if len(f.body) < MaxBody {
					f.body = append(f.body, c)
				} else {
					f.tooLong = true
				}
			}
		default:
			out = f.plain(out, c)
		}
	}
	return out, bodies
}

// plain handles one byte outside a 7577 sequence. An ESC always starts afresh,
// inside another sequence too.
func (f *Filter) plain(out []byte, c byte) []byte {
	if c == 0x1b {
		f.held = append(f.held[:0], c)
		f.state = prefix
		return out
	}
	f.follow(c)
	return append(out, c)
}

// follow keeps track of where the output is after a byte the terminal gets.
func (f *Filter) follow(c byte) {
	switch {
	case c == 0x1b:
		f.state, f.utf8 = escape, 0
		return
	case c == 0x18 || c == 0x1a:
		f.state, f.utf8 = ground, 0
		return
	}
	switch f.state {
	case ground:
		switch {
		case f.utf8 > 0 && c&0xc0 == 0x80:
			f.utf8--
		case c >= 0xf0:
			f.utf8 = 3
		case c >= 0xe0:
			f.utf8 = 2
		case c >= 0xc0:
			f.utf8 = 1
		default:
			f.utf8 = 0
		}
	case escape, escapeRest:
		switch {
		case f.state == escape && c == '[':
			f.state = csi
		case f.state == escape && (c == ']' || c == 'P' || c == 'X' || c == '^' || c == '_'):
			f.state = str
		case c >= 0x20 && c <= 0x2f:
			f.state = escapeRest
		case c >= 0x30:
			f.state = ground
		}
	case csi:
		if c >= 0x40 && c <= 0x7e {
			f.state = ground
		}
	case str:
		if c == 0x07 {
			f.state = ground
		}
	}
}

func (f *Filter) finish(bodies []string) []string {
	body := f.body
	f.body = nil
	if f.tooLong {
		return bodies
	}
	return append(bodies, string(body))
}

// AtBoundary reports whether everything returned so far ends between sequences
// and between characters.
func (f *Filter) AtBoundary() bool {
	switch f.state {
	case ground:
		return f.utf8 == 0
	case resume, resumeEsc:
		return true // nothing of it has been let through
	}
	return false
}
