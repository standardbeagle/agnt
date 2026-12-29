package project

import (
	"bytes"
	"encoding/xml"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Desktop frameworks, as users write them (Server.Desktop).
const (
	DesktopWinForms = "WinForms"
	DesktopWPF      = "WPF"
)

// desktopRunCommand starts a desktop app with the Windows SDK. A desktop app
// runs only on Windows, and "dotnet.exe" names that SDK from WSL too, where
// "dotnet" is the Linux one and cannot start it. It is not `dotnet watch`:
// a rebuild there closes the window a person or the AI coding tool is using.
const desktopRunCommand = "dotnet.exe run"

// dotnetProjectExts are the project files the .NET SDK builds, in the order a
// root is searched for them.
var dotnetProjectExts = []string{".csproj", ".fsproj", ".vbproj"}

// desktopFramework returns the framework of a WinForms or WPF app, or "" for
// any other project: one that sets OutputType to WinExe and turns on
// UseWindowsForms or UseWPF. A WPF app that also uses WinForms controls is WPF.
//
// Only the project file is read. Conditions are not evaluated: a project that
// is a desktop app for one of its targets is one.
func desktopFramework(projectFile string) string {
	data, err := os.ReadFile(projectFile)
	if err != nil {
		return ""
	}
	var winExe, winForms, wpf bool
	dec := xml.NewDecoder(bytes.NewReader(data))
	var element string
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return ""
		}
		switch t := tok.(type) {
		case xml.StartElement:
			element = strings.ToLower(t.Name.Local) // MSBuild ignores case
		case xml.EndElement:
			element = ""
		case xml.CharData:
			value := strings.TrimSpace(string(t))
			switch element {
			case "outputtype":
				winExe = winExe || strings.EqualFold(value, "WinExe")
			case "usewindowsforms":
				winForms = winForms || strings.EqualFold(value, "true")
			case "usewpf":
				wpf = wpf || strings.EqualFold(value, "true")
			}
		}
	}
	switch {
	case winExe && wpf:
		return DesktopWPF
	case winExe && winForms:
		return DesktopWinForms
	}
	return ""
}

// DesktopApps returns the project's WinForms and WPF apps: the root itself, or
// those inside a solution.
func (p *Project) DesktopApps() []Server {
	var apps []Server
	for _, s := range p.Servers {
		if s.Desktop != "" {
			apps = append(apps, s)
		}
	}
	return apps
}

// augmentNestedDesktop adds the WinForms and WPF apps inside a solution. They
// have no address, so they get no proxy and clash with nothing that serves one.
func augmentNestedDesktop(p *Project) {
	if p.Type != ProjectDotnet || !isMultiAppRoot(p) {
		return
	}
	for _, ext := range dotnetProjectExts {
		for _, file := range nestedMatches(p.Path, "*"+ext) {
			framework := desktopFramework(file)
			if framework == "" {
				continue
			}
			rel, err := filepath.Rel(p.Path, filepath.Dir(file))
			if err != nil {
				continue
			}
			name := strings.TrimSuffix(filepath.Base(file), filepath.Ext(file))
			p.Servers = append(p.Servers, Server{
				Name:    uniqueServerName(p, scriptNameFromProject(name)),
				Run:     desktopRunCommand,
				Cwd:     filepath.ToSlash(rel),
				Desktop: framework,
			})
		}
	}
}
