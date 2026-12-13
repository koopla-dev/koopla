package domain

import (
	"fmt"
	"regexp"
	"strings"
)

// LinkName names a link from a local hub to this one: the name the team
// hub's operator gives it with its link code, such as "ada" (ADR-0035 §3).
// It is one segment of an app id, so a linked id, "<name>-<app>", splits
// at its first hyphen.
type LinkName string

// Limits of links (ADR-0035 §3).
const (
	// MaxLinkNameLength is the longest link name.
	MaxLinkNameLength = 20
	// MaxLinkedApps is how many apps one link may create on a hub.
	MaxLinkedApps = 32
	// MaxSharedAppIDLength is the longest local app id a link can share:
	// its linked id has to fit the spec's 63 characters with the longest
	// name and the hyphen in front.
	MaxSharedAppIDLength = maxAppIDLength - MaxLinkNameLength - len(linkSeparator)
)

const (
	maxAppIDLength = 63
	linkSeparator  = "-"
)

var linkNamePattern = regexp.MustCompile(`^[a-z][a-z0-9]*$`)

// ParseLinkName checks a link's name: lowercase letters and digits,
// starting with a letter, at most MaxLinkNameLength characters. It fails
// with an *InvalidLinkNameError.
func ParseLinkName(s string) (LinkName, error) {
	if len(s) > MaxLinkNameLength || !linkNamePattern.MatchString(s) {
		return "", &InvalidLinkNameError{Name: s}
	}
	return LinkName(s), nil
}

// App returns the id the link's app local has on the team hub:
// "<name>-<local>".
func (n LinkName) App(local AppID) AppID {
	return AppID(string(n) + linkSeparator + string(local))
}

// Owns reports whether app is one of the link's apps: its id is the link's
// name, a hyphen and more.
func (n LinkName) Owns(app AppID) bool {
	rest, ok := strings.CutPrefix(string(app), string(n)+linkSeparator)
	return ok && n != "" && rest != ""
}

// LinkOf returns the link an app's id would belong to, its first segment,
// with the app's local id. ok is false for an id without a hyphen, which
// no link can own. Whether the link exists is the store's to say.
func LinkOf(app AppID) (link LinkName, local AppID, ok bool) {
	name, rest, found := strings.Cut(string(app), linkSeparator)
	if !found || rest == "" || !linkNamePattern.MatchString(name) || len(name) > MaxLinkNameLength {
		return "", "", false
	}
	return LinkName(name), AppID(rest), true
}

// CheckShareable fails with an *AppIDTooLongError when a local app's id is
// too long to share: its linked id could pass 63 characters.
func CheckShareable(local AppID) error {
	if len(local) > MaxSharedAppIDLength {
		return &AppIDTooLongError{App: local, Length: len(local), Max: MaxSharedAppIDLength}
	}
	return nil
}

// LinkedManifest returns the manifest the link publishes for a local app on
// the team hub (ADR-0035 §3): the local manifest with "app" set to the
// linked id and "transport" to websocket, and everything else as it was. It
// is in canonical form, so the same local manifest always gives the same
// linked one, and it is checked again, so an id that would be too long fails
// here with an *InvalidManifestError.
func LinkedManifest(local Manifest, link LinkName) (Manifest, error) {
	doc, err := decodeNumbers(local.Document)
	if err != nil {
		return Manifest{}, err
	}
	fields, ok := doc.(map[string]any)
	if !ok {
		return Manifest{}, fmt.Errorf("link the manifest: it is not an object")
	}
	fields["app"] = string(link.App(local.App))
	fields["transport"] = map[string]any{"kind": string(TransportWebSocket)}
	canonical, err := encodeCanonical(fields)
	if err != nil {
		return Manifest{}, err
	}
	return ParseManifest(canonical)
}

// LinkScopes returns the scopes every link principal has: it serves its
// apps' actions, publishes their contracts and their events (ADR-0035 §4).
// Each call returns a new slice.
func LinkScopes() []Scope {
	return []Scope{ScopeActionsServe, ScopeContractsPublish, ScopeEventsPublish}
}

// InvalidLinkNameError reports a link name that breaks the pattern.
type InvalidLinkNameError struct {
	Name string
}

func (e *InvalidLinkNameError) Error() string {
	return fmt.Sprintf("%q is not a valid link name: lowercase letters and digits, starting with a letter, up to %d characters", e.Name, MaxLinkNameLength)
}

// LinkNameTakenError reports a link name whose apps' ids the hub already
// has for apps no link made, such as "shop-api" for a link "shop".
type LinkNameTakenError struct {
	Name LinkName
	// App is one of the apps in the way.
	App AppID
}

func (e *LinkNameTakenError) Error() string {
	return fmt.Sprintf("the link name %q is taken: the hub has the app %q", e.Name, e.App)
}

// AppIDReservedError reports a pairing of an app whose id belongs to a
// link: it starts with the link's name and a hyphen.
type AppIDReservedError struct {
	App  AppID
	Link LinkName
}

func (e *AppIDReservedError) Error() string {
	return fmt.Sprintf("the app id %q is reserved for the link %q", e.App, e.Link)
}

// AppIDTooLongError reports a local app whose id is too long to share.
type AppIDTooLongError struct {
	App    AppID
	Length int
	Max    int
}

func (e *AppIDTooLongError) Error() string {
	return fmt.Sprintf("the app id %q is %d characters: a shared app's id is at most %d", e.App, e.Length, e.Max)
}

// LinkNotFoundError reports a link name that never had a token.
type LinkNotFoundError struct {
	Name LinkName
}

func (e *LinkNotFoundError) Error() string { return fmt.Sprintf("link %q not found", e.Name) }

// LinkTransportError reports a link publishing a manifest whose transport
// isn't websocket: a link can't make the team hub call a URL (ADR-0035 §3).
type LinkTransportError struct {
	App  AppID
	Kind TransportKind
}

func (e *LinkTransportError) Error() string {
	return fmt.Sprintf("a link publishes only websocket apps: %q has the %s transport", e.App, e.Kind)
}

// TooManyLinkedAppsError reports a link creating an app past
// MaxLinkedApps.
type TooManyLinkedAppsError struct {
	Link LinkName
}

func (e *TooManyLinkedAppsError) Error() string {
	return fmt.Sprintf("the link %q already has %d apps", e.Link, MaxLinkedApps)
}

// WrongCodeKindError reports a pairing code sent to the route for the other
// kind: a link code to POST /api/v1/pairings, or an app's code to POST
// /api/v1/links. It matches ErrPairingCodeInvalid, so it spends an attempt
// and no code (ADR-0035 §4).
type WrongCodeKindError struct {
	// Link is true for a link code sent to pair an app.
	Link bool
}

func (e *WrongCodeKindError) Error() string {
	if e.Link {
		return "the code is a link code: pairing an app takes an app's pairing code"
	}
	return "the code is an app's pairing code: linking takes a link code"
}

// Is makes the error match ErrPairingCodeInvalid.
func (e *WrongCodeKindError) Is(target error) bool { return target == ErrPairingCodeInvalid }
