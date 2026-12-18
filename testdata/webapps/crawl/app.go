package main

import (
	"encoding/json"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"os"
	"sync"
)

// The cart doubles as a summary: statewalk can observe every instance in
// one document, even after an action on another machine.
var page = template.Must(template.New("shop").Funcs(template.FuncMap{
	"money": func(n int) string { return fmt.Sprintf("$%d.%02d", n/100, n%100) },
}).Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Canvas shop</title></head>
<body>
<nav><a href="/cart">Cart</a> <a href="/account">Account</a>
{{if .User}}<span data-session="in">Signed in as {{.User}}</span> <a href="/logout">Sign out</a>
{{else}}<a data-session="out" href="/login">Sign in</a>{{end}}</nav>
{{if eq .Alert "order_paid"}}<div role="alert" data-code="order_paid">A paid or processing order cannot be deleted.</div>{{end}}
{{if eq .Alert "already_verified"}}<div role="alert" data-code="already_verified">Your email is already verified.</div>{{end}}
{{with .Order}}
<section data-order-slot="1" data-status="{{.Status}}">
<h1>Order {{.ID}} · {{.Status}}</h1>
<ul>{{range .Lines}}<li>{{.}}</li>{{end}}</ul>
<p>Total <span data-testid="order-total">{{money .Total}}</span></p>
{{if eq .Status "Declined"}}<div role="alert" data-reason="declined">Your card was declined.</div>{{end}}
{{if $.Owner}}
{{if or (eq .Status "Draft") (eq .Status "Declined")}}
{{if $.Checkout}}
<form method="post" action="/checkout">
<label for="card">Card number</label><input id="card" name="card" required autocomplete="off">
<button>Pay</button></form>
{{else}}<form action="/checkout"><button data-testid="checkout">Checkout</button></form>{{end}}
{{end}}
{{if eq .Status "Authenticating"}}<a href="{{.Challenge}}">Complete authentication</a>
{{else}}<form method="post" action="{{if $.Cart}}/cart{{else}}/orders/{{.ID}}/delete{{end}}"><input type="hidden" name="action" value="delete"><button>Delete order</button></form>{{end}}
{{end}}
</section>
{{if eq .Status "Processing"}}
<script>
// Delivery happens outside the browser. Refresh only when the receipt changes.
async function receipt(remaining) {
  const response = await fetch('/api/order');
  if (response.ok && await response.text() === 'Paid') location.replace('/cart');
  else if (remaining > 0) setTimeout(() => receipt(remaining-1), 1200);
}
setTimeout(() => receipt(300), 1200);
</script>
{{end}}
{{else}}<p data-empty>Cart is empty</p>{{end}}
{{if .Email}}
<section id="account" data-status="{{.Verification}}">
<h2>Email verification</h2><p>{{.Verification}}</p>
{{if and .Owner (eq .Verification "pending")}}
{{if .Cart}}<a href="/account">Verification instructions</a>
{{else}}<p>Follow the link in your verification email.</p>{{end}}
{{end}}
{{if .Owner}}<form method="post" action="{{if .Cart}}/cart{{else}}/account{{end}}"><input type="hidden" name="action" value="send"><button>Send verification email</button></form>{{end}}
</section>
{{end}}
</body></html>`))

func handler() http.Handler {
	// The runner seeds and resets between scenarios. Reload the file on every
	// request and serialize mutations with callbacks from the mock.
	var mu sync.Mutex
	mux := http.NewServeMux()
	mux.HandleFunc("GET /login", login)
	for _, pattern := range []string{
		"GET /{$}",
		"GET /cart",
		"POST /cart",
		"GET /checkout",
		"GET /orders/{id}",
		"GET /account",
		"GET /api/me",
		"GET /api/order",
		"GET /logout",
		"GET /callback",
		"GET /verify/{token}",
		"POST /account",
		"POST /orders/{id}/delete",
		"POST /checkout",
		"GET /checkout/return",
		"POST /webhooks/stripe",
		"GET /canary/stripe",
		"GET /canary/postmark",
	} {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
			mu.Lock()
			defer mu.Unlock()
			d, err := readDB()
			if err == nil {
				err = d.handle(w, r)
			}
			if err != nil {
				log.Print(err)
				http.Error(w, "fixture request failed", 502)
			}
		})
	}
	return mux
}

func (d *database) handle(w http.ResponseWriter, r *http.Request) error {
	user := ""
	if c, err := r.Cookie("sid"); err == nil && d.SID != "" && c.Value == d.SID {
		user = d.SignedInAs
	}
	owner := user != "" && user == d.Email
	alert := ""
	action := r.Pattern
	// Keep the cart summary visible on refusal as well as success.
	if action == "POST /cart" {
		switch r.PostFormValue("action") {
		case "delete":
			action = "POST /orders/{id}/delete"
		case "send":
			action = "POST /account"
		default:
			http.Error(w, "unknown action", 400)
			return nil
		}
	}
	switch action {
	case "GET /canary/stripe":
		return call(r, os.Getenv("STRIPE_API_BASE")+"/v1/payment_intents?limit=1", "", os.Getenv("STRIPE_SECRET_KEY"), nil)
	case "GET /canary/postmark":
		return call(r, os.Getenv("POSTMARK_URL")+"/templates?Count=10&Offset=0", "", "", nil)
	case "GET /callback":
		return d.callback(w, r)
	case "GET /logout":
		if user != "" {
			d.SID, d.SignedInAs = "", ""
			if err := d.save(); err != nil {
				return err
			}
		}
		cookie(w, "sid", "")
		http.Redirect(w, r, "/", 303)
		return nil
	case "GET /api/me":
		if user == "" {
			http.Error(w, "signed out", 401)
			return nil
		}
		w.Header().Set("Content-Type", "application/json")
		return json.NewEncoder(w).Encode(map[string]string{"email": user})
	case "POST /webhooks/stripe":
		return d.webhook(w, r)
	case "GET /verify/{token}":
		if d.Token == "" || r.PathValue("token") != d.Token {
			http.NotFound(w, r)
			return nil
		}
		d.Token, d.Verification = "", "verified"
		if err := d.save(); err != nil {
			return err
		}
		http.Redirect(w, r, "/account", 303)
		return nil
	case "POST /account":
		if !owner {
			http.Error(w, "sign in as member", 403)
			return nil
		}
		if d.Verification == "verified" {
			alert = "already_verified"
		} else {
			if err := d.send(r); err != nil {
				return err
			}
			http.Redirect(w, r, "/cart", 303)
			return nil
		}
	case "GET /checkout", "GET /orders/{id}", "GET /api/order", "POST /checkout", "GET /checkout/return", "POST /orders/{id}/delete":
		o := d.Order
		if o == nil || (r.PathValue("id") != "" && r.PathValue("id") != o.ID) {
			http.NotFound(w, r)
			return nil
		}
		if user == "" || user != o.Email {
			http.Error(w, "sign in as member", 403)
			return nil
		}
		switch action {
		case "GET /api/order":
			_, err := w.Write([]byte(o.Status))
			return err
		case "POST /checkout", "GET /checkout/return":
			return d.pay(w, r)
		case "POST /orders/{id}/delete":
			switch o.Status {
			case "Draft", "Declined":
				d.Order = nil
				if err := d.save(); err != nil {
					return err
				}
				http.Redirect(w, r, "/cart", 303)
				return nil
			case "Paid", "Processing":
				alert = "order_paid"
			default:
				http.Error(w, "authentication in progress", 409)
				return nil
			}
		}
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	return page.Execute(w, struct {
		*database
		User, Alert           string
		Owner, Checkout, Cart bool
	}{d, user, alert, owner, r.URL.Path == "/checkout", r.URL.Path == "/cart"})
}
