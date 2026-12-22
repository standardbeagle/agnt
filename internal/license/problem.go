package license

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// Every refusal says what is really wrong and what to do about it. The
// sentences are here, so the tools, the commands and the daemon say the same.

// ErrNewerFormat is wrapped by the error for a license signed in a way this
// version of agnt does not know: a certificate it cannot verify or read.
var ErrNewerFormat = errors.New("signed in a way this version of agnt does not know")

// ClockError is the error for a license issued after now: the license is
// fine, and this computer's clock is behind.
type ClockError struct{ Issued, Now time.Time }

func (e *ClockError) Error() string {
	return fmt.Sprintf("the license was issued in the future (%s; this computer's clock says %s)",
		e.Issued.UTC().Format(time.DateTime), e.Now.UTC().Format(time.DateTime))
}

// Explain says why a license cannot be used and what fixes it, for the error
// of Validate, Activate or Use. It is one or more sentences without the final
// period.
func Explain(err error) string {
	var clock *ClockError
	var revoked *RevokedError
	switch {
	case errors.As(err, &clock):
		return fmt.Sprintf("this computer's clock looks wrong: it says %s, and the license was issued on %s. Set the clock and try again; nothing is wrong with the license",
			clock.Now.UTC().Format(time.DateOnly), clock.Issued.UTC().Format(time.DateOnly))
	case errors.As(err, &revoked):
		return revoked.Error()
	case errors.Is(err, ErrFormerRoot):
		return "it was made for earlier versions of agnt, and this version no longer accepts it. Nothing was deleted, your saved work stays readable, and the version you had still works with it. For a new license, " + support()
	case errors.Is(err, ErrNewerFormat):
		return "it was signed in a way this version of agnt does not know. Upgrade agnt and try again; if agnt is up to date, the text was damaged in copying"
	case errors.Is(err, ErrUnknownKey):
		return "it was damaged in copying, or signed with a key this version of agnt does not accept. Copy it again in one piece; if that does not help, upgrade agnt, or ask whoever gave you the license for a new one and install it with `agnt activate <file>`"
	}
	// What is left is a text that is no license, or one that breaks a rule.
	detail := strings.TrimPrefix(strings.ReplaceAll(err.Error(), "\n", ": "), ErrInvalidLicense.Error()+": ")
	return "it is damaged or not an agnt license (" + detail + "). Copy it again in one piece, or ask whoever gave you the license for a new one and install it with `agnt activate <file>`"
}

// supportAddress is SupportAddress; tests set it.
var supportAddress = SupportAddress

func support() string {
	if supportAddress == "" {
		return "ask whoever gave you this one"
	}
	return "write to " + supportAddress
}

// Where to try or buy agnt Pro. Shown only once SalesOpen is on: until then
// these pages do not exist.
const (
	trialURL   = DefaultServer + "/trial"
	pricingURL = DefaultServer + "/pricing"
)

// salesOpen is SalesOpen; tests turn it on.
var salesOpen = SalesOpen

// getHint says where to try or buy Pro, with a leading space, or nothing before
// sales open.
func getHint() string {
	if !salesOpen {
		return ""
	}
	return " Try agnt Pro free: " + trialURL + ". Plans: " + pricingURL
}

// buyHint is getHint for someone who has had a license already.
func buyHint() string {
	if !salesOpen {
		return ""
	}
	return " Plans: " + pricingURL
}

// GetLicense says how to install a license when none is.
func GetLicense() string {
	return "Run `agnt license redeem <code>` with the code from your claim link, or `agnt activate <key or file>` with a license you were given." + getHint()
}

// Renew says how the holder of a license that ends or has ended gets the next.
func Renew(p *Payload) string {
	switch {
	case p.Trial():
		return "If you have bought agnt Pro, install that license with the link in your mail." + buyHint()
	case p.SeatID == "":
		return "Renew and run `agnt activate <key>`." + buyHint()
	case refreshable(p.SeatID):
		return "If your team renewed, run `agnt license refresh`."
	}
	return "If your team renewed, ask your team's admin for a new license file from the team page, and run `agnt activate <file>`."
}

// refreshable reports whether this machine has the seat's device record, and so
// can fetch its next license. One that cannot be read counts: refresh then says
// what is wrong with it.
func refreshable(seat string) bool {
	if seat == "" {
		return false
	}
	if _, err := os.Stat(seatPath(seat)); err == nil {
		return true
	}
	// An older version's record that is damaged could be any seat's: not this one's.
	d, err := readDevice(devicePath())
	return err == nil && d.SeatID == seat
}

// How long before its end a license says so while everything still works.
const (
	earlySeatDays  = 10
	earlyTrialDays = 3
	// earlyEvery is how often one agnt process repeats it.
	earlyEvery = 24 * time.Hour
)

// EndsSoon is the notice for a seat license or a trial about to end, or "".
// Seats renew with a command that needs the network, so it comes in time to run
// it before a trip.
func EndsSoon(s Status) string {
	p := s.Payload
	if s.State != StateValid || p == nil || p.SeatID == "" && !p.Trial() {
		return ""
	}
	on := p.Expiry.UTC().Format(time.DateOnly)
	switch {
	case p.Trial():
		if s.DaysLeft > earlyTrialDays {
			return ""
		}
		return fmt.Sprintf("your free trial ends on %s.%s", on, buyHint())
	case s.DaysLeft > earlySeatDays:
		return ""
	case refreshable(p.SeatID):
		return fmt.Sprintf("your seat license ends on %s. Run `agnt license refresh` before you go offline for longer.", on)
	}
	return fmt.Sprintf("your seat license ends on %s. Ask your team's admin for a new license file from the team page.", on)
}
