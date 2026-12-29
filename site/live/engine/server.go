//go:build js && wasm

package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"strings"
	"syscall/js"
)

// A sample app with a server.js has a server of its own, which backends.js
// runs as Node would. These are its fetch and its mail: both go to addresses
// inside this program. It is no sandbox: server.js is the visitor's own code in
// the visitor's own tab.
func (e *engine) offerNetwork() {
	js.Global().Set("agntLiveNet", map[string]any{"fetch": promise(e.serverFetch), "mail": promise(serverMail)})
}

func (e *engine) serverFetch(args []js.Value) (any, error) {
	if args[2].Type() != js.TypeObject {
		return nil, errors.New("headers must be an object")
	}
	req, err := http.NewRequest(args[0].String(), args[1].String(), strings.NewReader(args[3].String()))
	if err != nil {
		return nil, err
	}
	if req.URL.Hostname() != "127.0.0.1" {
		return nil, fmt.Errorf("%s is outside this demo", req.URL.Host)
	}
	names := js.Global().Get("Object").Call("keys", args[2])
	for i := range names.Length() {
		req.Header.Set(names.Index(i).String(), args[2].Get(names.Index(i).String()).String())
	}
	resp, err := e.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	return map[string]any{"status": resp.StatusCode, "body": string(body)}, err
}

// serverMail sends {from, to, subject, html} over SMTP to host:port.
func serverMail(args []js.Value) (any, error) {
	if args[2].Type() != js.TypeObject {
		return nil, errors.New("sendMail needs a message")
	}
	addr, m := net.JoinHostPort(args[0].String(), args[1].String()), args[2]
	from, err := mail.ParseAddress(m.Get("from").String())
	if err != nil {
		return nil, fmt.Errorf("from: %w", err)
	}
	to, err := mail.ParseAddress(m.Get("to").String())
	if err != nil {
		return nil, fmt.Errorf("to: %w", err)
	}
	var b bytes.Buffer
	fmt.Fprintf(&b, "From: %s\r\nTo: %s\r\nSubject: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
		from, to, mime.BEncoding.Encode("utf-8", m.Get("subject").String()))
	text := base64.StdEncoding.EncodeToString([]byte(m.Get("html").String()))
	for len(text) > 76 {
		b.WriteString(text[:76] + "\r\n")
		text = text[76:]
	}
	b.WriteString(text + "\r\n")
	return nil, smtp.SendMail(addr, nil, from.Address, []string{to.Address}, b.Bytes())
}
