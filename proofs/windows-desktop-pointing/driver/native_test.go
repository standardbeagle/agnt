package driver

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
)

// The other way: a native window over the live app. It finds the same controls.
func TestNativeOverlay(t *testing.T) {
	needsWindows(t)
	for _, name := range []string{"WpfPoint", "WinFormsPoint"} {
		t.Run(name, func(t *testing.T) {
			s := open(t, name)
			wins, _, err := inspect(t.Context(), s.Winapp, s.PID)
			if err != nil {
				t.Fatal(err)
			}
			var targets []Element
			var walk func(Element)
			walk = func(e Element) {
				if e.AutomationID == "save" || (e.Name == "Remove" && e.Type == "Button") {
					targets = append(targets, e)
				}
				for _, c := range e.Children {
					walk(c)
				}
			}
			walk(wins[0].Elements[0])
			if len(targets) != 3 {
				t.Fatalf("premise broken: %d controls to point at", len(targets))
			}
			for _, e := range targets {
				cmd := exec.Command(filepath.Join(artifacts, "app", "PointOver", "PointOver.exe"), strconv.FormatInt(wins[0].Hwnd, 10))
				cmd.Stderr = os.Stderr
				out, _ := cmd.StdoutPipe()
				if err := cmd.Start(); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { cmd.Process.Kill() })
				over := &Service{Winapp: s.Winapp, PID: fmt.Sprint(cmd.Process.Pid)}
				do(t, over, "wait-for", "pointover", "--timeout", "15000")
				x, y := int(e.X+e.Width/4), int(e.Y+e.Height/4) // not through the middle, where the text is
				do(t, over, "drag", fmt.Sprintf("%d,%d", x-8, y-3), fmt.Sprintf("%d,%d", x+8, y+3))
				var got struct {
					ID, Name, Type string
					X, Y           float64
				}
				if err := json.NewDecoder(out).Decode(&got); err != nil {
					t.Fatal(err)
				}
				t.Logf("pointed at %q %q at %g,%g, got %+v", e.AutomationID, e.Name, e.X, e.Y, got)
				if got.Name != e.Name || got.Type != "ControlType.Button" || got.X != e.X || got.Y != e.Y { // the place tells two alike apart
					t.Errorf("pointed at %s %q, got %+v", e.AutomationID, e.Name, got)
				}
				cmd.Wait()
			}
		})
	}
}
