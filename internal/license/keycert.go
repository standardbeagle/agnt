package license

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"time"

	"github.com/hyperboloide/lk"
)

// The license service signs with a day-to-day key that this binary does not
// know. Each license carries that key's certificate (Payload.KeyCert): a short
// statement by the root of which key it is, how late a license from it may end
// and how long one may run. A new yearly key therefore needs no agnt release,
// and a stolen one mints nothing beyond its certificate.
//
// The text form is base64url(json) "." base64url(signature), without padding.
// The signature is ASN.1 DER ECDSA P-384 with SHA-384, by a root key, over a
// prefix naming the kind of statement followed by the exact json bytes. The
// prefix keeps one kind from being taken for another, or for a license.
// testdata/keycert_vectors.json pins the format for the service and the
// offline signing script.
//
// Rules for whoever signs:
//   - One certificate per key, never a second for the same public key: revoking
//     a serial leaves any other certificate of that key standing.
//   - A revocation notice names every key that was exposed, expired ones too: an
//     expired stolen key can still sign a license that vouches for others.
//   - A new rule that restricts needs a certificate with v 2. A new field in the
//     license itself restricts nothing on older copies, which ignore it.
const (
	keyCertPrefix = "agnt-key-cert-v1\n"
	maxKeyCert    = 2 << 10
)

// keyCert is a certificate's json. Every field is required, and an unknown one
// is refused: a new rule must come with a new v, or this binary would ignore it.
type keyCert struct {
	V        int    `json:"v"`
	Serial   string `json:"serial"`
	Name     string `json:"name"`
	Pub      string `json:"pub"`
	NotAfter string `json:"not_after"`
	MaxDays  int    `json:"max_days"`
}

var (
	serialPattern  = regexp.MustCompile(`^[0-9a-f]{16}$`)
	keyNamePattern = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)
)

// verifyKeyCert checks a certificate against the root keys and returns the key
// it vouches for, with its bounds.
func verifyKeyCert(text string) (TrustedKey, error) {
	var k TrustedKey
	raw, err := openStatement(text, keyCertPrefix, maxKeyCert)
	if errors.Is(err, ErrUnknownKey) {
		err = errors.Join(ErrNewerFormat, err) // a root this version lacks
	}
	if err != nil {
		return k, fmt.Errorf("key certificate: %w", err)
	}
	if k, err = readKeyCert(raw); err != nil {
		// The root signed it, so it is newer than this version.
		return k, errors.Join(ErrNewerFormat, err)
	}
	return k, nil
}

func readKeyCert(raw []byte) (TrustedKey, error) {
	var k TrustedKey
	var c keyCert
	if err := strictJSON(raw, &c, "v", "serial", "name", "pub", "not_after", "max_days"); err != nil {
		return k, fmt.Errorf("key certificate: %w", err)
	}
	day, dayErr := time.Parse(time.DateOnly, c.NotAfter)
	pub, pubErr := lk.PublicKeyFromB32String(c.Pub)
	switch {
	case c.V != 1:
		return k, fmt.Errorf("key certificate: version %d is not known to this version of agnt", c.V)
	case !serialPattern.MatchString(c.Serial):
		return k, errors.New("key certificate: bad serial")
	case !keyNamePattern.MatchString(c.Name) || c.Name == rootKeyName || c.Name == DevKeyName:
		return k, errors.New("key certificate: bad name")
	case dayErr != nil:
		return k, errors.New("key certificate: bad not_after")
	case c.MaxDays < 1 || c.MaxDays > maxCertDays:
		return k, fmt.Errorf("key certificate: max_days is %d; 1 to %d are possible", c.MaxDays, maxCertDays)
	case pubErr != nil || pub.ToB32String() != c.Pub:
		return k, errors.New("key certificate: bad public key")
	}
	return TrustedKey{Name: c.Name, Pub: pub, Serial: c.Serial,
		NotAfter: day.Add(24*time.Hour - time.Nanosecond), MaxTerm: time.Duration(c.MaxDays) * 24 * time.Hour}, nil
}

// openStatement returns the json of a statement a root key signed under prefix.
// Nothing of it is parsed before the signature holds.
func openStatement(text, prefix string, limit int) ([]byte, error) {
	if len(text) > limit {
		return nil, fmt.Errorf("longer than %d characters", limit)
	}
	body, tail, ok := strings.Cut(text, ".")
	if !ok || strings.ContainsAny(text, "\r\n") { // which the decoder would skip
		return nil, errors.New("not in the form json.signature")
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(body)
	if err != nil {
		return nil, errors.New("the json part is not base64url")
	}
	sig, err := base64.RawURLEncoding.Strict().DecodeString(tail)
	if err != nil {
		return nil, errors.New("the signature part is not base64url")
	}
	sum := sha512.Sum384(append([]byte(prefix), raw...))
	for _, k := range trustedKeys {
		if k.root() && ecdsa.VerifyASN1((*ecdsa.PublicKey)(k.Pub), sum[:], sig) {
			return raw, nil
		}
	}
	return nil, errors.Join(ErrUnknownKey, errors.New("no root key of this version signed it"))
}

// strictJSON decodes one object that has exactly the given fields, each once and
// spelled as given, and nothing after it.
func strictJSON(raw []byte, v any, fields ...string) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return errors.New("not a json object")
	}
	missing := map[string]bool{}
	for _, f := range fields {
		missing[f] = true
	}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return err
		}
		if name, ok := t.(string); !ok || !missing[name] {
			return fmt.Errorf("field %v is unknown, or there twice", t)
		} else {
			delete(missing, name)
		}
		var skip json.RawMessage
		if err := dec.Decode(&skip); err != nil {
			return err
		}
	}
	if _, err := dec.Token(); err != nil {
		return err
	}
	if _, err := dec.Token(); err != io.EOF {
		return errors.New("something follows the json object")
	}
	if len(missing) > 0 {
		return errors.New("a field is missing")
	}
	return json.Unmarshal(raw, v)
}
