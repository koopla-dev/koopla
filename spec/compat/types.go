package compat

import (
	"encoding/json"
	"strings"
)

// types is a set of JSON types. A number is an integer or a fraction, so
// integer is inside number (ADR-0020 §3.3).
type types uint8

const (
	typeObject types = 1 << iota
	typeArray
	typeString
	typeInteger
	typeFraction
	typeBoolean
	typeNull

	typeNumber = typeInteger | typeFraction
	anyType    = typeObject | typeArray | typeString | typeNumber | typeBoolean | typeNull
)

// typeOf is the set a "type" name stands for.
func typeOf(name string) types {
	switch name {
	case "object":
		return typeObject
	case "array":
		return typeArray
	case "string":
		return typeString
	case "integer":
		return typeInteger
	case "number":
		return typeNumber
	case "boolean":
		return typeBoolean
	case "null":
		return typeNull
	}
	return 0
}

// typesOfValues is the set of the types of values.
func typesOfValues(values []any) types {
	var out types
	for _, v := range values {
		switch v := v.(type) {
		case map[string]any:
			out |= typeObject
		case []any:
			out |= typeArray
		case string:
			out |= typeString
		case json.Number:
			if f, ok := number(v); ok && f.IsInt() {
				out |= typeInteger
			} else {
				out |= typeFraction
			}
		case bool:
			out |= typeBoolean
		case nil:
			out |= typeNull
		}
	}
	return out
}

// String names the set for people: "number or null", "any type", "nothing".
func (t types) String() string {
	if t == anyType {
		return "any type"
	}
	if t == 0 {
		return "nothing"
	}
	var names []string
	for _, n := range []struct {
		t    types
		name string
	}{
		{typeObject, "object"},
		{typeArray, "array"},
		{typeString, "string"},
		{typeNumber, "number"},
		{typeInteger, "integer"},
		{typeFraction, "number"},
		{typeBoolean, "boolean"},
		{typeNull, "null"},
	} {
		if t&n.t == n.t {
			names = append(names, n.name)
			t &^= n.t
		}
	}
	return strings.Join(names, " or ")
}
