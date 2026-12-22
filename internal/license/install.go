package license

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// One license is in use (license.lk, with license.device beside it when it is a
// redeemed seat). Every other license this user has installed or redeemed is
// set aside in licenses/, one file each holding the license and its device
// record, so that installing one never loses another. `agnt license use`
// switches between them.

// savedRecord is one file in licenses/. A record without a license is a
// device record whose license was replaced by an older agnt; `agnt license
// refresh` fetches its license again.
type savedRecord struct {
	License string  `json:"license,omitempty"`
	Device  *Device `json:"device,omitempty"`
}

// Saved is a license set aside on this machine.
type Saved struct {
	ID     string
	Status Status // StateInvalid when the license does not verify here
	SeatID string // set when the record can be refreshed
	saved  time.Time
	record savedRecord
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
	// SavedID names the license not in use, for `agnt license use`. Empty when
	// nothing was set aside.
	SavedID string
}

// ErrNoSaved means `agnt license use` named a license that is not here.
var ErrNoSaved = errors.New("license: no saved license has that id; `agnt license status` lists them")

var savedIDPattern = regexp.MustCompile(`^[0-9a-f]{12}$`)

func savedDir() string { return filepath.Join(filepath.Dir(statePath()), "licenses") }

func savedPath(id string) string { return filepath.Join(savedDir(), id+".json") }

func (r savedRecord) id() string {
	key := r.License
	if key == "" && r.Device != nil {
		key = "device:" + r.Device.Server + ":" + r.Device.Token
	}
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])[:12]
}

func readSaved(id string) (savedRecord, error) {
	var r savedRecord
	if !savedIDPattern.MatchString(id) {
		return r, ErrNoSaved
	}
	b, err := os.ReadFile(savedPath(id))
	if errors.Is(err, os.ErrNotExist) {
		return r, ErrNoSaved
	}
	if err != nil {
		return r, err
	}
	if err := json.Unmarshal(b, &r); err != nil {
		return r, fmt.Errorf("license: %s is damaged: %w", savedPath(id), err)
	}
	return r, nil
}

// setAside keeps a license, and its device record, for `agnt license use`.
func setAside(r savedRecord) (string, error) {
	id := r.id()
	old, err := readSaved(id)
	if err != nil && !errors.Is(err, ErrNoSaved) {
		return "", err // it may hold the only copy of a device record
	}
	if r.Device == nil {
		r.Device = old.Device
	}
	b, err := json.Marshal(r)
	if err != nil {
		return "", err
	}
	return id, writeAtomic(savedPath(id), b)
}

// List returns the licenses set aside on this machine, newest first.
func List() ([]Saved, error) {
	entries, err := os.ReadDir(savedDir())
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	inUse, err := Load()
	if err != nil && !errors.Is(err, ErrNoLicense) {
		return nil, err
	}
	var out []Saved
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || !savedIDPattern.MatchString(id) {
			continue
		}
		r, err := readSaved(id)
		if err != nil {
			return nil, err
		}
		if r.License != "" && r.License == inUse {
			continue // an interrupted install set it aside and did not replace it
		}
		s := Saved{ID: id, Status: Status{State: StateInvalid}, record: r}
		if info, err := e.Info(); err == nil {
			s.saved = info.ModTime()
		}
		if r.License == "" {
			s.Status.State = StateMissing
		} else if p, err := Validate(r.License); err == nil {
			s.Status = Evaluate(p, now())
		}
		if r.Device != nil {
			s.SeatID = r.Device.SeatID
		}
		out = append(out, s)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].saved.After(out[j].saved) })
	return out, nil
}

// RemoveSaved deletes every license set aside. Absent is not an error.
func RemoveSaved() error { return os.RemoveAll(savedDir()) }

// installed is what is in use now.
type installed struct {
	license string
	payload *Payload // nil when there is no license or it does not verify
	device  *Device
}

// readInstalled reads the license and device record in use. It fails when
// either is there and cannot be read: what cannot be read cannot be set aside,
// so nothing may be written over it.
func readInstalled() (installed, error) {
	var cur installed
	blob, err := Load()
	switch {
	case errors.Is(err, ErrNoLicense):
	case err != nil:
		return cur, fmt.Errorf("reading the installed license, which was left as it is: %w", err)
	default:
		cur.license = blob
		if p, err := Validate(blob); err == nil {
			cur.payload = p
		}
	}
	d, err := LoadDevice()
	switch {
	case err == nil:
		cur.device = &d
	case errors.Is(err, ErrNoDevice), errors.Is(err, errDeviceDamaged):
		// A damaged record refreshes nothing; redeeming again replaces it.
	default:
		return cur, fmt.Errorf("reading the saved device record, which was left as it is: %w", err)
	}
	// A saved copy of the license in use means an install stopped before its
	// last step, which removes that copy. Its device record is the newest: what
	// is in license.device is then the earlier seat's (set aside before) or this
	// seat's older token.
	if cur.license != "" {
		r, err := readSaved(savedRecord{License: cur.license}.id())
		if err != nil && !errors.Is(err, ErrNoSaved) {
			return cur, err
		}
		if r.Device != nil {
			cur.device = r.Device
		}
	}
	return cur, nil
}

// keepInstalled reports whether the license in use is better than the one
// about to replace it: it still serves, and it serves longer or grants
// something the new one does not. A license in its grace period has run out,
// so any license within its term replaces it. A trial never replaces a license
// that was paid for.
func keepInstalled(cur, next Status) bool {
	switch {
	case !cur.State.serving():
		return false
	case !next.State.serving():
		return true
	case cur.State == StateGrace && next.State == StateValid:
		return false
	case next.Payload.Trial() && !cur.Payload.Trial():
		return true
	}
	if cur.Payload.Expiry.After(next.Payload.Expiry) {
		return true
	}
	for _, c := range cur.Payload.Capabilities {
		if !next.Payload.Grants(Capability(c)) {
			return true
		}
	}
	return false
}

// installMode is what the caller asked for.
type installMode int

const (
	// keepBetter keeps a better license in use and sets the new one aside.
	keepBetter installMode = iota
	// replaceAny uses the new license whatever is in use: the user's choice.
	replaceAny
	// refreshSeat is keepBetter, except for the seat in use: there the
	// server's answer supersedes the installed license, also when the team's
	// plan now grants less, unless it ends sooner.
	refreshSeat
)

// Activate installs a license the user was given. Unless replace is set, a
// better license already in use is kept and the new one is set aside.
func Activate(blob string, replace bool) (*Outcome, error) {
	mode := keepBetter
	if replace {
		mode = replaceAny
	}
	return install(blob, nil, mode)
}

// Use puts a license that was set aside in use, whatever is in use now. The
// one it replaces is set aside in turn.
func Use(id string) (*Outcome, error) {
	r, err := readSaved(id)
	if err != nil {
		return nil, err
	}
	if r.License == "" {
		return nil, fmt.Errorf("license: only the device record of that seat is here; `agnt license refresh %s` fetches its license", id)
	}
	return install(r.License, nil, replaceAny)
}

// install decides between the license in use and a new one, and writes the
// result. The new license goes to licenses/ first, with its device record, and
// so does whatever is about to be replaced: a crash at any point leaves both
// licenses and both records on disk.
func install(blob string, dev *Device, mode installMode) (*Outcome, error) {
	blob = strings.TrimSpace(blob)
	next, err := Validate(blob)
	if err != nil {
		return nil, err
	}
	cur, err := readInstalled()
	if err != nil {
		return nil, err
	}
	same := cur.license == blob
	sameSeat := cur.payload != nil && next.SeatID != "" && cur.payload.SeatID == next.SeatID
	if dev == nil && cur.device != nil && cur.device.SeatID == next.SeatID {
		dev = cur.device // the seat's token stays with the seat
	}
	supersedes := mode == refreshSeat && sameSeat
	if supersedes && next.Expiry.Before(cur.payload.Expiry) {
		return nil, endsSooner(next, cur.payload)
	}
	at := now()
	out := &Outcome{Payload: next, Other: cur.payload}

	id, err := setAside(savedRecord{License: blob, Device: dev})
	if err != nil {
		return nil, fmt.Errorf("saving the new license: %w", err)
	}
	if !same && !supersedes && mode != replaceAny && cur.payload != nil && keepInstalled(Evaluate(cur.payload, at), Evaluate(next, at)) {
		out.SavedID = id
		if dev != nil && cur.device != nil && cur.device.SeatID == dev.SeatID {
			// The seat's older token, beside the license in use. The newest
			// one is the one the server keeps longest.
			if sameSeat {
				err = SaveDevice(*dev)
			} else {
				err = RemoveDevice()
			}
			if err != nil {
				return nil, fmt.Errorf("the new license is saved, but replacing the seat's older device record failed: %w", err)
			}
		}
		return out, nil
	}

	out.InUse = true
	if cur.license != "" && !same && !supersedes {
		r := savedRecord{License: cur.license}
		if cur.device != nil && cur.device.SeatID != next.SeatID && (cur.payload == nil || cur.payload.SeatID == cur.device.SeatID) {
			r.Device = cur.device
		}
		if out.SavedID, err = setAside(r); err != nil {
			return nil, fmt.Errorf("setting the installed license aside (it is still in use): %w", err)
		}
	} else {
		out.Other = nil
	}
	if dev == nil {
		if r, err := readSaved(id); err == nil {
			dev = r.Device // it was set aside with the license
		}
	}
	if err := keepDevice(cur, dev); err != nil {
		return nil, err
	}
	if err := Save(blob); err != nil {
		return nil, fmt.Errorf("saving the license: %w", err)
	}
	if dev != nil {
		err = SaveDevice(*dev)
	} else if cur.device != nil {
		err = RemoveDevice()
	}
	if err != nil {
		return nil, fmt.Errorf("license installed, but updating its device record failed: %w", err)
	}
	// In use now, so no longer set aside.
	if err := os.Remove(savedPath(id)); err != nil {
		return nil, fmt.Errorf("license installed, but its saved copy could not be removed: %w", err)
	}
	return out, nil
}

func endsSooner(next, have *Payload) error {
	return fmt.Errorf("license server sent a license ending %s, before the installed one (%s); keeping the installed one",
		next.Expiry.Format(time.DateOnly), have.Expiry.Format(time.DateOnly))
}

// keepDevice sets the device record in use aside on its own when it is about
// to be replaced and belongs to a seat other than the license beside it: older
// versions left it there when a hand-issued license was activated over a seat.
// The record of the license in use is set aside with that license instead.
func keepDevice(cur installed, dev *Device) error {
	d := cur.device
	if d == nil || dev != nil && dev.SeatID == d.SeatID {
		return nil
	}
	if cur.license != "" && (cur.payload == nil || cur.payload.SeatID == d.SeatID) {
		return nil
	}
	if _, err := setAside(savedRecord{Device: d}); err != nil {
		return fmt.Errorf("setting the device record of seat %s aside: %w", d.SeatID, err)
	}
	return nil
}

// dropSuperseded deletes the records of a seat that were set aside and that
// the license just fetched for it replaces: older ones, and a device record on
// its own. keep is the record holding the new license, when it was set aside.
func dropSuperseded(p *Payload, keep string) error {
	all, err := List()
	if err != nil {
		return err
	}
	for _, s := range all {
		old := s.Status.Payload
		// Without a payload it is a device record alone, or a license of the
		// seat that does not verify here.
		same := old != nil && old.SeatID == p.SeatID && !old.Expiry.After(p.Expiry) || old == nil && s.SeatID == p.SeatID
		if s.ID == keep || !same {
			continue
		}
		if err := os.Remove(savedPath(s.ID)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// checkWritable proves both directories install writes to take a file larger
// than any license. Redeem runs it before it spends a one-time code.
func checkWritable() error {
	probe := bytes.Repeat([]byte("agnt\n"), 4<<10)
	for _, dir := range []string{filepath.Dir(statePath()), savedDir()} {
		path := filepath.Join(dir, "license.check")
		if err := writeAtomic(path, probe); err != nil {
			return err
		}
		if err := os.Remove(path); err != nil {
			return err
		}
	}
	return nil
}
