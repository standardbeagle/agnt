package project

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func csproj(props string) string {
	return "\ufeff<Project Sdk=\"Microsoft.NET.Sdk\">\n<PropertyGroup>" + props + "</PropertyGroup>\n</Project>"
}

const (
	winFormsProject = "<OutputType>WinExe</OutputType><UseWindowsForms>true</UseWindowsForms>"
	wpfProject      = "<OutputType>WinExe</OutputType><UseWPF>true</UseWPF>"
)

func TestDesktopFramework(t *testing.T) {
	for name, tc := range map[string]struct{ file, want string }{
		"winforms":           {csproj(winFormsProject), DesktopWinForms},
		"wpf":                {csproj(wpfProject), DesktopWPF},
		"wpf with winforms":  {csproj(wpfProject + "<UseWindowsForms>true</UseWindowsForms>"), DesktopWPF},
		"any case, spaces":   {csproj("<outputtype> winexe </outputtype><UseWpf>True</UseWpf>"), DesktopWPF},
		"conditional":        {csproj(`<OutputType Condition="'$(TargetFramework)'=='net10.0-windows'">WinExe</OutputType><UseWPF>true</UseWPF>`), DesktopWPF},
		"wpf library":        {csproj("<UseWPF>true</UseWPF>"), ""},
		"turned off":         {csproj("<OutputType>WinExe</OutputType><UseWPF>false</UseWPF>"), ""},
		"other window app":   {csproj("<OutputType>WinExe</OutputType>"), ""},
		"only in a comment":  {csproj("<!-- " + wpfProject + " -->"), ""},
		"not a project file": {"<Project", ""},
	} {
		t.Run(name, func(t *testing.T) {
			dir := writeTree(t, map[string]string{"App.csproj": tc.file})
			assert.Equal(t, tc.want, desktopFramework(filepath.Join(dir, "App.csproj")))
		})
	}
	assert.Empty(t, desktopFramework(filepath.Join(t.TempDir(), "missing.csproj")))
}

func TestDetect_DesktopRoot(t *testing.T) {
	for _, ext := range dotnetProjectExts {
		p := mustDetect(t, writeTree(t, map[string]string{"Entry.sln": "", "Entry" + ext: csproj(winFormsProject)}))
		require.Equal(t, ProjectDotnet, p.Type)
		assert.Equal(t, "winforms", p.Metadata["framework"])
		assert.Equal(t, []Server{{Name: "dev", Run: "dotnet.exe run", Desktop: DesktopWinForms}}, p.Servers)
		assert.Equal(t, "dotnet.exe", GetCommandByName(p, "dev").Command)
		assert.Equal(t, []string{"run"}, GetCommandByName(p, "dev").Args)
	}
	web := mustDetect(t, writeTree(t, map[string]string{"Site.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"/>`}))
	assert.Empty(t, web.DesktopApps())
	assert.Equal(t, "dotnet", GetCommandByName(web, "dev").Command)
}

// A desktop app holds no port: compose does not keep it from starting, and it
// does not keep a web project beside it from starting.
func TestDetect_DesktopInSolution(t *testing.T) {
	files := map[string]string{
		"Shop.slnx":                            "<Solution/>",
		"src/Shop.Desktop/Shop.Desktop.csproj": csproj(wpfProject),
		"src/Shop.Till/Shop.Till.vbproj":       csproj(winFormsProject),
		"src/Shop.Controls/Controls.csproj":    csproj("<UseWPF>true</UseWPF>"),
		"src/Shop.Api/Shop.Api.csproj":         `<Project Sdk="Microsoft.NET.Sdk.Web"/>`,
	}
	p := mustDetect(t, writeTree(t, files))
	assert.Equal(t, []Server{
		{Name: "desktop", Run: "dotnet.exe run", Cwd: "src/Shop.Desktop", Desktop: DesktopWPF},
		{Name: "till", Run: "dotnet.exe run", Cwd: "src/Shop.Till", Desktop: DesktopWinForms},
	}, p.DesktopApps())
	require.Len(t, p.Servers, 3)
	assert.Equal(t, "api", p.Servers[0].Name)
	assert.False(t, p.Servers[0].Manual)

	files["compose.yaml"] = "services:\n  db:\n    image: postgres\n    ports: [\"5432:5432\"]\n"
	p = mustDetect(t, writeTree(t, files))
	for _, s := range p.Servers {
		assert.Equal(t, s.Name == "api", s.Manual, s.Name)
	}
}

func TestPredictSignals_DesktopAppHasNoURL(t *testing.T) {
	assert.Equal(t, []string{"error", "ready"}, PredictSignals("dev", "dotnet.exe run").Signals)
	assert.Contains(t, PredictSignals("dev", "dotnet watch run").Signals, "url")
}
