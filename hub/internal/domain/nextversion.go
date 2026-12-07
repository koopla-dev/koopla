package domain

// NextVersion is the version for a changed document whose app picks no
// version of its own, as an MCP server's tool list doesn't (ADR-0025 §5).
// highest is the highest version the app has stored, and report the
// comparison of its current version with the new document,
// CompareContracts(current, next), so the version and the pauses the publish
// makes can't disagree. It is pure:
//
//   - no highest: the app's first manifest is 1.0.0
//   - at least one breaking finding, used by a rule or not: the next major
//   - at least one finding, none breaking: the next minor
//   - no finding, though the document differs: the next patch
//
// It counts from the highest version, not the current one, so it never
// picks a version the app already has, even when someone made an older
// version current. The highest version's pre-release and build parts are
// dropped before the bump: 2.0.0-rc.1 is followed by 2.0.1, 2.1.0 or 3.0.0.
func NextVersion(highest *Version, report CompatReport) Version {
	switch {
	case highest == nil:
		return release("1", "0", "0")
	case report.Breaking():
		return highest.NextMajor()
	case len(report.Findings) > 0:
		return release(highest.major, increment(highest.minor), "0")
	default:
		return release(highest.major, highest.minor, increment(highest.patch))
	}
}
