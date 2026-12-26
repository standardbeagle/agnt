package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"time"

	cdpruntime "github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

// takeSnapshots goes back to the pages where an element is spaced unlike its
// kind and saves an HTML and CSS copy of it, and of a usual one. Which
// elements differ is known only once every page has been read. What could not
// be copied is noted on the crawl; the difference itself is still listed. It
// spends at most half the time the crawl has left, so running out here does
// not count as a crawl cut short. After an interrupted crawl it copies nothing
// and marks the copies there are as old.
func (v *designVisitor) takeSnapshots(ctx context.Context) {
	if end, ok := ctx.Deadline(); ok {
		var stop context.CancelFunc
		ctx, stop = context.WithTimeout(ctx, time.Until(end)/2)
		defer stop()
	}
	byPath, over := v.store.Summary().SnapshotsWanted()
	var wanted []string
	paths := make([]string, 0, len(byPath))
	for p := range byPath {
		paths = append(paths, p)
		for _, w := range byPath[p] {
			wanted = append(wanted, w.FP)
		}
	}
	sort.Strings(paths)
	snaps := map[string]designlib.Snapshot{}
	for _, p := range paths {
		if ctx.Err() != nil {
			break
		}
		v.state.mu.Lock()
		v.state.current = p
		v.state.mu.Unlock()
		v.snapshotPage(ctx, p, byPath[p], snaps)
	}
	sort.Strings(wanted)
	missed, err := v.store.ReplaceSnapshots(snaps, wanted...)
	if err != nil {
		v.stateNotes = append(v.stateNotes, "saving copies of the spacing differences: "+err.Error())
		return
	}
	if missed += over; missed > 0 {
		v.stateNotes = append(v.stateNotes, fmt.Sprintf("%d spacing examples have no saved copy (the page changed, or a limit was reached); their values are still listed", missed))
	}
}

func (v *designVisitor) snapshotPage(ctx context.Context, path string, want []designlib.SpacingVersion, snaps map[string]designlib.Snapshot) {
	navCtx, _, done, err := v.open(ctx, path)
	defer done()
	if err != nil {
		return
	}
	await := func(p *cdpruntime.EvaluateParams) *cdpruntime.EvaluateParams { return p.WithAwaitPromise(true) }
	if err := cdp.Run(navCtx, cdp.Evaluate(`window.__devtool_designlib.settle({quietMs: 400, maxMs: 5000}).then(function(){return true})`, nil, await)); err != nil {
		return
	}
	for _, w := range want {
		sel, _ := json.Marshal(w.Examples[0].Sel)
		var raw string
		if err := cdp.Run(navCtx, cdp.Evaluate(`JSON.stringify(window.__devtool_designlib.snapshot(`+string(sel)+`))`, &raw)); err != nil || raw == "null" || len(raw) > designlib.MaxSnapshotBytes {
			continue
		}
		var sn designlib.Snapshot
		if json.Unmarshal([]byte(raw), &sn) != nil || !w.Shows(&sn) {
			continue
		}
		snaps[w.FP] = sn
	}
}
