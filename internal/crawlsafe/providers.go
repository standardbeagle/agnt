// Package crawlsafe evaluates the passive and active crawl safety checks.
// The caller supplies project-scoped observations and owns all network I/O.
package crawlsafe

import (
	"regexp"
	"strings"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/mocks"
)

type Class string

const (
	Test      Class = "test"
	Live      Class = "live"
	MockToken Class = "mock-token"
	Unknown   Class = "unknown"
)

type Provider struct {
	Name           string
	CredentialVars []string
	Classify       func(string) Class
	LiveRe         *regexp.Regexp
	testPrefix     *regexp.Regexp
	BaseURLVars    []string
	Doc            string
}

type Table map[string]Provider

// ProviderTable binds the documented shapes to this project's token and
// variable names. Only application settings provide routing evidence.
func ProviderTable(cfg *config.AgntConfig) Table {
	table := Table{}
	add := func(name, credentials, base, test, doc string) {
		p := Provider{Name: name, CredentialVars: strings.Fields(credentials), LiveRe: mocks.LiveKeyPattern(name), Doc: doc}
		var token string
		if cfg.Mocks != nil {
			if svc := cfg.Mocks.Services[name]; svc != nil {
				token = svc.Token
			}
		}
		urls := strings.Fields(base)
		if c := cfg.Crawl; c != nil {
			if v := c.Credentials[name]; len(v) > 0 {
				p.CredentialVars = v
			}
			if v := c.BaseURLEnv[name]; len(v) > 0 {
				urls = append(urls, v...)
			}
		}
		p.BaseURLVars = urls
		var safe *regexp.Regexp
		if test != "" {
			safe = regexp.MustCompile(test)
			// Postmark uses a fixed sentinel, with no prefix to retain.
			if name != "postmark" {
				p.testPrefix = safe
			}
		}
		p.Classify = func(v string) Class {
			switch {
			case token != "" && v == token:
				return MockToken
			case p.LiveRe != nil && p.LiveRe.MatchString(v):
				return Live
			case safe != nil && safe.MatchString(v):
				return Test
			default:
				return Unknown
			}
		}
		table[name] = p
	}
	add("stripe", "STRIPE_SECRET_KEY STRIPE_API_KEY", "", `^(sk|rk)_test_`, "https://docs.stripe.com/keys")
	add("paypal", "PAYPAL_CLIENT_ID PAYPAL_CLIENT_SECRET O_AUTH_CLIENT_ID O_AUTH_CLIENT_SECRET", "", "", "https://developer.paypal.com/api/rest/authentication/")
	add("square", "SQUARE_TOKEN SQUARE_ACCESS_TOKEN", "", "", "https://developer.squareup.com/docs/build-basics/access-tokens")
	add("adyen", "ADYEN_API_KEY", "", "", "https://docs.adyen.com/development-resources/api-credentials/")
	add("braintree", "BRAINTREE_MERCHANT_ID BRAINTREE_PUBLIC_KEY BRAINTREE_PRIVATE_KEY", "", "", "https://developer.paypal.com/braintree/docs/reference/control-panel/important-gateway-credentials")
	add("mollie", "MOLLIE_API_KEY", "", `^test_`, "https://docs.mollie.com/reference/authentication")
	add("paddle", "PADDLE_API_KEY", "", `^pdl_sdbx_apikey_`, "https://developer.paddle.com/api-reference/about/authentication")
	add("postmark", "POSTMARK_SERVER_TOKEN POSTMARK_API_TOKEN", "", `^POSTMARK_API_TEST$`, "https://postmarkapp.com/developer/api/overview")
	add("sendgrid", "SENDGRID_API_KEY", "", "", "https://www.twilio.com/docs/sendgrid/ui/account-and-settings/api-keys")
	add("resend", "RESEND_API_KEY", "RESEND_BASE_URL RESEND_API_URL", "", "https://resend.com/docs/api-reference/introduction")
	add("mailgun", "MAILGUN_API_KEY MG_API_KEY", "", "", "https://documentation.mailgun.com/docs/mailgun/api-reference/openapi-3/ci-authentication/")
	add("ses", "AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN", "AWS_ENDPOINT_URL_SESV2 AWS_ENDPOINT_URL", "", "https://docs.aws.amazon.com/sdkref/latest/guide/feature-ss-endpoints.html")
	add("twilio", "TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_API_KEY TWILIO_API_SECRET", "", "", "https://www.twilio.com/docs/iam/test-credentials")
	return table
}
