# shellcheck shell=sh
# Sourced by dist.sh, smoke.sh and publish.sh, never run on its own.
#
# pep440 <version>: the product's SemVer version as Python spells it (PEP 440),
# for the koopla and koopla-spec distributions (ADR-0029 §2):
#
#   0.2.0            0.2.0
#   0.2.0-rc.1       0.2.0rc1
#   0.2.0-beta.2     0.2.0b2
#   0.2.0-alpha.3    0.2.0a3
#   0.0.0-dryrun.57  0.0.0.dev57   any other prerelease ending in a number
#   0.0.0-dev        0.0.0.dev0    any other prerelease
#
# It prints nothing for a version that isn't SemVer.
pep440() {
	printf '%s\n' "$1" | sed -E -n \
		-e 's/^([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' \
		-e 's/^([0-9]+\.[0-9]+\.[0-9]+)-alpha\.([0-9]+)$/\1a\2/p' \
		-e 's/^([0-9]+\.[0-9]+\.[0-9]+)-beta\.([0-9]+)$/\1b\2/p' \
		-e 's/^([0-9]+\.[0-9]+\.[0-9]+)-rc\.([0-9]+)$/\1rc\2/p' \
		-e 's/^([0-9]+\.[0-9]+\.[0-9]+)-[0-9A-Za-z.-]*[.-]([0-9]+)$/\1.dev\2/p' \
		-e 's/^([0-9]+\.[0-9]+\.[0-9]+)-[0-9A-Za-z.-]+$/\1.dev0/p'
}
