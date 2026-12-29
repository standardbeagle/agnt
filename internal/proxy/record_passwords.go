package proxy

import "net/http"

// Password field values in browser telemetry.
//
// The injected tracking records what is typed into form fields (interaction
// `input` values). A password field's value is withheld by default. The
// operator can approve recording it for one proxy's dev app with
// `record-passwords true` in that proxy's .agnt.kdl block (test accounts on a
// local dev server). It covers typed values in recorded interactions only:
// page markup and the mutation log stay redacted (utils.js). Two limits apply
// whatever the config says:
//
//   - The page is told to record (window.__devtool_record_passwords) only
//     when it is served to a trusted caller and no public URL is bound to the
//     proxy, so any other page does not send the value at all.
//   - The proxy keeps a password value only from a trusted connection
//     (controlCallerTrusted) and only while the opt-in is in effect. A
//     visitor runs their own copy of the page, and a page can outlive the
//     moment a public URL is bound, so the browser's choice is not the
//     control: every password-marked event from any other connection is
//     redacted here, before it is logged or tracked.

// redactedPasswordValue replaces a password value the proxy does not keep.
// The same text utils.js uses, so a redaction reads the same wherever it
// happened.
const redactedPasswordValue = "[redacted]"

// RecordPasswords reports whether the operator enabled record-passwords for
// this proxy.
func (ps *ProxyServer) RecordPasswords() bool {
	return ps.recordPasswords
}

// recordPasswordsInEffect is the opt-in narrowed by the exposure posture: off
// while any public URL (a tunnel, a named tunnel, a configured public-url) is
// bound to the proxy.
func (ps *ProxyServer) recordPasswordsInEffect() bool {
	return ps.recordPasswords && ps.GetPublicURL() == ""
}

// recordPasswordsJS is the inline page-config script that tells the injected
// tracking to record password values, or "" when it must not. outbound is the
// reverse proxy's request; the caller is judged by the inbound one it carries,
// and a request without one gets nothing.
func (ps *ProxyServer) recordPasswordsJS(outbound *http.Request) string {
	if outbound == nil || !ps.recordPasswordsInEffect() {
		return ""
	}
	inbound, ok := outbound.Context().Value(inboundRequestKey{}).(*http.Request)
	if !ok || !ps.httpCallerTrusted(inbound) {
		return ""
	}
	return "window.__devtool_record_passwords=true;"
}

// keepPasswordValues reports whether password values this connection sends
// are kept.
func (c *wsConnState) keepPasswordValues() bool {
	return c.trusted && c.ps.recordPasswordsInEffect()
}

// redactPasswordValues drops the value and key of an interaction on a
// password field.
func (e *InteractionEvent) redactPasswordValues() {
	if !e.Password {
		return
	}
	if e.Value != "" {
		e.Value = redactedPasswordValue
	}
	if e.Key != nil {
		e.Key = &KeyboardInfo{Masked: true}
	}
}
