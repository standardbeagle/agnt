package tools

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"

	"github.com/standardbeagle/agnt/internal/publish"
)

var boardSlugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

// boardImageRef matches an uploaded image as the board export writes it: a
// src naming a content-addressed file beside the board.
var boardImageRef = regexp.MustCompile(`src="(assets/[0-9a-f]{32}\.(png|jpg|gif|webp))"`)

var boardImageMedia = map[string]string{"png": "image/png", "jpg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}

// inlineBoardImages replaces each uploaded image reference with the image as
// a data: URL, so the published page carries its images: the public plane
// serves no project files, and its CSP allows images only from 'self' and
// data:. A missing image is an error, not a silently broken picture. The
// size of the result is bounded by the daemon (publish.MaxBoardHTMLBytes).
func inlineBoardImages(designsDir, body string) (string, error) {
	var missing error
	cache := map[string]string{}
	out := boardImageRef.ReplaceAllStringFunc(body, func(m string) string {
		sub := boardImageRef.FindStringSubmatch(m)
		rel, ext := sub[1], sub[2]
		if data, ok := cache[rel]; ok {
			return `src="` + data + `"`
		}
		raw, err := os.ReadFile(filepath.Join(designsDir, filepath.FromSlash(rel)))
		if err != nil {
			if missing == nil {
				missing = fmt.Errorf("image .agnt/designs/%s is missing: %v", rel, err)
			}
			return m
		}
		data := "data:" + boardImageMedia[ext] + ";base64," + base64.StdEncoding.EncodeToString(raw)
		cache[rel] = data
		return `src="` + data + `"`
	})
	if missing != nil {
		return "", missing
	}
	if len(out) > publish.MaxBoardHTMLBytes {
		return "", fmt.Errorf("with its images the board is %d KiB, over the %d KiB a shared board may be; use smaller images", len(out)>>10, publish.MaxBoardHTMLBytes>>10)
	}
	return out, nil
}

// maxBoardExportBytes bounds the export read; the board's own caps
// (publish.MaxBoardHTMLBytes + MaxBoardCSSBytes) are checked by the daemon.
const maxBoardExportBytes = 1 << 20

// boardArtifact builds the published-walkthrough JSON for a saved board: the
// board's export (.agnt/designs/<slug>.html, written by the board editor) split
// into stylesheet and markup. A walkthrough given alongside supplies the title
// and steps; otherwise the board is published on its own. The daemon
// sanitizes and validates the result (publish.DecodePublishedWalkthrough).
func boardArtifact(projectPath, slug string, walkthrough json.RawMessage) (json.RawMessage, error) {
	if !boardSlugRe.MatchString(slug) {
		return nil, fmt.Errorf("board %q is not a board name (lowercase letters, digits and dashes)", slug)
	}
	if projectPath == "" {
		return nil, errors.New("board: could not determine the project path")
	}
	path := filepath.Join(projectPath, ".agnt", "designs", slug+".html")
	info, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("board %q: no export at .agnt/designs/%s.html (save the board in the editor first): %v", slug, slug, err)
	}
	if info.Size() > maxBoardExportBytes {
		return nil, fmt.Errorf("board %q: export is %d bytes, over the %d byte limit", slug, info.Size(), maxBoardExportBytes)
	}
	page, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("board %q: %v", slug, err)
	}
	title, css, body, err := publish.ExtractBoardExport(string(page))
	if err != nil {
		return nil, fmt.Errorf("board %q: %v", slug, err)
	}
	body, err = inlineBoardImages(filepath.Join(projectPath, ".agnt", "designs"), body)
	if err != nil {
		return nil, fmt.Errorf("board %q: %v", slug, err)
	}
	art := map[string]any{}
	if len(walkthrough) > 0 {
		if err := json.Unmarshal(walkthrough, &art); err != nil {
			return nil, fmt.Errorf("walkthrough is not a JSON object: %v", err)
		}
	}
	if _, ok := art["version"]; !ok {
		art["version"] = string(publish.SchemaV1)
	}
	if _, ok := art["id"]; !ok {
		art["id"] = slug
	}
	if t, _ := art["title"].(string); t == "" {
		if title == "" {
			title = slug
		}
		art["title"] = title
	}
	if _, ok := art["steps"]; !ok {
		art["steps"] = []any{}
	}
	art["board"] = map[string]string{"html": body, "css": css}
	return json.Marshal(art)
}
