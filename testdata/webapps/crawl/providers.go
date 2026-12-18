package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const runHeader = "X-Agnt-Crawl-Run"

var client = &http.Client{
	Timeout:       8 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// All back-channel requests, including canaries, retain crawl attribution.
func call(r *http.Request, endpoint string, body, auth string, result any) error {
	method := "GET"
	if body != "" {
		method = "POST"
	}
	req, err := http.NewRequestWithContext(r.Context(), method, endpoint, strings.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set(runHeader, r.Header.Get(runHeader))
	if strings.HasPrefix(body, "{") {
		req.Header.Set("Content-Type", "application/json")
	} else if body != "" {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if auth != "" {
		req.Header.Set("Authorization", "Bearer "+auth)
	}
	if strings.HasPrefix(endpoint, os.Getenv("POSTMARK_URL")+"/") {
		req.Header.Set("X-Postmark-Server-Token", os.Getenv("POSTMARK_SERVER_TOKEN"))
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		if pi, ok := result.(*intent); ok && res.StatusCode == 402 {
			if json.NewDecoder(res.Body).Decode(pi) == nil && pi.Error.Code == "card_declined" {
				return nil
			}
		}
		return fmt.Errorf("%s returned %s", req.URL.Path, res.Status)
	}
	if result == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(result)
}

func random() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func cookie(w http.ResponseWriter, name, value string) {
	c := &http.Cookie{Name: name, Value: value, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode}
	if value == "" {
		c.MaxAge = -1
	}
	http.SetCookie(w, c)
}

func login(w http.ResponseWriter, r *http.Request) {
	state, v := random(), random()
	cookie(w, "state", state+"."+v)
	sum := sha256.Sum256([]byte(v))
	q := url.Values{
		"client_id":             {os.Getenv("OIDC_CLIENT_ID")},
		"redirect_uri":          {os.Getenv("PUBLIC_ORIGIN") + "/callback"},
		"scope":                 {"openid email profile"},
		"response_type":         {"code"},
		"state":                 {state},
		"code_challenge_method": {"S256"},
		"code_challenge":        {base64.RawURLEncoding.EncodeToString(sum[:])},
	}
	http.Redirect(w, r, os.Getenv("OIDC_ISSUER")+"/authorize?"+q.Encode(), 303)
}

func (d *database) callback(w http.ResponseWriter, r *http.Request) error {
	c, err := r.Cookie("state")
	if err != nil {
		http.Error(w, "missing state", 400)
		return nil
	}
	cookie(w, "state", "")
	state, v, ok := strings.Cut(c.Value, ".")
	q := r.URL.Query()
	if !ok || state == "" || state != q.Get("state") || q.Get("code") == "" {
		http.Error(w, "invalid callback", 400)
		return nil
	}
	issuer := os.Getenv("OIDC_ISSUER")
	form := url.Values{
		"client_id":     {os.Getenv("OIDC_CLIENT_ID")},
		"redirect_uri":  {os.Getenv("PUBLIC_ORIGIN") + "/callback"},
		"grant_type":    {"authorization_code"},
		"code":          {q.Get("code")},
		"code_verifier": {v},
	}
	var token struct {
		Access string `json:"access_token"`
	}
	if err := call(r, issuer+"/token", form.Encode(), "", &token); err != nil {
		return err
	}
	var user struct{ Email string }
	if token.Access == "" {
		return fmt.Errorf("missing access token")
	}
	if err := call(r, issuer+"/userinfo", "", token.Access, &user); err != nil {
		return err
	}
	if user.Email == "" {
		return fmt.Errorf("missing user email")
	}
	d.SID, d.SignedInAs = random(), user.Email
	if err := d.save(); err != nil {
		return err
	}
	cookie(w, "sid", d.SID)
	http.Redirect(w, r, "/", 303)
	return nil
}

func (d *database) send(r *http.Request) error {
	token := random()
	body, err := json.Marshal(map[string]string{
		"From":     "shop@example.com",
		"To":       d.SignedInAs,
		"Subject":  "Verify your email",
		"TextBody": os.Getenv("PUBLIC_ORIGIN") + "/verify/" + token,
	})
	if err != nil {
		return err
	}
	if err := call(r, os.Getenv("POSTMARK_URL")+"/email", string(body), "", nil); err != nil {
		return err
	}
	d.Token, d.Verification = token, "pending"
	return d.save()
}

type intent struct {
	ID, Status string
	Error      struct{ Code string }
	Next       struct {
		Redirect struct{ URL string } `json:"redirect_to_url"`
	} `json:"next_action"`
}

func (d *database) pay(w http.ResponseWriter, r *http.Request) error {
	o := d.Order
	endpoint := os.Getenv("STRIPE_API_BASE") + "/v1/payment_intents"
	var body string
	if r.Method == "POST" {
		if o.Status != "Draft" && o.Status != "Declined" {
			http.Error(w, "not payable", 409)
			return nil
		}
		body = url.Values{
			"amount":                            {strconv.Itoa(o.Total)},
			"currency":                          {"usd"},
			"confirm":                           {"true"},
			"metadata[order]":                   {o.ID},
			"payment_method_data[type]":         {"card"},
			"payment_method_data[card][number]": {r.PostFormValue("card")},
			"return_url":                        {os.Getenv("PUBLIC_ORIGIN") + "/checkout/return"},
		}.Encode()
	} else {
		if o.Status != "Authenticating" || r.URL.Query().Get("payment_intent") != o.Intent {
			http.Error(w, "wrong intent", 400)
			return nil
		}
		endpoint += "/" + url.PathEscape(o.Intent)
	}
	var pi intent
	if err := call(r, endpoint, body, os.Getenv("STRIPE_SECRET_KEY"), &pi); err != nil {
		return err
	}
	if r.Method == "GET" && pi.ID != o.Intent {
		return fmt.Errorf("wrong intent returned")
	}
	dest := "/checkout"
	o.Intent, o.Challenge = pi.ID, ""
	switch {
	case pi.Error.Code == "card_declined" || pi.Status == "requires_payment_method" || pi.Status == "canceled":
		o.Status = "Declined"
	case pi.Status == "requires_action" && pi.Next.Redirect.URL != "":
		o.Status, o.Challenge = "Authenticating", pi.Next.Redirect.URL
	case pi.Status == "succeeded" && pi.ID != "":
		o.Status = "Processing"
		if o.EarlySuccess {
			o.Status = "Paid"
		}
		dest = "/orders/" + o.ID
	default:
		return fmt.Errorf("unexpected intent status %q", pi.Status)
	}
	o.EarlySuccess = false
	if err := d.save(); err != nil {
		return err
	}
	http.Redirect(w, r, dest, 303)
	return nil
}

func (d *database) webhook(w http.ResponseWriter, r *http.Request) error {
	var event struct {
		Type string
		Data struct{ Object intent }
	}
	if json.NewDecoder(r.Body).Decode(&event) != nil {
		http.Error(w, "bad event", 400)
		return nil
	}
	o := d.Order
	if o != nil && event.Type == "payment_intent.succeeded" && o.Intent != "" && event.Data.Object.ID == o.Intent {
		switch o.Status {
		case "Processing":
			o.Status = "Paid"
		case "Authenticating":
			o.EarlySuccess = true // The bank can finish before the browser returns.
		default:
			return nil
		}
		return d.save()
	}
	return nil
}
