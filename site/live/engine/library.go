//go:build js && wasm

package main

import (
	"encoding/json"
	"fmt"
	"sort"
	"syscall/js"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/proxy"
)

// library is the crawl's Go half. The page half loads each page and reads it
// with the bundle's own design-lib.js; `agnt` drives the same two halves from
// a headless Chrome.
type library struct {
	name  string
	paths paths
	store *designlib.Store
	crawl designlib.Crawl
	snaps map[string]designlib.Snapshot
	want  []string
}

func startLibrary(e *engine) (map[string]call, error) {
	store, err := designlib.Open(projectDir)
	if err != nil {
		return nil, err
	}
	l := &library{name: e.app.name, paths: e.paths, store: store}
	e.ps.SetDesignLibrary(&proxy.DesignLibraryHooks{
		Name:    l.name,
		Open:    func() (*designlib.Store, error) { return l.store, nil },
		Allowed: func() bool { return true },
	})
	return map[string]call{"libBegin": l.begin, "libPage": l.page, "libSnaps": l.snapshots, "libEnd": l.end}, nil
}

func (l *library) begin([]js.Value) (any, error) {
	l.crawl = designlib.Crawl{Start: []string{"/"}, StartedAt: time.Now(), Stopped: "done"}
	l.snaps, l.want = map[string]designlib.Snapshot{}, nil
	l.store.BeginCrawl(l.crawl.Start, false)
	return nil, nil
}

// page takes one page's reading and answers with its links and the
// components still without a picture: {links, shots: [{fp, sel}]}.
func (l *library) page(args []js.Value) (any, error) {
	var obs designlib.PageObs
	if err := json.Unmarshal([]byte(l.paths.strip(args[0].String(), args[1].String())), &obs); err != nil {
		return nil, fmt.Errorf("page reading: %w", err)
	}
	if err := obs.Validate(); err != nil {
		return nil, err
	}
	if obs.Status >= 400 {
		l.crawl.Failed++
		return nil, fmt.Errorf("HTTP %d: not added to the library", obs.Status)
	}
	l.store.Add(obs, time.Now())
	l.crawl.Visited++
	links := []any{}
	for _, u := range obs.Links {
		links = append(links, u)
	}
	shots := []any{}
	for _, c := range obs.Components {
		if c.Sel != "" && c.Kind != "header" && c.Kind != "footer" && !l.store.HasCurrentShot(c.FP) {
			shots = append(shots, map[string]any{"fp": c.FP, "sel": c.Sel})
		}
	}
	return map[string]any{"links": links, "shots": shots}, nil
}

// snapshots answers with the elements spaced unlike their kind, by page, whose
// HTML and CSS the page half copies next: {path: [{fp, sel}]}.
func (l *library) snapshots(args []js.Value) (any, error) {
	if len(args) == 0 {
		walk := l.crawl
		walk.EndedAt = time.Now()
		l.store.PruneGone(walk)
		byPath, _ := l.store.Summary().SnapshotsWanted()
		out := map[string]any{}
		for p, versions := range byPath {
			var list []any
			for _, w := range versions {
				l.want = append(l.want, w.FP)
				list = append(list, map[string]any{"fp": w.FP, "sel": w.Examples[0].Sel})
			}
			out[p] = list
		}
		sort.Strings(l.want)
		return out, nil
	}
	var sn designlib.Snapshot
	raw := l.paths.strip(args[1].String(), args[2].String())
	if len(raw) > designlib.MaxSnapshotBytes {
		return nil, nil
	}
	if err := json.Unmarshal([]byte(raw), &sn); err != nil {
		return nil, err
	}
	l.snaps[args[0].String()] = sn
	return nil, nil
}

// end publishes the crawl. shots is [[fp, png bytes]].
func (l *library) end(args []js.Value) (any, error) {
	for i := range args[0].Length() {
		s := args[0].Index(i)
		if err := l.store.PutShot(s.Index(0).String(), bytesOf(s.Index(1))); err != nil {
			return nil, err
		}
	}
	if _, err := l.store.ReplaceSnapshots(l.snaps, l.want...); err != nil {
		return nil, err
	}
	l.crawl.EndedAt = time.Now()
	l.store.EndCrawl(l.crawl)
	if err := l.store.Save(); err != nil {
		return nil, err
	}
	s := l.store.Summary()
	return map[string]any{"pages": len(l.store.Pages()), "components": len(s.Components), "colors": len(s.Colors), "differences": s.DifferenceCount()}, nil
}
