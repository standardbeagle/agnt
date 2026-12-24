package tools

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"github.com/standardbeagle/agnt/internal/boardpath"
	"github.com/standardbeagle/agnt/internal/publish"
)

var boardSlugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

var boardImageRef = regexp.MustCompile(`^assets/[0-9a-f]{32}\.(png|jpg|gif|webp)$`)
var boardImageMedia = map[string]string{"png": "image/png", "jpg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}

func storedBoardImage(root, rel, ext string) (string, error) {
	if err := boardpath.Check(root, rel); err != nil {
		return "", err
	}
	file, err := os.OpenInRoot(root, filepath.Join(".agnt", "designs", rel))
	if err != nil {
		return "", fmt.Errorf("image .agnt/designs/%s is missing: %v", rel, err)
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, publish.MaxBoardHTMLBytes+1))
	if err != nil {
		return "", err
	}
	if base64.StdEncoding.EncodedLen(len(raw)) > publish.MaxBoardHTMLBytes {
		return "", fmt.Errorf("image %s exceeds the shared board size limit", rel)
	}
	return "data:" + boardImageMedia[ext] + ";base64," + base64.StdEncoding.EncodeToString(raw), nil
}

// An export has no trustworthy proxy origin. Keep only embedded images
// and exact stored assets. Never fetch a URL or map its path to a local file.
func inlineBoardImages(root, body string) (string, string, error) {
	ctx := &html.Node{Type: html.ElementNode, Data: "body", DataAtom: atom.Body}
	nodes, err := html.ParseFragment(strings.NewReader(body), ctx)
	if err != nil {
		return "", "", err
	}
	for _, n := range nodes {
		ctx.AppendChild(n)
	}
	cache := map[string]string{}
	dropped, plain, links, size := 0, 0, 0, 0
	for n := range ctx.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		attrs := n.Attr[:0]
		placeholder := false
		for _, a := range n.Attr {
			value := strings.ToLower(strings.TrimSpace(a.Val))
			switch a.Key {
			case "href":
				// The export cannot distinguish an external site from a named proxy.
				if strings.HasPrefix(value, "http:") || strings.HasPrefix(value, "https:") || strings.HasPrefix(value, "//") {
					links++
					continue
				}
			case "srcset":
				continue
			case "src":
				if match := boardImageRef.FindStringSubmatch(a.Val); match != nil {
					rel := a.Val
					if _, ok := cache[rel]; !ok {
						data, err := storedBoardImage(root, rel, match[1])
						if err != nil {
							return "", "", err
						}
						cache[rel] = data
					}
					a.Val = cache[rel]
					size += len(a.Val)
					if size > publish.MaxBoardHTMLBytes {
						return "", "", errors.New("board images exceed the shared board size limit")
					}
				} else if !strings.HasPrefix(value, "data:image/") {
					if n.DataAtom == atom.Img {
						placeholder = true
						dropped++
						if strings.HasPrefix(value, "http:") {
							plain++
						}
					}
					continue
				}
			}
			attrs = append(attrs, a)
		}
		n.Attr = attrs
		if placeholder {
			n.Data, n.DataAtom = "span", atom.Span
			n.AppendChild(&html.Node{Type: html.TextNode, Data: "Image unavailable"})
		}
	}
	var out strings.Builder
	for _, n := range nodes {
		if err := html.Render(&out, n); err != nil {
			return "", "", err
		}
	}
	if out.Len() > publish.MaxBoardHTMLBytes {
		return "", "", fmt.Errorf("with its images the board is %d KiB, over the %d KiB a shared board may be; use smaller images", out.Len()>>10, publish.MaxBoardHTMLBytes>>10)
	}
	var warnings []string
	if dropped > 0 {
		warnings = append(warnings, fmt.Sprintf("Network images omitted (%d total, %d HTTP). Upload replacements to include them.", dropped, plain))
	}
	if links > 0 {
		warnings = append(warnings, fmt.Sprintf("Web links removed (%d) because the preview origin is unknown.", links))
	}
	return out.String(), strings.Join(warnings, " "), nil
}

// maxBoardExportBytes bounds the export read; the board's own caps
// (publish.MaxBoardHTMLBytes + MaxBoardCSSBytes) are checked by the daemon.
const maxBoardExportBytes = 1 << 20

// boardArtifact builds the published-walkthrough JSON for a saved board: the
// board's export (.agnt/designs/<slug>.html, written by the board editor) split
// into stylesheet and markup. A walkthrough given alongside supplies the title
// and steps; otherwise the board is published on its own. The daemon
// sanitizes and validates the result (publish.DecodePublishedWalkthrough).
func boardArtifact(projectPath, slug string, walkthrough json.RawMessage) (json.RawMessage, string, error) {
	if !boardSlugRe.MatchString(slug) {
		return nil, "", fmt.Errorf("board %q is not a board name (lowercase letters, digits and dashes)", slug)
	}
	if projectPath == "" {
		return nil, "", errors.New("board: could not determine the project path")
	}
	if err := boardpath.Check(projectPath, slug+".html"); err != nil {
		return nil, "", err
	}
	path := filepath.Join(projectPath, ".agnt", "designs", slug+".html")
	info, err := os.Stat(path)
	if err != nil {
		return nil, "", fmt.Errorf("board %q: no export at .agnt/designs/%s.html (save the board in the editor first): %v", slug, slug, err)
	}
	if info.Size() > maxBoardExportBytes {
		return nil, "", fmt.Errorf("board %q: export is %d bytes, over the %d byte limit", slug, info.Size(), maxBoardExportBytes)
	}
	page, err := os.ReadFile(path)
	if err != nil {
		return nil, "", fmt.Errorf("board %q: %v", slug, err)
	}
	title, css, body, err := publish.ExtractBoardExport(string(page))
	if err != nil {
		return nil, "", fmt.Errorf("board %q: %v", slug, err)
	}
	body, warning, err := inlineBoardImages(projectPath, body)
	if err != nil {
		return nil, "", fmt.Errorf("board %q: %v", slug, err)
	}
	art := map[string]any{}
	if len(walkthrough) > 0 {
		if err := json.Unmarshal(walkthrough, &art); err != nil {
			return nil, "", fmt.Errorf("walkthrough is not a JSON object: %v", err)
		}
		if art == nil { // a null walkthrough is none
			art = map[string]any{}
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
	raw, err := json.Marshal(art)
	return raw, warning, err
}
