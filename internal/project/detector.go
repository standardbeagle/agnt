package project

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// ProjectType identifies the kind of project.
type ProjectType string

const (
	// ProjectGo is a Go project (go.mod).
	ProjectGo ProjectType = "go"
	// ProjectNode is a Node.js project (package.json).
	ProjectNode ProjectType = "node"
	// ProjectPython is a Python project (pyproject.toml, setup.py, requirements.txt).
	ProjectPython ProjectType = "python"
	// ProjectDotnet is a .NET project (.csproj / .sln / .fsproj).
	ProjectDotnet ProjectType = "dotnet"
	// ProjectRuby is a Bundler project (Gemfile); Rails and Jekyll set
	// Metadata["framework"].
	ProjectRuby ProjectType = "ruby"
	// ProjectPHP is a Composer project (composer.json); Laravel sets
	// Metadata["framework"].
	ProjectPHP ProjectType = "php"
	// ProjectElixir is a Mix project (mix.exs); Phoenix sets Metadata["framework"].
	ProjectElixir ProjectType = "elixir"
	// ProjectHugo is a Hugo site with no other stack at the root.
	ProjectHugo ProjectType = "hugo"
	// ProjectMkdocs is an mkdocs site with no other stack at the root.
	ProjectMkdocs ProjectType = "mkdocs"
	// ProjectCompose is a docker-compose topology with no other stack at the root.
	ProjectCompose ProjectType = "compose"
	// ProjectUnknown is an unrecognized project type.
	ProjectUnknown ProjectType = "unknown"
)

// Project represents a detected development project.
type Project struct {
	// Path is the absolute path to the project root.
	Path string `json:"path"`
	// Type is the detected project type.
	Type ProjectType `json:"type"`
	// Name is the project name (from config files or directory name).
	Name string `json:"name"`
	// Commands are the available commands for this project.
	Commands []CommandDef `json:"commands"`
	// PackageManager is the detected package manager (for Node.js).
	PackageManager string `json:"package_manager,omitempty"`
	// Metadata holds additional project-specific info.
	Metadata map[string]string `json:"metadata,omitempty"`
	// Servers are the long-running dev processes worth autostarting and
	// (when Proxy is set) fronting with a reverse proxy. Filled by the
	// framework detectors and the augmenters (compose, Procfile, nested
	// dotnet apps, Hugo, mkdocs); see augment.go for precedence.
	Servers []Server `json:"servers,omitempty"`
	// Proxies are standalone port targets that no script reports a URL
	// for — compose services publishing a host port.
	Proxies []PortProxy `json:"proxies,omitempty"`
}

// Server is one dev process the generated config autostarts.
type Server struct {
	// Name is the script (and proxy) name, e.g. "dev", "web", "api".
	Name string `json:"name"`
	// Run is the shell command string.
	Run string `json:"run"`
	// Cwd is the working directory relative to the project root; "" = root.
	Cwd string `json:"cwd,omitempty"`
	// Port is the port the server is known to bind (framework default or
	// declared config), used as the proxy's fallback-port; 0 = unknown, rely
	// on URL detection from the process output.
	Port int `json:"port,omitempty"`
	// Proxy requests a reverse proxy in front of this server. Off for
	// non-HTTP processes (workers, compose orchestration).
	Proxy bool `json:"proxy,omitempty"`
	// Manual registers the server without autostarting it. Set when another
	// source already declared the dev topology (a compose file publishing the
	// same ports): starting both would double-bind, so the per-app server is
	// written out ready to run and the developer turns it on.
	Manual bool `json:"manual,omitempty"`
	// Desktop is the framework of a Windows desktop app (DesktopWinForms,
	// DesktopWPF), "" for everything else. Such an app has no address.
	Desktop string `json:"desktop,omitempty"`
}

// PortProxy names a fixed local port or a stack-managed URL without an owning script.
type PortProxy struct {
	Name   string `json:"name"`
	Port   int    `json:"port"`
	Target string `json:"target,omitempty"`
}

// hasServer reports whether any server is already declared. Augmenters use
// it so a less specific source (Procfile, nested app scan, docs site) never
// overrides what a framework detector or compose already established.
func (p *Project) hasServer() bool {
	return len(p.Servers) > 0 || len(p.Proxies) > 0
}

// Detect examines the given path and returns project information.
// Returns a Project with Type=ProjectUnknown if no project type is detected.
func Detect(path string) (*Project, error) {
	absPath, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}

	// Stat the path to verify it exists
	info, err := os.Stat(absPath)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, os.ErrInvalid
	}

	// The primary detectors decide Type and the test/lint/build commands;
	// first match wins. dotnet is checked last: a .NET solution may carry a
	// stray package.json for frontend tooling, in which case the Node
	// detector (which is more specific about dev servers) should win.
	primaries := []func(string) *Project{
		detectGo, detectNode, detectPython, detectRuby, detectPHP, detectElixir, detectDotnet,
	}
	var proj *Project
	for _, detect := range primaries {
		if proj = detect(absPath); proj != nil {
			break
		}
	}
	if proj == nil {
		proj = &Project{
			Path:     absPath,
			Type:     ProjectUnknown,
			Name:     filepath.Base(absPath),
			Commands: nil,
			Metadata: make(map[string]string),
		}
	}

	// Augmenters add dev servers the primary type alone cannot see; they
	// accumulate rather than compete (a root can be dotnet + compose).
	augment(proj)
	return proj, nil
}

// detectGo checks for a Go project (including Wails desktop apps).
func detectGo(path string) *Project {
	goModPath := filepath.Join(path, "go.mod")
	if _, err := os.Stat(goModPath); err != nil {
		return nil
	}

	proj := &Project{
		Path:     path,
		Type:     ProjectGo,
		Name:     parseGoModuleName(goModPath),
		Commands: DefaultGoCommands(),
		Metadata: make(map[string]string),
	}

	// Check for Wails project (Go desktop app with web frontend)
	if fileExists(filepath.Join(path, "wails.json")) {
		proj.Metadata["framework"] = "wails"
		proj.Commands = DefaultWailsCommands()

		// Detect frontend package manager
		frontendPath := filepath.Join(path, "frontend")
		if fileExists(frontendPath) {
			proj.Metadata["frontend_package_manager"] = detectPackageManager(frontendPath)
		}
	}

	// Check for common Go tools
	if fileExists(filepath.Join(path, ".golangci.yml")) || fileExists(filepath.Join(path, ".golangci.yaml")) {
		proj.Metadata["linter"] = "golangci-lint"
	}

	return proj
}

// parseGoModuleName extracts the module name from go.mod.
func parseGoModuleName(goModPath string) string {
	data, err := os.ReadFile(goModPath)
	if err != nil {
		return filepath.Base(filepath.Dir(goModPath))
	}

	re := regexp.MustCompile(`(?m)^module\s+(\S+)`)
	if m := re.FindSubmatch(data); len(m) > 1 {
		moduleName := string(m[1])
		// Return just the last part for cleaner names
		parts := strings.Split(moduleName, "/")
		return parts[len(parts)-1]
	}

	return filepath.Base(filepath.Dir(goModPath))
}

// detectNode checks for a Node.js project.
func detectNode(path string) *Project {
	packagePath := filepath.Join(path, "package.json")
	if _, err := os.Stat(packagePath); err != nil {
		return nil
	}

	proj := &Project{
		Path:     path,
		Type:     ProjectNode,
		Name:     parsePackageJsonName(packagePath),
		Commands: nil, // Will be populated based on package manager
		Metadata: make(map[string]string),
	}

	// Detect package manager
	proj.PackageManager = detectPackageManager(path)

	// Set commands based on package manager
	proj.Commands = DefaultNodeCommands(proj.PackageManager)

	// Check for TypeScript
	if fileExists(filepath.Join(path, "tsconfig.json")) {
		proj.Metadata["typescript"] = "true"
	}

	// Parse scripts from package.json
	scripts := parsePackageJsonScripts(packagePath)
	if len(scripts) > 0 {
		proj.Metadata["scripts"] = strings.Join(scripts, ",")
	}

	return proj
}

// parsePackageJsonName extracts the name from package.json.
func parsePackageJsonName(packagePath string) string {
	data, err := os.ReadFile(packagePath)
	if err != nil {
		return filepath.Base(filepath.Dir(packagePath))
	}

	var pkg struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(data, &pkg); err == nil && pkg.Name != "" {
		return pkg.Name
	}

	return filepath.Base(filepath.Dir(packagePath))
}

// parsePackageJsonScripts returns available npm scripts.
func parsePackageJsonScripts(packagePath string) []string {
	data, err := os.ReadFile(packagePath)
	if err != nil {
		return nil
	}

	var pkg struct {
		Scripts map[string]string `json:"scripts"`
	}
	if err := json.Unmarshal(data, &pkg); err != nil {
		return nil
	}

	scripts := make([]string, 0, len(pkg.Scripts))
	for name := range pkg.Scripts {
		scripts = append(scripts, name)
	}
	// Map order is random; Metadata["scripts"] feeds generated output.
	sort.Strings(scripts)
	return scripts
}

// GetScriptCommand returns the command string for a named script from package.json.
// Returns empty string if not found.
func GetScriptCommand(projectPath, scriptName string) string {
	packagePath := filepath.Join(projectPath, "package.json")
	data, err := os.ReadFile(packagePath)
	if err != nil {
		return ""
	}

	var pkg struct {
		Scripts map[string]string `json:"scripts"`
	}
	if err := json.Unmarshal(data, &pkg); err != nil {
		return ""
	}

	return pkg.Scripts[scriptName]
}

// detectPackageManager determines which package manager to use.
func detectPackageManager(path string) string {
	// Check for lock files in priority order
	if fileExists(filepath.Join(path, "pnpm-lock.yaml")) {
		return "pnpm"
	}
	if fileExists(filepath.Join(path, "yarn.lock")) {
		return "yarn"
	}
	// Bun writes the text lockfile bun.lock by default since 1.2; bun.lockb is
	// the older binary form. Either one means bun.
	if fileExists(filepath.Join(path, "bun.lock")) || fileExists(filepath.Join(path, "bun.lockb")) {
		return "bun"
	}
	// Default to npm
	return "npm"
}

// detectPython checks for a Python project.
func detectPython(path string) *Project {
	// Check markers in priority order
	markers := []string{"pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"}
	found := false
	var marker string
	for _, m := range markers {
		if fileExists(filepath.Join(path, m)) {
			found = true
			marker = m
			break
		}
	}
	if !found {
		return nil
	}

	proj := &Project{
		Path:     path,
		Type:     ProjectPython,
		Name:     parsePythonProjectName(path, marker),
		Commands: DefaultPythonCommands(),
		Metadata: make(map[string]string),
	}

	// Check for common Python tools
	if fileExists(filepath.Join(path, "pyproject.toml")) {
		proj.Metadata["config"] = "pyproject.toml"
		// Check for poetry
		if containsString(filepath.Join(path, "pyproject.toml"), "tool.poetry") {
			proj.Metadata["manager"] = "poetry"
		}
		// Check for ruff
		if containsString(filepath.Join(path, "pyproject.toml"), "tool.ruff") {
			proj.Metadata["linter"] = "ruff"
		}
	}
	if fileExists(filepath.Join(path, "ruff.toml")) {
		proj.Metadata["linter"] = "ruff"
	}
	if fileExists(filepath.Join(path, ".flake8")) {
		if proj.Metadata["linter"] == "" {
			proj.Metadata["linter"] = "flake8"
		}
	}

	// Django: manage.py is the one deterministic marker, and runserver's
	// default port is fixed.
	if fileExists(filepath.Join(path, "manage.py")) {
		proj.Metadata["framework"] = "django"
		proj.Servers = append(proj.Servers, Server{Name: "dev", Run: "python manage.py runserver", Port: 8000, Proxy: true})
	}

	return proj
}

// detectRuby checks for a Bundler project. Rails (bin/rails or
// config/application.rb) gets its server; a Jekyll site (Gemfile naming
// jekyll plus _config.yml) gets `jekyll serve`.
func detectRuby(path string) *Project {
	gemfile := filepath.Join(path, "Gemfile")
	if !fileExists(gemfile) {
		return nil
	}
	proj := &Project{
		Path:     path,
		Type:     ProjectRuby,
		Name:     filepath.Base(path),
		Metadata: make(map[string]string),
	}
	switch {
	case fileExists(filepath.Join(path, "bin", "rails")) || fileExists(filepath.Join(path, "config", "application.rb")):
		proj.Metadata["framework"] = "rails"
		proj.Commands = DefaultRailsCommands(dirExists(filepath.Join(path, "spec")))
		run := "bin/rails server"
		if fileExists(filepath.Join(path, "bin", "dev")) && fileExists(filepath.Join(path, "Procfile.dev")) {
			run = "bin/dev"
		}
		proj.Servers = append(proj.Servers, Server{Name: "dev", Run: run, Port: 3000, Proxy: true})
	case fileExists(filepath.Join(path, "_config.yml")) && containsString(gemfile, "jekyll"):
		proj.Metadata["framework"] = "jekyll"
		proj.Commands = DefaultJekyllCommands()
		proj.Servers = append(proj.Servers, Server{Name: "dev", Run: "bundle exec jekyll serve", Port: 4000, Proxy: true})
	default:
		proj.Commands = DefaultRubyCommands(dirExists(filepath.Join(path, "spec")))
	}
	if fileExists(filepath.Join(path, ".rubocop.yml")) {
		proj.Metadata["linter"] = "rubocop"
	}
	return proj
}

// detectPHP checks for a Composer project. Laravel (artisan) gets its
// server: `composer run dev` when composer.json declares the script (Laravel
// 11+ bundles server, queue, logs and vite), else `php artisan serve`.
func detectPHP(path string) *Project {
	composer := filepath.Join(path, "composer.json")
	if !fileExists(composer) {
		return nil
	}
	proj := &Project{
		Path:     path,
		Type:     ProjectPHP,
		Name:     filepath.Base(path),
		Metadata: make(map[string]string),
	}
	hasPint := fileExists(filepath.Join(path, "vendor", "bin", "pint")) || containsString(composer, "laravel/pint")
	if fileExists(filepath.Join(path, "artisan")) {
		proj.Metadata["framework"] = "laravel"
		proj.Commands = DefaultLaravelCommands(hasPint)
		run := "php artisan serve"
		if composerHasScript(composer, "dev") {
			run = "composer run dev"
		}
		proj.Servers = append(proj.Servers, Server{Name: "dev", Run: run, Port: 8000, Proxy: true})
	} else {
		proj.Commands = DefaultPHPCommands(hasPint)
	}
	return proj
}

// detectElixir checks for a Mix project; a Phoenix dependency gets
// `mix phx.server` on its default port.
func detectElixir(path string) *Project {
	mix := filepath.Join(path, "mix.exs")
	if !fileExists(mix) {
		return nil
	}
	proj := &Project{
		Path:     path,
		Type:     ProjectElixir,
		Name:     filepath.Base(path),
		Commands: DefaultElixirCommands(),
		Metadata: make(map[string]string),
	}
	if containsString(mix, ":phoenix") {
		proj.Metadata["framework"] = "phoenix"
		proj.Servers = append(proj.Servers, Server{Name: "dev", Run: "mix phx.server", Port: 4000, Proxy: true})
	}
	return proj
}

// detectDotnet checks for a .NET project: a solution (.sln, or the XML
// .slnx format introduced with .NET 9 SDK) or any project file
// (.csproj / .fsproj / .vbproj) in the directory.
func detectDotnet(path string) *Project {
	sln := firstFileWithExt(path, ".sln")
	if sln == "" {
		sln = firstFileWithExt(path, ".slnx")
	}
	proj := ""
	for _, ext := range dotnetProjectExts {
		if proj = firstFileWithExt(path, ext); proj != "" {
			break
		}
	}
	if sln == "" && proj == "" {
		return nil
	}

	name := proj
	if sln != "" {
		name = sln
	}
	p := &Project{
		Path:     path,
		Type:     ProjectDotnet,
		Name:     strings.TrimSuffix(filepath.Base(name), filepath.Ext(name)),
		Commands: DefaultDotnetCommands(),
		Metadata: make(map[string]string),
	}
	if sln != "" {
		p.Metadata["solution"] = filepath.Base(sln)
	}
	if proj != "" {
		p.Metadata["project"] = filepath.Base(proj)
		if framework := desktopFramework(proj); framework != "" {
			p.Metadata["framework"] = strings.ToLower(framework)
			p.Commands = DefaultDesktopCommands()
			p.Servers = append(p.Servers, Server{Name: "dev", Run: desktopRunCommand, Desktop: framework})
		}
	}
	return p
}

// firstFileWithExt returns the first file in dir with the given extension
// (e.g. ".csproj"), or "" if none. Non-recursive — project markers live at the
// directory root.
func firstFileWithExt(dir, ext string) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if strings.EqualFold(filepath.Ext(e.Name()), ext) {
			return filepath.Join(dir, e.Name())
		}
	}
	return ""
}

// parsePythonProjectName tries to extract the project name.
func parsePythonProjectName(path, marker string) string {
	if marker == "pyproject.toml" {
		data, err := os.ReadFile(filepath.Join(path, marker))
		if err == nil {
			// Simple regex to find name in pyproject.toml
			re := regexp.MustCompile(`(?m)^name\s*=\s*"([^"]+)"`)
			if m := re.FindSubmatch(data); len(m) > 1 {
				return string(m[1])
			}
		}
	}
	if marker == "setup.py" {
		data, err := os.ReadFile(filepath.Join(path, marker))
		if err == nil {
			// Simple regex to find name in setup.py
			re := regexp.MustCompile(`name\s*=\s*['"]([\w-]+)['"]`)
			if m := re.FindSubmatch(data); len(m) > 1 {
				return string(m[1])
			}
		}
	}
	return filepath.Base(path)
}

// Helper functions

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func containsString(path, substr string) bool {
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return strings.Contains(string(data), substr)
}
