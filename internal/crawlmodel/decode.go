package crawlmodel

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"reflect"
	"strings"
)

// encoding/json reports just the first unknown field, without its parents.
// Walk the same tagged schema to retain every path and normalize the two
// shorthand forms before the strict decode.
func (v *validator) decode(data []byte, b *Bindings) bool {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	tree, err := v.readValue(dec, "$")
	if err != nil {
		return false
	}
	if _, err := dec.Token(); err != io.EOF {
		v.add("$", "unexpected input after bindings object at byte %d", dec.InputOffset())
		return false
	}
	tree = v.shape("$", tree, reflect.TypeFor[Bindings]())
	normalized, err := json.Marshal(tree)
	if err != nil {
		v.add("$", "%v", err)
		return false
	}
	dec = json.NewDecoder(bytes.NewReader(normalized))
	dec.DisallowUnknownFields()
	dec.UseNumber()
	if err := dec.Decode(b); err != nil {
		v.add("$", "%v", err)
		return false
	}
	return tree != nil
}

// A map decode silently drops earlier occurrences of a repeated step key.
// Read tokens so duplicates, including identical kinds, retain their paths.
func (v *validator) readValue(dec *json.Decoder, path string) (any, error) {
	token, err := dec.Token()
	if err != nil {
		v.add(path, "invalid JSON at byte %d: %v", dec.InputOffset(), err)
		return nil, err
	}
	var result any
	switch token {
	case json.Delim('{'):
		obj := map[string]any{}
		for dec.More() {
			key, err := dec.Token()
			if err != nil {
				v.add(path, "invalid object key: %v", err)
				return nil, err
			}
			name := key.(string) // Decoder only permits string keys.
			child := path + "." + name
			if _, ok := obj[name]; ok {
				v.add(child, "duplicate key")
			}
			obj[name], err = v.readValue(dec, child)
			if err != nil {
				return nil, err
			}
		}
		result = obj
	case json.Delim('['):
		list := []any{}
		for dec.More() {
			item, err := v.readValue(dec, fmt.Sprintf("%s[%d]", path, len(list)))
			if err != nil {
				return nil, err
			}
			list = append(list, item)
		}
		result = list
	default:
		return token, nil
	}
	_, err = dec.Token()
	if err != nil {
		v.add(path, "invalid JSON at byte %d: %v", dec.InputOffset(), err)
	}
	return result, err
}

func (v *validator) shape(path string, x any, t reflect.Type) any {
	if t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() == reflect.Interface {
		return x
	}
	if x == nil {
		v.add(path, "expected %s, got null", t)
		return nil
	}
	if s, ok := x.(string); ok {
		if t == reflect.TypeFor[Adapter]() {
			return map[string]any{"path": s}
		}
		if t == reflect.TypeFor[[]string]() && (strings.HasSuffix(path, ".present") || strings.HasSuffix(path, ".absent")) {
			if !selectorSyntax(s) {
				v.add(path, "invalid CSS selector %q", s)
				return nil
			}
			return []any{s}
		}
	}
	switch t.Kind() {
	case reflect.Struct, reflect.Map:
		obj, ok := x.(map[string]any)
		if !ok {
			v.add(path, "expected object")
			return nil
		}
		fields := map[string]reflect.Type{}
		if t.Kind() == reflect.Struct {
			for i := 0; i < t.NumField(); i++ {
				field := t.Field(i)
				key, _, _ := strings.Cut(field.Tag.Get("json"), ",")
				fields[key] = field.Type
			}
		}
		for key, val := range obj {
			child := path + "." + key
			ft := fields[key]
			if t.Kind() == reflect.Map {
				ft = t.Elem()
			}
			if ft == nil {
				v.add(child, "unknown field")
				delete(obj, key)
				continue
			}
			if val == "" && (t == reflect.TypeFor[Clock]() && key == "default" || t == reflect.TypeFor[Predicate]() && key == "route") {
				v.add(child, "empty %s", key)
			}
			obj[key] = v.shape(child, val, ft)
		}
	case reflect.Slice:
		list, ok := x.([]any)
		if !ok {
			v.add(path, "expected array")
			return nil
		}
		for i, item := range list {
			list[i] = v.shape(fmt.Sprintf("%s[%d]", path, i), item, t.Elem())
		}
	default:
		raw, err := json.Marshal(x)
		if err == nil {
			err = json.Unmarshal(raw, reflect.New(t).Interface())
		}
		if err != nil {
			v.add(path, "expected %s", t)
			return nil
		}
	}
	return x
}
