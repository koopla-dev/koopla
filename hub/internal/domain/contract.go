package domain

import (
	"errors"
	"fmt"
	"slices"

	"github.com/koopla-dev/koopla/spec/validate"
)

// Contract is one manifest version ready to check values against its
// actions' schemas (ADR-0009 §3). It is safe for concurrent use.
type Contract struct {
	manifest Manifest
	checked  *validate.CheckedManifest
}

// NewContract compiles the schemas of a manifest that already passed
// ParseManifest, such as one read back from a store. It runs
// validate.Manifest on the document again, so it fails only for a document
// that ParseManifest never accepted.
func NewContract(m Manifest) (*Contract, error) {
	checked, err := validate.Manifest(m.Document)
	if err != nil {
		return nil, fmt.Errorf("compile the contract of %s %s: %w", m.App, m.Version, err)
	}
	return &Contract{manifest: m, checked: checked}, nil
}

// Manifest returns the manifest version the contract checks against.
func (c *Contract) Manifest() Manifest { return c.manifest }

// Action returns the action the manifest declares under name.
func (c *Contract) Action(name string) (Action, bool) { return c.manifest.Action(name) }

// CheckInput checks a call's params against the action's input schema. It
// returns nil, an *InvalidPayloadError whose problems point into params, an
// error matching ErrPayloadNotJSON, or one matching ErrActionNotFound.
func (c *Contract) CheckInput(action string, params []byte) error {
	return c.check(action, validate.ActionInput(action), params)
}

// CheckOutput checks a call's result against the action's output schema, as
// CheckInput does for its params.
func (c *Contract) CheckOutput(action string, result []byte) error {
	return c.check(action, validate.ActionOutput(action), result)
}

// CheckMessage checks an event message against the contract, as
// Events.Publish does (ADR-0010 §2). It returns an *InvalidEventError without
// an ID whose problems point into the message: event_not_found at /event for
// an event the manifest doesn't declare, or the payload's problems under
// /payload.
func (c *Contract) CheckMessage(msg EventMessage) error {
	err := c.CheckEvent(msg.Event, msg.Payload)
	var invalid *InvalidPayloadError
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ErrEventNotFound):
		return &InvalidEventError{Problems: []validate.Problem{{
			Code: validate.CodeEventNotFound, At: "/event",
			Message: fmt.Sprintf("%s %s declares no event %q", c.manifest.App, c.manifest.Version, msg.Event),
		}}}
	case errors.As(err, &invalid):
		problems := make([]validate.Problem, len(invalid.Problems))
		for i, p := range invalid.Problems {
			p.At = "/payload" + p.At
			problems[i] = p
		}
		return &InvalidEventError{Problems: problems}
	default:
		return err
	}
}

// CheckEvent checks an event's payload against the event's payload schema,
// as CheckInput does for an action's params. It returns an error matching
// ErrEventNotFound for an event the manifest doesn't declare.
func (c *Contract) CheckEvent(event string, payload []byte) error {
	if _, ok := slices.BinarySearch(c.manifest.Events, event); !ok {
		return fmt.Errorf("%w: %s has no event %q", ErrEventNotFound, c.manifest.App, event)
	}
	return c.checkValue(validate.EventPayload(event), payload)
}

func (c *Contract) check(action, schema string, value []byte) error {
	if _, ok := c.Action(action); !ok {
		return fmt.Errorf("%w: %s has no action %q", ErrActionNotFound, c.manifest.App, action)
	}
	return c.checkValue(schema, value)
}

func (c *Contract) checkValue(schema string, value []byte) error {
	err := c.checked.Check(schema, value)
	var invalid *validate.InvalidError
	switch {
	case err == nil:
		return nil
	case errors.As(err, &invalid):
		return &InvalidPayloadError{Problems: invalid.Problems}
	case errors.Is(err, validate.ErrNotJSON):
		return fmt.Errorf("%w: %w", ErrPayloadNotJSON, err)
	default:
		return fmt.Errorf("check %s of %s %s: %w", schema, c.manifest.App, c.manifest.Version, err)
	}
}

// InvalidPayloadError reports a value that breaks one of a manifest's
// schemas. Problems are the checker's and point into the value, such as
// "/amount".
type InvalidPayloadError struct {
	Problems []validate.Problem
}

func (e *InvalidPayloadError) Error() string {
	return "payload " + e.Unwrap().Error()
}

// Unwrap returns the checker's error, as InvalidManifestError does.
func (e *InvalidPayloadError) Unwrap() error {
	return &validate.InvalidError{Problems: e.Problems}
}

// ErrPayloadNotJSON is returned when a value to check is not one JSON value.
// Errors that match it also match validate.ErrNotJSON.
var ErrPayloadNotJSON = errors.New("the payload is not JSON")

// ErrActionNotFound is returned when a manifest declares no action of the
// name asked for.
var ErrActionNotFound = errors.New("no such action")
