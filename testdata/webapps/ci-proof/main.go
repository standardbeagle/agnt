// Command ci-proof is the small shop that proves `agnt ci run`: one product,
// paid through Stripe, with a receipt sent through Resend. agnt's own CI plays five failure playbooks and one
// recorded replay against it (.github/workflows/proof-ci-runner.yml).
//
// CI_PROOF_DEFECT plants a mistake the run must catch:
//
//	ships-twice  every delivery of a webhook ships the order and sends the receipt again
//	dead-button  the page's Buy button does nothing
package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed web
var web embed.FS

const price = 2000 // cents

type order struct {
	Intent    string `json:"-"`
	Status    string `json:"status"`
	Total     int    `json:"total"`
	Currency  string `json:"currency"`
	Shipments int    `json:"shipments"`
}

type shop struct {
	stripe, secret, resend, defect string
	client                         http.Client

	mu     sync.Mutex
	next   int
	orders map[string]*order
}

func main() {
	s := &shop{
		stripe: os.Getenv("AGNT_MOCK_STRIPE_URL"), secret: os.Getenv("STRIPE_WEBHOOK_SECRET"),
		resend: os.Getenv("AGNT_MOCK_RESEND_URL"), defect: os.Getenv("CI_PROOF_DEFECT"),
		client: http.Client{Timeout: 5 * time.Second}, orders: map[string]*order{},
	}
	if s.stripe == "" || s.secret == "" || s.resend == "" {
		log.Fatal("start this with agnt: it needs the addresses of the Stripe and Resend mocks")
	}
	switch s.defect {
	case "", "ships-twice", "dead-button":
	default:
		log.Fatalf("there is no defect %q", s.defect)
	}
	port := os.Getenv("PORT")
	if port == "" {
		port = "4310"
	}
	srv := &http.Server{Addr: "127.0.0.1:" + port, Handler: s.routes(), MaxHeaderBytes: 16 << 10,
		ReadTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 30 * time.Second}
	log.Printf("ci-proof on http://%s", srv.Addr)
	log.Fatal(srv.ListenAndServe())
}

func (s *shop) routes() http.Handler {
	pages, err := fs.Sub(web, "web")
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServerFS(pages))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprintln(w, "ok") })
	if s.defect == "dead-button" {
		mux.HandleFunc("GET /shop.js", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/javascript")
		})
	}
	mux.HandleFunc("POST /api/checkout", s.checkout)
	mux.HandleFunc("GET /api/orders/{id}", s.order)
	mux.HandleFunc("POST /hooks/stripe", s.webhook)
	return http.MaxBytesHandler(mux, 1<<20)
}

func reply(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

type intent struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

// call asks Stripe. A lost answer or a 5xx is asked again with the same
// idempotency key, so that a payment which did go through is not made twice.
func (s *shop) call(method, path string, form url.Values, key string) (*intent, error) {
	var last error
	for range 3 {
		req, err := http.NewRequest(method, s.stripe+path, strings.NewReader(form.Encode()))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer sk_test_ciproof")
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			req.Header.Set("Idempotency-Key", key)
		}
		resp, err := s.client.Do(req)
		if err != nil {
			last = err
			continue
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if err != nil || resp.StatusCode >= 500 {
			last = errors.Join(err, errors.New("Stripe answered "+resp.Status))
			continue
		}
		if resp.StatusCode != http.StatusOK {
			return nil, errors.New("Stripe answered " + resp.Status)
		}
		var in intent
		return &in, json.Unmarshal(body, &in)
	}
	return nil, last
}

func (s *shop) checkout(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	s.next++
	id := fmt.Sprintf("order-%d", s.next)
	s.mu.Unlock()
	in, err := s.call(http.MethodPost, "/v1/payment_intents", url.Values{
		"amount": {strconv.Itoa(price)}, "currency": {"usd"}, "metadata[order]": {id}}, "checkout-"+id)
	if err != nil {
		log.Printf("checkout %s: %v", id, err)
		reply(w, http.StatusBadGateway, map[string]string{"error": "payments are unavailable"})
		return
	}
	s.mu.Lock()
	s.orders[id] = &order{Intent: in.ID, Status: "pending", Total: price, Currency: "USD"}
	s.mu.Unlock()
	reply(w, http.StatusOK, map[string]string{"order": id})
}

// order reads an order. While it is unpaid, Stripe is asked: the webhook may
// be late or lost.
func (s *shop) order(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	o := s.orders[r.PathValue("id")]
	pending := o != nil && o.Status == "pending"
	s.mu.Unlock()
	if o == nil {
		reply(w, http.StatusNotFound, map[string]string{"error": "no such order"})
		return
	}
	if pending {
		if in, err := s.call(http.MethodGet, "/v1/payment_intents/"+o.Intent, nil, ""); err != nil {
			log.Printf("reading a payment: %v", err)
		} else if in.Status == "succeeded" {
			s.paid(r.PathValue("id"), o)
		}
	}
	s.mu.Lock()
	now := *o
	s.mu.Unlock()
	reply(w, http.StatusOK, now)
}

// paid ships an order and sends its receipt once, however often it is told of
// the payment.
func (s *shop) paid(id string, o *order) {
	s.mu.Lock()
	again := o.Status == "paid" && s.defect != "ships-twice"
	if !again {
		o.Status = "paid"
		o.Shipments++
	}
	s.mu.Unlock()
	if again {
		return
	}
	if err := s.receipt(id); err != nil {
		log.Printf("the receipt of %s was not sent: %v", id, err)
	}
}

func (s *shop) receipt(id string) error {
	body, err := json.Marshal(map[string]any{"from": "One Mug <shop@example.com>", "to": []string{"buyer@example.com"},
		"subject": "Your receipt for " + id, "text": "We received your payment and shipped your mug."})
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, s.resend+"/emails", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer re_ciproof")
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New("Resend answered " + resp.Status)
	}
	return nil
}

func (s *shop) webhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(r.Body)
	if err != nil || !s.signed(r.Header.Get("Stripe-Signature"), body, time.Now()) {
		reply(w, http.StatusBadRequest, map[string]string{"error": "bad signature"})
		return
	}
	var ev struct {
		Type string `json:"type"`
		Data struct {
			Object struct {
				Metadata struct {
					Order string `json:"order"`
				} `json:"metadata"`
			} `json:"object"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &ev); err != nil {
		reply(w, http.StatusBadRequest, map[string]string{"error": "not an event"})
		return
	}
	id := ev.Data.Object.Metadata.Order
	s.mu.Lock()
	o := s.orders[id]
	s.mu.Unlock()
	if ev.Type == "payment_intent.succeeded" && o != nil {
		s.paid(id, o)
	}
	reply(w, http.StatusOK, map[string]bool{"received": true})
}

// signed checks a Stripe-Signature header: t=<time>,v1=<HMAC of "t.body">, with
// one v1 for each secret in use.
func (s *shop) signed(header string, body []byte, now time.Time) bool {
	var stamp string
	var sigs []string
	for _, part := range strings.Split(header, ",") {
		switch k, v, _ := strings.Cut(part, "="); k {
		case "t":
			stamp = v
		case "v1":
			sigs = append(sigs, v)
		}
	}
	at, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil || now.Sub(time.Unix(at, 0)).Abs() > 5*time.Minute {
		return false
	}
	mac := hmac.New(sha256.New, []byte(s.secret))
	mac.Write(bytes.Join([][]byte{[]byte(stamp), body}, []byte(".")))
	want := []byte(hex.EncodeToString(mac.Sum(nil)))
	for _, sig := range sigs {
		if hmac.Equal([]byte(sig), want) {
			return true
		}
	}
	return false
}
