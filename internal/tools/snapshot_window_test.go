package tools

import (
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/snapshot"

	"github.com/standardbeagle/go-sdk/mcp"
)

// windowPNG draws a stand-in for the screenshot of a small desktop window: a
// grey form of 400 by 300 pixels, with one black mark per rectangle.
func windowPNG(t *testing.T, name string, marks ...image.Rectangle) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 400, 300))
	draw.Draw(img, img.Bounds(), image.NewUniform(color.RGBA{R: 240, G: 240, B: 240, A: 255}), image.Point{}, draw.Src)
	for _, m := range marks {
		draw.Draw(img, m, image.Black, image.Point{}, draw.Src)
	}
	path := filepath.Join(t.TempDir(), name)
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
	return path
}

// snapshotCaller serves the snapshot tool and returns a client's call of it, so
// that the published schema judges the arguments as it does an agent's.
func snapshotCaller(t *testing.T) func(args map[string]any) SnapshotOutput {
	t.Helper()
	manager, err := snapshot.NewManager(t.TempDir(), 0.01)
	if err != nil {
		t.Fatal(err)
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "0"}, nil)
	RegisterSnapshotTools(server, manager, nil)
	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	ss, err := server.Connect(context.Background(), serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ss.Close() })
	client, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil).Connect(context.Background(), clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close() })
	return func(args map[string]any) SnapshotOutput {
		t.Helper()
		res, err := client.CallTool(context.Background(), &mcp.CallToolParams{Name: "snapshot", Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		if res.IsError {
			t.Fatalf("snapshot %v: %s", args["action"], res.Content[0].(*mcp.TextContent).Text)
		}
		raw, _ := json.Marshal(res.StructuredContent)
		var out SnapshotOutput
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
}

// A changed label is a few hundred pixels of a window, far less than the default
// threshold of 1%. The comparison passes, but it must not say that nothing changed.
func TestSnapshotCompareTellsOfAChangeBelowTheThreshold(t *testing.T) {
	call := snapshotCaller(t)
	label := image.Rect(20, 170, 60, 180) // 400 of 120000 pixels, 0.33%
	page := func(path string) []map[string]any {
		return []map[string]any{{"url": "Orders/main window", "screenshot_path": path}}
	}
	before := windowPNG(t, "before.png")
	call(map[string]any{"action": "baseline", "name": "orders", "pages": page(before)})

	same := call(map[string]any{"action": "compare", "baseline": "orders", "pages": page(before)})
	if !same.Success || !strings.Contains(same.Message, "No visual changes detected") {
		t.Errorf("an unchanged window: %+v", same)
	}

	changed := page(windowPNG(t, "changed.png", label))
	loose := call(map[string]any{"action": "compare", "baseline": "orders", "pages": changed})
	if !loose.Success {
		t.Errorf("0.33%% is below the default threshold, so the comparison passes: %+v", loose)
	}
	for _, claim := range []string{"No visual changes", "All pages match"} {
		if strings.Contains(loose.Message, claim) {
			t.Errorf("says %q of a window that changed:\n%s", claim, loose.Message)
		}
	}
	for _, want := range []string{"0.33%", "diff_threshold", "Diff: "} {
		if !strings.Contains(loose.Message, want) {
			t.Errorf("does not say %q:\n%s", want, loose.Message)
		}
	}

	strict := call(map[string]any{"action": "compare", "baseline": "orders", "pages": changed, "diff_threshold": 0.0005})
	if strict.Success || !strings.Contains(strict.Message, "1 of 1 pages changed") {
		t.Errorf("a threshold of 0.05%% must find the label: %+v", strict)
	}
}
