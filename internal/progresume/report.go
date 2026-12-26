package progresume

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	// MaxBody is the longest sequence body read or written, in bytes.
	MaxBody = 8192
	// maxArgs is the most argv elements a report may hold.
	maxArgs = 64
	// timeWindow is how far a report's time may be from now, either way.
	timeWindow = 60 * time.Second

	macKey = ":mac="
)

var (
	// ErrIgnored is a sequence that proves nothing about its sender: not signed
	// with the token, or signed at another time. It changes nothing.
	ErrIgnored = errors.New("not an authentic resume report")
	// ErrRejected is a report its owner did sign but that cannot be used. The
	// owner has nothing to resume then, not even what it reported before.
	ErrRejected = errors.New("invalid resume report")
	// ErrTooLarge is a command that does not fit in a report.
	ErrTooLarge = errors.New("the resume command does not fit in a report")

	tokenPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{22,64}$`)
	keyPattern    = regexp.MustCompile(`^[a-z]+$`)
	valuePattern  = regexp.MustCompile(`^[A-Za-z0-9_.,+/=-]*$`)
	numberPattern = regexp.MustCompile(`^[1-9][0-9]*$`)
	windowsAbs    = regexp.MustCompile(`^([A-Za-z]:[\\/]|\\\\[^\\])`)

	knownKeys = map[string]bool{"pid": true, "time": true, "argv": true, "cwd": true, "clear": true, "need": true, "mac": true}
)

// Report says which command brings a program back, or, with Clear, that none
// does any longer.
type Report struct {
	PID   int       // the program that owns the report
	Time  time.Time // whole seconds
	Clear bool
	Argv  []string
	Cwd   string // absolute; empty when not given
}

// NewToken returns a random token for one child.
func NewToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// ValidToken reports whether token has the form a terminal hands out.
func ValidToken(token string) bool { return tokenPattern.MatchString(token) }

func mac(signed, token string) string {
	sum := sha256.Sum256([]byte(signed + ":" + token))
	return hex.EncodeToString(sum[:])
}

// Sequence returns r as an escape sequence signed with token.
func (r Report) Sequence(token string) ([]byte, error) {
	body, err := r.body(token)
	if err != nil {
		return nil, err
	}
	return []byte("\x1b]7577;" + body + "\x1b\\"), nil
}

func (r Report) body(token string) (string, error) {
	if r.PID <= 0 || r.Time.Unix() <= 0 {
		return "", fmt.Errorf("%w: no owner or time", ErrRejected)
	}
	b := fmt.Sprintf("pid=%d:time=%d", r.PID, r.Time.Unix())
	if r.Clear {
		b += ":clear=1"
	} else {
		if err := checkCommand(r.Argv, r.Cwd); err != nil {
			return "", err
		}
		args := make([]string, len(r.Argv))
		for i, a := range r.Argv {
			args[i] = base64.StdEncoding.EncodeToString([]byte(a))
		}
		b += ":argv=" + strings.Join(args, ",")
		if r.Cwd != "" {
			b += ":cwd=" + base64.StdEncoding.EncodeToString([]byte(r.Cwd))
		}
	}
	b += macKey + mac(b, token)
	if len(b) > MaxBody {
		return "", ErrTooLarge
	}
	return b, nil
}

// Parse checks a sequence body against token and returns its report. For
// ErrRejected the report still names the owner.
func Parse(body, token string, now time.Time) (Report, error) {
	// The MAC first: nothing else in the body means anything without it.
	cut := strings.LastIndex(body, macKey)
	if len(body) > MaxBody || cut < 0 || !ValidToken(token) ||
		subtle.ConstantTimeCompare([]byte(body[cut+len(macKey):]), []byte(mac(body[:cut], token))) != 1 {
		return Report{}, ErrIgnored
	}
	keys := map[string]string{}
	var malformed string
	for _, pair := range strings.Split(body, ":") {
		k, v, ok := strings.Cut(pair, "=")
		_, twice := keys[k]
		if !ok || twice || !keyPattern.MatchString(k) || !valuePattern.MatchString(v) {
			malformed = "malformed or repeated key"
			continue
		}
		keys[k] = v
	}
	unix, err := number(keys["time"])
	if err != nil {
		return Report{}, ErrIgnored
	}
	r := Report{Time: time.Unix(unix, 0)}
	if d := now.Sub(r.Time); d > timeWindow || d < -timeWindow {
		return Report{}, ErrIgnored
	}
	pid, err := number(keys["pid"])
	if err != nil || pid > 1<<31-1 {
		return Report{}, ErrIgnored // no owner whose record it could change
	}
	r.PID = int(pid)
	if malformed != "" {
		return r, fmt.Errorf("%w: %s", ErrRejected, malformed)
	}
	if need, ok := keys["need"]; ok {
		for _, k := range strings.Split(need, ",") {
			if !knownKeys[k] {
				return r, fmt.Errorf("%w: needs a key agnt does not know", ErrRejected)
			}
		}
	}
	argv, hasArgv := keys["argv"]
	clearValue, hasClear := keys["clear"]
	switch {
	case hasArgv == hasClear:
		return r, fmt.Errorf("%w: exactly one of argv and clear is needed", ErrRejected)
	case hasClear:
		if clearValue != "1" {
			return r, fmt.Errorf("%w: clear", ErrRejected)
		}
		r.Clear = true
		return r, nil
	}
	for _, enc := range strings.Split(argv, ",") {
		a, err := decode(enc)
		if err != nil {
			return r, fmt.Errorf("%w: argv", ErrRejected)
		}
		r.Argv = append(r.Argv, a)
	}
	if enc, ok := keys["cwd"]; ok {
		if r.Cwd, err = decode(enc); err != nil || r.Cwd == "" {
			return r, fmt.Errorf("%w: cwd", ErrRejected)
		}
	}
	if err := checkCommand(r.Argv, r.Cwd); err != nil {
		return r, fmt.Errorf("%w: %w", ErrRejected, err)
	}
	return r, nil
}

func number(s string) (int64, error) {
	if !numberPattern.MatchString(s) {
		return 0, errors.New("not a number")
	}
	return strconv.ParseInt(s, 10, 64)
}

// decode reads standard base64; the padding may be left out but not be wrong.
func decode(s string) (string, error) {
	enc := base64.StdEncoding.Strict()
	if !strings.Contains(s, "=") {
		enc = base64.RawStdEncoding.Strict()
	}
	b, err := enc.DecodeString(s)
	return string(b), err
}

func checkCommand(argv []string, cwd string) error {
	if len(argv) > maxArgs {
		return ErrTooLarge
	}
	if len(argv) == 0 || !ValidProgram(argv[0]) {
		return fmt.Errorf("%w: the program is not an absolute path or a bare name", ErrRejected)
	}
	if cwd != "" && !isAbs(cwd) {
		return fmt.Errorf("%w: cwd is not absolute", ErrRejected)
	}
	for _, s := range append([]string{cwd}, argv...) {
		if !printable(s) {
			return fmt.Errorf("%w: control characters", ErrRejected)
		}
	}
	return nil
}

// ValidProgram reports whether name may be a report's first argv element: an
// absolute path, or a bare name for PATH to find. Anything else would depend on
// the directory it is started in.
func ValidProgram(name string) bool {
	if isAbs(name) {
		return true
	}
	return name != "" && name != "." && name != ".." && name[0] != '-' && !strings.ContainsAny(name, `/\`)
}

func isAbs(p string) bool { return strings.HasPrefix(p, "/") || windowsAbs.MatchString(p) }

func printable(s string) bool {
	if !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r < 0x20 || (r >= 0x7f && r < 0xa0) {
			return false
		}
	}
	return true
}
