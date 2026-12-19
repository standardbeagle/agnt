package proxy

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/standardbeagle/agnt/internal/boardpath"
)

// Boards are the wireframes and hi-fi designs drawn in the browser
// (scripts/board.js). Each is saved in the project as three files under
// .agnt/designs: <slug>.json (the document, the source of truth), <slug>.html
// (a static render, what the AI builds from) and an optional <slug>.png
// preview. They are plain files so they can be committed, diffed, reviewed,
// and read or written by the AI with ordinary file tools.
// docs/design/2026-12-07-boards-wireframe-and-hifi.md

// BoardDirName is the boards directory under the project's .agnt.
const BoardDirName = "designs"

const (
	maxBoardDocBytes  = 512 << 10
	maxBoardHTMLBytes = 1 << 20
	maxBoardPNGBytes  = 4 << 20
	maxBoards         = 200
)

var boardSlugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

// Board images live beside the boards, content-addressed, so a saved board
// and its .html export refer to them by a stable relative path
// ("assets/<hash>.<ext>") and an identical upload is stored once.
const (
	boardAssetDir      = "assets"
	maxBoardAssetBytes = 4 << 20
	maxBoardAssets     = 500
)

var boardAssetRe = regexp.MustCompile(`^assets/[0-9a-f]{32}\.(png|jpg|gif|webp)$`)

// boardImageKinds maps an upload's data-URL media type to its extension and
// the file signature its bytes must start with. SVG is not accepted: it is a
// document that can carry script, not a raster image.
var boardImageKinds = map[string]struct {
	ext string
	sig func([]byte) bool
}{
	"image/png":  {"png", func(b []byte) bool { return bytes.HasPrefix(b, pngSignature) }},
	"image/jpeg": {"jpg", func(b []byte) bool { return len(b) > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF }},
	"image/gif": {"gif", func(b []byte) bool {
		return bytes.HasPrefix(b, []byte("GIF87a")) || bytes.HasPrefix(b, []byte("GIF89a"))
	}},
	"image/webp": {"webp", func(b []byte) bool { return len(b) > 12 && string(b[0:4]) == "RIFF" && string(b[8:12]) == "WEBP" }},
}

var boardMediaByExt = map[string]string{"png": "image/png", "jpg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}

// BoardSummary is one entry of a board listing.
type BoardSummary struct {
	Slug     string    `json:"slug"`
	Name     string    `json:"name"`
	Fidelity string    `json:"fidelity"`
	Modified time.Time `json:"modified"`
	HasPNG   bool      `json:"has_png"`
}

// BoardSaved reports what a save wrote, relative to the project root, and
// the document's modification time (Unix ms) so the editor can tell its own
// save from a later edit on disk.
type BoardSaved struct {
	Slug     string   `json:"slug"`
	Files    []string `json:"files"`
	Modified int64    `json:"modified"`
}

// BoardStat is what the editor polls while a board is open: the document's
// modification time (Unix ms), 0 when the file is gone.
type BoardStat struct {
	Slug     string `json:"slug"`
	Modified int64  `json:"modified"`
}

// boardStore reads and writes boards under one project root.
type boardStore struct {
	root string // project root; boards live in root/.agnt/designs
}

func (s boardStore) dir(slug string) (string, error) {
	if s.root == "" {
		return "", errors.New("this proxy has no project directory, so boards cannot be saved")
	}
	dir := filepath.Join(s.root, ".agnt", BoardDirName)
	if slug == "" {
		return dir, boardpath.Check(s.root)
	}
	// Check all siblings before replacing or removing the first file.
	return dir, boardpath.Check(s.root, slug+".json", slug+".html", slug+".png")
}

// Keep filesystem mutations confined to the project even if a parent
// directory is swapped between the component checks and the operation.
func (s boardStore) mkdir(subdir string) error {
	project, err := os.OpenRoot(s.root)
	if err != nil {
		return err
	}
	defer project.Close()
	return project.MkdirAll(filepath.Join(".agnt", BoardDirName, subdir), 0o755)
}

func checkBoardSlug(slug string) error {
	if !boardSlugRe.MatchString(slug) {
		return fmt.Errorf("board name %q must be 1-64 lowercase letters, digits or dashes, starting with a letter or digit", slug)
	}
	return nil
}

// validateBoardDoc checks the shape the browser and the AI rely on: version 1,
// a root node object. Node-level checks live in board.js (validate), which
// renders the document; the store only refuses what is not a board at all.
func validateBoardDoc(raw []byte) (name, fidelity string, err error) {
	var doc struct {
		Version  int             `json:"version"`
		Name     string          `json:"name"`
		Fidelity string          `json:"fidelity"`
		Root     json.RawMessage `json:"root"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return "", "", fmt.Errorf("board is not a JSON object: %v", err)
	}
	if doc.Version != 1 {
		return "", "", fmt.Errorf("board version %d is not supported (want 1)", doc.Version)
	}
	if !bytes.HasPrefix(bytes.TrimSpace(doc.Root), []byte("{")) {
		return "", "", errors.New("board has no root node")
	}
	switch doc.Fidelity {
	case "", "wireframe", "hifi":
	default:
		return "", "", fmt.Errorf("board fidelity %q is not wireframe or hifi", doc.Fidelity)
	}
	if doc.Fidelity == "" {
		doc.Fidelity = "wireframe"
	}
	return doc.Name, doc.Fidelity, nil
}

// Limits of a board's target. board-place.js (targetProblems) has the same.
const (
	maxBoardTargetPath     = 300
	maxBoardTargetSelector = 400
)

// BoardTarget is the place on the app's page a board was drawn for.
type BoardTarget struct {
	Kind     string `json:"kind"`               // page or component
	Path     string `json:"path"`               // the route, such as /dashboard
	Selector string `json:"selector,omitempty"` // the content area, or the element a component goes beside
	Relation string `json:"relation,omitempty"` // before, after, inside or replace
}

// Check refuses a target that does not name a place. The path and the
// selector end up in the AI's build request, so neither may hold a line break
// or another control character.
func (t BoardTarget) Check() error {
	if t.Kind != "page" && t.Kind != "component" {
		return fmt.Errorf("board target kind %q is not page or component", t.Kind)
	}
	if !strings.HasPrefix(t.Path, "/") || utf8.RuneCountInString(t.Path) > maxBoardTargetPath || hasControl(t.Path) {
		return fmt.Errorf("board target path %.80q is not a path such as /dashboard", t.Path)
	}
	if t.Selector != "" || t.Kind == "component" {
		if strings.TrimSpace(t.Selector) == "" || utf8.RuneCountInString(t.Selector) > maxBoardTargetSelector || hasControl(t.Selector) {
			return fmt.Errorf("board target selector %.80q is not a CSS selector of at most %d characters", t.Selector, maxBoardTargetSelector)
		}
	}
	if t.Kind == "component" && t.Relation != "before" && t.Relation != "after" && t.Relation != "inside" && t.Relation != "replace" {
		return fmt.Errorf("board target relation %q is not before, after, inside or replace", t.Relation)
	}
	return nil
}

func hasControl(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' })
}

// validateBoardTarget checks the optional target of a board being saved. Only
// a save is refused for it: a file edited by hand still lists and opens, and
// the editor drops the bad target.
func validateBoardTarget(raw []byte) error {
	var doc struct {
		Target *BoardTarget `json:"target"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return fmt.Errorf("board target is not readable: %v", err)
	}
	if doc.Target == nil {
		return nil
	}
	return doc.Target.Check()
}

func (s boardStore) list() ([]BoardSummary, error) {
	dir, err := s.dir("")
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return []BoardSummary{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []BoardSummary{}
	for _, e := range entries {
		slug, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || e.IsDir() || checkBoardSlug(slug) != nil {
			continue
		}
		if _, err := s.dir(slug); err != nil {
			return nil, err
		}
		info, err := e.Info()
		if err != nil || info.Size() > maxBoardDocBytes {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		name, fidelity, err := validateBoardDoc(raw)
		if err != nil {
			continue
		}
		_, pngErr := os.Stat(filepath.Join(dir, slug+".png"))
		out = append(out, BoardSummary{Slug: slug, Name: name, Fidelity: fidelity, Modified: info.ModTime(), HasPNG: pngErr == nil})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Modified.After(out[j].Modified) })
	return out, nil
}

func (s boardStore) get(slug string) (json.RawMessage, error) {
	if err := checkBoardSlug(slug); err != nil {
		return nil, err
	}
	dir, err := s.dir(slug)
	if err != nil {
		return nil, err
	}
	path := filepath.Join(dir, slug+".json")
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("no board named %q in .agnt/designs", slug)
	}
	if err != nil {
		return nil, err
	}
	if info.Size() > maxBoardDocBytes {
		return nil, fmt.Errorf("board %q is %d bytes, over the %d byte limit", slug, info.Size(), maxBoardDocBytes)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if _, _, err := validateBoardDoc(raw); err != nil {
		return nil, fmt.Errorf("board %q: %v", slug, err)
	}
	return raw, nil
}

// save writes the document, its static HTML and an optional PNG preview
// (a data:image/png URL). The document is re-encoded indented so the file
// diffs well in review.
func (s boardStore) save(slug string, doc json.RawMessage, html, pngDataURL string) (BoardSaved, error) {
	if err := checkBoardSlug(slug); err != nil {
		return BoardSaved{}, err
	}
	if len(doc) > maxBoardDocBytes {
		return BoardSaved{}, fmt.Errorf("board is %d bytes, over the %d byte limit", len(doc), maxBoardDocBytes)
	}
	if _, _, err := validateBoardDoc(doc); err != nil {
		return BoardSaved{}, err
	}
	if err := validateBoardTarget(doc); err != nil {
		return BoardSaved{}, err
	}
	if len(html) > maxBoardHTMLBytes {
		return BoardSaved{}, fmt.Errorf("board HTML is %d bytes, over the %d byte limit", len(html), maxBoardHTMLBytes)
	}
	var png []byte
	if pngDataURL != "" {
		b64, ok := strings.CutPrefix(pngDataURL, "data:image/png;base64,")
		if !ok {
			return BoardSaved{}, errors.New("preview must be a data:image/png;base64 URL")
		}
		if base64.StdEncoding.DecodedLen(len(b64)) > maxBoardPNGBytes+3 {
			return BoardSaved{}, fmt.Errorf("preview is over the %d byte limit", maxBoardPNGBytes)
		}
		var err error
		if png, err = base64.StdEncoding.DecodeString(b64); err != nil {
			return BoardSaved{}, fmt.Errorf("preview is not valid base64: %v", err)
		}
		if !bytes.HasPrefix(png, pngSignature) {
			return BoardSaved{}, errors.New("preview is not a PNG")
		}
	}
	dir, err := s.dir(slug)
	if err != nil {
		return BoardSaved{}, err
	}
	if err := s.mkdir(""); err != nil {
		return BoardSaved{}, fmt.Errorf("cannot create .agnt/designs: %v", err)
	}
	if _, err := s.dir(slug); err != nil {
		return BoardSaved{}, err
	}
	if _, err := os.Stat(filepath.Join(dir, slug+".json")); errors.Is(err, os.ErrNotExist) {
		existing, err := s.list()
		if err != nil {
			return BoardSaved{}, err
		}
		if len(existing) >= maxBoards {
			return BoardSaved{}, fmt.Errorf("the project already has %d boards, the limit; delete one first", maxBoards)
		}
	}

	var pretty bytes.Buffer
	if err := json.Indent(&pretty, doc, "", "  "); err != nil {
		return BoardSaved{}, err
	}
	pretty.WriteByte('\n')
	rel := filepath.ToSlash(filepath.Join(".agnt", BoardDirName))
	saved := BoardSaved{Slug: slug}
	write := func(name string, data []byte) error {
		if err := s.writeFileAtomic(name, data); err != nil {
			return fmt.Errorf("cannot write %s: %v", name, err)
		}
		saved.Files = append(saved.Files, rel+"/"+name)
		return nil
	}
	// Indentation can push a valid snapshot over the read limit. Keep
	// the already validated input in that case so the board can reopen.
	data := pretty.Bytes()
	if len(data) > maxBoardDocBytes {
		data = doc
	}
	if err := write(slug+".json", data); err != nil {
		return BoardSaved{}, err
	}
	if html != "" {
		if err := write(slug+".html", []byte(html)); err != nil {
			return saved, err
		}
	}
	if png != nil {
		if err := write(slug+".png", png); err != nil {
			return saved, err
		}
	}
	if info, err := os.Stat(filepath.Join(dir, slug+".json")); err == nil {
		saved.Modified = info.ModTime().UnixMilli()
	}
	return saved, nil
}

// stat reports the document's modification time, so an open editor notices
// when the AI (or anyone) rewrote the file.
func (s boardStore) stat(slug string) (BoardStat, error) {
	if err := checkBoardSlug(slug); err != nil {
		return BoardStat{}, err
	}
	dir, err := s.dir(slug)
	if err != nil {
		return BoardStat{}, err
	}
	info, err := os.Stat(filepath.Join(dir, slug+".json"))
	if errors.Is(err, os.ErrNotExist) {
		return BoardStat{Slug: slug}, nil
	}
	if err != nil {
		return BoardStat{}, err
	}
	return BoardStat{Slug: slug, Modified: info.ModTime().UnixMilli()}, nil
}

// putAsset stores an uploaded image (a data:image/… base64 URL) and returns
// its path relative to the designs directory.
func (s boardStore) putAsset(dataURL string) (string, error) {
	head, b64, ok := strings.Cut(dataURL, ",")
	media, isB64 := strings.CutSuffix(strings.TrimPrefix(head, "data:"), ";base64")
	kind, known := boardImageKinds[media]
	if !ok || !strings.HasPrefix(head, "data:") || !isB64 || !known {
		return "", errors.New("an image must be a PNG, JPEG, GIF or WebP data URL")
	}
	if base64.StdEncoding.DecodedLen(len(b64)) > maxBoardAssetBytes+3 {
		return "", fmt.Errorf("the image is over the %d MB limit", maxBoardAssetBytes>>20)
	}
	data, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return "", fmt.Errorf("the image is not valid base64: %v", err)
	}
	if len(data) > maxBoardAssetBytes {
		return "", fmt.Errorf("the image is over the %d MB limit", maxBoardAssetBytes>>20)
	}
	if !kind.sig(data) {
		return "", fmt.Errorf("the file is not a %s image", strings.TrimPrefix(media, "image/"))
	}
	dir, err := s.dir("")
	if err != nil {
		return "", err
	}
	adir := filepath.Join(dir, boardAssetDir)
	if err := s.mkdir(boardAssetDir); err != nil {
		return "", fmt.Errorf("cannot create .agnt/designs/assets: %v", err)
	}
	sum := sha256.Sum256(data)
	name := hex.EncodeToString(sum[:16]) + "." + kind.ext
	rel := boardAssetDir + "/" + name
	if err := boardpath.Check(s.root, rel); err != nil {
		return "", err
	}
	if _, err := os.Stat(filepath.Join(adir, name)); err == nil {
		return rel, nil // the same image is already stored
	}
	if entries, err := os.ReadDir(adir); err == nil && len(entries) >= maxBoardAssets {
		return "", fmt.Errorf("the project already has %d board images, the limit", maxBoardAssets)
	}
	if err := s.writeFileAtomic(rel, data); err != nil {
		return "", fmt.Errorf("cannot write the image: %v", err)
	}
	return rel, nil
}

// getAsset returns a stored image as a data URL, for the editor to show.
func (s boardStore) getAsset(rel string) (string, error) {
	if !boardAssetRe.MatchString(rel) {
		return "", fmt.Errorf("%q is not a board image path", rel)
	}
	dir, err := s.dir("")
	if err != nil {
		return "", err
	}
	if err := boardpath.Check(s.root, rel); err != nil {
		return "", err
	}
	path := filepath.Join(dir, filepath.FromSlash(rel))
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("no board image %s", rel)
	}
	if info.Size() > maxBoardAssetBytes {
		return "", fmt.Errorf("board image %s is over the size limit", rel)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	ext := rel[strings.LastIndexByte(rel, '.')+1:]
	return "data:" + boardMediaByExt[ext] + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

func (s boardStore) remove(slug string) error {
	if err := checkBoardSlug(slug); err != nil {
		return err
	}
	dir, err := s.dir(slug)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(dir, slug+".json")); errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("no board named %q in .agnt/designs", slug)
	}
	project, err := os.OpenRoot(s.root)
	if err != nil {
		return err
	}
	defer project.Close()
	for _, ext := range []string{".json", ".html", ".png"} {
		if err := boardpath.Check(s.root, slug+ext); err != nil {
			return err
		}
		if err := project.Remove(filepath.Join(".agnt", BoardDirName, slug+ext)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// writeFileAtomic writes via a temp file and rename so a reader (the AI, an
// editor, git) never sees half a board.
func (s boardStore) writeFileAtomic(rel string, data []byte) error {
	if err := boardpath.Check(s.root, rel); err != nil {
		return err
	}
	project, err := os.OpenRoot(s.root)
	if err != nil {
		return err
	}
	defer project.Close()
	dir, err := project.OpenRoot(filepath.Join(".agnt", BoardDirName, filepath.Dir(rel)))
	if err != nil {
		return err
	}
	defer dir.Close()
	name := ".board-" + rand.Text()
	tmp, err := dir.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer dir.Remove(name)
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := boardpath.Check(s.root, rel); err != nil {
		return err
	}
	return dir.Rename(name, filepath.Base(rel))
}

// handleBoardRequest serves the browser's board_request frames: list, get,
// save, delete, stat (the open editor's change check) and context (the
// project's UI stack for the build request). The caller has already refused untrusted connections.
func (ps *ProxyServer) handleBoardRequest(conn wsJSONWriter, data map[string]interface{}) {
	requestID := getStringField(data, "request_id")
	params := getMapField(data, "params")
	reply := func(result interface{}, err error) {
		msg := ""
		if err != nil {
			msg = err.Error()
		}
		writeControlResponse(conn, "board_response", requestID, result, msg)
	}
	store := boardStore{root: ps.Path}
	slug := getStringField(params, "slug")
	switch action := getStringField(data, "action"); action {
	case "list":
		reply(store.list())
	case "get":
		doc, err := store.get(slug)
		reply(doc, err)
	case "save":
		doc, err := json.Marshal(params["doc"])
		if err != nil {
			reply(nil, fmt.Errorf("board cannot be encoded: %v", err))
			return
		}
		// A review can stay open across an external edit. Check even the
		// first save, when another board might already own this slug.
		if expected, ok := params["expectedModified"].(float64); ok {
			st, err := store.stat(slug)
			if err != nil {
				reply(nil, err)
				return
			}
			if st.Modified != int64(expected) {
				reply(map[string]any{"conflict": true, "modified": st.Modified}, nil)
				return
			}
		}
		reply(store.save(slug, doc, getStringField(params, "html"), getStringField(params, "png")))
	case "delete":
		err := store.remove(slug)
		reply(map[string]string{"slug": slug}, err)
	case "stat":
		reply(store.stat(slug))
	case "asset_put":
		path, err := store.putAsset(getStringField(params, "data"))
		reply(map[string]string{"path": path}, err)
	case "asset_get":
		data, err := store.getAsset(getStringField(params, "path"))
		reply(map[string]string{"data": data}, err)
	case "context":
		// What the build request names: the project's UI stack.
		result := map[string]any{"stack": detectDesignStack(ps.Path)}
		if slug != "" {
			st, err := store.stat(slug)
			if err != nil {
				reply(nil, err)
				return
			}
			result["modified"] = st.Modified
		}
		reply(result, nil)
	default:
		reply(nil, fmt.Errorf("unknown board action %q (want list, get, save, delete, stat, context, asset_put or asset_get)", action))
	}
}
