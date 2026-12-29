package main

import (
	"regexp"
	"strings"
)

const (
	appAddr    = "127.0.0.1:3000"
	proxyAddr  = "127.0.0.1:8080"
	projectDir = "/project"
)

// The docs site gives a demo one directory, but the sample app and the proxy
// own whole origins. Each page is therefore served under a prefix that is
// taken off on the way in and put back on the way out:
//
//	run/   the outermost page, a top-level navigation as the proxy sees it
//	in/    pages framed inside it
//	crawl/ pages the library crawl reads, with no control socket
//	replay/ the app's page alone, a recording answering for its server
//
// Only navigations need it. The service worker sees every other request a
// page makes, wherever it points.
type paths struct {
	run, in, crawl, replay string
}

func newPaths(base, sid string) paths {
	return paths{run: base + "run/" + sid, in: base + "in/" + sid, crawl: base + "crawl/" + sid, replay: base + "replay/" + sid}
}

// split returns the app's own path and the prefix it came under, "" for a
// request made by a page to a path outside the demo.
func (p paths) split(path string) (string, string) {
	for _, pre := range []string{p.run, p.in, p.crawl, p.replay} {
		if rest, ok := strings.CutPrefix(path, pre); ok && (rest == "" || strings.ContainsRune("/?#", rune(rest[0]))) {
			if !strings.HasPrefix(rest, "/") {
				rest = "/" + rest
			}
			return rest, pre
		}
	}
	return path, ""
}

// strip removes the demo's address from text a page sent, so logs, readings
// and messages carry the address a real session would have.
func (p paths) strip(s, origin string) string {
	for _, pre := range []string{p.run, p.in, p.crawl, p.replay} {
		s = strings.ReplaceAll(s, origin+pre, "http://"+proxyAddr)
		s = strings.ReplaceAll(s, pre+"/", "/")
		s = strings.ReplaceAll(s, pre, "/")
	}
	return s
}

var navAttr = regexp.MustCompile(`(?i)(<(a|area|form|iframe|frame|button|input)\b[^>]*?\s(?:href|src|action|formaction)=["'])/([^/"'][^"']*|)(["'])`)

// html puts pre on the links, forms and frames of a page. A frame of the
// outermost page is an inner page.
func (p paths) html(body, pre string) string {
	frame := pre
	if pre == p.run {
		frame = p.in
	}
	return navAttr.ReplaceAllStringFunc(body, func(m string) string {
		g := navAttr.FindStringSubmatch(m)
		to := pre
		if t := strings.ToLower(g[2]); t == "iframe" || t == "frame" {
			to = frame
		}
		return g[1] + to + "/" + g[3] + g[4]
	})
}

// ownPage is a page of agnt's that the injected bundle opens in a frame.
var ownPage = regexp.MustCompile("([\"'`])(/__agnt/design-library/|/__devtool_outbox/view/)")

// panelPath is how agnt's panel names the page it is on.
const panelPath = "(w.location.pathname || '/'"

// script does the same for the page addresses the injected bundle opens, and
// has the panel name pages by the app's own paths.
func (p paths) script(body string) string {
	body = strings.Replace(body, panelPath, "(w.location.pathname.replace('"+p.in+"', '') || '/'", 1)
	return ownPage.ReplaceAllString(body, "${1}"+p.in+"${2}")
}

// location maps a redirect.
func (p paths) location(loc, pre string) string {
	loc = strings.TrimPrefix(loc, "http://"+proxyAddr)
	if pre == "" || !strings.HasPrefix(loc, "/") || strings.HasPrefix(loc, "//") {
		return loc
	}
	return pre + loc
}
