#!/bin/sh
# make dist: every release artefact in dist/ for KOOPLA_VERSION (ADR-0029 §4).
#
#   dist/koopla-hub_<os>_<arch>.tar.gz|zip   six hub archives (GoReleaser)
#   dist/checksums.txt                       SHA-256 of the archives and install.sh
#   dist/checksums.txt.sigstore.json         with KOOPLA_SIGN=1 only (the workflow)
#   dist/install.sh
#   dist/hub-image.oci.tar                   when docker buildx is available
#   dist/npm/*.tgz                           @koopla/spec, @koopla/sdk, koopla
#
# make dist runs make build first, so the dashboard is embedded. This script
# leaves the working tree as it found it.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

version=${KOOPLA_VERSION:-0.0.0-dev}
if ! printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
	echo "dist.sh: KOOPLA_VERSION must be SemVer without a v, such as 0.1.0 or 0.1.0-rc.1, not '$version'" >&2
	exit 1
fi

# The hub would ship "dashboard not built" (ADR-0029 §4).
if [ ! -f hub/internal/dashboard/dist/index.html ]; then
	echo "dist.sh: hub/internal/dashboard/dist/ has no index.html. Run make build first." >&2
	exit 1
fi

out=$root/dist
stage=$out/.stage
rm -rf "$out"
mkdir -p "$stage" "$out/npm"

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
packages="spec sdk-js cli"
restore() {
	for pkg in $packages; do
		if [ -f "$stage/$pkg.package.json" ]; then cp "$stage/$pkg.package.json" "$pkg/package.json"; fi
	done
	if [ -f "$stage/sdk-index.ts" ]; then
		cp "$stage/sdk-index.ts" sdk-js/src/index.ts
		pnpm exec tsc -b sdk-js/tsconfig.lib.json
	fi
}
trap restore EXIT INT TERM
for pkg in $packages; do
	cp "$pkg/package.json" "$stage/$pkg.package.json"
	node -e '
		const fs = require("node:fs");
		const [file, version] = process.argv.slice(1);
		const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
		pkg.version = version;
		fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
	' "$pkg/package.json" "$version"
done
# The SDK reports its VERSION, which a test keeps equal to its package.json.
cp sdk-js/src/index.ts "$stage/sdk-index.ts"
sed "s/^export const VERSION = \"0\.0\.0\";\$/export const VERSION = \"$version\";/" \
	"$stage/sdk-index.ts" >sdk-js/src/index.ts
if ! grep -q "^export const VERSION = \"$version\";\$" sdk-js/src/index.ts; then
	echo "dist.sh: couldn't stamp VERSION in sdk-js/src/index.ts" >&2
	exit 1
fi
pnpm exec tsc -b sdk-js/tsconfig.lib.json
for pkg in $packages; do
	(cd "$pkg" && pnpm pack --pack-destination "$out/npm" >/dev/null 2>&1)
done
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
ls -l "$out" "$out/npm"
