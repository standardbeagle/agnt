//go:build !agntdev

package license

// DevKeyName names the dev key in license status and errors.
const DevKeyName = "dev"

// DevTrust reports whether this binary trusts the dev key. Release builds are
// built without the agntdev tag and never do; see devkey_on.go.
const DevTrust = false

// devTrustedKeys is empty in release builds.
func devTrustedKeys() []TrustedKey { return nil }
