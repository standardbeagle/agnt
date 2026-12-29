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
// licenses). The machine remembers the highest notice, and the licenses that
// brought a list, in revocations.json beside the license. Everything in that
// file is signed and checked again on every read: a bare hash would let anyone
// who can write the file revive a withdrawn license.
const (
	noticePrefix   = "agnt-revocations-v1\n"
	maxNotice      = 4 << 10 // characters
	maxSerials     = 100     // in one notice
	maxVouchers    = 20      // licenses remembered for their list; the oldest go first
	maxRevocations = 1 << 20 // holds maxVouchers licenses of the largest size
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
	if e.SeatID == "" {
		return ErrKeyRevoked.Error() + ". Ask whoever gave you the license for a new one, and install it with `agnt activate <file>`"
	}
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

// voucher is a license that lists others which keep working. Its key may be
// withdrawn itself later, and then it vouches for nothing.
type voucher struct {
	blob   string
	serial string
	hashes []string
}

// revocations is what this machine knows: the newest notice, and the licenses
// that vouch for others in spite of it.
type revocations struct {
	notice   notice
	vouchers []voucher // newest first
	// unread is why revocations.json could not be read. It is not written then:
	// it may hold what nothing else does.
	unread error
}

// hear takes over what a license whose signature holds carries. The root signed
// the notice, so any license may bring one.
func (r *revocations) hear(blob string, p *Payload, k TrustedKey) {
	n, hashes := carried(p)
	r.heed(n)
	if len(hashes) > 0 {
		r.vouchers = append(r.vouchers, voucher{strings.TrimSpace(blob), k.Serial, hashes})
	}
}

// tidy drops vouchers of a withdrawn key, those that say nothing beyond a newer
// one from the same key, and the oldest over the limit.
func (r *revocations) tidy() {
	var out []voucher
	for _, v := range r.vouchers {
		if r.notice.serials[v.serial] {
			continue // keeps nothing, and must not push out one that does
		}
		covered := slices.ContainsFunc(out, func(newer voucher) bool {
			return newer.serial == v.serial && !slices.ContainsFunc(v.hashes, func(h string) bool { return !slices.Contains(newer.hashes, h) })
		})
		if !covered && len(out) < maxVouchers {
			out = append(out, v)
		}
	}
	r.vouchers = out
}

// keeps reports whether a key that still stands vouches for the license.
func (r revocations) keeps(hash string) bool {
	return builtIn.keep[hash] || slices.ContainsFunc(r.vouchers, func(v voucher) bool {
		return !r.notice.serials[v.serial] && slices.Contains(v.hashes, hash)
	})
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
	Notice   string   `json:"notice"`
	Licenses []string `json:"licenses"` // those that carry a list, newest first
}

// loadRevocations gathers what this machine knows: this release's notice, the
// remembered ones, and those the licenses here carry. The licenses are always
// asked: revocations.json may be missing, damaged, or older than they are, and
// none of that may lock out someone who paid.
func loadRevocations() revocations {
	r := revocations{notice: builtIn.notice}
	f, err := readRevocations()
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		r.unread = err
	}
	// A notice that does not verify says nothing about the licenses beside it.
	if n, err := verifyNotice(f.Notice); err == nil {
		r.heed(n)
	}
	for i, blob := range f.Licenses {
		if i == maxVouchers {
			break
		}
		if p, k, err := openLicense(blob); err == nil {
			r.hear(blob, p, k)
		}
	}
	eachLicenseHere(r.hear)
	return r
}

// readRevocations fails only when the file is there and cannot be read. One
// with the wrong content counts as empty and may be replaced.
func readRevocations() (revocationFile, error) {
	var f revocationFile
	info, err := os.Stat(revocationsPath())
	if err != nil || info.Size() > maxRevocations {
		return f, err
	}
	b, err := os.ReadFile(revocationsPath())
	if err != nil {
		return f, err
	}
	if json.Unmarshal(b, &f) != nil {
		return revocationFile{}, nil
	}
	return f, nil
}

// save remembers what r holds beyond this release's own notice, if anything.
func (r revocations) save() error {
	r.tidy()
	if r.notice.number <= builtIn.notice.number && len(r.vouchers) == 0 {
		return nil
	}
	if r.unread != nil {
		return r.unread
	}
	f := revocationFile{Notice: r.notice.text}
	for _, v := range r.vouchers {
		f.Licenses = append(f.Licenses, v.blob)
	}
	b, err := json.Marshal(f)
	if err != nil {
		return err
	}
	return writeAtomic(revocationsPath(), b)
}

// carried returns the notice and the list inside a license. Either that is
// absent or wrong is empty: it says nothing about the license that carries it.
func carried(p *Payload) (notice, []string) {
	var text string
	var n notice
	if json.Unmarshal(p.Revocations, &text) == nil && text != "" {
		if v, err := verifyNotice(text); err == nil {
			n = v
		}
	}
	var hashes []string
	if json.Unmarshal(p.Keep, &hashes) != nil {
		return n, nil
	}
	return n, slices.DeleteFunc(hashes, func(h string) bool { return !hashPattern.MatchString(h) })
}

// learn is hear for a new license, which goes before the known ones.
func (r *revocations) learn(blob string, p *Payload, k TrustedKey) {
	known := r.vouchers
	r.vouchers = nil
	r.hear(blob, p, k)
	r.vouchers = append(r.vouchers, known...)
}

// check refuses a license from a revoked key that no list holds.
func (r revocations) check(blob string, p *Payload, k TrustedKey) error {
	if k.Serial == "" {
		return nil
	}
	n, _ := carried(p)
	r.heed(n)
	if !r.notice.serials[k.Serial] || r.keeps(licenseHash(blob)) {
		return nil
	}
	return &RevokedError{SeatID: p.SeatID, Refreshable: refreshable(p.SeatID)}
}

// eachLicenseHere calls f for every license on this machine, in use or set
// aside, whose signature holds.
func eachLicenseHere(f func(blob string, p *Payload, k TrustedKey)) {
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
			if p, k, err := openLicense(string(b)); err == nil {
				f(string(b), p, k)
			}
		}
	}
}
