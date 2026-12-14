#!/bin/sh
# Installs and runs every release artefact on this machine (ADR-0029 §8).
#
#   smoke.sh --from dist <dir>             what make dist wrote
#   smoke.sh --from published <version>    what a release published
#   ... [--check <name>]...                hub, npm, sdk, python, image, signature
#   ... [--skip <name> <reason>]...        don't run that check; the table
#                                          says it was skipped, and why
#
# Without --check it runs hub and npm, plus python when uv is installed, image
# when docker runs and signature when <dir> has checksums.txt.sigstore.json and
# cosign is installed.
# The release workflow names its checks, so a missing tool fails a cell
# instead of skipping it.
#
#   hub        installs koopla-hub (install.sh, or the zip on Windows), checks
#              --version, starts it and checks / and /api/v1/hub
#   npm        installs the five packages in a new project, checks
#              npx koopla --version and each adapter's --help, imports every
#              JS export and typechecks a consumer of @koopla/sdk
#   sdk        installs @koopla/spec and @koopla/sdk and imports them: for an
#              older Node the CLI doesn't support
#   python     makes a virtual environment with uv on KOOPLA_SMOKE_PYTHON
#              (default 3.11, the oldest koopla supports), pip installs
#              koopla-spec and koopla, checks their versions, checks a fixture
#              with the wheel's checker and declares an app
#   image      loads this platform's image, checks its size, --version, and
#              the same HTTP checks with a named volume on /data, and the
#              hub's name in its log
#   signature  cosign verify-blob on checksums.txt. KOOPLA_CERT_IDENTITY names
#              the expected signer in dist mode
#
# On Windows, KOOPLA_SMOKE_ARCH (amd64 or arm64) names the zip to test.
#
# POSIX sh: it runs under Git Bash on Windows. It sources pep440.sh beside it. It never runs make, pnpm or go.
# The results table goes to stdout, and to $GITHUB_STEP_SUMMARY when set.
set -eu

# shellcheck source=release/pep440.sh
. "$(dirname "$0")/pep440.sh"

usage() {
	echo "usage: smoke.sh --from dist <dir> | --from published <version> [--check hub|npm|sdk|python|image|signature]... [--skip <check> <reason>]..." >&2
	exit 2
}

from='' source='' checks='' skips=''
tab=$(printf '\t')
while [ $# -gt 0 ]; do
	case $1 in
	--from)
		[ $# -ge 3 ] || usage
		from=$2 source=$3
		shift 3
		;;
	--check)
		[ $# -ge 2 ] || usage
		case $2 in hub | npm | sdk | python | image | signature) ;; *) usage ;; esac
		checks="$checks $2"
		shift 2
		;;
	--skip)
		[ $# -ge 3 ] && [ -n "$3" ] || usage
		case $2 in hub | npm | sdk | python | image | signature) ;; *) usage ;; esac
		skips="$skips$2$tab$3
"
		shift 3
		;;
	*) usage ;;
	esac
done

repo=koopla-dev/koopla
issuer=https://token.actions.githubusercontent.com
release_identity='^https://github\.com/koopla-dev/koopla/\.github/workflows/release\.yml@refs/tags/v'
size_budget=40000000

case $from in
dist)
	dir=$(cd "$source" && pwd)
	spec_tgz=$(ls "$dir"/npm/koopla-spec-*.tgz)
	version=${spec_tgz##*/koopla-spec-}
	version=${version%.tgz}
	;;
published)
	dir=''
	version=${source#v}
	;;
*) usage ;;
esac
pyversion=$(pep440 "$version")

if [ -z "$checks" ]; then
	checks='hub npm'
	if command -v uv >/dev/null 2>&1; then checks="$checks python"; fi
	if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then checks="$checks image"; fi
	if [ "$from" = published ] || { [ -f "$dir/checksums.txt.sigstore.json" ] && command -v cosign >/dev/null 2>&1; }; then
		checks="$checks signature"
	fi
fi

case $(uname -s) in
Linux) os=linux ;;
Darwin) os=darwin ;;
MINGW* | MSYS* | CYGWIN*) os=windows ;;
*)
	echo "smoke.sh: no release build for $(uname -s)" >&2
	exit 1
	;;
esac

work=$(mktemp -d 2>/dev/null || mktemp -d -t koopla-smoke)
hub_pid='' container=''
# shellcheck disable=SC2329 # the traps below call it
cleanup() {
	if [ -n "$hub_pid" ]; then kill "$hub_pid" 2>/dev/null || true; fi
	if [ -n "$container" ]; then
		docker rm -f "$container" >/dev/null 2>&1 || true
		docker volume rm koopla-smoke >/dev/null 2>&1 || true
	fi
	rm -rf "$work"
}
trap cleanup EXIT
trap 'cleanup; exit 1' HUP INT TERM

results=$work/results
: >"$results"
failed=0
# mark <ok|skip|fail>
mark() {
	case $1 in ok) echo '✓' ;; skip) echo '–' ;; *) echo '✕' ;; esac
}
# record <check> <ok|skip|fail> <detail>
record() {
	printf '%s\t%s\t%s\n' "$1" "$2" "$3" >>"$results"
	printf '%s %s: %s\n' "$(mark "$2")" "$1" "$3"
	case $2 in ok | skip) ;; *) failed=1 ;; esac
}
# skip_reason <check>: the --skip reason for it, or nothing
skip_reason() {
	printf '%s' "$skips" | sed -n "s/^$1$tab//p" | head -n 1
}
# expect <check> <expected> <actual> <what>
expect() {
	if [ "$3" = "$2" ]; then
		record "$1" ok "$4: $3"
	else
		record "$1" fail "$4: expected '$2', got '$3'"
	fi
}

# http_checks <check> <base url>: the dashboard on / and 401 on the API.
http_checks() {
	tries=0
	until curl -fsS -o "$work/index.html" "$2/" 2>/dev/null; do
		tries=$((tries + 1))
		if [ "$tries" -ge 30 ]; then
			record "$1" fail "GET / didn't answer within 30 s"
			return
		fi
		sleep 1
	done
	if grep -q '<title>Koopla</title>' "$work/index.html"; then
		record "$1" ok "GET / serves the dashboard"
	else
		record "$1" fail "GET / didn't serve the dashboard: $(head -c 80 "$work/index.html")"
	fi
	expect "$1" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$2/api/v1/hub")" "GET /api/v1/hub without a token"
}

check_hub() {
	bin=$work/bin
	mkdir -p "$bin"
	if [ "$os" = windows ]; then
		# Git Bash, and whatever it starts, may run emulated on arm64, where
		# PROCESSOR_ARCHITECTURE and .NET both say AMD64. KOOPLA_SMOKE_ARCH
		# names the zip; without it, the registry holds the native value.
		os_arch=${KOOPLA_SMOKE_ARCH:-$(MSYS2_ARG_CONV_EXCL='*' reg query 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' /v PROCESSOR_ARCHITECTURE | awk '/PROCESSOR_ARCHITECTURE/ { print $3 }')}
		case $os_arch in
		ARM64 | arm64) arch=arm64 ;;
		AMD64 | amd64) arch=amd64 ;;
		*)
			record hub fail "no Windows build for '$os_arch'"
			return
			;;
		esac
		zip=koopla-hub_windows_$arch.zip
		if [ "$from" = dist ]; then
			cp "$dir/$zip" "$dir/checksums.txt" "$work/"
		else
			curl -fsSL -o "$work/$zip" "https://github.com/$repo/releases/download/v$version/$zip"
			curl -fsSL -o "$work/checksums.txt" "https://github.com/$repo/releases/download/v$version/checksums.txt"
		fi
		expected=$(awk -v name="$zip" '$2 == name { print $1 }' "$work/checksums.txt")
		actual=$(sha256sum "$work/$zip" | cut -d' ' -f1)
		if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
			record hub fail "$zip: checksum $actual doesn't match '$expected'"
			return
		fi
		record hub ok "$zip: checksum matches"
		# Git Bash on some runner images has no unzip (windows-11-arm from
		# 20261207 on), and its tar is GNU tar, which can't read a zip.
		# PowerShell's Expand-Archive is on every Windows.
		if command -v unzip >/dev/null 2>&1; then
			unzip -q -o "$work/$zip" -d "$bin" || {
				record hub fail "$zip: unzip failed"
				return
			}
		else
			powershell.exe -NoProfile -NonInteractive -Command \
				"Expand-Archive -Force -LiteralPath '$(cygpath -w "$work/$zip")' -DestinationPath '$(cygpath -w "$bin")'" || {
				record hub fail "$zip: Expand-Archive failed"
				return
			}
		fi
		hub=$bin/koopla-hub.exe
	else
		if [ "$from" = dist ]; then
			KOOPLA_DOWNLOAD_URL="file://$dir" KOOPLA_INSTALL_DIR="$bin" NO_COLOR=1 sh "$dir/install.sh" >"$work/install.log" 2>&1 || {
				record hub fail "install.sh failed: $(tr '\n' ' ' <"$work/install.log")"
				return
			}
		else
			curl -fsSL https://koopla.dev/install.sh | KOOPLA_VERSION=$version KOOPLA_INSTALL_DIR="$bin" NO_COLOR=1 sh >"$work/install.log" 2>&1 || {
				record hub fail "install.sh failed: $(tr '\n' ' ' <"$work/install.log")"
				return
			}
		fi
		record hub ok "install.sh installed it"
		hub=$bin/koopla-hub
	fi
	expect hub "koopla-hub $version" "$("$hub" --version 2>&1)" "koopla-hub --version"

	"$hub" --listen 127.0.0.1:17400 --db "$work/hub.db" >"$work/hub.log" 2>&1 &
	hub_pid=$!
	http_checks hub http://127.0.0.1:17400
	kill "$hub_pid" 2>/dev/null || true
	wait "$hub_pid" 2>/dev/null || true
	hub_pid=''
}

# new_project <name>: an empty npm project in $work/<name>, as the cwd.
new_project() {
	mkdir -p "$work/$1"
	cd "$work/$1"
	npm init -y >/dev/null
	# ESM, like the packages
	npm pkg set type=module
}

# import_exports <package>...: imports every JS entry in each package's
# exports, by its public specifier.
import_exports() {
	# shellcheck disable=SC2016 # JavaScript, not shell
	node --input-type=module -e '
		import { readFileSync } from "node:fs";
		const imported = [];
		for (const name of process.argv.slice(1)) {
			const pkg = JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8"));
			for (const [key, target] of Object.entries(pkg.exports ?? { ".": pkg.main })) {
				const file = typeof target === "string" ? target : target?.default;
				if (key.includes("*") || typeof file !== "string" || !file.endsWith(".js")) continue;
				const specifier = key === "." ? name : `${name}/${key.slice(2)}`;
				await import(specifier);
				imported.push(specifier);
			}
		}
		console.log(imported.join(" "));
	' "$@"
}

check_npm() {
	new_project npm
	if [ "$from" = dist ]; then
		npm install --no-audit --no-fund "$dir"/npm/koopla-spec-"$version".tgz "$dir"/npm/koopla-sdk-"$version".tgz "$dir"/npm/koopla-"$version".tgz \
			"$dir"/npm/koopla-adapter-openapi-"$version".tgz "$dir"/npm/koopla-adapter-shortcuts-"$version".tgz >"$work/npm.log" 2>&1
	else
		npm install --no-audit --no-fund "@koopla/spec@$version" "@koopla/sdk@$version" "koopla@$version" \
			"@koopla/adapter-openapi@$version" "@koopla/adapter-shortcuts@$version" >"$work/npm.log" 2>&1
	fi || {
		record npm fail "npm install failed: $(tail -n 5 "$work/npm.log" | tr '\n' ' ')"
		return
	}
	record npm ok "installed on Node $(node --version)"
	expect npm "$version" "$(npx --no-install koopla --version 2>&1)" "npx koopla --version"
	# The adapters have no --version: the first line of their help proves the bin starts.
	for bin in koopla-openapi koopla-shortcuts; do
		expect npm "Usage: $bin <command> [options]" "$(npx --no-install "$bin" --help 2>&1 | head -n 1)" "npx $bin --help"
	done
	if imported=$(import_exports @koopla/spec @koopla/sdk 2>&1); then
		record npm ok "imported $imported"
	else
		record npm fail "import failed: $imported"
	fi

	# A two-line consumer, typechecked with the TypeScript the CLI depends on.
	cat >consumer.ts <<'TS'
import { koopla, VERSION, type KooplaOptions } from "@koopla/sdk";
export const start: (options: KooplaOptions) => ReturnType<typeof koopla> = koopla; export const version: string = VERSION;
TS
	if out=$(node node_modules/typescript/bin/tsc --noEmit --strict --target es2023 --module nodenext --moduleResolution nodenext consumer.ts 2>&1); then
		record npm ok "a consumer of @koopla/sdk typechecks"
	else
		record npm fail "the consumer doesn't typecheck: $(printf '%s' "$out" | head -n 5 | tr '\n' ' ')"
	fi
	cd "$work"
}

check_sdk() {
	new_project sdk
	if [ "$from" = dist ]; then
		npm install --no-audit --no-fund "$dir"/npm/koopla-spec-"$version".tgz "$dir"/npm/koopla-sdk-"$version".tgz >"$work/sdk.log" 2>&1
	else
		npm install --no-audit --no-fund "@koopla/sdk@$version" >"$work/sdk.log" 2>&1
	fi || {
		record sdk fail "npm install failed: $(tail -n 5 "$work/sdk.log" | tr '\n' ' ')"
		return
	}
	if imported=$(import_exports @koopla/spec @koopla/sdk 2>&1); then
		record sdk ok "imported on Node $(node --version): $imported"
	else
		record sdk fail "import failed on Node $(node --version): $imported"
	fi
	cd "$work"
}

check_python() {
	python_version=${KOOPLA_SMOKE_PYTHON:-3.11}
	venv=$work/python
	if ! out=$(uv venv --quiet --no-config --seed --python "$python_version" "$venv" 2>&1); then
		record python fail "uv couldn't make a Python $python_version environment: $(printf '%s' "$out" | tail -n 2 | tr '\n' ' ')"
		return
	fi
	if [ "$os" = windows ]; then py=$venv/Scripts/python.exe; else py=$venv/bin/python; fi
	if [ "$from" = dist ]; then
		# The local koopla-spec wheel meets koopla's koopla-spec==<version>.
		set -- "$dir/pypi/koopla_spec-$pyversion-py3-none-any.whl" "$dir/pypi/koopla-$pyversion-py3-none-any.whl"
	else
		set -- "koopla==$pyversion"
	fi
	"$py" -m pip install --quiet --disable-pip-version-check "$@" >"$work/python.log" 2>&1 || {
		record python fail "pip install failed: $(tail -n 5 "$work/python.log" | tr '\n' ' ')"
		return
	}
	record python ok "pip installed them on Python $("$py" -c 'import platform; print(platform.python_version())')"
	expect python "$pyversion $pyversion" "$("$py" -c 'import importlib.metadata as m, koopla; print(koopla.__version__, m.version("koopla-spec"))' 2>&1)" "koopla.__version__ and koopla-spec's version"
	# What make build-py's scripts/python-smoke.py checks, without the repo.
	cat >"$work/check.py" <<'PY'
import json

from koopla_spec import fixtures
from koopla_spec.validate import check_manifest

doc = json.loads((fixtures() / "manifests" / "valid" / "invoicer.json").read_text(encoding="utf-8"))
check_manifest(doc)

from koopla import Koopla

app = Koopla(name="invoicer", manifest=doc, token="kpl_smoke")


@app.action("create_invoice")
def create_invoice(_params: dict[str, object]) -> dict[str, object]:
    return {"id": "inv_1", "status": "draft"}


app.close()
PY
	if out=$("$py" "$work/check.py" 2>&1); then
		record python ok "the wheel's checker accepts a fixture, and an app declares an action"
	else
		record python fail "the check failed: $(printf '%s' "$out" | tail -n 3 | tr '\n' ' ')"
	fi
}

check_image() {
	arch=$(docker version --format '{{.Server.Arch}}')
	if [ "$from" = dist ]; then
		image=koopla-hub-smoke:$version
		# This platform's image from the archive publish.sh pushes.
		skopeo copy --quiet --override-os linux --override-arch "$arch" \
			"oci-archive:$dir/hub-image.oci.tar" "docker-daemon:$image" >"$work/image.log" 2>&1 || {
			record image fail "couldn't load linux/$arch from hub-image.oci.tar: $(tail -n 3 "$work/image.log" | tr '\n' ' ')"
			return
		}
	else
		# publish.sh pushes to the organisation, not the repository: ghcr.io/koopla-dev/hub.
		image=ghcr.io/${repo%%/*}/hub:$version
		docker pull --quiet "$image" >/dev/null
		if cosign verify "$image" --certificate-identity-regexp "$release_identity" --certificate-oidc-issuer "$issuer" >/dev/null 2>&1; then
			record image ok "cosign verified $image"
		else
			record image fail "cosign couldn't verify $image"
		fi
	fi
	# The flattened file system, uncompressed: the same measure whichever
	# image store the daemon uses.
	size_probe=$(docker create "$image")
	size=$(docker export "$size_probe" | wc -c | tr -d ' ')
	docker rm "$size_probe" >/dev/null
	if [ "$size" -le "$size_budget" ]; then
		record image ok "linux/$arch is $((size / 1000000)) MB, within 40 MB"
	else
		record image fail "linux/$arch is $((size / 1000000)) MB, over 40 MB"
	fi
	expect image "koopla-hub $version" "$(docker run --rm "$image" --version 2>&1)" "docker run --version"

	container=koopla-smoke
	# Published the way the docs say, on another host port so a hub already
	# running here doesn't get in the way.
	if ! out=$(docker run -d --name "$container" -v koopla-smoke:/data -p 127.0.0.1:17401:7400 "$image" 2>&1); then
		record image fail "docker run failed: $out"
		return
	fi
	http_checks image http://127.0.0.1:17401
	# Not the container's ID: the image names the hub (ADR-0029 §5).
	expect image "name=koopla-hub" "$(docker logs "$container" 2>&1 | grep -o 'name=[^ ]*' | tail -n 1)" "the hub's name in its log"
}

check_signature() {
	if [ "$from" = dist ]; then
		identity=${KOOPLA_CERT_IDENTITY:?KOOPLA_CERT_IDENTITY names the expected signer in dist mode}
		set -- --certificate-identity "$identity"
		files=$dir
	else
		set -- --certificate-identity-regexp "$release_identity"
		files=$work
		for file in checksums.txt checksums.txt.sigstore.json; do
			curl -fsSL -o "$work/$file" "https://github.com/$repo/releases/download/v$version/$file"
		done
	fi
	if out=$(cosign verify-blob "$files/checksums.txt" --bundle "$files/checksums.txt.sigstore.json" \
		"$@" --certificate-oidc-issuer "$issuer" 2>&1); then
		record signature ok "cosign verified checksums.txt"
	else
		record signature fail "cosign couldn't verify checksums.txt: $(printf '%s' "$out" | tail -n 2 | tr '\n' ' ')"
	fi
}

echo "Smoke test of $version from $from on $os:$checks"
cd "$work"
for check in $checks; do
	reason=$(skip_reason "$check")
	if [ -n "$reason" ]; then
		record "$check" skip "skipped: $reason"
		continue
	fi
	case $check in
	hub) check_hub ;;
	npm) check_npm ;;
	sdk) check_sdk ;;
	python) check_python ;;
	image) check_image ;;
	signature) check_signature ;;
	esac
done

{
	printf '\n| Check | Result | Detail |\n| --- | --- | --- |\n'
	while IFS=$tab read -r check result detail; do
		printf '| %s | %s | %s |\n' "$check" "$(mark "$result")" "$detail"
	done <"$results"
} >"$work/table.md"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
	{
		printf '### Smoke test: %s\n' "${KOOPLA_SMOKE_CELL:-$os}"
		cat "$work/table.md"
	} >>"$GITHUB_STEP_SUMMARY"
fi
cat "$work/table.md"
exit "$failed"
