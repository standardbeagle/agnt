// Package proto describes statewalk driver protocol v1. The transport echoes
// the request ID, including zero, after the driver constructs the reply.
package proto

type Request struct {
	ID       int               `json:"id"`
	Op       string            `json:"op"`
	Protocol *int              `json:"protocol,omitempty"`
	Model    string            `json:"model,omitempty"`
	Adapter  string            `json:"adapter,omitempty"`
	Fixture  string            `json:"fixture,omitempty"`
	Machine  string            `json:"machine,omitempty"`
	Action   string            `json:"action,omitempty"`
	Instance string            `json:"instance,omitempty"`
	Actor    string            `json:"actor,omitempty"`
	Role     string            `json:"role,omitempty"`
	Args     map[string]string `json:"args,omitempty"`
	Expect   []PredictedChange `json:"expect,omitempty"`
	ClockBy  string            `json:"clockBy,omitempty"`
	ClockTo  string            `json:"clockTo,omitempty"`
}

type PredictedChange struct {
	Machine  string `json:"machine,omitempty"`
	Instance string `json:"instance,omitempty"`
	From     string `json:"from,omitempty"`
	To       string `json:"to,omitempty"`
}

type Reply struct {
	ID           int            `json:"id"`
	Result       string         `json:"result"`
	Code         string         `json:"code,omitempty"`
	Uncoded      *bool          `json:"uncoded,omitempty"`
	Message      string         `json:"message,omitempty"`
	State        string         `json:"state,omitempty"`
	Fields       map[string]any `json:"fields,omitempty"`
	Artifacts    []Artifact     `json:"artifacts,omitempty"`
	Driver       string         `json:"driver,omitempty"`
	Adapters     []string       `json:"adapters,omitempty"`
	Capabilities []string       `json:"capabilities,omitempty"`
}

type Artifact struct {
	Kind string `json:"kind,omitempty"`
	Path string `json:"path,omitempty"`
	Note string `json:"note,omitempty"`
}

func OK() Reply                        { return Reply{Result: "ok"} }
func Done(fields map[string]any) Reply { return Reply{Result: "done", Fields: fields} }
func Refused(code, msg string) Reply   { return Reply{Result: "refused", Code: code, Message: msg} }
func RefusedUncoded(msg string) Reply {
	return Reply{Result: "refused", Uncoded: new(true), Message: msg}
}
func Unsupported(msg string) Reply { return Reply{Result: "unsupported", Message: msg} }
func Fault(msg string) Reply       { return Reply{Result: "fault", Message: msg} }
func Observed(state string, fields map[string]any) Reply {
	return Reply{Result: "ok", State: state, Fields: fields}
}
