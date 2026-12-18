// Package crawlmodel checks model bindings and evaluates them over snapshots.
// No browser or running daemon is required.
package crawlmodel

import (
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/mocks"
)

// LoadEnv supplies declarations from the approved project. KnownMock receives
// "event" or "playbook". TestValues defaults to the published mock table.
type LoadEnv struct {
	Crawl                                config.CrawlConfig
	Scripts, Personas, Services, Clients []string
	Outbox                               bool
	KnownMock                            func(service, kind, name string) bool
	TestValues                           TestValuesFunc
}

type Problem struct {
	Path    string `json:"path,omitempty"`
	Message string `json:"message,omitempty"`
}

type Bindings struct {
	Client     string             `json:"client,omitempty"`
	Version    int                `json:"version,omitempty"`
	Model      string             `json:"model,omitempty"`
	Roles      map[string]Role    `json:"roles,omitempty"`
	Fixtures   map[string]Fixture `json:"fixtures,omitempty"`
	Instants   map[string]Instant `json:"instants,omitempty"`
	Machines   map[string]Machine `json:"machines,omitempty"`
	Unbound    []Unbound          `json:"unbound,omitempty"`
	Exclusions []Exclusion        `json:"exclusions,omitempty"`
}

type Role struct {
	Persona string `json:"persona,omitempty"`
}

type Fixture struct {
	Seed  string `json:"seed,omitempty"`
	Start string `json:"start,omitempty"`
}

type Instant struct {
	AfterReset string `json:"after_reset,omitempty"`
}

type Machine struct {
	Instances map[string]Instance `json:"instances,omitempty"`
	States    map[string]State    `json:"states,omitempty"`
	Fields    map[string]Field    `json:"fields,omitempty"`
	Actions   map[string]Action   `json:"actions,omitempty"`
	Refusals  map[string]Refusal  `json:"refusals,omitempty"`
	Reports   map[string]Field    `json:"reports,omitempty"`
}

type Instance struct {
	Scope  string   `json:"scope,omitempty"`
	At     string   `json:"at,omitempty"`
	Redux  *Adapter `json:"redux,omitempty"`
	XState *Adapter `json:"xstate,omitempty"`
}

type State struct {
	Absent bool       `json:"absent,omitempty"`
	Beacon string     `json:"beacon,omitempty"`
	Redux  *Adapter   `json:"redux,omitempty"`
	XState *Adapter   `json:"xstate,omitempty"`
	DOM    *Predicate `json:"dom,omitempty"`
}

type Adapter struct {
	Store  string `json:"store,omitempty"`
	Actor  string `json:"actor,omitempty"`
	Path   string `json:"path,omitempty"`
	Eq     any    `json:"eq,omitempty"`
	Ne     any    `json:"ne,omitempty"`
	In     []any  `json:"in,omitempty"`
	Exists *bool  `json:"exists,omitempty"`
	Value  any    `json:"value,omitempty"`
}

type Predicate struct {
	Route   string            `json:"route,omitempty"`
	Present []string          `json:"present,omitempty"`
	Absent  []string          `json:"absent,omitempty"`
	Text    map[string]string `json:"text,omitempty"`
}

type Field struct {
	Redux  *Adapter  `json:"redux,omitempty"`
	XState *Adapter  `json:"xstate,omitempty"`
	DOM    *DOMField `json:"dom,omitempty"`
}

type DOMField struct {
	Text  string `json:"text,omitempty"`
	Parse string `json:"parse,omitempty"`
}

type Action struct {
	Steps           []Step   `json:"steps,omitempty"`
	Mock            *Mock    `json:"mock,omitempty"`
	Clock           *Clock   `json:"clock,omitempty"`
	Providers       []string `json:"providers,omitempty"`
	AbsentIsRefusal bool     `json:"absent_is_refusal,omitempty"`
}

type Step struct {
	Control  *string   `json:"control,omitempty"`
	Role     *string   `json:"role,omitempty"`
	Fill     *string   `json:"fill,omitempty"`
	Value    *string   `json:"value,omitempty"`
	Select   *string   `json:"select,omitempty"`
	Option   *string   `json:"option,omitempty"`
	Check    *string   `json:"check,omitempty"`
	Uncheck  *string   `json:"uncheck,omitempty"`
	Press    *string   `json:"press,omitempty"`
	Navigate *string   `json:"navigate,omitempty"`
	OpenLink *OpenLink `json:"open_link,omitempty"`
	WaitIdle *bool     `json:"wait_idle,omitempty"`
}

type OpenLink struct {
	To      string `json:"to,omitempty"`
	Subject string `json:"subject,omitempty"`
	Link    string `json:"link,omitempty"`
	As      string `json:"as,omitempty"`
}

type Mock struct {
	Fault    *Fault     `json:"fault,omitempty"`
	Event    *Operation `json:"event,omitempty"`
	Playbook *Operation `json:"playbook,omitempty"`
}

type Fault struct {
	Service string          `json:"service,omitempty"`
	Spec    mocks.FaultSpec `json:"spec,omitempty"`
}

type Operation struct {
	Service string         `json:"service,omitempty"`
	Name    string         `json:"name,omitempty"`
	Params  map[string]any `json:"params,omitempty"`
}

type Clock struct {
	Service string `json:"service,omitempty"`
	Default string `json:"default,omitempty"`
}

type Refusal struct {
	DOM *Predicate `json:"dom,omitempty"`
}

type Unbound struct {
	Element string `json:"element,omitempty"`
	Reason  string `json:"reason,omitempty"`
}

type Exclusion struct {
	Item   string `json:"item,omitempty"`
	Reason string `json:"reason,omitempty"`
	Until  string `json:"until,omitempty"`
}
