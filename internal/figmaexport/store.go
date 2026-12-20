// Package figmaexport stores browser plans and drives resumable Figma MCP calls.
package figmaexport

import (
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type Summary struct {
	Slug     string    `json:"slug"`
	ExportID string    `json:"exportId"`
	Name     string    `json:"name"`
	Created  time.Time `json:"created"`
	Status   string    `json:"status"`
	FileURL  string    `json:"fileUrl"`
}

type Resources struct {
	Notes      string            `json:"notes"`
	StatusLine string            `json:"statusLine"`
	Staging    string            `json:"staging"`
	Holder     string            `json:"holder"`
	Collection string            `json:"collection"`
	Vars       map[string]string `json:"vars"`
	Images     map[string]string `json:"images"`
}

type Resolved struct {
	Family string `json:"family"`
	Style  string `json:"style"`
	Why    string `json:"why"`
}

type Receipt struct {
	Sum        string    `json:"sum"`
	RecordedAt time.Time `json:"recordedAt"`
	Recovered  bool      `json:"recovered"`
	Digest     string    `json:"digest"`
}

type Correspondence struct {
	FigmaNodeID   string            `json:"figmaNodeId"`
	Step          string            `json:"step"`
	Role          string            `json:"role"`
	SnapshotNodes []json.RawMessage `json:"snapshotNodes"`
	Inverse       json.RawMessage   `json:"inverse"`
}

type State struct {
	Summary
	V               string                    `json:"v"`
	FileKey         string                    `json:"fileKey"`
	PageNode        string                    `json:"pageNode"`
	SnapshotHash    string                    `json:"snapshotHash"`
	PlanHash        string                    `json:"planHash"`
	DestinationHash string                    `json:"destinationHash"`
	Steps           map[string]Receipt        `json:"steps"`
	Resources       Resources                 `json:"resources"`
	Fonts           []Resolved                `json:"fonts"`
	Nodes           map[string]Correspondence `json:"nodes"`
	FontLimits      int                       `json:"fontLimits,omitempty"`
	FontShifted     []string                  `json:"fontShifted,omitempty"`
	NoteIDs         []string                  `json:"noteIds"`
	Discarding      bool                      `json:"discarding,omitempty"`
}

type Export struct {
	State
	Limits   []Limit
	Plan     Plan
	Snapshot Snapshot
	dir      string
	storage  *os.Root
}

var slugRE = regexp.MustCompile("^[a-z0-9][a-z0-9-]{0,55}-[a-f0-9]{6}$")
var nonSlug = regexp.MustCompile("[^a-z0-9]+")
var extensions = map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}

func digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

func (s State) destinationDigest() string {
	return digest([]byte(ascii([]string{s.FileURL, s.FileKey, s.PageNode})))
}

func randomID(size int) (string, error) {
	b := make([]byte, size)
	_, err := rand.Read(b)
	return hex.EncodeToString(b), err
}

func images(plan Plan, src []ImageData) (map[string][]byte, error) {
	out := map[string][]byte{}
	seen := map[string]bool{}
	total := 0
	if len(src) != len(plan.Images) {
		return nil, errors.New("missing or extra images")
	}
	for _, a := range src {
		im := plan.Images[a.ID]
		if !imageID.MatchString(a.ID) || im == nil || im.W <= 0 || im.H <= 0 || seen[a.ID] || extensions[im.Mime] == "" {
			return nil, errors.New("invalid image id or type")
		}
		seen[a.ID] = true
		encoded, ok := strings.CutPrefix(a.DataURL, "data:"+im.Mime+";base64,")
		if !ok || len(encoded) > 14<<20 {
			return nil, errors.New("invalid or oversized image data URL")
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		total += len(data)
		if total > 8<<20 || len(data) > 10<<20 {
			return nil, errors.New("images exceed 8 MiB. Select a smaller component")
		}
		if err != nil || im.Bytes != len(data) || http.DetectContentType(data) != im.Mime {
			return nil, errors.New("image bytes do not match the declared size or type")
		}
		im.SHA1 = fmt.Sprintf("%x", sha1.Sum(data))
		im.File = "images/" + im.SHA1 + "." + extensions[im.Mime]
		out[im.File] = data
	}
	return out, nil
}

func check(r *os.Root, name string) error {
	info, err := r.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing symlink in Figma export: %s", name)
	}
	return nil
}

func directory(root string, create bool, names ...string) (*os.Root, error) {
	r, err := os.OpenRoot(root)
	if err != nil {
		return nil, err
	}
	for _, name := range append([]string{".agnt", "figma"}, names...) {
		if err = check(r, name); err == nil && create {
			err = r.Mkdir(name, 0700)
			if errors.Is(err, os.ErrExist) {
				err = nil
			}
		}
		if err != nil {
			r.Close()
			return nil, err
		}
		child, err := r.OpenRoot(name)
		r.Close()
		if err != nil {
			return nil, err
		}
		r = child
	}
	return r, nil
}

func read(r *os.Root, name string) ([]byte, error) {
	if err := check(r, name); err != nil {
		return nil, err
	}
	info, err := r.Stat(name)
	if err != nil {
		return nil, err
	}
	const cap = 32 << 20
	if !info.Mode().IsRegular() || info.Size() > cap {
		return nil, errors.New("invalid export file")
	}
	f, err := r.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, cap))
}

func atomic(r *os.Root, name string, b []byte) error {
	if err := check(r, name); err != nil {
		return err
	}
	id, err := randomID(3)
	if err != nil {
		return err
	}
	tmp := ".tmp-" + id
	f, err := r.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer r.Remove(tmp)
	_, err = f.Write(b)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return r.Rename(tmp, name)
}

func writeJSON(r *os.Root, name string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return atomic(r, name, b)
}

// Save publishes a new immutable snapshot and plan under a fresh slug.
func Save(root string, req SaveRequest) (Saved, error) {
	var zero Saved
	key, page, err := ParseFileURL(req.FileURL)
	if err != nil {
		return zero, err
	}
	if !validName(req.Name) || len(req.Snapshot)+len(req.Plan) > 16<<20 {
		return zero, errors.New("invalid export name or size")
	}
	p, s, err := validate(req.Plan, req.Snapshot)
	if err != nil {
		return zero, err
	}
	files, err := images(p, req.Images)
	if err != nil {
		return zero, err
	}
	id, err := randomID(16)
	if err != nil {
		return zero, err
	}
	suffix, err := randomID(3)
	if err != nil {
		return zero, err
	}
	base := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(req.Name), "-"), "-")
	if base == "" {
		base = "component"
	}
	slug := base[:min(len(base), 56)] + "-" + suffix
	summary := Summary{slug, id, req.Name, time.Now().UTC(), "building", req.FileURL}
	if p.Limits == nil {
		p.Limits = []Limit{}
	}
	e := Export{
		State: State{
			Summary: summary, V: "agnt.figma.map/1", FileKey: key, PageNode: page,
			SnapshotHash: digest(req.Snapshot), Steps: map[string]Receipt{}, Nodes: map[string]Correspondence{},
		},
		Plan: p, Snapshot: s, Limits: p.Limits,
	}
	plan, err := json.Marshal(p)
	if err != nil {
		return zero, err
	}
	e.PlanHash = digest(plan)
	e.DestinationHash = e.destinationDigest()
	steps, err := e.schedule()
	if err != nil {
		return zero, err
	}
	if _, err = e.issue(steps[0], 1, len(steps)); err != nil {
		return zero, err
	}
	parent, err := directory(root, true)
	if err != nil {
		return zero, err
	}
	defer parent.Close()
	if err = parent.Mkdir(slug, 0700); err != nil {
		return zero, err
	}
	ok := false
	defer func() {
		if !ok {
			parent.RemoveAll(slug)
		}
	}()
	r, err := parent.OpenRoot(slug)
	if err != nil {
		return zero, err
	}
	defer r.Close()
	if err = r.Mkdir("images", 0700); err != nil {
		return zero, err
	}
	files["snapshot.json"] = req.Snapshot
	for name, b := range files {
		if err = atomic(r, name, b); err != nil {
			return zero, err
		}
	}
	if err = atomic(r, "plan.json", plan); err != nil {
		return zero, err
	}
	if err = writeJSON(r, "limits.json", e.Limits); err != nil {
		return zero, err
	}
	// Publish last. List ignores directories without a map.
	if err = writeJSON(r, "map.json", e.State); err != nil {
		return zero, err
	}
	ok = true
	return Saved{slug, id, filepath.ToSlash(filepath.Join(".agnt", "figma", slug)), len(steps), len(e.Limits)}, nil
}

// List returns published exports in descending creation order.
func List(root string) ([]Summary, error) {
	list := []Summary{}
	r, err := directory(root, false)
	if errors.Is(err, os.ErrNotExist) {
		return list, nil
	}
	if err != nil {
		return nil, err
	}
	defer r.Close()
	f, err := r.Open(".")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	entries, err := f.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	for _, d := range entries {
		if !slugRE.MatchString(d.Name()) {
			continue
		}
		if err = check(r, d.Name()); err != nil {
			return nil, err
		}
		b, err := read(r, d.Name()+"/map.json")
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		var s Summary
		if err = json.Unmarshal(b, &s); err != nil {
			return nil, err
		}
		list = append(list, s)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Created.After(list[j].Created) })
	return list, nil
}

// A pending transaction is replayed under the same exclusive lock after interruption.
type transaction struct {
	Map    State
	Limits []Limit
}

func (tx transaction) commit(r *os.Root) error {
	if err := writeJSON(r, "limits.json", tx.Limits); err != nil {
		return err
	}
	if err := writeJSON(r, "map.json", tx.Map); err != nil {
		return err
	}
	return r.Remove(".pending")
}

// Load reads one export after recovering any interrupted record.
func Load(root, slug string) (Export, error) {
	var out Export
	err := locked(root, slug, func(e *Export) (bool, error) { out = *e; out.storage = nil; return false, nil })
	return out, err
}

func locked(root, slug string, fn func(*Export) (bool, error)) error {
	if !slugRE.MatchString(slug) {
		return errors.New("invalid Figma export slug")
	}
	r, err := directory(root, false, slug)
	if err != nil {
		return err
	}
	defer r.Close()
	if err = check(r, ".lock"); err != nil {
		return err
	}
	lock, err := r.OpenFile(".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return fmt.Errorf("cannot lock export, retry when free: %w", err)
	}
	defer lock.Close()
	if err = exclusive(lock); err != nil {
		return fmt.Errorf("lock Figma export: %w", err)
	}
	for _, name := range []string{"map.json", "limits.json", "images"} {
		if err = check(r, name); err != nil {
			return err
		}
	}
	if b, err := read(r, ".pending"); err == nil {
		var tx transaction
		if err = decode(b, &tx); err != nil {
			return err
		}
		if err = tx.commit(r); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	var e Export
	for name, dst := range map[string]any{"map.json": &e.State, "limits.json": &e.Limits} {
		b, err := read(r, name)
		if err != nil {
			return err
		}
		if err = decode(b, dst); err != nil {
			return err
		}
	}
	if e.destinationDigest() != e.DestinationHash {
		return errors.New("Figma destination changed since save. Prepare a new export.")
	}
	if _, err := hex.DecodeString(e.ExportID); err != nil || len(e.ExportID) != 32 {
		return errors.New("invalid export id")
	}
	if e.V != "agnt.figma.map/1" || e.Slug != slug || !keyRE.MatchString(e.FileKey) || e.Steps == nil || e.Nodes == nil {
		return errors.New("invalid export map")
	}
	snap, err := read(r, "snapshot.json")
	if err != nil {
		return err
	}
	if digest(snap) != e.SnapshotHash {
		return errors.New("snapshot changed since save")
	}
	plan, err := read(r, "plan.json")
	if err != nil {
		return err
	}
	if digest(plan) != e.PlanHash {
		return errors.New("Figma plan changed since save. Prepare a new export.")
	}
	e.Plan, e.Snapshot, err = validate(plan, snap)
	if err != nil {
		return err
	}
	if e.FontLimits < 0 || e.FontLimits > len(e.Limits)-len(e.Plan.Limits) {
		return errors.New("invalid export limits")
	}
	e.dir, err = filepath.Abs(filepath.Join(root, ".agnt", "figma", slug))
	if err != nil {
		return err
	}
	for id, im := range e.Plan.Images {
		if !imageID.MatchString(id) || im == nil || extensions[im.Mime] == "" || im.File != "images/"+im.SHA1+"."+extensions[im.Mime] || len(im.SHA1) != 40 {
			return errors.New("invalid image path")
		}
		if _, err = hex.DecodeString(im.SHA1); err != nil {
			return err
		}
		if err = check(r, im.File); err != nil {
			return err
		}
	}
	e.storage = r
	changed, err := fn(&e)
	if err != nil || !changed {
		return err
	}
	tx := transaction{e.State, e.Limits}
	if err = writeJSON(r, ".pending", tx); err != nil {
		return err
	}
	return tx.commit(r)
}

func (e *Export) verifyImage(im *Image) error {
	data, err := read(e.storage, im.File)
	if err != nil {
		return err
	}
	if len(data) != im.Bytes || fmt.Sprintf("%x", sha1.Sum(data)) != im.SHA1 || http.DetectContentType(data) != im.Mime {
		return errors.New("image changed since save")
	}
	return nil
}
