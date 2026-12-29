// Package driver is a stand-in for what agnt would add: it turns a desktop
// app's window into a page that agnt's own sketch and Element tools work on.
// The proxy, the tools and the text for the AI are agnt's, unchanged.
package driver

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Winapp runs one winapp command and returns what it wrote to stdout.
type Winapp func(ctx context.Context, args ...string) ([]byte, error)

// Element is one control as `winapp ui inspect --json` reports it.
type Element struct {
	Type         string    `json:"type"`
	Name         string    `json:"name"`
	AutomationID string    `json:"automationId"`
	Selector     string    `json:"selector"`
	X            float64   `json:"x"`
	Y            float64   `json:"y"`
	Width        float64   `json:"width"`
	Height       float64   `json:"height"`
	IsOffscreen  bool      `json:"isOffscreen"`
	Children     []Element `json:"children"`
}

// Window is one entry of windows[] in the same answer.
type Window struct {
	Hwnd     int64     `json:"hwnd"`
	Title    string    `json:"title"`
	Scale    float64   `json:"scale"`
	DpiError string    `json:"dpiError"`
	Elements []Element `json:"elements"`
}

// Mark is what the page gets of one control. Values typed into the app are not
// among it: the picture shows what the window shows, the marks add names only.
type Mark struct {
	Tag      string  `json:"tag"`             // win-button
	ID       string  `json:"id,omitempty"`    // the developer's own name, if it is the only one
	Class    string  `json:"class,omitempty"` // no-2-in-orders, where there is no such name
	Label    string  `json:"label,omitempty"` // the same as a person would say it
	Text     string  `json:"text"`            // what is written on it
	X        float64 `json:"x"`               // in the picture's pixels
	Y        float64 `json:"y"`
	W        float64 `json:"w"`
	H        float64 `json:"h"`
	Children []Mark  `json:"children,omitempty"`
}

// Picture is one moment of a window: what it showed and what was where.
type Picture struct {
	Rev    int       `json:"rev"`
	Title  string    `json:"title"`
	At     time.Time `json:"at"`
	Scale  float64   `json:"scale"`
	Width  int       `json:"width"`
	Height int       `json:"height"`
	Root   Mark      `json:"root"`
	Other  []string  `json:"other,omitempty"` // titles of the app's other windows
	PNG    []byte    `json:"-"`
	tree   []byte
}

const (
	maxMarks = 2000
	maxPNG   = 32 << 20
	maxText  = 80
)

func inspect(ctx context.Context, w Winapp, pid string) ([]Window, []byte, error) {
	out, err := w(ctx, "ui", "inspect", "-a", pid, "--depth", "30", "--json")
	if err != nil {
		return nil, nil, err
	}
	var a struct {
		Windows []Window `json:"windows"`
	}
	if err := json.Unmarshal(out, &a); err != nil {
		return nil, nil, fmt.Errorf("winapp's answer: %w", err)
	}
	if len(a.Windows) == 0 || len(a.Windows[0].Elements) == 0 {
		return nil, nil, errors.New("the app shows no window")
	}
	tree, _ := json.Marshal(a.Windows)
	return a.Windows, tree, nil
}

// Capture photographs one window (hwnd 0: the first). The controls are read
// before and after, so that a picture never goes with controls of another moment.
func Capture(ctx context.Context, w Winapp, pid string, hwnd int64, dir string) (*Picture, error) {
	wins, before, err := inspect(ctx, w, pid)
	if err != nil {
		return nil, err
	}
	for try := 0; try < 4; try++ {
		win := choose(wins, hwnd)
		if win == nil {
			return nil, errors.New("this window is closed")
		}
		if win.DpiError != "" {
			return nil, fmt.Errorf("winapp could not read the window's scaling: %s", win.DpiError)
		}
		file := filepath.Join(dir, "shot-"+pid+".png")
		root := win.Elements[0]
		if _, err := w(ctx, "ui", "screenshot", root.Selector, "-w", strconv.FormatInt(win.Hwnd, 10), "--json", "-o", file); err != nil {
			return nil, err
		}
		shot, err := os.ReadFile(file)
		os.Remove(file)
		if err != nil {
			return nil, err
		}
		after, tree, err := inspect(ctx, w, pid)
		if err != nil {
			return nil, err
		}
		if !bytes.Equal(before, tree) {
			wins, before = after, tree
			continue
		}
		p, err := combine(*win, shot)
		if err != nil {
			return nil, err
		}
		for _, o := range wins {
			if o.Hwnd != win.Hwnd {
				p.Other = append(p.Other, o.Title)
			}
		}
		p.tree = tree
		return p, nil
	}
	return nil, errors.New("the window keeps changing, so no picture fits its controls")
}

func choose(wins []Window, hwnd int64) *Window {
	for i := range wins {
		if (hwnd == 0 || wins[i].Hwnd == hwnd) && len(wins[i].Elements) > 0 {
			return &wins[i]
		}
	}
	return nil
}

// combine puts the controls onto the picture.
func combine(win Window, shot []byte) (*Picture, error) {
	if len(shot) > maxPNG {
		return nil, errors.New("the picture is too large")
	}
	img, err := png.DecodeConfig(bytes.NewReader(shot))
	if err != nil {
		return nil, fmt.Errorf("winapp's picture: %w", err)
	}
	dx, dy, err := origin(win.Elements[0], img.Width, img.Height)
	if err != nil {
		return nil, err
	}
	ids := map[string]int{}
	countIDs(win.Elements[0], ids)
	left := maxMarks
	root := mark(win.Elements[0], nil, 0, dx, dy, ids, &left)
	if left < 0 {
		return nil, fmt.Errorf("the window has more than %d controls", maxMarks)
	}
	scale := win.Scale
	if scale <= 0 {
		return nil, errors.New("winapp gave no scaling")
	}
	return &Picture{Title: line(win.Title), At: time.Now(), Scale: scale, Width: img.Width, Height: img.Height, Root: root, PNG: shot}, nil
}

func countIDs(e Element, ids map[string]int) {
	if e.AutomationID != "" {
		ids[e.AutomationID]++
	}
	for _, c := range e.Children {
		countIDs(c, ids)
	}
}

var plainID = regexp.MustCompile(`^[A-Za-z][\w-]*$`)

func mark(e Element, parent *Element, n int, dx, dy float64, ids map[string]int, left *int) Mark {
	*left--
	m := Mark{Tag: "win-" + tagName(e.Type), Text: line(e.Name), X: e.X - dx, Y: e.Y - dy, W: e.Width, H: e.Height}
	if ids[e.AutomationID] == 1 && plainID.MatchString(e.AutomationID) && !number.MatchString(e.AutomationID) {
		m.ID = e.AutomationID
	} else {
		m.Label = describe(e, parent, n)
		m.Class = class(parent, n)
	}
	seen := map[string]int{}
	for i := range e.Children {
		if *left < 0 {
			break
		}
		c := e.Children[i]
		if c.IsOffscreen {
			continue
		}
		seen[c.Type]++
		// WPF lists the text on a button as a control of its own. Who points at
		// it means the button.
		if c.Type == "Text" && len(c.Children) == 0 && c.Name == e.Name {
			continue
		}
		m.Children = append(m.Children, mark(c, &e, seen[c.Type], dx, dy, ids, left))
	}
	return m
}

// WinForms gives a control without a name its window handle as an id.
var number = regexp.MustCompile(`^\d+$`)

// describe says which control it is when the developer gave it no name of its own.
func describe(e Element, parent *Element, n int) string {
	s := strings.ToLower(tagName(e.Type))
	if t := line(e.Name); t != "" {
		s += " '" + t + "'"
	} else {
		s += " without a name or text"
	}
	if parent != nil {
		s = fmt.Sprintf("%s, %s no. %d in %s", s, tagName(e.Type), n, called(*parent))
	}
	return s
}

func called(e Element) string {
	if e.AutomationID != "" && !number.MatchString(e.AutomationID) {
		return line(e.AutomationID)
	}
	if t := line(e.Name); t != "" {
		return t
	}
	return "its " + tagName(e.Type)
}

var notInClass = regexp.MustCompile(`[^A-Za-z0-9]+`)

// class is the same in a form that agnt's sketch prints beside the control.
func class(parent *Element, n int) string {
	if parent == nil {
		return "window"
	}
	c := fmt.Sprintf("no-%d-in-%s", n, notInClass.ReplaceAllString(called(*parent), "-"))
	return strings.Trim(c[:min(len(c), 30)], "-") // agnt leaves out longer ones
}

func tagName(t string) string {
	t = strings.ToLower(t)
	if t == "" || !plainID.MatchString(t) {
		return "control"
	}
	return t
}

// line makes text of the app one short line: it ends up in a message to the AI.
func line(s string) string {
	s = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if r < ' ' || (r >= 0x7f && r < 0xa0) || r == 0x2028 || r == 0x2029 {
			return ' '
		}
		return r
	}, s)), " ")
	if r := []rune(s); len(r) > maxText {
		s = string(r[:maxText]) + "…"
	}
	return s
}

// Service hands the pictures of one window to the page. It takes the place of
// the mocks in agnt's proxy, whose route is for trusted callers only; so the
// refusals in the tests are agnt's own and not a copy of them.
type Service struct {
	Winapp Winapp
	PID    string
	Dir    string

	mu   sync.Mutex
	last *Picture
	Took atomic.Int32 // screenshots taken, for the tests
}

// Refresh takes a new picture when the controls changed, or when asked to.
func (s *Service) Refresh(ctx context.Context, force bool) (*Picture, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.last != nil && !force {
		_, tree, err := inspect(ctx, s.Winapp, s.PID)
		if err != nil {
			return nil, err
		}
		if bytes.Equal(tree, s.last.tree) {
			return s.last, nil
		}
	}
	p, err := Capture(ctx, s.Winapp, s.PID, 0, s.Dir)
	if err != nil {
		return nil, err
	}
	s.Took.Add(1)
	if s.last != nil {
		p.Rev = s.last.Rev
	}
	p.Rev++
	s.last = p
	return p, nil
}

func (s *Service) ServeWeb(w http.ResponseWriter, r *http.Request) {
	// Another page on this machine may show, but never read, what is served here.
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	switch strings.TrimPrefix(r.URL.Path, "/__devtool_mocks/") {
	case "window/state":
		p, err := s.Refresh(r.Context(), r.URL.Query().Get("force") == "1")
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			json.NewEncoder(w).Encode(map[string]string{"error": line(err.Error())})
			return
		}
		json.NewEncoder(w).Encode(p)
	case "window/shot.png":
		s.mu.Lock()
		p := s.last
		s.mu.Unlock()
		if p == nil || r.URL.Query().Get("rev") != strconv.Itoa(p.Rev) {
			http.Error(w, "a newer picture took its place", http.StatusGone)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Write(p.PNG)
	default:
		http.NotFound(w, r)
	}
}

func (*Service) RewriteHTML(b []byte) []byte               { return b }
func (*Service) HeadJS() string                            { return "" }
func (*Service) PanelState() any                           { return map[string]bool{"active": false} }
func (*Service) Panel(string, map[string]any) (any, error) { return nil, errors.New("nothing here") }

//go:embed page.html
var page []byte

// Page stands in for the dev server. It is the same for every app and holds
// nothing of any: a visitor who gets this far sees an empty frame.
func Page(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write(page)
}
