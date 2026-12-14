#!/bin/sh
# make dist: every release artefact in dist/ for KOOPLA_VERSION (ADR-0029 §4).
#
#   dist/koopla-hub_<os>_<arch>.tar.gz|zip   six hub archives (GoReleaser)
#   dist/checksums.txt                       SHA-256 of the archives and install.sh
#   dist/checksums.txt.sigstore.json         with KOOPLA_SIGN=1 only (the workflow)
#   dist/install.sh
#   dist/hub-image.oci.tar                   when docker buildx is available
#   dist/npm/*.tgz                           @koopla/spec, @koopla/sdk, koopla and
#                                            the two adapters
#   dist/pypi/*.whl, *.tar.gz                koopla-spec and koopla, wheel and sdist
#
# make dist runs make build first, so the dashboard is embedded. This script
# leaves the working tree as it found it.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
. release/pep440.sh

version=${KOOPLA_VERSION:-0.0.0-dev}
if ! printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
	echo "dist.sh: KOOPLA_VERSION must be SemVer without a v, such as 0.1.0 or 0.1.0-rc.1, not '$version'" >&2
	exit 1
fi
pyversion=$(pep440 "$version")

# The hub would ship "dashboard not built" (ADR-0029 §4).
if [ ! -f hub/internal/dashboard/dist/index.html ]; then
	echo "dist.sh: hub/internal/dashboard/dist/ has no index.html. Run make build first." >&2
	exit 1
fi

out=$root/dist
stage=$out/.stage
rm -rf "$out"
mkdir -p "$stage" "$out/npm" "$out/pypi"

step() { printf '\n==> %s\n' "$*"; }

step "Licences of the Go modules compiled into the hub"
# Our own module is AGPL: its LICENSE goes in on its own.
go run github.com/google/go-licenses/v2@v2.0.1 save ./hub/cmd/koopla-hub \
	--ignore github.com/koopla-dev/koopla \
	--save_path "$stage/licenses" 2>/dev/null

step "Hub archives and checksums, version $version"
skip_sign=--skip=sign
if [ "${KOOPLA_SIGN:-}" = 1 ]; then skip_sign=; fi
# shellcheck disable=SC2086 # $skip_sign is one word or nothing
KOOPLA_VERSION=$version goreleaser release --snapshot --clean \
	--config release/goreleaser.yaml $skip_sign
cp dist/.goreleaser/koopla-hub_*.tar.gz dist/.goreleaser/koopla-hub_*.zip \
	dist/.goreleaser/checksums.txt "$out/"
if [ -f dist/.goreleaser/checksums.txt.sigstore.json ]; then
	cp dist/.goreleaser/checksums.txt.sigstore.json "$out/"
fi
cp release/install.sh "$out/install.sh"

step "npm packages"
# Stamp the version, pack, then put every file back. pnpm pack turns
# workspace:* into the exact version, which lockstep makes right (§10).
packages="spec sdk-js cli adapters/openapi adapters/shortcuts"
originals=$stage/originals
# keep <file>: a copy of it, which restore puts back.
keep() {
	mkdir -p "$originals/$(dirname "$1")"
	cp "$1" "$originals/$1"
}
restore() {
	if [ -d "$originals" ]; then
		(cd "$originals" && find . -type f) | while read -r file; do cp "$originals/$file" "$file"; done
	fi
	if [ -f "$originals/sdk-js/src/index.ts" ]; then pnpm exec tsc -b sdk-js/tsconfig.lib.json; fi
	rm -rf "$originals"
}
trap restore EXIT INT TERM
for pkg in $packages; do
	keep "$pkg/package.json"
	node -e '
		const fs = require("node:fs");
		const [file, version] = process.argv.slice(1);
		const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
		pkg.version = version;
		fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
	' "$pkg/package.json" "$version"
done
# The SDK reports its VERSION, which a test keeps equal to its package.json.
keep sdk-js/src/index.ts
sed "s/^export const VERSION = \"0\.0\.0\";\$/export const VERSION = \"$version\";/" \
	"$originals/sdk-js/src/index.ts" >sdk-js/src/index.ts
if ! grep -q "^export const VERSION = \"$version\";\$" sdk-js/src/index.ts; then
	echo "dist.sh: couldn't stamp VERSION in sdk-js/src/index.ts" >&2
	exit 1
fi
pnpm exec tsc -b sdk-js/tsconfig.lib.json
for pkg in $packages; do
	(cd "$pkg" && pnpm pack --pack-destination "$out/npm" >/dev/null 2>&1)
done

step "Python distributions, version $pyversion"
# The same version in Python's spelling, and koopla pinned to the koopla-spec
# of the same release, as pnpm pack pins @koopla/spec. uv build makes the sdist,
# then the wheel from it, so a file missing from the sdist fails here.
for file in spec/pyproject.toml sdk-py/pyproject.toml; do
	keep "$file"
	sed "s/^version = \"0\.0\.0\"\$/version = \"$pyversion\"/" "$originals/$file" >"$file"
	if ! grep -q "^version = \"$pyversion\"\$" "$file"; then
		echo "dist.sh: couldn't stamp the version in $file" >&2
		exit 1
	fi
done
sed "s/^dependencies = \[\"koopla-spec\", /dependencies = [\"koopla-spec==$pyversion\", /" \
	"$originals/sdk-py/pyproject.toml" | sed "s/^version = \"0\.0\.0\"\$/version = \"$pyversion\"/" >sdk-py/pyproject.toml
if ! grep -q "^dependencies = \[\"koopla-spec==$pyversion\", " sdk-py/pyproject.toml; then
	echo "dist.sh: couldn't pin koopla-spec in sdk-py/pyproject.toml" >&2
	exit 1
fi
for dist in koopla-spec koopla; do
	uv build --quiet --no-sources --package "$dist" --out-dir "$out/pypi"
done
rm -f "$out/pypi/.gitignore"
restore
trap - EXIT INT TERM

step "Hub image"
if docker buildx version >/dev/null 2>&1; then
	image=$stage/image
	mkdir -p "$image/data"
	cp hub/LICENSE "$image/LICENSE"
	cp -R "$stage/licenses" "$image/licenses"
	for arch in amd64 arm64; do
		mkdir -p "$image/linux/$arch"
		cp dist/.goreleaser/koopla-hub_linux_"$arch"*/koopla-hub "$image/linux/$arch/koopla-hub"
	done
	# The docker driver can't export OCI archives: use a docker-container builder.
	builder=koopla-release
	if ! docker buildx inspect "$builder" >/dev/null 2>&1; then
		docker buildx create --name "$builder" --driver docker-container >/dev/null
	fi
	SOURCE_DATE_EPOCH=$(git log -1 --format=%ct)
	export SOURCE_DATE_EPOCH
	docker buildx build \
		--builder "$builder" \
		--platform linux/amd64,linux/arm64 \
		--build-arg VERSION="$version" \
		--build-arg REVISION="$(git rev-parse HEAD)" \
		--file release/Dockerfile \
		--output "type=oci,dest=$out/hub-image.oci.tar,rewrite-timestamp=true" \
		"$image"
else
	echo "Skipped: docker buildx isn't available, so dist/ has no hub-image.oci.tar."
fi

rm -rf "$stage" dist/.goreleaser

step "dist/"
ls -l "$out" "$out/npm" "$out/pypi"
