package license

import (
	"errors"

	"github.com/hyperboloide/lk"
)

// formerRootB32 is the public key that signed licenses for the releases before the root was replaced.
// It is here to name that case in a message and is never trusted: it is not in
// trustedKeys, so a license or a certificate it signed grants nothing.
const formerRootB32 = "ASJUTVINRZL55CW3LXFXYWFVVWWVR7XBTG2QSOX47BN7BCXT2CDLDEGUMN2KWQLSNEPMXMOEVQKFA5L56E3F6LCYTDV2QUNG4AUJZC7Q6FCSR4MTJX5ZFRTORXTVKZW6YF4D2EEJC3VZEWQRSQGN4MXD6VUQ===="

// ErrFormerRoot is wrapped by the error for a license made for those versions.
var ErrFormerRoot = errors.New("signed with the key of earlier versions of agnt")

// formerRoot is the parsed key; tests swap it.
var formerRoot = func() *lk.PublicKey {
	k, err := lk.PublicKeyFromB32String(formerRootB32)
	if err != nil {
		panic("license: the former root key is invalid: " + err.Error())
	}
	return k
}()
