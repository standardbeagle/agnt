package figmaexport

import (
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strings"
)

type Step struct {
	Slug        string    `json:"slug,omitempty"`
	Step        string    `json:"step,omitempty"`
	Index       int       `json:"index,omitempty"`
	Total       int       `json:"total,omitempty"`
	Tool        string    `json:"tool,omitzero"`
	FileKey     string    `json:"fileKey,omitzero"`
	Description string    `json:"description,omitzero"`
	Code        string    `json:"code,omitzero"`
	Upload      *Upload   `json:"upload,omitzero"`
	Say         string    `json:"say,omitempty"`
	Exports     []Summary `json:"exports,omitempty"`
	Status      string    `json:"status,omitempty"`
	Recorded    *int      `json:"recorded,omitempty"`
	Limits      *int      `json:"limits,omitempty"`
}

type Upload struct {
	Count   int      `json:"count"`
	NodeIDs []string `json:"nodeIds"`
	Files   []File   `json:"files"`
}

type File struct {
	Path string `json:"path"`
	Mime string `json:"mime"`
	SHA1 string `json:"sha1"`
}

type job struct {
	kind, key string
	payload   object
	nodes     []*Node
	images    []string
}

func (j job) sum() string {
	if j.kind == "images" {
		return checksum(ascii(j.images))
	}
	_, sum := assemble(j.kind, j.payload)
	return sum
}

func (e *Export) newJob(kind string, i int) job {
	key := kind
	if i > 0 {
		key = fmt.Sprintf("%s-%d", kind, i)
	}
	p := object{"k": key, "x": e.ExportID}
	if kind == "begin" || kind == "discard" {
		p["page"] = e.PageNode
	}
	if kind != "begin" {
		p["notes"] = e.Resources.Notes
		p["stage"] = e.Resources.Staging
	}
	return job{kind: kind, key: key, payload: p}
}

func flatten(root *Node) []*Node {
	var nodes []*Node
	var visit func(*Node)
	visit = func(n *Node) {
		nodes = append(nodes, n)
		for _, c := range n.Children {
			visit(c)
		}
	}
	visit(root)
	return nodes
}

func styles(n *Node) []Style {
	if n.Text == nil {
		return nil
	}
	var out []Style
	// Ranges can overlap or arrive out of order.
	if len(n.Text.Ranges) > 0 {
		ranges := slices.Clone(n.Text.Ranges)
		slices.SortFunc(ranges, func(a, b Run) int { return a.Range[0] - b.Range[0] })
		end := 0
		for _, r := range ranges {
			if r.Range[0] > end {
				break
			}
			end = max(end, r.Range[1])
		}
		if end < units(n.Text.Chars) {
			out = append(out, n.Text.Style)
		}
	} else {
		out = append(out, n.Text.Style)
	}
	for _, r := range n.Text.Ranges {
		out = append(out, r.Style)
	}
	return out
}

func fonts(nodes []*Node) []Font {
	out := []Font{}
	seen := map[string]bool{}
	for _, n := range nodes {
		for _, s := range styles(n) {
			key := ascii(s.Font)
			if !seen[key] {
				seen[key] = true
				out = append(out, s.Font)
			}
		}
	}
	return out
}

func (e *Export) schedule() ([]job, error) {
	if e.Discarding {
		j := e.newJob("discard", 0)
		r := e.Resources
		j.payload["collection"] = r.Collection
		all := [][2]string{}
		if r.Notes != "" {
			all = append(all, [2]string{"notes", r.Notes}, [2]string{"staging", r.Staging},
				[2]string{"status", r.StatusLine}, [2]string{"holder", r.Holder})
		}
		for _, id := range slices.Sorted(maps.Keys(e.Nodes)) {
			all = append(all, [2]string{id, e.Nodes[id].FigmaNodeID})
		}
		for i, id := range e.NoteIDs {
			all = append(all, [2]string{fmt.Sprintf("note%d", i+1), id})
		}
		for _, id := range slices.Sorted(maps.Keys(r.Images)) {
			all = append(all, [2]string{id, r.Images[id]})
		}
		j.payload["all"] = all
		return []job{j}, nil
	}
	root := e.Plan.Root
	nodes := flatten(root)
	ids := slices.Sorted(maps.Keys(e.Plan.Images))
	begin := e.newJob("begin", 0)
	p := begin.payload
	p["suffix"] = e.Slug[strings.LastIndexByte(e.Slug, '-')+1:]
	p["name"], p["width"], p["height"] = e.Name, root.W, root.H
	p["vars"], p["images"], p["fonts"] = e.Plan.Vars, ids, fonts(nodes)
	if e.Plan.Vars == nil {
		p["vars"] = []Variable{}
	}
	if ids == nil {
		p["images"] = []string{}
	}
	jobs := []job{begin}
	for i, group := range slices.Collect(slices.Chunk(ids, 20)) {
		j := e.newJob("images", i+1)
		j.images = group
		jobs = append(jobs, j)
	}
	builds, err := e.builds(nodes, ids)
	if err != nil {
		return nil, err
	}
	jobs = append(jobs, builds...)
	checked := true
	for i, group := range readable(nodes) {
		j := e.newJob("check", i+1)
		j.nodes = group
		j.payload["root"] = e.Nodes[root.ID].FigmaNodeID
		var rows [][2]string
		for _, n := range group {
			rows = append(rows, [2]string{n.ID, e.Nodes[n.ID].FigmaNodeID})
		}
		j.payload["rows"] = rows
		jobs = append(jobs, j)
		if _, ok := e.Steps[j.key]; !ok {
			checked = false
		}
	}
	if checked {
		jobs = append(jobs, e.notes()...)
	}
	j := e.newJob("finish", 0)
	j.payload["root"], j.payload["rootPlan"] = e.Nodes[root.ID].FigmaNodeID, root.ID
	j.payload["holder"], j.payload["line"] = e.Resources.Holder, e.Resources.StatusLine
	images := []string{}
	for _, id := range ids {
		images = append(images, e.Resources.Images[id])
	}
	j.payload["images"] = images
	all := [][2]string{}
	for _, n := range nodes {
		all = append(all, [2]string{n.ID, e.Nodes[n.ID].FigmaNodeID})
	}
	for i, id := range e.NoteIDs {
		all = append(all, [2]string{fmt.Sprintf("note%d", i+1), id})
	}
	j.payload["all"] = all
	return append(jobs, j), nil
}

// readable splits the layers so that a check's result fits use_figma's 64,000 bytes.
func readable(nodes []*Node) [][]*Node {
	var out [][]*Node
	size := 0
	for _, n := range nodes {
		row := 100 + 200*len(styles(n))
		if len(out) == 0 || len(out[len(out)-1]) == 200 || size+row > 50000 {
			out = append(out, nil)
			size = 0
		}
		out[len(out)-1] = append(out[len(out)-1], n)
		size += row
	}
	return out
}

func (e *Export) current() (job, int, int, error) {
	jobs, err := e.schedule()
	if err != nil {
		return job{}, 0, 0, err
	}
	for i, j := range jobs {
		if _, ok := e.Steps[j.key]; !ok {
			return j, i + 1, len(jobs), nil
		}
	}
	return job{}, 0, 0, errors.New("no outstanding step")
}

const firstInstructions = "You need the Figma remote MCP server connected with use_figma%s. If it is missing, stop and tell the user to connect the Figma MCP server in their AI client. Do not build the component any other way. Call whoami. If no plan has a Full seat, stop and tell the user writing needs a Full seat on a paid plan and edit access. Load Figma's figma-use skill if offered. Call create_session if offered and pass the id it returns as sessionId in every later Figma call. "
const retry = " If the call failed or the result was lost, call next again. The same step is safe to run twice."

func (e *Export) issue(j job, index, total int) (Step, error) {
	s := Step{Slug: e.Slug, Step: j.key, Index: index, Total: total, Tool: "use_figma", FileKey: e.FileKey, Description: "agnt Figma export " + e.ExportID + " " + j.key}
	if j.kind == "images" {
		s.Tool = "upload_assets"
		s.Upload = &Upload{Count: len(j.images)}
		s.Say = "Call upload_assets with fileKey, count and nodeIds as given. Replace each placeholder with the corresponding returned submitUrl in order and run these commands.\n"
		for i, id := range j.images {
			im := e.Plan.Images[id]
			if err := e.verifyImage(im); err != nil {
				return Step{}, err
			}
			path := filepath.Join(e.dir, im.File)
			s.Upload.NodeIDs = append(s.Upload.NodeIDs, e.Resources.Images[id])
			s.Upload.Files = append(s.Upload.Files, File{path, im.Mime, im.SHA1})
			s.Say += fmt.Sprintf("curl --fail-with-body -X POST -H 'Content-Type: %s' --data-binary '@%s' '<submitUrl %d>'\n", im.Mime, strings.ReplaceAll(path, "'", "'\\''"), i+1)
		}
		s.Say += "Call figma_export record with slug, step and the JSON response bodies in order as an array." + retry
	} else {
		s.Code, _ = assemble(j.kind, j.payload)
		if len(s.Code) > 50000 {
			return Step{}, fmt.Errorf("%s exceeds the 50000 character Figma limit. Select a smaller component", j.key)
		}
		if j.kind == "begin" {
			upload := ""
			if len(e.Plan.Images) > 0 {
				upload = " and upload_assets"
			}
			s.Say = fmt.Sprintf(firstInstructions, upload)
		}
		s.Say += "Send code to use_figma exactly as given with fileKey and description. Do not edit, reformat or shorten it. Then call figma_export record with slug, step and the returned string exactly." + retry
	}
	return s, nil
}

// Next returns the outstanding step. Only recording a result advances it.
func Next(root, slug string) (Step, error) { return next(root, slug, false) }

// Discard switches a building export to a repeatable cleanup step.
func Discard(root, slug string) (Step, error) { return next(root, slug, true) }

func next(root, slug string, discard bool) (Step, error) {
	var s Step
	err := locked(root, slug, func(e *Export) (bool, error) {
		if e.Status != "building" {
			if discard {
				if e.Status == "discarded" {
					s = Step{Slug: slug, Step: "done", Status: e.Status, Say: e.done(), Recorded: new(len(e.Steps)), Limits: new(len(e.Limits))}
					return false, nil
				}
				return false, errors.New("It is finished and a designer may have changed it; delete the frame in Figma.")
			}
			s = Step{Slug: e.Slug, Step: "done", Say: e.done(), Index: len(e.Steps), Total: len(e.Steps)}
			return false, nil
		}
		if discard {
			e.Discarding = true
		}
		j, i, total, err := e.current()
		if err != nil {
			return false, err
		}
		s, err = e.issue(j, i, total)
		return discard, err
	})
	return s, err
}
