package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"text/template"
)

func command(t *testing.T, args ...string) string {
	t.Helper()
	var out strings.Builder
	if err := run(args, &out); err != nil {
		t.Fatal(err)
	}
	return out.String()
}

func TestBaseline(t *testing.T) {
	t.Chdir(t.TempDir())
	t.Setenv("DB", "test.json")
	baseline := command(t, "reset")
	b, err := os.ReadFile("test.json")
	if err != nil || baseline != fmt.Sprintf("sha256 %x\n", sha256.Sum256(b)) {
		t.Fatalf("baseline %q: %v", baseline, err)
	}
	command(t, "seed", "one-cart-item")
	seeded := command(t, "checksum")
	logSeed, err := os.ReadFile("seeds.log")
	if err != nil || string(logSeed) != seeded {
		t.Fatalf("seed log: %q %v", logSeed, err)
	}
	if seeded == baseline {
		t.Fatal("seed did not change checksum")
	}
	d, err := readDB()
	if err != nil || d.Order == nil || d.Order.ID != "o1" || d.Order.Status != "Draft" || d.Order.Email != member || d.Order.Total != 4200 || len(d.Order.Lines) != 1 || d.Verification != "unverified" {
		t.Fatalf("seed: %+v %v", d, err)
	}
	if command(t, "reset") != baseline || command(t, "checksum") != baseline {
		t.Fatal("reset did not restore baseline")
	}
	log, err := os.ReadFile("resets.log")
	if err != nil || string(log) != baseline+baseline {
		t.Fatalf("reset log: %q %v", log, err)
	}
}

type shop struct {
	t   *testing.T
	h   http.Handler
	sid *http.Cookie
}

func fixture(t *testing.T) *shop {
	t.Helper()
	t.Setenv("DB", t.TempDir()+"/db.json")
	t.Setenv("PUBLIC_ORIGIN", "http://127.0.0.1:8000")
	command(t, "seed", "one-cart-item")
	d, err := readDB()
	if err != nil {
		t.Fatal(err)
	}
	d.SID, d.SignedInAs = random(), member
	if err := d.save(); err != nil {
		t.Fatal(err)
	}
	return &shop{t, handler(), &http.Cookie{Name: "sid", Value: d.SID}}
}

func (s *shop) request(method, path, body string, status int, contains ...string) *httptest.ResponseRecorder {
	s.t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set(runHeader, "crawl-test")
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if s.sid != nil {
		r.AddCookie(s.sid)
	}
	w := httptest.NewRecorder()
	s.h.ServeHTTP(w, r)
	if w.Code != status {
		s.t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, status, w.Body)
	}
	for _, want := range contains {
		if !strings.Contains(w.Body.String(), want) {
			s.t.Fatalf("%s missing %q: %s", path, want, w.Body)
		}
	}
	return w
}

func (s *shop) mock(env string, respond http.HandlerFunc) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(runHeader) != "crawl-test" {
			s.t.Errorf("missing attribution on %s", r.URL)
		}
		respond(w, r)
	}))
	s.t.Cleanup(server.Close)
	s.t.Setenv(env, server.URL)
}

func TestLogin(t *testing.T) {
	s := fixture(t)
	s.sid = nil
	t.Setenv("OIDC_CLIENT_ID", "shop")
	challenge := make(chan string, 1)
	s.mock("OIDC_ISSUER", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			hash := sha256.Sum256([]byte(r.FormValue("code_verifier")))
			if r.Method != "POST" || r.FormValue("code") != "abc" || r.FormValue("client_id") != "shop" || base64.RawURLEncoding.EncodeToString(hash[:]) != <-challenge {
				t.Error("invalid exchange")
			}
			fmt.Fprint(w, `{"access_token":"access"}`)
		case "/userinfo":
			if r.Header.Get("Authorization") != "Bearer access" {
				t.Error("missing bearer")
			}
			fmt.Fprintf(w, `{"email":%q}`, member)
		default:
			t.Errorf("unexpected %s", r.URL)
		}
	})
	s.request("GET", "/api/me", "", 401)
	s.request("GET", "/", "", 200, `href="/login"`)
	start := s.request("GET", "/login", "", 303).Result()
	u, err := start.Location()
	if err != nil || u.Path != "/authorize" || u.Query().Get("code_challenge_method") != "S256" || u.Query().Get("redirect_uri") != os.Getenv("PUBLIC_ORIGIN")+"/callback" {
		t.Fatalf("authorize: %v %v", u, err)
	}
	challenge <- u.Query().Get("code_challenge")
	s.sid = start.Cookies()[0]
	s.request("GET", "/callback?code=abc&state=wrong", "", 400)
	result := s.request("GET", "/callback?code=abc&state="+u.Query().Get("state"), "", 303).Result()
	s.sid = nil
	for _, c := range result.Cookies() {
		if c.Name == "sid" {
			s.sid = c
		}
	}
	s.request("GET", "/api/me", "", 200, `{"email":"member@example.com"}`)
	s.request("GET", "/", "", 200, `data-session="in"`, "Signed in as "+member)
	s.request("GET", "/logout", "", 303)
	s.request("GET", "/api/me", "", 401)
}

func TestVerify(t *testing.T) {
	s := fixture(t)
	t.Setenv("POSTMARK_SERVER_TOKEN", "POSTMARK_API_TEST")
	mail := make(chan string, 1)
	s.mock("POSTMARK_URL", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Postmark-Server-Token") != "POSTMARK_API_TEST" {
			t.Error("missing token")
		}
		if r.Method == "GET" && r.URL.Path == "/templates" {
			return
		}
		var m struct{ To, Subject, TextBody string }
		if r.Method != "POST" || r.URL.Path != "/email" || json.NewDecoder(r.Body).Decode(&m) != nil || m.To != member || m.Subject != "Verify your email" {
			t.Errorf("bad mail %+v", m)
		}
		mail <- m.TextBody
		fmt.Fprint(w, `{"ErrorCode":0}`)
	})
	s.request("GET", "/canary/postmark", "", 200)
	checkInstructions := func(want bool) {
		t.Helper()
		cart := s.request("GET", "/cart", "", 200)
		if strings.Contains(cart.Body.String(), "Verification instructions") != want {
			t.Errorf("verification instructions visible, want %t: %s", want, cart.Body.String())
		}
	}
	checkInstructions(false)
	s.request("POST", "/cart", "action=send", 303)
	checkInstructions(true)
	s.request("GET", "/account", "", 200, `data-status="pending"`, "Follow the link")
	u, err := url.Parse(<-mail)
	if err != nil || !strings.HasPrefix(u.String(), os.Getenv("PUBLIC_ORIGIN")+"/verify/") {
		t.Fatalf("verify link: %v %v", u, err)
	}
	sid := s.sid
	s.sid = nil
	s.request("GET", "/verify/wrong", "", 404)
	s.request("GET", u.Path, "", 303)
	s.request("GET", u.Path, "", 404)
	s.sid = sid
	checkInstructions(false)
	s.request("GET", "/account", "", 200, `data-status="verified"`)
	s.request("POST", "/account", "", 200, `role="alert" data-code="already_verified"`)
	if len(mail) != 0 {
		t.Error("sent another email")
	}
}

func TestCheckout(t *testing.T) {
	for _, card := range []string{"visa", "challenge", "fail"} {
		t.Run(card, func(t *testing.T) {
			s := fixture(t)
			key := random()
			t.Setenv("STRIPE_SECRET_KEY", key)
			s.mock("STRIPE_API_BASE", func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer "+key {
					t.Error("missing auth")
				}
				if r.Method == "GET" {
					if r.URL.Path == "/v1/payment_intents" {
						return
					}
					if r.URL.Path != "/v1/payment_intents/pi1" {
						t.Errorf("bad lookup %s", r.URL)
					}
					if card == "fail" {
						fmt.Fprint(w, `{"id":"pi1","status":"requires_payment_method"}`)
						return
					}
				} else {
					if r.URL.Path != "/v1/payment_intents" || r.FormValue("confirm") != "true" || r.FormValue("amount") != "4200" || r.FormValue("return_url") != os.Getenv("PUBLIC_ORIGIN")+"/checkout/return" {
						t.Error("bad payment request")
					}
					switch r.FormValue("payment_method_data[card][number]") {
					case "decline":
						w.WriteHeader(402)
						fmt.Fprint(w, `{"error":{"code":"card_declined"}}`)
						return
					case "challenge", "fail":
						fmt.Fprint(w, `{"id":"pi1","status":"requires_action","next_action":{"redirect_to_url":{"url":"http://127.0.0.1/3ds/pi1"}}}`)
						return
					case "visa":
					default:
						t.Error("missing card")
					}
				}
				fmt.Fprint(w, `{"id":"pi1","status":"succeeded"}`)
			})
			s.request("GET", "/canary/stripe", "", 200)
			s.request("GET", "/cart", "", 200, `data-testid="checkout"`, `data-order-slot="1"`)
			s.request("POST", "/checkout", "card=decline", 303)
			s.request("GET", "/checkout", "", 200, `role="alert" data-reason="declined"`, "Your card was declined.", "Card number", "Pay")
			result := s.request("POST", "/checkout", "card="+card, 303)
			if card != "visa" {
				s.request("GET", "/checkout", "", 200, "Complete authentication", "/3ds/pi1")
				result = s.request("GET", "/checkout/return?payment_intent=pi1", "", 303)
				if card == "fail" {
					s.request("GET", "/cart", "", 200, `data-status="Declined"`)
					s.request("POST", "/cart", "action=delete", 303)
					if strings.Contains(s.request("GET", "/cart", "", 200, "Cart is empty").Body.String(), "data-order-slot") {
						t.Error("deleted order present")
					}
					return
				}
			}
			if result.Header().Get("Location") != "/orders/o1" {
				t.Fatal("missing receipt redirect")
			}
			s.request("POST", "/cart", "action=delete", 200, `data-code="order_paid"`, `data-status="Processing"`)
			for _, id := range []string{"wrong", "pi1", "pi1"} {
				s.request("POST", "/webhooks/stripe", fmt.Sprintf(`{"type":"payment_intent.succeeded","data":{"object":{"id":%q}}}`, id), 200)
				if id == "wrong" {
					s.request("GET", "/api/order", "", 200, "Processing")
				}
			}
			s.request("GET", "/orders/o1", "", 200, `data-status="Paid"`, `data-testid="order-total">$42.00`)
			s.request("POST", "/orders/o1/delete", "", 200, `role="alert" data-code="order_paid"`)
			s.request("GET", "/cart", "", 200, `data-status="Paid"`)
		})
	}
}

func TestConfigTemplate(t *testing.T) {
	tmpl, err := template.ParseFiles("agnt.kdl.tmpl")
	if err != nil {
		t.Fatal(err)
	}
	var rendered strings.Builder
	err = tmpl.Option("missingkey=error").Execute(&rendered, map[string]any{
		"Binary": "/fixture/shop", "DB": "/fixture/db.json",
		"Port": 8001, "ProxyPort": 8002, "StripePort": 8003, "PostmarkPort": 8004, "StripeKey": random(),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`redirect-uri "http://127.0.0.1:8002/callback"`,
		`webhook "http://127.0.0.1:8001/webhooks/stripe"`,
		`STRIPE_API_BASE "http://127.0.0.1:8003"`,
		`POSTMARK_URL "http://127.0.0.1:8004"`,
	} {
		if !strings.Contains(rendered.String(), want) {
			t.Errorf("missing %s", want)
		}
	}
}
