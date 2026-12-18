package mocks

import "slices"

// KnownOperation validates bindings without starting a playbook or sending an event.
func (s *Set) KnownOperation(service, kind, name string) bool {
	if s == nil || s.Server(service) == nil {
		return false
	}
	if kind == "playbook" {
		for _, p := range playbooks {
			if p.ID == name {
				app, err := loadApp(s.opts.ProjectDir)
				if err != nil {
					return false
				}
				r := Run{set: s, app: app, report: &Report{}}
				return r.choose(p, service) == nil
			}
		}
		return false
	}
	if kind != "event" {
		return false
	}
	if slices.Contains([]string{"webhooks_hold", "webhooks_release", "advance_time", "redeliver"}, name) {
		return true
	}
	switch service {
	case "postmark":
		return slices.Contains([]string{"spam_complaint", "bounce", "open", "click", "unsubscribe"}, name)
	case "stripe":
		return slices.Contains([]string{"retry_settings", "dispute", "renew"}, name)
	case "paddle":
		return name == "settings"
	}
	return false
}

// MessageLinks uses the same capture rules as link playbooks.
func MessageLinks(html, text string) []string { return messageLinks(html, text) }

// StopLeasedPlaybook joins the owner's background work before the scenario
// resets its database. A stale owner cannot cancel a replacement's work.
func (s *Set) StopLeasedPlaybook(owner string) {
	s.mu.Lock()
	run, cancel, done := s.runs.run, s.runs.cancel, s.runs.done
	s.mu.Unlock()
	if owner != "" && run != nil && run.owner == owner && cancel != nil {
		cancel()
		<-done
	}
}
