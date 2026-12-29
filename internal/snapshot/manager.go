package snapshot

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
)

// decodePageImage resolves the raw PNG bytes for a capture. It accepts either
// inline base64 (ScreenshotData) or a filesystem path (ScreenshotPath) — the
// latter is the bridge from the `screenshot` action, which writes a PNG to
// audit storage and returns its path via proxylog. ScreenshotData wins when
// both are set.
func decodePageImage(page PageCapture) ([]byte, error) {
	if page.ScreenshotData != "" {
		return base64.StdEncoding.DecodeString(page.ScreenshotData)
	}
	if page.ScreenshotPath != "" {
		return os.ReadFile(page.ScreenshotPath)
	}
	return nil, fmt.Errorf("no screenshot_data or screenshot_path for %s", page.URL)
}

// Manager orchestrates snapshot operations
type Manager struct {
	storage *Storage
	differ  *Differ
	// projectDir is where git runs to stamp a baseline with its commit and
	// branch. The manager has no project of its own: one is built per MCP
	// server, so this is that server's working directory -- where the agent
	// launched it, normally the project root.
	projectDir string
}

// NewManager creates a new snapshot manager
func NewManager(storagePath string, diffThreshold float64) (*Manager, error) {
	storage, err := NewStorage(storagePath)
	if err != nil {
		return nil, fmt.Errorf("create storage: %w", err)
	}

	differ := NewDiffer(diffThreshold)

	// An unreadable cwd leaves projectDir empty, which runs git in the
	// process's working directory all the same.
	projectDir, _ := os.Getwd()

	return &Manager{
		storage:    storage,
		differ:     differ,
		projectDir: projectDir,
	}, nil
}

// CreateBaseline captures screenshots and saves them as a baseline
func (m *Manager) CreateBaseline(name string, pages []PageCapture) (*Baseline, error) {
	// Get git info if available
	gitCommit, gitBranch := m.getGitInfo()

	baseline := &Baseline{
		Name:      name,
		Timestamp: time.Now(),
		GitCommit: gitCommit,
		GitBranch: gitBranch,
		Pages:     make([]PageState, 0, len(pages)),
		Config: Config{
			DiffThreshold: m.differ.threshold,
		},
	}

	// Process each page
	for i, page := range pages {
		// Resolve screenshot bytes (inline base64 or file path)
		data, err := decodePageImage(page)
		if err != nil {
			return nil, fmt.Errorf("decode screenshot for %s: %w", page.URL, err)
		}

		// Generate filename from URL
		filename := m.generateFilename(page.URL, i)

		// Save screenshot
		if err := m.storage.SaveScreenshot(name, filename, data); err != nil {
			return nil, fmt.Errorf("save screenshot: %w", err)
		}

		// Add to baseline
		baseline.Pages = append(baseline.Pages, PageState{
			URL:        page.URL,
			Viewport:   page.Viewport,
			Screenshot: filename,
			Timestamp:  time.Now(),
		})
	}

	// Save baseline metadata
	if err := m.storage.SaveBaseline(baseline); err != nil {
		return nil, fmt.Errorf("save baseline: %w", err)
	}

	return baseline, nil
}

// CompareToBaseline compares current screenshots to a baseline. threshold is the
// per-call diff sensitivity (0.0-1.0); a value <= 0 falls back to the manager's
// configured default, so the tool's diff_threshold parameter is honored.
func (m *Manager) CompareToBaseline(baselineName string, currentPages []PageCapture, threshold float64) (*CompareResult, error) {
	if threshold <= 0 {
		threshold = m.differ.threshold
	}

	// Load baseline
	baseline, err := m.storage.LoadBaseline(baselineName)
	if err != nil {
		return nil, fmt.Errorf("load baseline: %w", err)
	}

	result := &CompareResult{
		BaselineName: baselineName,
		Timestamp:    time.Now(),
		Pages:        make([]PageComparison, 0),
		Summary: Summary{
			TotalPages: len(baseline.Pages),
		},
	}

	// Group current pages by URL. A baseline may hold one URL at several
	// viewports, so the URL alone does not identify the capture to compare.
	currentByURL := make(map[string][]PageCapture)
	for _, page := range currentPages {
		currentByURL[page.URL] = append(currentByURL[page.URL], page)
	}

	totalDiff := 0.0

	// Compare each baseline page
	for _, baselinePage := range baseline.Pages {
		currentPage, exists := matchCurrentPage(currentByURL[baselinePage.URL], baselinePage.Viewport)
		if !exists {
			// Page missing from current capture
			result.Pages = append(result.Pages, PageComparison{
				URL:         baselinePage.URL,
				HasChanges:  true,
				Description: "Page not captured in current snapshot",
			})
			result.Summary.PagesChanged++
			continue
		}

		// Save current screenshot temporarily
		currentFilename := "current_" + baselinePage.Screenshot
		currentData, err := decodePageImage(currentPage)
		if err != nil {
			return nil, fmt.Errorf("decode current screenshot: %w", err)
		}

		currentBaseDir, err := m.storage.GetBaselinePath(baselineName)
		if err != nil {
			return nil, fmt.Errorf("invalid baseline name: %w", err)
		}
		currentPath := filepath.Join(currentBaseDir, currentFilename)
		if err := m.storage.SaveScreenshot(baselineName, currentFilename, currentData); err != nil {
			return nil, fmt.Errorf("save current screenshot: %w", err)
		}

		// Compare images
		baselinePath, err := m.storage.GetScreenshotPath(baselineName, baselinePage.Screenshot)
		if err != nil {
			return nil, fmt.Errorf("invalid screenshot path: %w", err)
		}
		diffPercentage, diffImg, err := m.differ.Compare(baselinePath, currentPath, baseline.Config.IgnoreRegions...)
		if err != nil {
			result.Pages = append(result.Pages, PageComparison{
				URL:         baselinePage.URL,
				HasChanges:  true,
				Description: fmt.Sprintf("Comparison error: %v", err),
			})
			result.Summary.PagesChanged++
			continue
		}

		// Save diff image
		diffFilename := "diff_" + baselinePage.Screenshot
		diffBaseDir, err := m.storage.GetBaselinePath(baselineName)
		if err != nil {
			return nil, fmt.Errorf("invalid baseline name: %w", err)
		}
		diffPath := filepath.Join(diffBaseDir, diffFilename)
		if err := m.differ.SaveDiffImage(diffImg, diffPath); err != nil {
			return nil, fmt.Errorf("save diff image: %w", err)
		}

		hasChanges := diffPercentage > threshold
		if hasChanges {
			result.Summary.PagesChanged++
		} else {
			result.Summary.PagesUnchanged++
		}

		result.Pages = append(result.Pages, PageComparison{
			URL:               baselinePage.URL,
			DiffPercentage:    diffPercentage * 100, // Convert to percentage
			DiffImagePath:     diffPath,
			BaselineImagePath: baselinePath,
			CurrentImagePath:  currentPath,
			HasChanges:        hasChanges,
			Description:       m.generateDiffDescription(diffPercentage),
		})

		totalDiff += diffPercentage
	}

	// Calculate summary
	if len(baseline.Pages) > 0 {
		result.Summary.AverageDiff = (totalDiff / float64(len(baseline.Pages))) * 100
	}
	result.Summary.HasRegressions = result.Summary.PagesChanged > 0

	// Save diff report
	if err := m.storage.SaveDiff(result); err != nil {
		return nil, fmt.Errorf("save diff: %w", err)
	}

	return result, nil
}

// matchCurrentPage picks, from the current captures of one URL, the one to
// compare against a baseline page taken at viewport vp. A capture at the same
// viewport wins. Failing that, a capture is used only when it is the single one
// whose viewport is unspecified on either side (a compare call that names no
// viewport for a one-viewport baseline). Keying by URL alone compared every
// viewport of a multi-viewport baseline against whichever capture of that URL
// came last, so all but one reported a dimension mismatch as a regression.
func matchCurrentPage(candidates []PageCapture, vp Viewport) (PageCapture, bool) {
	for _, c := range candidates {
		if c.Viewport == vp {
			return c, true
		}
	}
	var loose []PageCapture
	for _, c := range candidates {
		if c.Viewport == (Viewport{}) || vp == (Viewport{}) {
			loose = append(loose, c)
		}
	}
	if len(loose) == 1 {
		return loose[0], true
	}
	return PageCapture{}, false
}

// ListBaselines returns all available baselines
func (m *Manager) ListBaselines() ([]*Baseline, error) {
	return m.storage.ListBaselines()
}

// DeleteBaseline removes a baseline
func (m *Manager) DeleteBaseline(name string) error {
	return m.storage.DeleteBaseline(name)
}

// GetBaseline loads a specific baseline
func (m *Manager) GetBaseline(name string) (*Baseline, error) {
	return m.storage.LoadBaseline(name)
}

// Helper functions

func (m *Manager) generateFilename(url string, index int) string {
	// Create hash of URL for filename
	hash := sha256.Sum256([]byte(url))
	hashStr := hex.EncodeToString(hash[:])[:8]

	// Clean URL for filename. Only [A-Za-z0-9._-] survive: a URL's query or
	// fragment carries characters (? * < > | " \) that are illegal in a
	// Windows filename, where they made CreateBaseline fail outright. Every
	// kept byte is ASCII, so the byte truncation below cannot split a rune.
	name := strings.TrimPrefix(url, "http://")
	name = strings.TrimPrefix(name, "https://")
	name = strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '-':
			return r
		}
		return '_'
	}, name)
	if len(name) > 30 {
		name = name[:30]
	}

	return fmt.Sprintf("%d_%s_%s.png", index, name, hashStr)
}

func (m *Manager) generateDiffDescription(diffPercentage float64) string {
	percent := diffPercentage * 100

	if percent == 0 {
		return "No visual changes detected"
	} else if percent < 0.1 {
		return "Minimal changes (< 0.1%)"
	} else if percent < 1.0 {
		return fmt.Sprintf("Minor changes (%.2f%%)", percent)
	} else if percent < 5.0 {
		return fmt.Sprintf("Moderate changes (%.2f%%)", percent)
	} else {
		return fmt.Sprintf("Significant changes (%.2f%%)", percent)
	}
}

func (m *Manager) getGitInfo() (commit, branch string) {
	commit = m.gitOutput("rev-parse", "HEAD")
	if len(commit) > 7 {
		commit = commit[:7]
	}
	branch = m.gitOutput("rev-parse", "--abbrev-ref", "HEAD")
	return
}

// gitOutput runs `git <args>` in m.projectDir (process cwd when unset) and
// returns trimmed stdout, or "" on failure. A git-reported failure (e.g. not
// a git directory — ExitError) is the expected, non-git case and is
// swallowed silently. Anything else (git not installed, permission denied)
// is unexpected and gets logged rather than silently dropped; getGitInfo has
// no error return, so "" is still what the caller sees.
func (m *Manager) gitOutput(args ...string) string {
	cmd := exec.Command("git", args...)
	cmd.Dir = m.projectDir
	// cmd.Dir is not actually authoritative for git: GIT_DIR/GIT_WORK_TREE/
	// GIT_INDEX_FILE (and friends), when present in the process environment
	// — e.g. because this process was itself launched from a git hook —
	// override directory-based repo discovery and silently point git at a
	// DIFFERENT repository than m.projectDir. Strip them so cmd.Dir wins.
	cmd.Env = gitCleanEnv()
	output, err := cmd.Output()
	if err != nil {
		var exitErr *exec.ExitError
		if !errors.As(err, &exitErr) {
			debug.Log("snapshot", "git %s failed: %v", strings.Join(args, " "), err)
		}
		return ""
	}
	return strings.TrimSpace(string(output))
}

// gitLocationEnvPrefixes are the GIT_* environment variables that override
// directory-based repository discovery.
var gitLocationEnvPrefixes = []string{
	"GIT_DIR=",
	"GIT_WORK_TREE=",
	"GIT_INDEX_FILE=",
	"GIT_OBJECT_DIRECTORY=",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES=",
	"GIT_CEILING_DIRECTORIES=",
}

// gitCleanEnv returns the process environment with the location-controlling
// GIT_* variables removed, so a git subprocess run with an explicit cmd.Dir
// always operates on that directory's repository.
func gitCleanEnv() []string {
	src := os.Environ()
	clean := make([]string, 0, len(src))
	for _, kv := range src {
		drop := false
		for _, prefix := range gitLocationEnvPrefixes {
			if strings.HasPrefix(kv, prefix) {
				drop = true
				break
			}
		}
		if !drop {
			clean = append(clean, kv)
		}
	}
	return clean
}

// PageCapture represents a page to capture or that was captured
type PageCapture struct {
	URL            string   `json:"url"`
	Viewport       Viewport `json:"viewport,omitzero"`         // left out: matched by URL alone (matchCurrentPage)
	ScreenshotData string   `json:"screenshot_data,omitempty"` // Base64 encoded PNG
	ScreenshotPath string   `json:"screenshot_path,omitempty"` // Filesystem path (bridge from screenshot action)
}
