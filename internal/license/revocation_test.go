package license

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/hyperboloide/lk"
)

// revokeFixture is a root with two service keys, as after a key was withdrawn:
// a is the withdrawn one, b the one in use since.
type revokeFixture struct {
	t    *testing.T
	root string
	a, b serviceKey
	at   time.Time
}

func newRevokeFixture(t *testing.T) *revokeFixture {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	at := time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC)
	pinNow(t, at)
	root, pub := keypair(t)
	t.Cleanup(SetVerifyKeyForTest(pub))
	end := at.Add(500 * 24 * time.Hour)
	return &revokeFixture{t: t, root: root, at: at,
		a: certify(t, root, "online-2027", "00000000000000aa", end, 400),
		b: certify(t, root, "standby-2027", "00000000000000bb", end, 400)}
}

func (f *revokeFixture) notice(number int, serials ...string) string {
	f.t.Helper()
	list, _ := json.Marshal(serials)
	return signStatement(f.t, f.root, noticePrefix, fmt.Sprintf(`{"v":1,"number":%d,"serials":%s}`, number, list))
}

// mint signs a license that runs days from now; notice and keep go into it when
// they are not empty.
func (f *revokeFixture) mint(k serviceKey, seat string, days int, notice string, keep ...string) string {
	f.t.Helper()
	p := &Payload{Email: "dev@example.com", Plan: "team", SeatID: seat, KeyCert: k.cert, Capabilities: []string{string(CapWholeSite)},
		IssuedAt: f.at.Add(-time.Hour), Expiry: f.at.Add(time.Duration(days) * 24 * time.Hour)}
	if notice != "" {
		p.Revocations, _ = json.Marshal(notice)
	}
	if len(keep) > 0 {
		p.Keep, _ = json.Marshal(keep)
	}
	blob, err := Mint(k.priv, p)
	if err != nil {
		f.t.Fatal(err)
	}
	return blob
}

// release makes the running agnt one that was built with this notice and list.
func (f *revokeFixture) release(noticeText, list string) {
	f.t.Helper()
	n, keep, err := parseBuiltIn(noticeText, list)
	if err != nil {
		f.t.Fatal(err)
	}
	prev := builtIn
	builtIn.notice, builtIn.keep = n, keep
	f.t.Cleanup(func() { builtIn = prev })
}

func (f *revokeFixture) works(blob, why string) {
	f.t.Helper()
	if _, err := Validate(blob); err != nil {
		f.t.Fatalf("%s: %v", why, err)
	}
}

func (f *revokeFixture) refused(blob, why string) *RevokedError {
	f.t.Helper()
	_, err := Validate(blob)
	var revoked *RevokedError
	if !errors.As(err, &revoked) || !errors.Is(err, ErrInvalidLicense) || !errors.Is(err, ErrKeyRevoked) {
		f.t.Fatalf("%s: want a withdrawn-key refusal, got %v", why, err)
	}
	return revoked
}

// A customer without internet, over the withdrawal of a key. Nothing here talks
// to a server.
func TestRevocation_WithoutInternet(t *testing.T) {
	f := newRevokeFixture(t)
	listed, missed := f.mint(f.a, "seat_1", 300, ""), f.mint(f.a, "seat_2", 300, "")
	f.works(listed, "an older release refuses nothing")
	f.works(missed, "an older release refuses nothing")

	// The new release carries the notice and the list.
	f.release(f.notice(1, f.a.serial), "serial "+f.a.serial+" 1\n"+licenseHash(listed)+"\n")
	f.works(listed, "a listed license")
	f.works(f.mint(f.b, "seat_3", 300, ""), "a license of the key in use")
	if err := Save(missed); err != nil {
		t.Fatal(err)
	}
	if r := f.refused(missed, "a license the list missed"); r.Refreshable || !strings.Contains(r.Error(), "agnt activate <file>") || strings.Contains(r.Error(), "refresh") {
		t.Fatalf("without a device record the way out is a new file: %v", r)
	}
	_, err := NewManager().Check(CapWholeSite)
	if err == nil || !strings.Contains(err.Error(), "agnt activate <file>") {
		t.Fatalf("the gate does not name the way out: %v", err)
	}

	// The admin's new file replaces it, although the old one no longer verifies.
	next := f.mint(f.b, "seat_2", 200, "")
	out, err := Activate(next, false)
	if err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	if _, err := NewManager().Check(CapWholeSite); err != nil {
		t.Fatal(err)
	}
}

// With a device record the refusal names refresh, and refresh works.
func TestRevocation_RefreshReplacesTheLicense(t *testing.T) {
	f := newRevokeFixture(t)
	old, next := f.mint(f.a, "seat_1", 300, ""), f.mint(f.b, "seat_1", 200, "")
	in := &installFixture{t: t, at: f.at}
	srv, sent := in.serve(&next, "")
	for _, d := range []Device{{Server: srv.URL, Token: "tok_1", SeatID: "seat_1"}, {Server: srv.URL, Token: "tok_later", SeatID: "seat_later"}} {
		if err := SaveDevice(d); err != nil {
			t.Fatal(err)
		}
	}
	if err := Save(old); err != nil {
		t.Fatal(err)
	}
	f.release(f.notice(1, f.a.serial), "serial "+f.a.serial+" none\n")
	if r := f.refused(old, "unlisted"); !r.Refreshable || !strings.Contains(r.Error(), "agnt license refresh") {
		t.Fatalf("got %v", r)
	}
	out, err := Refresh(context.Background(), srv.Client(), "")
	if err != nil || !out.InUse || *sent != "tok_1" {
		t.Fatalf("%+v, token %q, %v", out, *sent, err)
	}

	// The same for one that is only saved, by its id.
	id, err := setAside(old)
	if err != nil {
		t.Fatal(err)
	}
	*sent = ""
	if _, err := Refresh(context.Background(), srv.Client(), id); err != nil || *sent != "tok_1" {
		t.Fatalf("token %q, %v", *sent, err)
	}

	// Deactivating a withdrawn license removes its seat's token too, when no
	// other license of the seat is saved.
	if err := removeFile(savedPath(id)); err != nil {
		t.Fatal(err)
	}
	if err := Save(old); err != nil {
		t.Fatal(err)
	}
	if err := Deactivate(false); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadDevice("seat_1"); !errors.Is(err, ErrNoDevice) {
		t.Fatalf("the token is still here: %v", err)
	}
}

// A new license brings the notice, and the list of the seat's older licenses.
func TestRevocation_ANewLicenseBringsTheNotice(t *testing.T) {
	f := newRevokeFixture(t)
	mine, forged := f.mint(f.a, "seat_1", 100, ""), f.mint(f.a, "seat_9", 300, "")
	if err := Save(mine); err != nil {
		t.Fatal(err)
	}
	next := f.mint(f.b, "seat_1", 200, f.notice(3, f.a.serial), licenseHash(mine))
	if out, err := Activate(next, false); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	f.refused(forged, "after the notice")
	f.works(mine, "the seat's own older license")
	if _, err := Activate(forged, true); !errors.Is(err, ErrKeyRevoked) {
		t.Fatalf("activating it: %v", err)
	}

	// Deactivating forgets the licenses, not the notice or the list.
	if err := Deactivate(true); err != nil {
		t.Fatal(err)
	}
	f.refused(forged, "after deactivate")
	f.works(mine, "after deactivate")

	// An earlier notice does not undo a later one.
	if _, err := Activate(f.mint(f.b, "seat_1", 201, f.notice(2, "00000000000000cc")), true); err != nil {
		t.Fatal(err)
	}
	f.refused(forged, "after an earlier notice")
}

// The notice is learned also when the license that brings it is only saved.
func TestRevocation_LearnedFromALicenseSetAside(t *testing.T) {
	f := newRevokeFixture(t)
	if err := Save(f.mint(f.b, "", 390, "")); err != nil {
		t.Fatal(err)
	}
	out, err := Activate(f.mint(f.b, "seat_1", 10, f.notice(1, f.b.serial, f.a.serial)), false)
	if err == nil || out != nil {
		t.Fatalf("a license whose own notice withdraws its key was taken: %+v", out)
	}
	out, err = Activate(f.mint(f.b, "seat_1", 10, f.notice(1, f.a.serial)), false)
	if err != nil || out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	f.refused(f.mint(f.a, "seat_9", 300, ""), "after the notice")
}

// The list counts only from a license whose own key stands.
func TestRevocation_AWithdrawnKeyCannotVouch(t *testing.T) {
	f := newRevokeFixture(t)
	forged := f.mint(f.a, "seat_9", 300, "")
	voucher := f.mint(f.a, "seat_9", 300, "", licenseHash(forged))
	if err := Save(voucher); err != nil {
		t.Fatal(err)
	}
	f.release(f.notice(1, f.a.serial), "serial "+f.a.serial+" 1\n"+licenseHash(voucher)+"\n")
	f.works(voucher, "listed by the release")
	if _, err := Activate(voucher, true); err != nil {
		t.Fatal(err)
	}
	f.refused(forged, "vouched for by a withdrawn key")
}

// A key that is withdrawn later stops vouching for what it vouched for before.
func TestRevocation_AVouchingKeyIsWithdrawnLater(t *testing.T) {
	f := newRevokeFixture(t)
	forged := f.mint(f.a, "seat_9", 300, "")
	if _, err := Activate(f.mint(f.b, "seat_1", 100, f.notice(1, f.a.serial), licenseHash(forged)), false); err != nil {
		t.Fatal(err)
	}
	f.works(forged, "vouched for by a key that stands")
	c := certify(t, f.root, "standby-2028", "00000000000000cc", f.at.Add(500*24*time.Hour), 400)
	if _, err := Activate(f.mint(c, "seat_1", 200, f.notice(2, f.a.serial, f.b.serial)), true); err != nil {
		t.Fatal(err)
	}
	f.refused(forged, "vouched for by a withdrawn key")
}

// Whatever is wrong with the file or with what a license carries, someone who
// paid is not locked out.
func TestRevocation_DamageLocksNobodyOut(t *testing.T) {
	f := newRevokeFixture(t)
	mine, forged := f.mint(f.a, "seat_1", 100, ""), f.mint(f.a, "seat_9", 300, "")
	next := f.mint(f.b, "seat_1", 200, f.notice(1, f.a.serial), licenseHash(mine))
	if _, err := Activate(next, false); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"missing": "", "not json": "{", "other json": `[1]`, "a notice nobody signed": `{"notice":"AAAA.AAAA","keep":["x"]}`,
		"too large": strings.Repeat(" ", maxRevocations+1),
	} {
		if err := os.Remove(revocationsPath()); err != nil {
			t.Fatal(err)
		}
		if content != "" {
			if err := writeAtomic(revocationsPath(), []byte(content)); err != nil {
				t.Fatal(err)
			}
		}
		f.works(next, name)
		f.works(mine, name+": the older license, vouched for by the one in use")
		f.refused(forged, name+": the license in use brings the notice again")
		if err := writeAtomic(revocationsPath(), []byte("{}")); err != nil {
			t.Fatal(err)
		}
	}

	priv, err := lk.PrivateKeyFromB32String(f.b.priv)
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{
		`"revocations":7`, `"revocations":"nonsense"`, `"revocations":{"v":1}`, `"revocations":"` + strings.Repeat("A", maxNotice+1) + `"`,
		`"keep":"x"`, `"keep":[1]`, `"keep":["x"]`, `"revocations":null,"keep":null`,
	} {
		data := `{"email":"a@example.com","seat_id":"seat_1","key_cert":"` + f.b.cert + `","issued_at":"2027-03-01T00:00:00Z","expiry":"2027-12-01T00:00:00Z",` + field + `}`
		lic, err := lk.NewLicense(priv, []byte(data))
		if err != nil {
			t.Fatal(err)
		}
		blob, err := lic.ToB32String()
		if err != nil {
			t.Fatal(err)
		}
		f.works(blob, field[:min(len(field), 40)])
	}
}

// An install that stopped before it wrote revocations.json: the license it left
// brings the news, and what it vouches for outlives it.
func TestRevocation_TheFileIsOlderThanTheLicense(t *testing.T) {
	f := newRevokeFixture(t)
	mine, forged := f.mint(f.a, "seat_1", 100, ""), f.mint(f.a, "seat_9", 300, "")
	if _, err := Activate(mine, false); err != nil { // writes an empty memory
		t.Fatal(err)
	}
	if err := Save(f.mint(f.b, "seat_1", 200, f.notice(1, f.a.serial), licenseHash(mine))); err != nil {
		t.Fatal(err)
	}
	f.refused(forged, "the license in use brings the notice")
	f.works(mine, "the license in use vouches for it")
	if _, err := Activate(f.mint(f.b, "seat_2", 390, ""), false); err != nil {
		t.Fatal(err)
	}
	if err := Deactivate(true); err != nil {
		t.Fatal(err)
	}
	f.refused(forged, "with every license gone")
	f.works(mine, "with every license gone")
}

func TestRevocation_RemembersABoundedList(t *testing.T) {
	f := newRevokeFixture(t)
	r := loadRevocations()
	learn := func(blob string) {
		t.Helper()
		p, k, err := openLicense(blob)
		if err != nil {
			t.Fatal(err)
		}
		r.learn(blob, p, k)
	}
	for i := range maxVouchers + 5 {
		learn(f.mint(f.b, "seat_1", 100, "", licenseHash(fmt.Sprint(i))))
	}
	// One list that repeats earlier ones replaces them.
	learn(f.mint(f.b, "seat_1", 100, "", licenseHash("20"), licenseHash("21"), licenseHash("new")))
	if err := r.save(); err != nil {
		t.Fatal(err)
	}
	got := loadRevocations()
	if len(got.vouchers) != maxVouchers || !got.keeps(licenseHash("new")) || !got.keeps(licenseHash("20")) || got.keeps(licenseHash("0")) {
		t.Fatalf("%d licenses remembered", len(got.vouchers))
	}
	if maxVouchers*(maxLicenseText+8)+maxNotice > maxRevocations {
		t.Fatal("a full file would not be read back")
	}
}

// A release with a withdrawn key and without its licenses must not start.
func TestParseBuiltIn(t *testing.T) {
	f := newRevokeFixture(t)
	n := f.notice(1, f.a.serial, f.b.serial)
	h1, h2 := licenseHash("1"), licenseHash("2")
	a, b := "serial "+f.a.serial, "serial "+f.b.serial
	if _, keep, err := parseBuiltIn("# c\n"+n+"\n", "# c\n"+a+" 2\n"+h1+"\n"+h2+"\n\n"+b+" none\n"); err != nil || len(keep) != 2 {
		t.Fatalf("%d hashes, %v", len(keep), err)
	}
	if got, keep, err := parseBuiltIn("# nothing\n", ""); err != nil || got.number != 0 || len(keep) != 0 {
		t.Fatalf("empty: %v", err)
	}
	for why, c := range map[string][2]string{
		"no list at all":          {n, ""},
		"one serial not listed":   {n, a + " 1\n" + h1},
		"count 0":                 {n, a + " 0\n" + b + " none"},
		"a list cut short":        {n, b + " none\n" + a + " 2\n" + h1},
		"cut short in the middle": {n, a + " 2\n" + h1 + "\n" + b + " none"},
		"one hash too many":       {n, a + " 1\n" + h1 + "\n" + h2 + "\n" + b + " none"},
		"a hash twice":            {n, a + " 2\n" + h1 + "\n" + h1 + "\n" + b + " none"},
		"not a hash":              {n, a + " 1\nxyz\n" + b + " none"},
		"a list without a notice": {"", a + " 1\n" + h1},
		"a hash without a serial": {n, h1},
		"a notice nobody signed":  {"AAAA.AAAA", ""},
		"two notices":             {n + "\n" + n, a + " none\n" + b + " none"},
	} {
		if _, _, err := parseBuiltIn(c[0], c[1]); err == nil {
			t.Errorf("accepted: %s", why)
		}
	}
}

func TestLicenseHashIgnoresLineBreaks(t *testing.T) {
	if licenseHash("ABCDEF==\n") != licenseHash("ABC\r\nDEF==") {
		t.Fatal("a wrapped file is another license")
	}
}

// testdata/revocation_vectors.json holds this package, the license service and
// the offline signing script to the same notice format and license hash.
func TestRevocationVectors(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	var certs struct {
		Root string `json:"test_root_public_key_b32"`
	}
	var v struct {
		Prefix   string
		Clock    time.Time
		Accepted struct{ Notice string }
		Refused  []struct{ Why, Notice string }
		Hash     struct{ Blob, SHA256 string } `json:"license_hash"`
		License  struct{ Blob string }
	}
	for path, into := range map[string]any{"testdata/keycert_vectors.json": &certs, "testdata/revocation_vectors.json": &v} {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, into); err != nil {
			t.Fatal(err)
		}
	}
	root, err := lk.PublicKeyFromB32String(certs.Root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(SetVerifyKeyForTest(root))
	pinNow(t, v.Clock)
	n, err := verifyNotice(v.Accepted.Notice)
	if err != nil || n.number != 2 || len(n.serials) != 2 || !n.serials["ffeeddccbbaa9988"] || v.Prefix != noticePrefix {
		t.Fatalf("%+v, %v", n, err)
	}
	for _, r := range v.Refused {
		if _, err := verifyNotice(r.Notice); err == nil {
			t.Errorf("accepted: %s", r.Why)
		}
	}
	if licenseHash(v.Hash.Blob) != v.Hash.SHA256 {
		t.Fatal("the license hash differs from the service's")
	}
	p, _, err := verifySigned(v.License.Blob)
	if err != nil {
		t.Fatal(err)
	}
	if n, keep := carried(p); n.number != 2 || len(keep) != 1 || keep[0] != v.Hash.SHA256 {
		t.Fatalf("carried: notice %d, keep %v", n.number, keep)
	}
}

// The user is told that the license in use was withdrawn, and how to renew it.
func TestRevocation_TellsThatAnotherSeatWasWithdrawn(t *testing.T) {
	f := newRevokeFixture(t)
	if err := SaveDevice(Device{Server: "https://x.example", Token: "t", SeatID: "seat_1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Activate(f.mint(f.a, "seat_1", 300, ""), false); err != nil {
		t.Fatal(err)
	}
	out, err := Activate(f.mint(f.b, "seat_2", 30, f.notice(1, f.a.serial)), false)
	if err != nil || out.Withdrawn == nil || !strings.Contains(out.Withdrawn.Error(), "agnt license refresh seat_1") {
		t.Fatalf("%+v, %v", out, err)
	}
}

// A license that was handed out by hand has no team admin to ask.
func TestRevokedError_WithoutASeat(t *testing.T) {
	got := (&RevokedError{}).Error()
	if strings.Contains(got, "team") || !strings.Contains(got, "whoever gave you the license") {
		t.Fatal(got)
	}
}

// Refreshing a saved license by its id: when the answer withdraws that license,
// its later end is no reason to refuse the answer.
func TestRefresh_TheAnswerWithdrawsTheSavedLicense(t *testing.T) {
	f := newRevokeFixture(t)
	next := f.mint(f.b, "seat_1", 100, f.notice(1, f.a.serial))
	in := &installFixture{t: t, at: f.at}
	srv, _ := in.serve(&next, "")
	if err := SaveDevice(Device{Server: srv.URL, Token: "t", SeatID: "seat_1"}); err != nil {
		t.Fatal(err)
	}
	id, err := setAside(f.mint(f.a, "seat_1", 300, ""))
	if err != nil {
		t.Fatal(err)
	}
	if out, err := Refresh(context.Background(), srv.Client(), id); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
}

// The server's answer ends sooner than the installed license, which works only
// because the answer lists it. The answer is not kept, so what it says must be.
func TestRevocation_ARefusedRefreshStillVouches(t *testing.T) {
	f := newRevokeFixture(t)
	old := f.mint(f.a, "seat_1", 300, "")
	next := f.mint(f.b, "seat_1", 200, f.notice(1, f.a.serial), licenseHash(old))
	srv, _ := (&installFixture{t: t, at: f.at}).serve(&next, "")
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok_1", SeatID: "seat_1"}); err != nil {
		t.Fatal(err)
	}
	if err := Save(old); err != nil {
		t.Fatal(err)
	}
	f.release(f.notice(1, f.a.serial), "serial "+f.a.serial+" none\n")
	f.refused(old, "premise: the release does not list it")
	if _, err := Refresh(context.Background(), srv.Client(), ""); err == nil || !strings.Contains(err.Error(), "keeping the installed one") {
		t.Fatalf("want the longer license kept, got %v", err)
	}
	if _, err := NewManager().Check(CapWholeSite); err != nil {
		t.Fatalf("the license refresh kept does not work: %v", err)
	}
}

// Deactivating the only license that brought a notice does not forget it.
func TestRevocation_DeactivateRemembers(t *testing.T) {
	f := newRevokeFixture(t)
	mine, forged := f.mint(f.a, "seat_1", 100, ""), f.mint(f.a, "seat_9", 300, "")
	if err := Save(f.mint(f.b, "seat_1", 200, f.notice(1, f.a.serial), licenseHash(mine))); err != nil {
		t.Fatal(err)
	}
	f.refused(forged, "premise: the license in use brings the notice")
	if err := Deactivate(false); err != nil {
		t.Fatal(err)
	}
	f.refused(forged, "after deactivate")
	f.works(mine, "after deactivate")
}

// Licenses without a seat are not the same license.
func TestRevocation_TellsThatALicenseWithoutASeatWasWithdrawn(t *testing.T) {
	f := newRevokeFixture(t)
	if _, err := Activate(f.mint(f.a, "", 300, ""), false); err != nil {
		t.Fatal(err)
	}
	out, err := Activate(f.mint(f.b, "", 30, f.notice(1, f.a.serial)), false)
	if err != nil || out.Withdrawn == nil {
		t.Fatalf("%+v, %v", out, err)
	}
}

// Lists of a withdrawn key take no room from those that count.
func TestRevocation_AWithdrawnListTakesNoRoom(t *testing.T) {
	f := newRevokeFixture(t)
	r := loadRevocations()
	learn := func(blob string) {
		t.Helper()
		p, k, err := openLicense(blob)
		if err != nil {
			t.Fatal(err)
		}
		r.learn(blob, p, k)
	}
	learn(f.mint(f.b, "seat_1", 100, f.notice(1, f.a.serial), licenseHash("mine")))
	for i := range maxVouchers {
		learn(f.mint(f.a, "seat_1", 100, "", licenseHash(fmt.Sprint(i))))
	}
	if err := r.save(); err != nil {
		t.Fatal(err)
	}
	if !loadRevocations().keeps(licenseHash("mine")) {
		t.Fatal("lists of a withdrawn key pushed out the one that counts")
	}
}
