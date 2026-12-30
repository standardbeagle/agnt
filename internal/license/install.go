package license

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// One license is in use (license.lk). Every other license this user has
// installed or redeemed is set aside in licenses/<id>.lk, so that installing
// one never loses another; `agnt license use` switches between them. The
// device record of each redeemed seat is a file of its own there
// (seat-<hash>.json, service.go), found by the seat a license names, so it
// never has to move with a license.

// Saved is a license set aside on this machine, or a redeemed seat that has no
// license here.
type Saved struct {
	// ID names it to Use and Refresh: a license's id, or the seat's id when
	// there is only a seat.
	ID     string
	Status Status // StateInvalid when the license does not verify here, StateMissing for a seat alone
	// Err means the record is there and cannot be read. ID is then its file's
	// name.
	Err error
}

// locked runs f while no other agnt changes the licenses of this user. A
// change reads, sets aside, writes and deletes; two at once could each delete
// what the other relies on. f must not wait for the network.
func locked(f func() error) error {
	path := filepath.Join(filepath.Dir(statePath()), "license.lock")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	lock, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := exclusive(lock); err != nil {
		return fmt.Errorf("locking %s: %w", path, err)
	}
	return f()
}

// Outcome says what installing or refreshing a license did.
type Outcome struct {
	*Payload // the license that was activated, redeemed or refreshed
	// InUse reports whether that license is the one in use now. When it is not,
	// the installed license was the better one and was kept.
	InUse bool
	// Other is the license on the other side of the choice: the one that was
	// replaced, or the one that was kept. Nil when there was none, or when the
	// replaced one does not verify on this version.
	Other *Payload
	// Kept says why the installed license was kept. Empty when InUse.
	Kept string
	// Lost lists what the replaced license granted and this one does not.
	Lost []string
	// SavedID names the license not in use, for `agnt license use`. Empty when
	// nothing was set aside, or when what was cannot be used here.
	SavedID string
	// Withdrawn is set when the license that was in use stopped working just
	// now, because the new one brought the news that its key was withdrawn. It
	// says how to get its successor.
	Withdrawn error
	// Warning is something that went wrong after the license was installed.
	Warning string
}

// ErrNoSaved means a command named a license that is not here.
var ErrNoSaved = errors.New("license: no saved license has that id; `agnt license status` lists them")

var savedIDPattern = regexp.MustCompile(`^[0-9a-f]{12}$`)

func savedDir() string { return filepath.Join(filepath.Dir(statePath()), "licenses") }

func savedPath(id string) string { return filepath.Join(savedDir(), id+".lk") }

func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])[:12]
}

func readSaved(id string) (string, error) {
	if !savedIDPattern.MatchString(id) {
		return "", ErrNoSaved
	}
	b, err := os.ReadFile(savedPath(id))
	if errors.Is(err, os.ErrNotExist) {
		return "", ErrNoSaved
	}
	return strings.TrimSpace(string(b)), err
}

// setAside keeps a license for `agnt license use` and returns its id.
func setAside(blob string) (string, error) {
	id := shortHash(blob)
	return id, writeAtomic(savedPath(id), []byte(blob+"\n"))
}

// List returns what is set aside on this machine: licenses, newest first, then
// redeemed seats without a license.
func List() ([]Saved, error) {
	out, err := savedLicenses()
	if err != nil {
		return nil, err
	}
	devices, bad, err := loadDevices()
	if err != nil {
		return nil, err
	}
	have := map[string]bool{}
	for _, s := range out {
		if s.Status.Payload != nil {
			have[s.Status.Payload.SeatID] = true
		}
	}
	if _, cur, err := readInstalled(); err == nil && cur != nil {
		have[cur.SeatID] = true
	}
	for _, d := range devices {
		if !have[d.SeatID] {
			out = append(out, Saved{ID: d.SeatID, Status: Status{State: StateMissing}})
		}
	}
	return append(out, bad...), nil
}

// savedLicenses returns the licenses set aside, newest first.
func savedLicenses() ([]Saved, error) {
	inUse, err := Load()
	if err != nil && !errors.Is(err, ErrNoLicense) {
		return nil, err
	}
	entries, err := os.ReadDir(savedDir())
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	known := loadRevocations()
	type dated struct {
		Saved
		at time.Time
	}
	var found []dated
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".lk")
		if !ok || !savedIDPattern.MatchString(id) {
			continue
		}
		blob, err := readSaved(id)
		if err != nil {
			// One bad file must not hide the others, or stop a refresh.
			found = append(found, dated{Saved: Saved{ID: e.Name(), Status: Status{State: StateInvalid}, Err: err}})
			continue
		}
		if blob == inUse {
			continue // an install that stopped before its last step
		}
		s := dated{Saved: Saved{ID: id, Status: Status{State: StateInvalid}}}
		if p, _, err := verify(blob, known); err == nil {
			s.Status = Evaluate(p, now())
		} else {
			s.Status.Problem = err
		}
		if info, err := e.Info(); err == nil {
			s.at = info.ModTime()
		}
		found = append(found, s)
	}
	sort.SliceStable(found, func(i, j int) bool { return found[i].at.After(found[j].at) })
	var out []Saved
	for _, s := range found {
		out = append(out, s.Saved)
	}
	return out, nil
}

// Deactivate removes the license in use, and the device record of its seat
// unless another license of that seat stays saved. all removes everything that
// was set aside too. What the machine knows of revoked keys (revocations.json)
// stays, also what only the removed licenses said.
func Deactivate(all bool) error {
	return locked(func() (err error) {
		// A failure to remember is no reason to keep a license the user wants gone.
		if unsaved := loadRevocations().save(); unsaved != nil {
			defer func() {
				err = errors.Join(err, fmt.Errorf("what this machine knows about withdrawn keys could not be saved: %w", unsaved))
			}()
		}
		var seat string
		if blob, err := Load(); err == nil {
			if p, _, err := openLicense(blob); err == nil { // also when it is withdrawn
				seat = p.SeatID
			}
		}
		if err := Remove(); err != nil {
			return err
		}
		if all {
			if err := whenFree(func() error { return os.RemoveAll(savedDir()) }); err != nil {
				return err
			}
			return removeFile(devicePath())
		}
		if seat == "" {
			return nil
		}
		// Also one that does not verify now, such as under a wrong clock.
		entries, err := os.ReadDir(savedDir())
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		for _, e := range entries {
			if id, ok := strings.CutSuffix(e.Name(), ".lk"); ok {
				if blob, err := readSaved(id); err == nil && claimedSeat(blob) == seat {
					return nil
				}
			}
		}
		return removeDevice(seat)
	})
}

// readInstalled reads the license in use; payload is nil when there is none or
// it does not verify. It fails when the license is there and cannot be read:
// what cannot be read cannot be set aside, so nothing may be written over it.
func readInstalled() (blob string, payload *Payload, err error) {
	return readInstalledWith(loadRevocations())
}

func readInstalledWith(known revocations) (blob string, payload *Payload, err error) {
	blob, err = Load()
	if errors.Is(err, ErrNoLicense) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, fmt.Errorf("reading the installed license, which was left as it is: %w", err)
	}
	if p, _, err := verify(blob, known); err == nil {
		payload = p
	}
	return blob, payload, nil
}

// keepInstalled says why the license in use is better than the one about to
// replace it, or "" when it is not. The one in use must still serve. A license
// that was paid for always wins over a trial, in either direction. Otherwise a
// license in its grace period has run out and gives way to any within its term,
// and the better one is the one that serves longer or grants more.
func keepInstalled(cur, next Status) string {
	switch {
	case !cur.State.serving():
		return ""
	case !next.State.serving():
		return "the new license has already ended"
	case next.Payload.Trial() && !cur.Payload.Trial():
		return "the new license is a free trial"
	case cur.Payload.Trial() && !next.Payload.Trial():
		return ""
	case cur.State == StateGrace && next.State == StateValid:
		return ""
	case cur.Payload.ServesUntil().After(next.Payload.ServesUntil()):
		return "it works longer"
	}
	if lost := lacks(next.Payload, cur.Payload); len(lost) > 0 {
		return "it includes " + strings.Join(lost, ", ") + ", which the new one does not"
	}
	return ""
}

// lacks lists what have grants and p does not.
func lacks(p, have *Payload) []string {
	var out []string
	for _, c := range have.Capabilities {
		if !p.Grants(Capability(c)) {
			out = append(out, c)
		}
	}
	return out
}

// installMode is what the caller asked for.
type installMode int

const (
	// keepBetter keeps a better license in use and sets the new one aside.
	keepBetter installMode = iota
	// replaceAny uses the new license whatever is in use: the user's choice.
	replaceAny
	// refreshSeat is keepBetter, except for the seat in use: there the
	// server's answer is used also when the team's plan now grants less,
	// unless it ends sooner.
	refreshSeat
)

// Activate installs a license the user was given. Unless replace is set, a
// better license already in use is kept and the new one is set aside.
func Activate(blob string, replace bool) (*Outcome, error) {
	mode := keepBetter
	if replace {
		mode = replaceAny
	}
	return lockedInstall(blob, mode)
}

func lockedInstall(blob string, mode installMode) (out *Outcome, err error) {
	err = locked(func() error {
		out, err = install(blob, mode)
		return err
	})
	return out, err
}

// Use puts a license that was set aside in use, whatever is in use now. The
// one it replaces is set aside in turn.
func Use(id string) (*Outcome, error) {
	blob, err := readSaved(id)
	if err != nil {
		return nil, err
	}
	return lockedInstall(blob, replaceAny)
}

// install decides between the license in use and a new one, and writes the
// result. What is about to be replaced is set aside first, so a crash at any
// point leaves it on disk. The caller holds the lock (locked).
func install(blob string, mode installMode) (*Outcome, error) {
	blob = strings.TrimSpace(blob)
	known := loadRevocations()
	next, key, err := verify(blob, known)
	if err != nil {
		return nil, err
	}
	if next.CI() {
		return nil, ErrCIKey
	}
	// The new license may bring news of a revoked key: the installed one is
	// judged by it, and it is remembered once the new one is on disk.
	known.learn(blob, next, key)
	curBlob, cur, err := readInstalledWith(known)
	if err != nil {
		return nil, err
	}
	if curBlob == blob {
		return remember(known, &Outcome{Payload: next, InUse: true}), nil
	}
	var withdrawn *RevokedError
	if curBlob != "" && cur == nil {
		_, _, err := verify(curBlob, known)
		errors.As(err, &withdrawn)
	}
	// Between a trial and a paid license of one seat keepInstalled decides.
	refreshed := mode == refreshSeat && cur != nil && cur.SeatID == next.SeatID && cur.Trial() == next.Trial()
	if refreshed && next.ServesUntil().Before(cur.ServesUntil()) {
		// It may work only because the new license says so, and that one is not kept.
		return nil, errors.Join(endsSooner(next, cur), known.save())
	}
	at := now()
	out := &Outcome{Payload: next, Other: cur}
	if mode != replaceAny && !refreshed && cur != nil {
		out.Kept = keepInstalled(Evaluate(cur, at), Evaluate(next, at))
	}
	if out.Kept != "" {
		if out.SavedID, err = setAside(blob); err != nil {
			return nil, fmt.Errorf("saving the new license: %w", err)
		}
		return remember(known, out), nil
	}
	out.InUse = true
	if cur != nil {
		out.Lost = lacks(next, cur)
	}
	switch {
	case curBlob == "":
	case refreshed && len(out.Lost) == 0:
		// The seat's newer license supersedes this one entirely. A copy an
		// interrupted install left goes too.
		out.Other = nil
		if err := removeFile(savedPath(shortHash(curBlob))); err != nil {
			return nil, fmt.Errorf("removing the seat's older license: %w", err)
		}
	default:
		if out.SavedID, err = setAside(curBlob); err != nil {
			return nil, fmt.Errorf("setting the installed license aside (it is still in use): %w", err)
		}
		if cur == nil {
			out.SavedID = "" // never offer a license that is refused
		}
		if withdrawn != nil && (withdrawn.SeatID == "" || withdrawn.SeatID != next.SeatID) {
			out.Withdrawn = withdrawn
		}
	}
	if err := Save(blob); err != nil {
		return nil, fmt.Errorf("saving the license: %w", err)
	}
	// In use now, so no longer set aside. List skips a copy left behind here.
	if err := removeFile(savedPath(shortHash(blob))); err != nil {
		return nil, fmt.Errorf("license installed, but its saved copy could not be removed: %w", err)
	}
	return remember(known, out), nil
}

// remember saves what is known of withdrawn keys once a license is on disk. The
// license brings the same news as long as it is here, so a failure is a warning.
func remember(known revocations, out *Outcome) *Outcome {
	if err := known.save(); err != nil {
		out.Warning = "what this license says about withdrawn keys could not be remembered: " + err.Error()
	}
	return out
}

func endsSooner(next, have *Payload) error {
	return fmt.Errorf("license server sent a license ending %s, before the installed one (%s); keeping the installed one",
		next.ServesUntil().Format(time.DateOnly), have.ServesUntil().Format(time.DateOnly))
}

// savedOfSeat returns the licenses of a seat that were set aside.
func savedOfSeat(seat string) ([]Saved, error) {
	all, err := savedLicenses()
	if err != nil {
		return nil, err
	}
	var out []Saved
	for _, s := range all {
		if p := s.Status.Payload; p != nil && p.SeatID == seat {
			out = append(out, s)
		}
	}
	return out, nil
}

// checkWritable proves both directories a redeem writes to take a file larger
// than any license. Redeem runs it before it spends a one-time code.
func checkWritable() error {
	probe := bytes.Repeat([]byte("agnt\n"), 4<<10)
	for _, dir := range []string{filepath.Dir(statePath()), savedDir()} {
		path := filepath.Join(dir, "license.check")
		if err := writeAtomic(path, probe); err != nil {
			return err
		}
		if err := removeFile(path); err != nil {
			return err
		}
	}
	return nil
}

// removeFile deletes a file; absent is not an error.
func removeFile(path string) error {
	err := whenFree(func() error { return os.Remove(path) })
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
