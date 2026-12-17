// Command gencaniemail refreshes internal/outbox/caniemail.json, the pinned
// snapshot of the caniemail.com support data the outbox's compatibility
// check reads. It is the only place that fetches the data; agnt never does
// at run time.
//
//	go generate ./internal/outbox   (or: go run ./internal/outbox/gencaniemail > internal/outbox/caniemail.json)
//
// The data is © Rémi Parmentier and contributors, MIT licence
// (https://github.com/hteumeuleu/caniemail); see caniemail-LICENSE.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"
)

const source = "https://www.caniemail.com/api/data.json"

type feature struct {
	Slug     string            `json:"slug"`
	Title    string            `json:"title"`
	URL      string            `json:"url"`
	Category string            `json:"category"`
	Notes    map[string]string `json:"notes,omitempty"`
	// Support is family -> platform -> tested version or date -> result
	// ("y", "n", "a #1", "u"), as caniemail.com publishes it.
	Support map[string]map[string]map[string]string `json:"support"`
}

func main() {
	c := &http.Client{Timeout: 60 * time.Second}
	resp, err := c.Get(source)
	if err != nil {
		fail(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		fail(fmt.Errorf("%s: %s", source, resp.Status))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		fail(err)
	}
	var in struct {
		APIVersion string            `json:"api_version"`
		Updated    string            `json:"last_update_date"`
		Nicenames  map[string]any    `json:"nicenames"`
		Data       []json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(body, &in); err != nil {
		fail(err)
	}
	out := struct {
		Source     string         `json:"source"`
		Licence    string         `json:"licence"`
		APIVersion string         `json:"api_version"`
		Updated    string         `json:"updated"`
		Nicenames  map[string]any `json:"nicenames"`
		Features   []feature      `json:"features"`
	}{source, "MIT, © Rémi Parmentier and contributors (https://github.com/hteumeuleu/caniemail)", in.APIVersion, in.Updated, in.Nicenames, nil}
	for _, raw := range in.Data {
		var f struct {
			Slug, Title, URL, Category string
			NotesByNum                 map[string]string                       `json:"notes_by_num"`
			Stats                      map[string]map[string]map[string]string `json:"stats"`
		}
		if err := json.Unmarshal(raw, &f); err != nil {
			fail(err)
		}
		g := feature{Slug: f.Slug, Title: f.Title, URL: f.URL, Category: f.Category, Notes: f.NotesByNum, Support: map[string]map[string]map[string]string{}}
		for fam, plats := range f.Stats {
			for plat, byDate := range plats {
				for d, v := range byDate {
					if g.Support[fam] == nil {
						g.Support[fam] = map[string]map[string]string{}
					}
					if g.Support[fam][plat] == nil {
						g.Support[fam][plat] = map[string]string{}
					}
					g.Support[fam][plat][d] = strings.TrimSpace(v)
				}
			}
		}
		out.Features = append(out.Features, g)
	}
	sort.Slice(out.Features, func(i, j int) bool { return out.Features[i].Slug < out.Features[j].Slug })
	enc := json.NewEncoder(os.Stdout)
	if err := enc.Encode(out); err != nil {
		fail(err)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "gencaniemail:", err)
	os.Exit(1)
}
