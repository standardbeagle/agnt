package replaytest

import (
	"fmt"
	"sort"
	"strings"
)

// Unused recordings.
//
// A replay that passes while most of its recordings were never asked for
// tested less than it was recorded to: typically the steps that moved to the
// next page were not recorded (or failed), so every document and call after
// them sat unused. Each run lists the recordings it never served
// (SeedResult.Unused, Report.UnusedRecordings, Comparison.UnusedRecordings),
// and its notes say so in words. By default that is a warning; with
// fail_on_unused (Driver.FailOnUnused) an unused recording fails the run.
//
// A recording counts as used when replay answered a request with it. Notes
// and failures name each one by its key, with its query values (minus the
// ones replay does not compare) so two calls to one endpoint can be told
// apart.

// UnusedLabel names a recording in the unused list: "document GET /login",
// "data GET /wp-admin/admin-ajax.php ?action (action=load_b)".
func UnusedLabel(r Recording) string {
	kind := r.Kind
	if kind == "" {
		kind = KindData
	}
	label := kind + " " + labelledKey(r)
	var parts []string
	for k, vs := range r.Match.Query {
		if queryIgnored(k, nil) || len(vs) == 0 || isRedactedValue(vs[0]) {
			continue
		}
		parts = append(parts, k+"="+strings.Join(vs, ","))
	}
	if len(parts) > 0 {
		sort.Strings(parts)
		label += " (" + strings.Join(parts, "&") + ")"
	}
	return label
}

// Unused lists, in recorded order, the recordings this run never served.
func (rs *replayServer) Unused() []string {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	var out []string
	for _, r := range rs.order {
		if r.used == 0 {
			out = append(out, UnusedLabel(*r.rec))
		}
	}
	return out
}

// unusedNote says in words what an unused list means for the run.
func unusedNote(unused []string, total int) string {
	if len(unused) == 0 {
		return ""
	}
	docs := 0
	for _, u := range unused {
		if strings.HasPrefix(u, KindDocument+" ") {
			docs++
		}
	}
	msg := fmt.Sprintf("%d of %d recording(s) were never requested: %s", len(unused), total, joinFew(unused, 6))
	if docs > 0 {
		msg += fmt.Sprintf(". The run never loaded %d recorded document(s): the steps that navigated there were not recorded or did not run, so those pages were not tested; record the flow again, or add the steps (edit set_step)", docs)
	}
	return msg + " (fail_on_unused: true makes this a failure)"
}

// commonUnused returns the recordings every run left unused, in the first
// run's order.
func commonUnused(runs [][]string) []string {
	if len(runs) == 0 {
		return nil
	}
	count := map[string]int{}
	for _, r := range runs {
		seen := map[string]bool{}
		for _, u := range r {
			if !seen[u] {
				seen[u] = true
				count[u]++
			}
		}
	}
	var out []string
	for _, u := range runs[0] {
		if count[u] == len(runs) {
			out = append(out, u)
			count[u] = 0
		}
	}
	return out
}
