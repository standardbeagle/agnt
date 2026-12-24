package tools

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/standardbeagle/go-sdk/mcp"
)

// pickProxyID returns the canonical proxy_id when set, otherwise falls back to
// the `id` alias. Use in handlers to accept both forms transparently. When both
// are set, the canonical proxy_id wins.
func pickProxyID(id, proxyID string) string {
	if proxyID != "" {
		return proxyID
	}
	return id
}

// pickProcessID is the process_id counterpart to pickProxyID.
func pickProcessID(id, processID string) string {
	if processID != "" {
		return processID
	}
	return id
}

// addLenientTool registers an MCP tool that ignores unknown properties in input.
//
// The MCP SDK's jsonschema inference sets additionalProperties: false on structs,
// causing hard validation errors when AI agents send unrecognized parameters.
// This helper generates the same schema but removes that constraint, so unknown
// properties are silently ignored (Go's JSON unmarshalling already drops them).
//
// shapes give the parameters their Go type cannot describe, an `any` or a
// json.RawMessage field, the schema of what the handler accepts in them.
func addLenientTool[In, Out any](s *mcp.Server, t *mcp.Tool, h mcp.ToolHandlerFor[In, Out], shapes ...paramShape) {
	rt := reflect.TypeFor[In]()
	if rt.Kind() == reflect.Pointer {
		rt = rt.Elem()
	}
	schema, err := jsonschema.ForType(rt, &jsonschema.ForOptions{})
	if err == nil {
		schema.AdditionalProperties = nil
		for _, p := range shapes {
			field, ok := schema.Properties[p.name]
			if !ok {
				panic(fmt.Sprintf("tool %s has no parameter %q to give a shape", t.Name, p.name))
			}
			p.schema.Description = field.Description
			schema.Properties[p.name] = p.schema
		}
		normalizeUnrestricted(schema)
		t.InputSchema = schema
	}
	// An `any`-typed field infers an unrestricted schema, which marshals to the
	// boolean shorthand `true`. That is valid JSON Schema, but Claude Code's SDK
	// entrypoint validates tools/list strictly and rejects boolean subschemas —
	// and one rejected tool fails the WHOLE list, so an SDK-spawned agent sees
	// no agnt tools at all. tools/list carries both schemas, so both are
	// normalized: a `map[string]any` input field infers
	// `additionalProperties:true` exactly as an `any` output field infers a
	// boolean property.
	ot := reflect.TypeFor[Out]()
	if ot.Kind() == reflect.Pointer {
		ot = ot.Elem()
	}
	if ot.Kind() == reflect.Struct {
		if outSchema, err := jsonschema.ForType(ot, &jsonschema.ForOptions{}); err == nil {
			normalizeUnrestricted(outSchema)
			t.OutputSchema = outSchema
		}
	}
	mcp.AddTool(s, t, h)
}

// paramShape is the published schema of one top-level input parameter.
type paramShape struct {
	name   string
	schema *jsonschema.Schema
}

// objectShape publishes the fields of T for a parameter the handler takes as
// free-form JSON and checks itself. It names the fields and their types, and
// leaves what is required and what is unknown to that check, whose messages say
// more than a schema mismatch does.
func objectShape[T any](name string) paramShape {
	schema, err := jsonschema.For[T](&jsonschema.ForOptions{})
	if err != nil {
		panic(fmt.Sprintf("shape of parameter %q: %v", name, err))
	}
	openObjects(schema)
	alsoTakes(schema, "null")
	return paramShape{name, schema}
}

// alsoTakes adds a JSON type to those a schema already lists.
func alsoTakes(s *jsonschema.Schema, typ string) {
	if s.Type != "" {
		s.Types, s.Type = []string{s.Type}, ""
	}
	if !slices.Contains(s.Types, typ) {
		s.Types = append(s.Types, typ)
	}
}

// openObjects drops the required lists and the refusal of unknown properties
// from every struct in a schema inferred from a Go type, and lets a field be
// null, which its reader takes as left out.
func openObjects(s *jsonschema.Schema) {
	if s == nil {
		return
	}
	s.Required = nil
	if s.Properties != nil {
		s.AdditionalProperties = nil
	}
	for _, p := range s.Properties {
		openObjects(p)
		alsoTakes(p, "null")
	}
	openObjects(s.Items)
	openObjects(s.AdditionalProperties)
}

// normalizeUnrestricted rewrites every subschema that says nothing about its
// value into one that lists every JSON type: a bare one would marshal to the
// boolean shorthand `true`, and one with only a description leaves a model to
// guess. Detection is by the marshalled bytes — exactly the representation the
// strict client rejects.
//
// Traversal is reflective over the three schema-valued field shapes
// (*Schema, []*Schema, map[string]*Schema) rather than a hand-written list of
// keywords, so a boolean is replaced wherever it sits: a property, an `items`,
// an `additionalProperties` (what a map[string]any infers), a `$defs` entry, a
// oneOf branch. An earlier keyword-walk recursed into `items` and
// `additionalProperties` but could only replace entries in `properties`, since
// that was the only settable slot it held — the recursion read as coverage it
// did not provide, and left `map[string]any` fields carrying
// `"additionalProperties":true`.
//
// A `false` subschema stays closed but loses its shorthand too: it is held as
// `not: {}`, the empty schema in it is replaced like any other, and so the
// `additionalProperties:false` that ForType emits for a struct is published as
// `not` any value.
func normalizeUnrestricted(s *jsonschema.Schema) {
	normalizeSchemaTree(s, make(map[*jsonschema.Schema]bool))
}

var (
	schemaPtrType   = reflect.TypeFor[*jsonschema.Schema]()
	schemaSliceType = reflect.TypeFor[[]*jsonschema.Schema]()
	schemaMapType   = reflect.TypeFor[map[string]*jsonschema.Schema]()
)

// normalizeSchemaTree walks s and its subschemas. seen guards against a shared
// or cyclic subschema pointer sending the walk round forever.
func normalizeSchemaTree(s *jsonschema.Schema, seen map[*jsonschema.Schema]bool) {
	if s == nil || seen[s] {
		return
	}
	seen[s] = true

	v := reflect.ValueOf(s).Elem()
	t := v.Type()
	for i := range t.NumField() {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		fv := v.Field(i)
		switch f.Type {
		case schemaPtrType:
			child := fv.Interface().(*jsonschema.Schema)
			if isUnrestricted(child) {
				fv.Set(reflect.ValueOf(unrestrictedReplacement(child)))
				continue
			}
			normalizeSchemaTree(child, seen)

		case schemaSliceType:
			for j, child := range fv.Interface().([]*jsonschema.Schema) {
				if isUnrestricted(child) {
					fv.Index(j).Set(reflect.ValueOf(unrestrictedReplacement(child)))
					continue
				}
				normalizeSchemaTree(child, seen)
			}

		case schemaMapType:
			m := fv.Interface().(map[string]*jsonschema.Schema)
			for name, child := range m {
				if isUnrestricted(child) {
					m[name] = unrestrictedReplacement(child)
					continue
				}
				normalizeSchemaTree(child, seen)
			}
		}
	}
}

// isUnrestricted reports whether s, its description aside, marshals to the bare
// `true` a strict client rejects.
func isUnrestricted(s *jsonschema.Schema) bool {
	if s == nil {
		return false
	}
	bare := *s
	bare.Description = ""
	b, err := json.Marshal(&bare)
	return err == nil && string(b) == "true"
}

// unrestrictedReplacement is the stand-in for an unrestricted schema: still
// accepts any value, and says so.
func unrestrictedReplacement(s *jsonschema.Schema) *jsonschema.Schema {
	description := s.Description
	if description == "" {
		description = "Arbitrary JSON value"
	}
	return &jsonschema.Schema{
		Types:       []string{"object", "array", "string", "number", "boolean", "null"},
		Description: description,
	}
}
