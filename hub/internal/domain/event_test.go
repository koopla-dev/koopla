package domain_test

import (
	"errors"
	"regexp"
	"slices"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

var eventIDPattern = regexp.MustCompile(`^evt_[0-9A-HJKMNP-TV-Z]{26}$`)

func TestNewEventID(t *testing.T) {
	t.Parallel()

	ones := [domain.EventRandomBytes]byte{}
	for i := range ones {
		ones[i] = 0xff
	}
	for name, tc := range map[string]struct {
		at     time.Time
		random [domain.EventRandomBytes]byte
		want   domain.EventID
	}{
		"zero":                 {time.UnixMilli(0), [domain.EventRandomBytes]byte{}, "evt_00000000000000000000000000"},
		"all ones":             {time.UnixMilli(1<<48 - 1), ones, "evt_7ZZZZZZZZZZZZZZZZZZZZZZZZZ"},
		"the ULID spec's time": {time.UnixMilli(1469918176385), [domain.EventRandomBytes]byte{}, "evt_01ARYZ6S410000000000000000"},
		"random bits":          {time.UnixMilli(0), [domain.EventRandomBytes]byte{9: 1}, "evt_00000000000000000000000001"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			if got := domain.NewEventID(tc.at, tc.random); got != tc.want {
				t.Errorf("NewEventID = %s, want %s", got, tc.want)
			}
		})
	}
}

func TestEventIDsSortByTime(t *testing.T) {
	t.Parallel()

	start := time.Date(2026, 12, 6, 14, 27, 37, 214e6, time.UTC)
	var ids []string
	for i := range 50 {
		random := [domain.EventRandomBytes]byte{byte(255 - i), byte(i * 7)}
		id := domain.NewEventID(start.Add(time.Duration(i*i)*time.Millisecond), random)
		if !eventIDPattern.MatchString(string(id)) {
			t.Fatalf("%s is not evt_ and a ULID", id)
		}
		ids = append(ids, string(id))
	}
	if !slices.IsSorted(ids) {
		t.Errorf("ids of increasing times don't sort: %v", ids)
	}
}

func TestParseEventMessage(t *testing.T) {
	t.Parallel()

	got, err := domain.ParseEventMessage([]byte(`{"event": "order.paid", "payload": {"total": 129.90, "currency": "EUR",  "a": 1}}`))
	if err != nil {
		t.Fatalf("ParseEventMessage: %v", err)
	}
	if got.Event != "order.paid" || string(got.Payload) != `{"total":129.90,"currency":"EUR","a":1}` {
		t.Errorf("got %s %s, want the payload compacted as sent", got.Event, got.Payload)
	}

	_, err = domain.ParseEventMessage([]byte(`{"event": "shop.order.paid", "payload": {}}`))
	var invalid *domain.InvalidEventError
	if !errors.As(err, &invalid) || invalid.ID != "" || invalid.Problems[0].At != "/event" {
		t.Errorf("an event named with its app: got %v, want an *InvalidEventError at /event with no id", err)
	}
	if _, err := domain.ParseEventMessage([]byte(`{`)); !errors.Is(err, domain.ErrEventNotJSON) || !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: got %v, want ErrEventNotJSON", err)
	}
}

func TestContractCheckEvent(t *testing.T) {
	t.Parallel()

	m, err := domain.ParseManifest(fixture(t, "manifests/valid/shop.json"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := domain.NewContract(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.CheckEvent("order.shipped", []byte(`{}`)); !errors.Is(err, domain.ErrEventNotFound) {
		t.Errorf("an undeclared event: got %v, want ErrEventNotFound", err)
	}
	var invalid *domain.InvalidPayloadError
	if err := c.CheckEvent("order.paid", []byte(`{}`)); !errors.As(err, &invalid) {
		t.Errorf("a bad payload: got %v, want an *InvalidPayloadError", err)
	}
	valid := `{"order":{"id":"ord_1","lines":[{"sku":"A","quantity":1}]},"customer":{"email":"a@b"},"total":1,"currency":"EUR"}`
	if err := c.CheckEvent("order.paid", []byte(valid)); err != nil {
		t.Errorf("a valid payload: %v", err)
	}

	// CheckMessage points the problems into the message.
	for name, tc := range map[string]struct {
		msg  domain.EventMessage
		code validate.Code
		at   string
	}{
		"an undeclared event": {domain.EventMessage{Event: "order.shipped", Payload: []byte(`{}`)}, validate.CodeEventNotFound, "/event"},
		"a bad payload":       {domain.EventMessage{Event: "order.paid", Payload: []byte(`[]`)}, validate.CodeSchema, "/payload"},
		"a bad member":        {domain.EventMessage{Event: "line_item.added", Payload: []byte(`{"sku":1,"quantity":1}`)}, validate.CodeSchema, "/payload/sku"},
	} {
		var invalid *domain.InvalidEventError
		if err := c.CheckMessage(tc.msg); !errors.As(err, &invalid) || invalid.ID != "" ||
			invalid.Problems[0].Code != tc.code || invalid.Problems[0].At != tc.at {
			t.Errorf("CheckMessage, %s: got %v, want %s at %s", name, err, tc.code, tc.at)
		}
	}
	if err := c.CheckMessage(domain.EventMessage{Event: "order.paid", Payload: []byte(valid)}); err != nil {
		t.Errorf("CheckMessage of a valid event: %v", err)
	}
}
