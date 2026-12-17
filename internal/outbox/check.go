package outbox

import (
	"context"
	"strconv"
	"time"
)

func itoa(n int) string { return strconv.Itoa(n) }

func ftoa(f float64) string { return strconv.FormatFloat(f, 'f', 1, 64) }

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return strconv.Itoa(n) + " " + word + "s"
}

// CheckSettings are the outbox block's check settings (.agnt.kdl), kept on
// the Box so the panel and the outbox tool check with the same ones.
type CheckSettings struct {
	// ProductionURL is the origin mail must link to; see LinkCheckOptions.
	ProductionURL string
	// ExternalLinks lets the link check reach other sites.
	ExternalLinks bool
	// Spamc and Spamd configure the spam check; see SpamCheckOptions.
	Spamc, Spamd string
}

// SetCheckSettings replaces the check settings.
func (b *Box) SetCheckSettings(s CheckSettings) {
	b.mu.Lock()
	b.checks = s
	b.mu.Unlock()
}

// CheckSettings returns the check settings.
func (b *Box) CheckSettings() CheckSettings {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.checks
}

// CheckReport is everything the outbox checks about one message. Each part
// says what it could not check; none is silently partial.
type CheckReport struct {
	ID      string       `json:"id"`
	Checked time.Time    `json:"checked"`
	Links   LinkReport   `json:"links"`
	Compat  CompatReport `json:"compatibility"`
	Spam    SpamReport   `json:"spam"`
	// Summary is one line per part, for a reader who wants the verdict.
	Summary []string `json:"summary"`
}

// Origins says where the project's app and mocks are, for the link check.
type Origins struct {
	App, Mocks []string
	Proxy      string
}

// Check runs the link, compatibility and spam checks on m.
func Check(ctx context.Context, m *Message, s CheckSettings, o Origins) CheckReport {
	rep := CheckReport{ID: m.ID, Checked: time.Now()}
	if m.Kind != "" && m.Kind != KindEmail {
		rep.Links = CheckLinks(ctx, m, LinkCheckOptions{AppOrigins: o.App, ProxyOrigin: o.Proxy, MockOrigins: o.Mocks, ProductionURL: s.ProductionURL, External: s.ExternalLinks})
		rep.Compat = CompatReport{Clients: []CompatClient{}, Features: []FeatureUse{}, Error: "not an email: compatibility applies to email only"}
		rep.Spam = SpamReport{Reason: "not an email: the spam check applies to email only"}
		rep.Summary = summarize(rep)
		return rep
	}
	rep.Links = CheckLinks(ctx, m, LinkCheckOptions{AppOrigins: o.App, ProxyOrigin: o.Proxy, MockOrigins: o.Mocks, ProductionURL: s.ProductionURL, External: s.ExternalLinks})
	rep.Compat = CheckCompat(m)
	rep.Spam = CheckSpam(ctx, m, SpamCheckOptions{Spamc: s.Spamc, Spamd: s.Spamd})
	rep.Summary = summarize(rep)
	return rep
}

func summarize(r CheckReport) []string {
	l := r.Links
	out := []string{plural(len(l.Links), "link") + ": " + itoa(l.OK) + " ok, " + itoa(l.Warnings) + " with warnings, " + itoa(l.Errors) + " broken or wrong, " + itoa(l.Skipped) + " not checked"}
	switch {
	case r.Compat.Error != "":
		out = append(out, "compatibility: "+r.Compat.Error)
	default:
		worst, n := "", 0
		for _, c := range r.Compat.Clients {
			if c.Unsupported > n {
				worst, n = c.Name, c.Unsupported
			}
		}
		line := "compatibility: " + plural(len(r.Compat.Features), "feature") + " used"
		if worst != "" {
			line += "; most unsupported in " + worst + " (" + itoa(n) + ")"
		} else {
			line += "; none unsupported in the clients checked"
		}
		out = append(out, line)
	}
	if r.Spam.Available {
		verdict := "below"
		if r.Spam.Spam {
			verdict = "at or above"
		}
		out = append(out, "spam: SpamAssassin scores "+ftoa(r.Spam.Score)+", "+verdict+" the threshold "+ftoa(r.Spam.Threshold))
	} else {
		out = append(out, "spam: "+r.Spam.Reason)
	}
	return out
}
