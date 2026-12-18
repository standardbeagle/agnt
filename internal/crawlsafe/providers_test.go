package crawlsafe

import (
	"slices"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/mocks"
)

func TestProviderTable(t *testing.T) {
	table := ProviderTable(&config.AgntConfig{})
	if len(table) != 13 || !slices.Equal(config.CrawlProviders(), mocks.Names()) {
		t.Fatal(mocks.Names())
	}
	for _, n := range mocks.Names() {
		p := table[n]
		if p.Name != n || len(p.CredentialVars) == 0 || !strings.HasPrefix(p.Doc, "https://") || slices.Contains(p.BaseURLVars, "AGNT_MOCK_"+strings.ToUpper(n)+"_URL") {
			t.Fatal(n)
		}
		if p.Classify("SG."+strings.Repeat("a", 3)) != "unknown" || p.Classify("") != "unknown" {
			t.Fatal(n)
		}
		if n != "stripe" && n != "mollie" && n != "paddle" && p.LiveRe != nil {
			t.Fatal(n)
		}
	}
	suffix := strings.Repeat("a", 8)
	for _, c := range [][3]string{
		{"stripe", "sk_test_" + suffix, "test"},
		{"stripe", "rk_test_" + suffix, "test"},
		{"stripe", "pk_test_" + suffix, "unknown"},
		{"stripe", "sk_live_" + suffix, "live"},
		{"stripe", "rk_live_" + suffix, "live"},
		{"stripe", "pk_live_" + suffix, "live"},
		{"stripe", "x sk_live_" + suffix, "live"},
		{"stripe", "x sk_test_" + suffix, "unknown"},
		{"mollie", "test_" + strings.Repeat("x", 30), "test"},
		{"mollie", "live_" + strings.Repeat("x", 30), "live"}, {"mollie", "live_mode", "unknown"},
		{"paddle", "pdl_sdbx_apikey_" + suffix, "test"},
		{"paddle", "pdl_live_apikey_" + strings.Repeat("x", 26) + "_", "live"},
		{"postmark", "POSTMARK_API_TEST", "test"},
		{"postmark", "POSTMARK_API_TEST1", "unknown"},
	} {
		if string(table[c[0]].Classify(c[1])) != c[2] {
			t.Error(c)
		}
	}
}

func TestCrawlCredentialVariables(t *testing.T) {
	table := ProviderTable(&config.AgntConfig{})
	for name, want := range map[string]string{
		"stripe":    "STRIPE_SECRET_KEY STRIPE_API_KEY",
		"paypal":    "PAYPAL_CLIENT_ID PAYPAL_CLIENT_SECRET O_AUTH_CLIENT_ID O_AUTH_CLIENT_SECRET",
		"square":    "SQUARE_TOKEN SQUARE_ACCESS_TOKEN",
		"adyen":     "ADYEN_API_KEY",
		"braintree": "BRAINTREE_MERCHANT_ID BRAINTREE_PUBLIC_KEY BRAINTREE_PRIVATE_KEY",
		"mollie":    "MOLLIE_API_KEY",
		"paddle":    "PADDLE_API_KEY",
		"postmark":  "POSTMARK_SERVER_TOKEN POSTMARK_API_TOKEN",
		"sendgrid":  "SENDGRID_API_KEY",
		"resend":    "RESEND_API_KEY",
		"mailgun":   "MAILGUN_API_KEY MG_API_KEY",
		"ses":       "AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN",
		"twilio":    "TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_API_KEY TWILIO_API_SECRET",
	} {
		if got := strings.Join(table[name].CredentialVars, " "); got != want {
			t.Errorf("%s credentials %q", name, got)
		}
		for _, key := range strings.Fields(want) {
			r := B4([]string{name}, table, EnvRecord{"app": {key: "unknown"}}, nil)
			if r.OK || r.Status != "unverified" || !strings.Contains(r.Refusal, key) {
				t.Error(name, key, r)
			}
		}
	}
	for name, keys := range map[string]string{"ses": "AWS_ENDPOINT_URL_SESV2 AWS_ENDPOINT_URL", "resend": "RESEND_BASE_URL RESEND_API_URL"} {
		for _, key := range strings.Fields(keys) {
			r := B5(&config.CrawlConfig{Providers: []string{name}}, table, func(string) string { return "http://localhost:3123" }, EnvRecord{"app": {key: "elsewhere"}}, nil)
			if r.Status != "fail" || !strings.Contains(r.Refusal, key) {
				t.Error(name, key, r)
			}
		}
	}
}
