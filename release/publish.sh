#!/bin/sh
# Publishes the files in dist/, the same ones the smoke test ran (ADR-0029 §9).
# It is the only code that publishes.
#
#   publish.sh [--dry-run]
#
# Steps, in this order, so releases/latest (and install.sh with it) never
# points at a release that is only half published:
#
#   1. a draft GitHub release for v$KOOPLA_VERSION, with every file
#   2. the image to ghcr.io/koopla-dev/hub, then cosign sign
#   3. the same to docker.io/koopla/hub, when DOCKERHUB_USERNAME and DOCKERHUB_TOKEN are set
#   4. @koopla/spec, @koopla/sdk, koopla and the two adapters to npm with
#      provenance, when NPM_TOKEN is set
#   5. koopla-spec and koopla to PyPI through trusted publishing, with
#      attestations, when PYPI_TRUSTED_PUBLISHING is true
#   6. the GitHub release goes live, as latest or as a prerelease
#
# Each step first checks whether its target already holds the same bytes, and
# skips if so: re-running a failed tag run finishes the release. A missing
# secret skips its step with a warning. --dry-run runs every check, prints
# each command instead of running it, and runs npm publish --dry-run and
# uv publish --dry-run.
#
# Environment: KOOPLA_VERSION (required); KOOPLA_NOTES, the release-notes
# --json output; GH_TOKEN and GITHUB_ACTOR for GitHub and GHCR;
# GITHUB_REPOSITORY (default koopla-dev/koopla); the optional secrets above;
# PYPI_TRUSTED_PUBLISHING, true once PyPI trusts this workflow for both
# projects. PyPI needs uv on the PATH. It sources pep440.sh beside it.
# The run's summary goes to $GITHUB_STEP_SUMMARY when set.
set -eu

# shellcheck source=release/pep440.sh
. "$(dirname "$0")/pep440.sh"

dry=0
case ${1:-} in
--dry-run) dry=1 ;;
'') ;;
*)
	echo "usage: publish.sh [--dry-run]" >&2
	exit 2
	;;
esac

root=$(cd "$(dirname "$0")/.." && pwd)
dist=$root/dist
version=${KOOPLA_VERSION:?KOOPLA_VERSION is the version to publish, without a v}
pyversion=$(pep440 "$version")
[ -n "$pyversion" ] || {
	echo "publish.sh: KOOPLA_VERSION must be SemVer without a v, not '$version'" >&2
	exit 1
}
repo=${GITHUB_REPOSITORY:-koopla-dev/koopla}
tag=v$version
identity="^https://github\.com/$(printf '%s' "$repo" | sed 's/\./\\./g')/\.github/workflows/release\.yml@refs/tags/v"
issuer=https://token.actions.githubusercontent.com

case $version in
*-*) prerelease=1 npm_tag=next image_tags=$version ;;
*) prerelease=0 npm_tag=latest image_tags="$version ${version%.*} latest" ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

summary=$work/summary
: >"$summary"
# note <line>: one line of the run summary, printed now too.
note() {
	printf '%s\n' "$1"
	printf -- '- %s\n' "$1" >>"$summary"
}
warn() {
	if [ -n "${GITHUB_ACTIONS:-}" ]; then printf '::warning::%s\n' "$1"; fi
	note "Skipped: $1"
}
die() {
	if [ -n "${GITHUB_ACTIONS:-}" ]; then printf '::error::%s\n' "$1"; fi
	printf 'publish.sh: %s\n' "$1" >&2
	exit 1
}
# run <command>...: runs it, or prints it in a dry run. Never pass a secret
# as an argument: it would be printed.
run() {
	if [ "$dry" = 1 ]; then
		printf '  would run: %s\n' "$*"
	else
		"$@"
	fi
}
if command -v sha256sum >/dev/null 2>&1; then
	sha256() { sha256sum "$1" | cut -d' ' -f1; }
else
	sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
fi

# Every file, before anything is published.
assets="koopla-hub_linux_amd64.tar.gz koopla-hub_linux_arm64.tar.gz
koopla-hub_darwin_amd64.tar.gz koopla-hub_darwin_arm64.tar.gz
koopla-hub_windows_amd64.zip koopla-hub_windows_arm64.zip
checksums.txt install.sh"
if [ -f "$dist/checksums.txt.sigstore.json" ]; then
	assets="$assets checksums.txt.sigstore.json"
elif [ "$dry" = 0 ]; then
	die "dist/checksums.txt.sigstore.json is missing: a release is always signed"
fi
# In dependency order: each one's dependencies come before it.
npm_tarballs="koopla-spec-$version.tgz koopla-sdk-$version.tgz koopla-$version.tgz
koopla-adapter-openapi-$version.tgz koopla-adapter-shortcuts-$version.tgz"
pypi_files="koopla_spec-$pyversion-py3-none-any.whl koopla_spec-$pyversion.tar.gz
koopla-$pyversion-py3-none-any.whl koopla-$pyversion.tar.gz"
required="$assets hub-image.oci.tar"
for file in $npm_tarballs; do required="$required npm/$file"; done
for file in $pypi_files; do required="$required pypi/$file"; done
for file in $required; do
	[ -f "$dist/$file" ] || die "dist/$file is missing. Run make dist with KOOPLA_VERSION=$version."
done

title='' body=$work/body.md
if [ -n "${KOOPLA_NOTES:-}" ] && [ -f "$KOOPLA_NOTES" ]; then
	notes_version=$(jq -r .version "$KOOPLA_NOTES")
	[ "$notes_version" = "${version%%-*}" ] || die "the release notes are for $notes_version, not ${version%%-*}"
	title=$(jq -r .title "$KOOPLA_NOTES")
	jq -r .body "$KOOPLA_NOTES" >"$body"
elif [ "$dry" = 0 ]; then
	die "KOOPLA_NOTES names no file: a release needs its notes"
else
	warn "no release notes, so the draft release would have no body"
fi

echo "Publishing $version ($([ "$prerelease" = 1 ] && echo prerelease || echo stable))$([ "$dry" = 1 ] && echo ', dry run')"

# 1. The draft GitHub release.
echo
echo "==> GitHub release $tag (draft)"
if [ "$dry" = 0 ] && gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
	echo "$tag exists: checking its files"
else
	run gh release create "$tag" --repo "$repo" --draft --verify-tag --title "$tag · $title" --notes-file "$body"
fi
uploads=''
for file in $assets; do
	remote=''
	if [ "$dry" = 0 ]; then
		remote=$(gh release view "$tag" --repo "$repo" --json assets \
			--jq ".assets[] | select(.name == \"$file\") | .digest" 2>/dev/null || true)
	fi
	if [ "$remote" = "sha256:$(sha256 "$dist/$file")" ]; then
		echo "  $file is already there"
	else
		uploads="$uploads $dist/$file"
	fi
done
if [ -n "$uploads" ]; then
	# shellcheck disable=SC2086 # one path per word; dist/ paths have no spaces
	run gh release upload "$tag" --repo "$repo" --clobber $uploads
fi
note "GitHub release $tag: $(echo "$assets" | wc -w | tr -d ' ') files"

# 2 and 3. The image, pushed from the archive the smoke test loaded.
skopeo inspect --raw "oci-archive:$dist/hub-image.oci.tar" >"$work/index.json"
digest=sha256:$(sha256 "$work/index.json")
# push_image <registry/name>
push_image() {
	echo
	echo "==> $1@$digest"
	for image_tag in $image_tags; do
		remote=''
		if [ "$dry" = 0 ]; then
			skopeo inspect --raw "docker://$1:$image_tag" >"$work/remote.json" 2>/dev/null || : >"$work/remote.json"
			remote=sha256:$(sha256 "$work/remote.json")
		fi
		if [ "$remote" = "$digest" ]; then
			echo "  $1:$image_tag is already $digest"
		else
			run skopeo copy --all --preserve-digests "oci-archive:$dist/hub-image.oci.tar" "docker://$1:$image_tag"
		fi
	done
	if [ "$dry" = 0 ] && cosign verify "$1@$digest" --certificate-identity-regexp "$identity" \
		--certificate-oidc-issuer "$issuer" >/dev/null 2>&1; then
		echo "  $1@$digest is already signed"
	else
		run cosign sign --yes --recursive "$1@$digest"
	fi
	note "$1: $image_tags at $digest"
}
# login <registry> <user> <secret>: the secret goes in on stdin.
login() {
	if [ "$dry" = 0 ]; then
		printf '%s' "$3" | docker login "$1" --username "$2" --password-stdin >/dev/null
	fi
}

ghcr=ghcr.io/${repo%%/*}/hub
if [ "$dry" = 1 ] || [ -n "${GH_TOKEN:-}" ]; then
	login ghcr.io "${GITHUB_ACTOR:-}" "${GH_TOKEN:-}"
	push_image "$ghcr"
else
	warn "$ghcr: GH_TOKEN isn't set"
fi
if [ -n "${DOCKERHUB_USERNAME:-}" ] && [ -n "${DOCKERHUB_TOKEN:-}" ]; then
	login docker.io "$DOCKERHUB_USERNAME" "$DOCKERHUB_TOKEN"
	push_image docker.io/koopla/hub
else
	warn "docker.io/koopla/hub: DOCKERHUB_USERNAME and DOCKERHUB_TOKEN aren't set"
fi

# 4. npm, in dependency order.
echo
echo "==> npm, dist-tag $npm_tag"
npm_dry=''
if [ "$dry" = 1 ]; then
	npm_dry=--dry-run
elif [ -z "${NPM_TOKEN:-}" ]; then
	npm_dry=skip
	warn "npm: NPM_TOKEN isn't set"
fi
if [ "$npm_dry" != skip ]; then
	# npm reads the token from the environment, so it is never written out.
	# shellcheck disable=SC2016 # npm expands ${NPM_TOKEN} itself
	printf '//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n' >"$work/npmrc"
	for tgz in $npm_tarballs; do
		name=$(tar -xzOf "$dist/npm/$tgz" package/package.json | jq -r .name)
		local_integrity=sha512-$(openssl dgst -sha512 -binary "$dist/npm/$tgz" | openssl base64 -A)
		remote_integrity=''
		if [ "$dry" = 0 ]; then
			remote_integrity=$(npm view "$name@$version" dist.integrity 2>/dev/null || true)
		fi
		if [ "$remote_integrity" = "$local_integrity" ]; then
			echo "  $name@$version is already published"
			continue
		elif [ -n "$remote_integrity" ]; then
			die "$name@$version is on npm with other contents ($remote_integrity), and npm versions can't be replaced"
		fi
		# shellcheck disable=SC2086 # $npm_dry is one word or nothing
		NPM_CONFIG_USERCONFIG=$work/npmrc npm publish "$dist/npm/$tgz" \
			--provenance --access public --tag "$npm_tag" $npm_dry
	done
	note "npm: @koopla/spec, @koopla/sdk, koopla, @koopla/adapter-openapi and @koopla/adapter-shortcuts $version, dist-tag $npm_tag$([ "$dry" = 1 ] && echo ' (npm publish --dry-run)')"
	# The verify job installs from npm only when npm has the packages.
	if [ "$dry" = 0 ] && [ -n "${GITHUB_OUTPUT:-}" ]; then echo npm=published >>"$GITHUB_OUTPUT"; fi
fi

# 5. PyPI, koopla-spec first. Trusted publishing: uv trades the job's OIDC
# token for a short-lived PyPI token, so there is no secret. PyPI orders
# prereleases by their PEP 440 version, so it needs no dist-tag.
echo
echo "==> PyPI, version $pyversion"
if [ "$dry" = 0 ] && [ "${PYPI_TRUSTED_PUBLISHING:-}" != true ]; then
	warn "PyPI: PYPI_TRUSTED_PUBLISHING isn't true"
else
	rm -f "$dist"/pypi/*.attestation
	for project in koopla-spec koopla; do
		# Wheel and sdist file names spell the project with an underscore.
		stem=$(printf '%s' "$project" | tr - _)
		remote=''
		if [ "$dry" = 0 ]; then
			remote=$(curl -fsS "https://pypi.org/pypi/$project/$pyversion/json" 2>/dev/null |
				jq -r '.urls[] | "\(.filename) \(.digests.sha256)"' || true)
		fi
		uploads=''
		for file in "$stem-$pyversion-py3-none-any.whl" "$stem-$pyversion.tar.gz"; do
			have=$(printf '%s\n' "$remote" | awk -v name="$file" '$1 == name { print $2 }')
			if [ "$have" = "$(sha256 "$dist/pypi/$file")" ]; then
				echo "  $file is already on PyPI"
			elif [ -n "$have" ]; then
				die "$file is on PyPI with other contents (sha256 $have), and PyPI files can't be replaced"
			else
				uploads="$uploads $dist/pypi/$file"
			fi
		done
		[ -n "$uploads" ] || continue
		# PEP 740 attestations, signed with the job's identity. pypi-attestations
		# writes <file>.publish.attestation beside each file, and uv publish
		# uploads an attestation only when it is named on its command line, so
		# each one goes there after its file. A dry run signs only when it has
		# an OIDC token: PRs from forks get none. A release always signs.
		files=$uploads
		if [ "$dry" = 0 ] || [ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ]; then
			# shellcheck disable=SC2086 # one path per word; dist/ paths have no spaces
			uvx --quiet --from pypi-attestations==0.0.32 pypi-attestations sign $uploads
			for file in $uploads; do
				[ -f "$file.publish.attestation" ] || die "pypi-attestations wrote no $file.publish.attestation"
				files="$files $file.publish.attestation"
			done
		else
			echo "  not signing attestations: this run has no OIDC token"
		fi
		if [ "$dry" = 1 ]; then
			# shellcheck disable=SC2086 # one path per word
			uv publish --dry-run --trusted-publishing never $files
		else
			# shellcheck disable=SC2086 # one path per word
			uv publish --trusted-publishing always $files
		fi
	done
	rm -f "$dist"/pypi/*.attestation
	note "PyPI: koopla-spec and koopla $pyversion$([ "$dry" = 1 ] && echo ' (uv publish --dry-run)')"
	# The verify job installs from PyPI only when PyPI has the packages.
	if [ "$dry" = 0 ] && [ -n "${GITHUB_OUTPUT:-}" ]; then echo pypi=published >>"$GITHUB_OUTPUT"; fi
fi

# 6. The release goes live.
echo
echo "==> GitHub release $tag goes live"
if [ "$prerelease" = 1 ]; then
	run gh release edit "$tag" --repo "$repo" --draft=false --prerelease --latest=false
else
	run gh release edit "$tag" --repo "$repo" --draft=false --latest
fi
note "GitHub release $tag: live, $([ "$prerelease" = 1 ] && echo prerelease || echo latest)"

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
	{
		printf '### Publish%s\n\n' "$([ "$dry" = 1 ] && echo ' (dry run: nothing was published)')"
		cat "$summary"
	} >>"$GITHUB_STEP_SUMMARY"
fi
