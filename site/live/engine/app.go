//go:build js && wasm

package main

import (
	"embed"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"
	"syscall/js"
)

//go:embed apps fixes
var appFiles embed.FS

// app is the sample project's dev server: its files, as the visitor has
// edited them.
type app struct {
	name  string
	mu    sync.RWMutex
	files map[string]string
}

func newApp(name string) (*app, error) {
	a := &app{name: name, files: map[string]string{}}
	if err := a.load("apps"); err != nil {
		return nil, fmt.Errorf("sample app %q: %w", name, err)
	}
	return a, nil
}

// load lays the app's files from one embedded directory over the current ones.
func (a *app) load(dir string) error {
	root, err := fs.Sub(appFiles, path.Join(dir, a.name))
	if err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return fs.WalkDir(root, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(root, p)
		a.files[p] = string(b)
		return err
	})
}

// fix makes the edit an AI coding assistant would make from what agnt told it.
func (e *engine) fix([]js.Value) (any, error) {
	return nil, e.app.load("fixes")
}

func (a *app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if name == "" {
		name = "index.html"
	} else if path.Ext(name) == "" {
		name += ".html"
	}
	a.mu.RLock()
	body, ok := a.files[name]
	a.mu.RUnlock()
	if !ok {
		a.backend(w, r)
		return
	}
	w.Header().Set("Content-Type", contentType(name))
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprint(w, body)
}

// backend asks the app's back end, which is JavaScript beside this program.
func (a *app) backend(w http.ResponseWriter, r *http.Request) {
	answer := make(chan js.Value, 1)
	done := js.FuncOf(func(_ js.Value, args []js.Value) any { answer <- args[0]; return nil })
	defer done.Release()
	js.Global().Call("agntLiveBackend", a.name, r.URL.RequestURI()).Call("then", done, done)
	v := <-answer
	if v.Type() != js.TypeObject || v.Get("status").Type() != js.TypeNumber {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(v.Get("status").Int())
	fmt.Fprint(w, v.Get("body").String())
}

// contentType names the types itself: a browser has no mime table to read.
func contentType(name string) string {
	switch path.Ext(name) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".js":
		return "text/javascript; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	}
	if t := mime.TypeByExtension(path.Ext(name)); t != "" {
		return t
	}
	return "application/octet-stream"
}

func (e *engine) files(args []js.Value) (any, error) {
	e.app.mu.RLock()
	defer e.app.mu.RUnlock()
	out := map[string]any{}
	for name, body := range e.app.files {
		out[name] = body
	}
	return out, nil
}

// write saves an edit, as an editor would to the project's file.
func (e *engine) write(args []js.Value) (any, error) {
	name, body := args[0].String(), args[1].String()
	e.app.mu.Lock()
	defer e.app.mu.Unlock()
	if _, ok := e.app.files[name]; !ok {
		return nil, fmt.Errorf("the sample app has no file %q", name)
	}
	e.app.files[name] = body
	return nil, nil
}
