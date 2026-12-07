package mcp

import (
	"maps"
	"slices"
)

// The variables a stdio server gets from the hub's own environment, close
// to the set the official TypeScript SDK passes by default (ADR-0025 §2).
// Nothing else from the hub's environment reaches the server.
var (
	unixEnv = []string{"PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "TMPDIR", "LANG", "LC_ALL"}
	// os.LookupEnv matches these without case on Windows, as Windows does.
	windowsEnv = []string{
		"APPDATA", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "PATH", "PROCESSOR_ARCHITECTURE",
		"SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERNAME", "USERPROFILE",
	}
)

// environment is a stdio server's environment: the allowlisted variables
// lookup finds for goos, then the entry's env, which wins. It is sorted.
func environment(goos string, lookup func(string) (string, bool), entry map[string]string) []string {
	allowed := unixEnv
	if goos == "windows" {
		allowed = windowsEnv
	}
	vars := map[string]string{}
	for _, name := range allowed {
		if value, ok := lookup(name); ok {
			vars[name] = value
		}
	}
	maps.Copy(vars, entry)
	out := make([]string, 0, len(vars))
	for _, name := range slices.Sorted(maps.Keys(vars)) {
		out = append(out, name+"="+vars[name])
	}
	return out
}
