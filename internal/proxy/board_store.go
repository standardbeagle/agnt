package proxy

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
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

func (s boardStore) dir() (string, error) {
	if s.root == "" {
		return "", errors.New("this proxy has no project directory, so boards cannot be saved")
	}
	return filepath.Join(s.root, ".agnt", BoardDirName), nil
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

func (s boardStore) list() ([]BoardSummary, error) {
	dir, err := s.dir()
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
	dir, err := s.dir()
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
	dir, err := s.dir()
	if err != nil {
		return BoardSaved{}, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return BoardSaved{}, fmt.Errorf("cannot create .agnt/designs: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, slug+".json")); errors.Is(err, os.ErrNotExist) {
		existing, _ := s.list()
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
		if err := writeFileAtomic(filepath.Join(dir, name), data); err != nil {
			return fmt.Errorf("cannot write %s: %v", name, err)
		}
		saved.Files = append(saved.Files, rel+"/"+name)
		return nil
	}
	if err := write(slug+".json", pretty.Bytes()); err != nil {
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
	dir, err := s.dir()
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

func (s boardStore) remove(slug string) error {
	if err := checkBoardSlug(slug); err != nil {
		return err
	}
	dir, err := s.dir()
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(dir, slug+".json")); errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("no board named %q in .agnt/designs", slug)
	}
	for _, ext := range []string{".json", ".html", ".png"} {
		if err := os.Remove(filepath.Join(dir, slug+ext)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// writeFileAtomic writes via a temp file and rename so a reader (the AI, an
// editor, git) never sees half a board.
func writeFileAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".board-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(name)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(name)
		return err
	}
	if err := os.Chmod(name, 0o644); err != nil {
		_ = os.Remove(name)
		return err
	}
	if err := os.Rename(name, path); err != nil {
		_ = os.Remove(name)
		return err
	}
	return nil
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
		reply(store.save(slug, doc, getStringField(params, "html"), getStringField(params, "png")))
	case "delete":
		err := store.remove(slug)
		reply(map[string]string{"slug": slug}, err)
	case "stat":
		reply(store.stat(slug))
	case "context":
		// What the build request names: the project's UI stack.
		reply(map[string]string{"stack": detectDesignStack(ps.Path)}, nil)
	default:
		reply(nil, fmt.Errorf("unknown board action %q (want list, get, save, delete, stat or context)", action))
	}
}
