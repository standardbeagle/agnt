// Package statewalk reads the public JSON schemas of the statewalk CLI.
package statewalk

type VersionInfo struct {
	Schema   string `json:"schema,omitempty"`
	Version  string `json:"version,omitempty"`
	Protocol int    `json:"protocol,omitempty"`
}

type ContractInfo struct {
	Schema     string      `json:"schema,omitempty"`
	Model      string      `json:"model,omitempty"`
	Fixture    string      `json:"fixture,omitempty"`
	Actors     []Actor     `json:"actors,omitempty"`
	Machines   []Machine   `json:"machines,omitempty"`
	Invariants []Invariant `json:"invariants,omitempty"`
}

type Actor struct {
	Name string `json:"name,omitempty"`
	Role string `json:"role,omitempty"`
}

type Invariant struct {
	Name string `json:"name,omitempty"`
	Text string `json:"text,omitempty"`
}

type Machine struct {
	Name       string      `json:"name,omitempty"`
	Instances  []string    `json:"instances,omitempty"`
	States     []State     `json:"states,omitempty"`
	Fields     []Field     `json:"fields,omitempty"`
	Actions    []Action    `json:"actions,omitempty"`
	NoRoute    []NoRoute   `json:"noRoute,omitempty"`
	Invariants []Invariant `json:"invariants,omitempty"`
}

type NoRoute struct {
	Role    string   `json:"role,omitempty"`
	Actions []string `json:"actions,omitempty"`
}

type State struct {
	Name        string `json:"name,omitempty"`
	ObserveAs   string `json:"observeAs,omitempty"`
	Observe     string `json:"observe,omitempty"`
	Unborn      bool   `json:"unborn,omitempty"`
	Terminal    bool   `json:"terminal,omitempty"`
	Description string `json:"description,omitempty"`
}

type Field struct {
	Name      string `json:"name,omitempty"`
	Type      string `json:"type,omitempty"`
	Initial   any    `json:"initial,omitempty"`
	Tolerance *int   `json:"tolerance,omitempty"`
	Bound     *int   `json:"bound,omitempty"`
	Observe   string `json:"observe,omitempty"`
}

type Action struct {
	Name        string    `json:"name,omitempty"`
	Description string    `json:"description,omitempty"`
	Roles       []string  `json:"roles,omitempty"`
	Environment bool      `json:"environment,omitempty"`
	Creates     bool      `json:"creates,omitempty"`
	Moves       []Move    `json:"moves,omitempty"`
	Requires    string    `json:"requires,omitempty"`
	Effects     []string  `json:"effects,omitempty"`
	Clock       *Clock    `json:"clock,omitempty"`
	Params      []Param   `json:"params,omitempty"`
	Data        []string  `json:"data,omitempty"`
	Refusals    []Refusal `json:"refusals,omitempty"`
	Controls    []Control `json:"controls,omitempty"`
	NoRoute     []string  `json:"noRoute,omitempty"`
}

type Move struct {
	From    string   `json:"from,omitempty"`
	To      string   `json:"to,omitempty"`
	Effects []string `json:"effects,omitempty"`
	Surface []string `json:"surface,omitempty"`
}

type Clock struct {
	By string `json:"by,omitempty"`
	To string `json:"to,omitempty"`
}

type Param struct {
	Name      string   `json:"name,omitempty"`
	Type      string   `json:"type,omitempty"`
	Default   string   `json:"default,omitempty"`
	Min       *int     `json:"min,omitempty"`
	Max       *int     `json:"max,omitempty"`
	MinLength *int     `json:"minLength,omitempty"`
	MaxLength *int     `json:"maxLength,omitempty"`
	Choices   []string `json:"choices,omitempty"`
	Refusal   string   `json:"refusal,omitempty"`
}

type Refusal struct {
	Code   string   `json:"code,omitempty"`
	From   []string `json:"from,omitempty"`
	Reason string   `json:"reason,omitempty"`
	Role   string   `json:"role,omitempty"`
	Text   string   `json:"text,omitempty"`
}

type Control struct {
	Names       []string `json:"names,omitempty"`
	Adapter     string   `json:"adapter,omitempty"`
	From        []string `json:"from,omitempty"`
	Description string   `json:"description,omitempty"`
}
