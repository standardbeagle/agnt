package license

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// A key certificate can be revoked. The root signs a notice listing every
// revoked serial; notices are numbered, each repeats what the one before it
// said, and the highest number wins. A license from a revoked key works only
// when its hash is on a list this machine holds, so people who bought theirs
// keep it.
//
// Nothing is fetched. A notice arrives in a release (revoked/, with the hashes
// of all real licenses of the revoked keys) or inside a new license
// (Payload.Revocations, with Payload.Keep: the hashes of the same seat's older
// licenses). The machine remembers the highest notice and the hashes in
// revocations.json beside the license.
const (
	noticePrefix   = "agnt-revocations-v1\n"
	maxNotice      = 4 << 10 // characters
	maxSerials     = 100     // in one notice
	maxKeep        = 200     // hashes read from one license
	maxStoredKeep  = 2000    // hashes remembered; the oldest go first
	maxRevocations = 256 << 10
)

// ErrKeyRevoked is wrapped by the error for a license whose key was revoked and
// that is on no list this machine holds.
var ErrKeyRevoked = errors.New("the key that signed this license was withdrawn")

// RevokedError is that error, with the way to a new license.
type RevokedError struct {
	SeatID string
	// Refreshable means this machine can fetch the seat's new license itself.
	Refreshable bool
}

func (e *RevokedError) Unwrap() error { return ErrKeyRevoked }

func (e *RevokedError) Error() string {
	if e.Refreshable {
		return fmt.Sprintf("%s. Run `agnt license refresh %s` to get your new one", ErrKeyRevoked, e.SeatID)
	}
	return ErrKeyRevoked.Error() + ". Ask your team's admin for a new license file from the team page, and install it with `agnt activate <file>`"
}

// notice is a verified revocation notice; the zero value revokes nothing.
type notice struct {
	text    string
	number  int
	serials map[string]bool
}

// verifyNotice checks a notice against the root keys.
func verifyNotice(text string) (notice, error) {
	var n notice
	raw, err := openStatement(text, noticePrefix, maxNotice)
	if err != nil {
		return n, fmt.Errorf("revocation notice: %w", err)
	}
	var v struct {
		V       int      `json:"v"`
		Number  int      `json:"number"`
		Serials []string `json:"serials"`
	}
	if err := strictJSON(raw, &v, "v", "number", "serials"); err != nil {
		return n, fmt.Errorf("revocation notice: %w", err)
	}
	if v.V != 1 || v.Number < 1 || len(v.Serials) == 0 || len(v.Serials) > maxSerials {
		return n, fmt.Errorf("revocation notice: version %d, number %d with %d serials is not possible", v.V, v.Number, len(v.Serials))
	}
	n = notice{text: text, number: v.Number, serials: map[string]bool{}}
	for _, s := range v.Serials {
		if !serialPattern.MatchString(s) {
			return notice{}, errors.New("revocation notice: bad serial")
		}
		n.serials[s] = true
	}
	return n, nil
}

var hashPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// licenseHash names a license in the lists: the SHA-256 of its text without
// whitespace, so a file with wrapped lines is the same license.
func licenseHash(blob string) string {
	sum := sha256.Sum256([]byte(strings.Join(strings.Fields(blob), "")))
	return hex.EncodeToString(sum[:])
}

// revocations is what this machine knows: the newest notice, and the licenses
// that keep working in spite of it.
type revocations struct {
	notice notice
	keep   []string // newest first
	listed map[string]bool
}

func (r *revocations) add(hashes []string) {
	for _, h := range hashes {
		if hashPattern.MatchString(h) && !r.listed[h] {
			r.listed[h] = true
			r.keep = append(r.keep, h)
		}
	}
}

func (r *revocations) heed(n notice) {
	if n.number > r.notice.number {
		r.notice = n
	}
}

//go:embed revoked/notice.txt
var embeddedNotice string

//go:embed revoked/licenses.txt
var embeddedKept string

// builtIn is this release's notice and list; tests swap it.
var builtIn struct {
	notice notice
	keep   map[string]bool
}

// parseBuiltIn reads revoked/. It fails unless every revoked serial comes with
// the full list of its licenses: without it, everyone who bought one would be
// locked out.
func parseBuiltIn(noticeText, keptText string) (notice, map[string]bool, error) {
	var n notice
	if lines := contentLines(noticeText); len(lines) > 1 {
		return n, nil, errors.New("notice.txt holds more than one line")
	} else if len(lines) == 1 {
		var err error
		if n, err = verifyNotice(lines[0]); err != nil {
			return n, nil, err
		}
	}
	keep, listed := map[string]bool{}, map[string]bool{}
	serial, left := "", 0
	for _, line := range contentLines(keptText) {
		f := strings.Fields(line)
		if f[0] != "serial" {
			if left == 0 || !hashPattern.MatchString(line) || keep[line] {
				return n, nil, fmt.Errorf("licenses.txt: serial %q: one line too many, not a hash, or a hash twice: %.80q", serial, line)
			}
			keep[line], left = true, left-1
			continue
		}
		if left > 0 {
			return n, nil, fmt.Errorf("licenses.txt: serial %s: %d hashes are missing", serial, left)
		}
		if len(f) != 3 || !n.serials[f[1]] || listed[f[1]] {
			return n, nil, fmt.Errorf("licenses.txt: %q: want \"serial <serial> <count>\", once, for a serial notice.txt revokes", line)
		}
		serial, listed[f[1]] = f[1], true
		if f[2] == "none" {
			continue
		}
		count, err := strconv.Atoi(f[2])
		if err != nil || count < 1 {
			return n, nil, fmt.Errorf("licenses.txt: serial %s: the count must be 1 or more, or none", serial)
		}
		left = count
	}
	if left > 0 {
		return n, nil, fmt.Errorf("licenses.txt: serial %s: %d hashes are missing", serial, left)
	}
	for s := range n.serials {
		if !listed[s] {
			return n, nil, fmt.Errorf("licenses.txt does not list the licenses of revoked serial %s", s)
		}
	}
	return n, keep, nil
}

func contentLines(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		if line = strings.TrimSpace(line); line != "" && !strings.HasPrefix(line, "#") {
			out = append(out, line)
		}
	}
	return out
}

func revocationsPath() string { return filepath.Join(filepath.Dir(statePath()), "revocations.json") }

type revocationFile struct {
	Notice string   `json:"notice"`
	Keep   []string `json:"keep"`
}

// loadRevocations reads what the machine remembers, on top of this release's
// own. A file that is missing or damaged must never lock out someone who paid:
// the licenses on this machine then bring their notices, and their lists
// (keptHere), again.
func loadRevocations() revocations {
	r := revocations{notice: builtIn.notice, listed: map[string]bool{}}
	f, n, err := readRevocations()
	if err != nil {
		eachLicenseHere(func(p *Payload, _ TrustedKey) {
			n, _ := carried(p)
			r.heed(n)
		})
		return r
	}
	r.heed(n)
	r.add(f.Keep)
	return r
}

func readRevocations() (revocationFile, notice, error) {
	var f revocationFile
	var n notice
	info, err := os.Stat(revocationsPath())
	if err != nil {
		return f, n, err
	}
	if info.Size() > maxRevocations {
		return f, n, errors.New("too large")
	}
	b, err := os.ReadFile(revocationsPath())
	if err != nil {
		return f, n, err
	}
	if err := json.Unmarshal(b, &f); err != nil {
		return f, n, err
	}
	if f.Notice != "" {
		n, err = verifyNotice(f.Notice)
	}
	return f, n, err
}

// save remembers what r holds beyond this release's own notice and list.
func (r revocations) save() error {
	keep := r.keep
	if len(keep) > maxStoredKeep {
		keep = keep[:maxStoredKeep]
	}
	b, err := json.Marshal(revocationFile{Notice: r.notice.text, Keep: keep})
	if err != nil {
		return err
	}
	return writeAtomic(revocationsPath(), b)
}

// carried returns the notice and list inside a license. Either that is absent
// or wrong is empty: it says nothing about the license that carries it.
func carried(p *Payload) (notice, []string) {
	var text string
	var n notice
	if json.Unmarshal(p.Revocations, &text) == nil && text != "" {
		if v, err := verifyNotice(text); err == nil {
			n = v
		}
	}
	var keep []string
	if json.Unmarshal(p.Keep, &keep) != nil {
		return n, nil
	}
	return n, keep[:min(len(keep), maxKeep)]
}

// learn takes over what a license carries. The root signed the notice, so any
// license may bring it; the list counts only from a key that is not revoked.
func (r *revocations) learn(p *Payload, k TrustedKey) {
	n, keep := carried(p)
	r.heed(n)
	if !r.notice.serials[k.Serial] {
		known := r.keep
		r.keep, r.listed = nil, map[string]bool{}
		r.add(keep)
		r.add(known)
	}
}

// check refuses a license from a revoked key that no list holds.
func (r revocations) check(blob string, p *Payload, k TrustedKey) error {
	if k.Serial == "" {
		return nil
	}
	n, _ := carried(p)
	r.heed(n)
	if !r.notice.serials[k.Serial] {
		return nil
	}
	h := licenseHash(blob)
	if builtIn.keep[h] || r.listed[h] || r.keptHere(h) {
		return nil
	}
	_, err := LoadDevice(p.SeatID)
	return &RevokedError{SeatID: p.SeatID, Refreshable: err == nil}
}

// keptHere looks for a hash in the lists the licenses on this machine carry. It
// is asked only before a refusal, for a machine whose revocations.json is gone.
func (r revocations) keptHere(hash string) bool {
	found := false
	eachLicenseHere(func(p *Payload, k TrustedKey) {
		if r.notice.serials[k.Serial] {
			return
		}
		_, keep := carried(p)
		found = found || slices.Contains(keep, hash)
	})
	return found
}

// eachLicenseHere calls f for every license on this machine, in use or set
// aside, whose signature holds.
func eachLicenseHere(f func(*Payload, TrustedKey)) {
	paths := []string{statePath()}
	if entries, err := os.ReadDir(savedDir()); err == nil {
		for _, e := range entries {
			if strings.HasSuffix(e.Name(), ".lk") {
				paths = append(paths, filepath.Join(savedDir(), e.Name()))
			}
		}
	}
	for _, path := range paths {
		if b, err := os.ReadFile(path); err == nil {
			if p, k, err := verifySigned(string(b)); err == nil {
				f(p, k)
			}
		}
	}
}
