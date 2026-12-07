#!/bin/sh
# Installs koopla-hub on Linux or macOS, amd64 or arm64 (ADR-0029 §7):
#
#   curl -fsSL https://koopla.dev/install.sh | sh
#
# KOOPLA_VERSION       a version to install, such as 0.1.0. Default: the latest stable release
# KOOPLA_INSTALL_DIR   where koopla-hub goes. Default: $HOME/.local/bin
# KOOPLA_DOWNLOAD_URL  a folder holding the release files, instead of GitHub's
#
# It checks the archive's SHA-256 against the release's checksums.txt, and its
# signature too when cosign is installed. It never runs sudo. The output
# follows cli/OUTPUT.md; the copy is in design/specs/install-sh.md.
#
# The whole script is one function, called on the last line, so a download
# cut short runs nothing.

install_koopla_hub() {
	set -eu

	repo=https://github.com/koopla-dev/koopla
	releases=$repo/releases

	# Colour only on a terminal, and never under NO_COLOR (cli/OUTPUT.md §4).
	if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != dumb ]; then
		green=$(printf '\033[32m') dim=$(printf '\033[90m')
		bold=$(printf '\033[1m') blue=$(printf '\033[34m') reset=$(printf '\033[0m')
		ok="${green}✓${reset}" bar="${green}┃${reset}" lead='  ' pad='  '
	else
		green='' dim='' bold='' blue='' reset=''
		ok='ok   ' bar='next ' lead='' pad='      '
	fi
	if [ -t 2 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != dumb ]; then
		err_dim=$(printf '\033[90m') err_bold=$(printf '\033[1m') err_reset=$(printf '\033[0m')
		err_fail="$(printf '\033[31m')✕${err_reset}" err_lead='  ' err_pad='  '
	else
		err_dim='' err_bold='' err_reset=''
		err_fail='fail ' err_lead='' err_pad='      '
	fi

	# say <symbol> <subject> [detail]
	say() {
		if [ -n "${3:-}" ]; then
			printf '%s%s %s  %s%s%s\n' "$lead" "$1" "$2" "$dim" "$3" "$reset"
		else
			printf '%s%s %s\n' "$lead" "$1" "$2"
		fi
	}
	# note <text>: a dim line under the results, with no symbol.
	note() { printf '%s%s%s%s\n' "$lead" "$pad" "$dim$1" "$reset"; }
	# die <what happened> [what to do]: an error block on stderr, exit 1.
	die() {
		printf '\n%s%s %s%s%s\n' "$err_lead" "$err_fail" "$err_bold" "$1" "$err_reset" >&2
		if [ -n "${2:-}" ]; then
			printf '%s%s%s\n' "$err_lead" "$err_pad" "$2" >&2
		fi
		printf '\n' >&2
		exit 1
	}

	# The platform. Everything else gets a clear no.
	os_name=$(uname -s)
	arch_name=$(uname -m)
	case $os_name in
	Linux) os=linux os_label=Linux ;;
	Darwin) os=darwin os_label=macOS ;;
	*) os='' os_label=$os_name ;;
	esac
	case $arch_name in
	x86_64 | amd64) arch=amd64 ;;
	aarch64 | arm64) arch=arm64 ;;
	*) arch='' ;;
	esac
	# An arm64 Mac running this shell under Rosetta still gets arm64.
	if [ "$os" = darwin ] && [ "$arch" = amd64 ] &&
		[ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
		arch=arm64
	fi
	if [ -z "$os" ] || [ -z "$arch" ]; then
		case $os_name in
		MINGW* | MSYS* | CYGWIN*)
			die "install.sh doesn't install on Windows" \
				"Download koopla-hub_windows_amd64.zip or koopla-hub_windows_arm64.zip from ${err_dim}$releases${err_reset}"
			;;
		esac
		die "koopla-hub has no build for $os_label $arch_name" \
			"Builds exist for Linux and macOS on amd64 and arm64, and for Windows. See ${err_dim}$releases${err_reset}"
	fi
	asset=koopla-hub_${os}_${arch}.tar.gz

	# Where the files come from.
	version=${KOOPLA_VERSION:-}
	version=${version#v}
	if [ -n "${KOOPLA_DOWNLOAD_URL:-}" ]; then
		base=${KOOPLA_DOWNLOAD_URL%/}
	elif [ -n "$version" ]; then
		base=$releases/download/v$version
	else
		base=$releases/latest/download
	fi

	if command -v curl >/dev/null 2>&1; then
		fetch() { curl -fsSL --proto '=https,file' -o "$2" "$1"; }
	elif command -v wget >/dev/null 2>&1; then
		fetch() { wget -q -O "$2" "$1"; }
	else
		die "install.sh needs curl or wget" "Install one of them, then run it again."
	fi
	if command -v sha256sum >/dev/null 2>&1; then
		sha256() { sha256sum "$1" | cut -d' ' -f1; }
	elif command -v shasum >/dev/null 2>&1; then
		sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
	else
		die "install.sh needs sha256sum or shasum to check the download" \
			"Install one of them, then run it again. Nothing was installed."
	fi

	tmp=$(mktemp -d 2>/dev/null || mktemp -d -t koopla-hub)
	trap 'rm -rf "$tmp"' EXIT
	trap 'rm -rf "$tmp"; exit 1' HUP INT TERM

	printf '\n%s%skoopla-hub %s%s · %s %s\n\n' "$lead" "$bold" "${version:-latest}" "$reset" "$os_label" "$arch"

	if ! fetch "$base/$asset" "$tmp/$asset"; then
		die "Couldn't download $asset" "From ${err_dim}$base/$asset${err_reset}. Check the version and your connection."
	fi
	if ! fetch "$base/checksums.txt" "$tmp/checksums.txt"; then
		die "Couldn't download checksums.txt" "From ${err_dim}$base/checksums.txt${err_reset}. Nothing was installed."
	fi
	bytes=$(wc -c <"$tmp/$asset" | tr -d ' ')
	say "$ok" "Downloaded $asset" "$(awk -v b="$bytes" 'BEGIN { printf "%.1f MB", b / 1000000 }')"

	expected=$(awk -v name="$asset" '$2 == name || $2 == "*" name { print $1; exit }' "$tmp/checksums.txt")
	if [ -z "$expected" ]; then
		die "checksums.txt doesn't list $asset" "Nothing was installed."
	fi
	actual=$(sha256 "$tmp/$asset")
	short() { printf '%s…%s' "$(printf '%s' "$1" | cut -c1-4)" "$(printf '%s' "$1" | cut -c61-64)"; }
	if [ "$actual" != "$expected" ]; then
		die "Checksum doesn't match for $asset" \
			"Expected $(short "$expected"), got $(short "$actual"). Nothing was installed."
	fi
	say "$ok" "Checksum matches" "sha256 $(short "$actual")"

	# The signature: only for files from a published release (§6).
	identity='^https://github\.com/koopla-dev/koopla/\.github/workflows/release\.yml@refs/tags/v'
	if [ -n "${KOOPLA_DOWNLOAD_URL:-}" ]; then
		note "Signature not checked: KOOPLA_DOWNLOAD_URL isn't a published release"
	elif command -v cosign >/dev/null 2>&1; then
		if ! fetch "$base/checksums.txt.sigstore.json" "$tmp/checksums.txt.sigstore.json" ||
			! cosign verify-blob "$tmp/checksums.txt" \
				--bundle "$tmp/checksums.txt.sigstore.json" \
				--certificate-identity-regexp "$identity" \
				--certificate-oidc-issuer https://token.actions.githubusercontent.com >/dev/null 2>&1; then
			die "The signature on checksums.txt doesn't verify" \
				"It wasn't signed by Koopla's release workflow. Nothing was installed."
		fi
		say "$ok" "Signature verified" "cosign · koopla-dev/koopla release workflow"
	else
		note "Signature not checked: install cosign to check it, see koopla.dev/docs/verify"
	fi

	if ! tar -xzf "$tmp/$asset" -C "$tmp" koopla-hub; then
		die "Couldn't unpack $asset" "Nothing was installed."
	fi
	installed_version=$("$tmp/koopla-hub" --version 2>/dev/null) ||
		die "koopla-hub doesn't run on this machine" "It came from $asset. Nothing was installed."

	dir=${KOOPLA_INSTALL_DIR:-$HOME/.local/bin}
	if ! mkdir -p "$dir" 2>/dev/null || ! cp "$tmp/koopla-hub" "$dir/.koopla-hub.new" 2>/dev/null; then
		die "Can't write to $dir" "Set KOOPLA_INSTALL_DIR to a folder you can write to. Nothing was installed."
	fi
	chmod 755 "$dir/.koopla-hub.new"
	mv -f "$dir/.koopla-hub.new" "$dir/koopla-hub"
	case $dir in
	"$HOME"/*) shown="~${dir#"$HOME"}" ;;
	*) shown=$dir ;;
	esac
	say "$ok" "Installed ${bold}${installed_version}${reset}" "$shown/koopla-hub"

	case ":$PATH:" in
	*":$dir:"*) ;;
	*)
		printf '\n%s%s is not on your PATH. Add it:\n' "$lead" "$shown"
		# shellcheck disable=SC2016 # $PATH is for the user's shell to expand
		printf '%s  %sexport PATH="%s:$PATH"%s\n' "$lead" "$green" "$dir" "$reset"
		;;
	esac

	printf '\n%s%s Next  %skoopla-hub%s\n' "$lead" "$bar" "$green" "$reset"
	printf '%s%s       then open %shttp://localhost:7400%s\n\n' "$lead" "$bar" "$blue" "$reset"
}

install_koopla_hub "$@"
