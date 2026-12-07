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
	issues=$repo/issues
	version=${KOOPLA_VERSION:-}
	version=${version#v}

	# The mode, per stream (design/specs/install-sh.md §1, cli/OUTPUT.md §4).
	# Pretty needs colour and a UTF-8 locale; colour alone gives plain words.
	locale=${LC_ALL:-${LC_CTYPE:-${LANG:-}}}
	case $locale in
	*[Uu][Tt][Ff]-8* | *[Uu][Tt][Ff]8*) utf8=1 ellipsis='…' ;;
	*) utf8='' ellipsis='...' ;;
	esac
	# colour <fd>: whether that stream gets ANSI.
	colour() {
		if [ -n "${NO_COLOR:-}" ]; then return 1; fi
		if [ -n "${FORCE_COLOR:-}" ] && [ "$FORCE_COLOR" != 0 ]; then return 0; fi
		[ -t "$1" ] && [ "${TERM:-}" != dumb ]
	}
	esc=$(printf '\033')
	if colour 1; then
		green="${esc}[32m" yellow="${esc}[33m" blue="${esc}[34m"
		dim="${esc}[90m" bold="${esc}[1m" reset="${esc}[0m"
	else
		green='' yellow='' blue='' dim='' bold='' reset=''
	fi
	if colour 1 && [ -n "$utf8" ]; then
		pretty=1 sep=' · ' fix='    '
		ok="${green}✓${reset} " warn="${yellow}!${reset} " bar="${green}┃${reset} "
	else
		pretty='' sep=', ' fix='      '
		ok="${green}ok${reset}    " warn="${yellow}warn${reset}  " bar="${green}next${reset}  "
	fi
	if colour 2; then
		e_red="${esc}[31m" e_green="${esc}[32m" e_blue="${esc}[34m"
		e_dim="${esc}[90m" e_bold="${esc}[1m" e_reset="${esc}[0m"
	else
		e_red='' e_green='' e_blue='' e_dim='' e_bold='' e_reset=''
	fi
	if colour 2 && [ -n "$utf8" ]; then e_pretty=1; else e_pretty=''; fi

	# say <text> [subject] [detail]: a result line on stdout.
	say() {
		line="$ok$1"
		if [ -n "${2:-}" ]; then line="$line $bold$2$reset"; fi
		if [ -n "${3:-}" ]; then line="$line  $dim$3$reset"; fi
		printf '%s\n' "$line"
	}
	# aside <text> [style]: a line at indent 2 with no symbol.
	aside() { printf '  %s%s%s\n' "${2:-}" "$1" "${2:+$reset}"; }
	# warning <subject> <rest> <fix>: after a blank line, with its fix line under it.
	warning() {
		printf '\n%s%s%s%s %s\n' "$warn" "$bold" "$1" "$reset" "$2"
		printf '%s%s\n' "$fix" "$3"
	}
	# link <url>: Koopla's own links drop https:// in a pretty error.
	link() {
		if [ -n "$e_pretty" ]; then
			case $1 in
			https://koopla.dev/* | https://github.com/koopla-dev/*)
				printf '%s' "${1#https://}"
				return
				;;
			esac
		fi
		printf '%s' "$1"
	}
	# die <headline> <why> [<label> <command or URL, or empty>]...: the error
	# block on stderr (cli/OUTPUT.md §5, without a code), then exit 1.
	die() {
		headline=$1 why=$2
		shift 2
		if [ -n "$e_pretty" ]; then
			printf '\n  %s✕%s %s%s%s\n' "$e_red" "$e_reset" "$e_bold" "$headline" "$e_reset" >&2
			printf '    %s%s%s\n' "$e_dim" "$why" "$e_reset" >&2
			if [ $# -gt 1 ]; then printf '\n    %sTry%s\n' "$e_bold" "$e_reset" >&2; fi
		else
			printf '%serror%s %s\n      why: %s\n' "$e_red" "$e_reset" "$headline" "$why" >&2
		fi
		while [ $# -gt 1 ]; do
			case $2 in
			'') value='' ;;
			http://* | https://*) value=": $e_blue$(link "$2")$e_reset" ;;
			*) value=": $e_green$2$e_reset" ;;
			esac
			if [ -n "$e_pretty" ]; then
				printf '    %s·%s %s%s\n' "$e_dim" "$e_reset" "$1" "$value" >&2
			else
				printf '      try: %s%s\n' "$1" "$value" >&2
			fi
			shift 2
		done
		if [ -n "$e_pretty" ]; then printf '\n' >&2; fi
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
			if [ -n "$version" ]; then page=$releases/tag/v$version; else page=$releases/latest; fi
			die "install.sh doesn't install on Windows" \
				"Each release has a zip for Windows on amd64 and arm64." \
				"download it" "$page"
			;;
		esac
		die "koopla-hub has no build for $os_label $arch_name" \
			"Builds exist for Linux and macOS on amd64 and arm64, and for Windows." \
			"see every build" "$releases"
	fi
	asset=koopla-hub_${os}_${arch}.tar.gz

	# Where the files come from.
	if [ -n "${KOOPLA_DOWNLOAD_URL:-}" ]; then
		base=${KOOPLA_DOWNLOAD_URL%/}
	elif [ -n "$version" ]; then
		base=$releases/download/v$version
	else
		base=$releases/latest/download
	fi

	if command -v curl >/dev/null 2>&1; then
		fetch() { curl -fsL --proto '=https,file' -o "$2" "$1"; }
	elif command -v wget >/dev/null 2>&1; then
		fetch() { wget -q -O "$2" "$1"; }
	else
		die "install.sh needs curl or wget" "Neither is on your PATH." \
			"install one, then run this again" ""
	fi
	if command -v sha256sum >/dev/null 2>&1; then
		sha256() { sha256sum "$1" | cut -d' ' -f1; }
	elif command -v shasum >/dev/null 2>&1; then
		sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
	else
		die "install.sh needs sha256sum or shasum to check the download" \
			"Neither is on your PATH. Nothing was installed." \
			"install one, then run this again" ""
	fi
	# download <file>: from the base into the temporary folder, or stop.
	download() {
		if fetch "$base/$1" "$tmp/$1"; then return 0; fi
		if [ -n "${KOOPLA_DOWNLOAD_URL:-}" ]; then
			die "Couldn't download $1" "Tried $base/$1. Nothing was installed." \
				"check KOOPLA_DOWNLOAD_URL" ""
		elif [ -n "$version" ]; then
			die "Couldn't download $1" "Tried $base/$1. Nothing was installed." \
				"check that $version is a release" "$releases"
		else
			die "Couldn't download $1" "Tried $base/$1. Nothing was installed." \
				"check your connection, then run this again" ""
		fi
	}

	tmp=$(mktemp -d 2>/dev/null || mktemp -d -t koopla-hub)
	trap 'rm -rf "$tmp"' EXIT
	trap 'rm -rf "$tmp"; exit 129' HUP
	trap 'rm -rf "$tmp"; exit 130' INT
	trap 'rm -rf "$tmp"; exit 143' TERM

	# The header (design/specs/install-sh.md §2).
	if [ -n "$version" ]; then
		about=" $version"
	elif [ -n "${KOOPLA_DOWNLOAD_URL:-}" ]; then
		about="${sep}from KOOPLA_DOWNLOAD_URL"
	else
		about="${sep}latest release"
	fi
	if [ -n "$pretty" ]; then printf '\n'; fi
	printf '  %skoopla-hub%s%s%s%s\n\n' "$bold" "$reset" "$dim" "$about$sep$os_label $arch" "$reset"

	download "$asset"
	download checksums.txt
	bytes=$(wc -c <"$tmp/$asset" | tr -d ' ')
	say Downloaded "$asset" "$(awk -v b="$bytes" 'BEGIN { if (b < 50000) print "<0.1 MB"; else printf "%.1f MB\n", b / 1000000 }')"

	expected=$(awk -v name="$asset" '$2 == name || $2 == "*" name { print $1; exit }' "$tmp/checksums.txt")
	if [ -z "$expected" ]; then
		die "checksums.txt doesn't list $asset" \
			"The release has no checksum for it. Nothing was installed." \
			"report it" "$issues"
	fi
	actual=$(sha256 "$tmp/$asset")
	short() { printf '%s%s%s' "$(printf '%s' "$1" | cut -c1-4)" "$ellipsis" "$(printf '%s' "$1" | cut -c61-64)"; }
	if [ "$actual" != "$expected" ]; then
		die "Checksum doesn't match for $asset" \
			"Expected $(short "$expected"), got $(short "$actual"). Nothing was installed." \
			"run it again, in case the download was damaged" "" \
			"if it fails again, report it" "$issues"
	fi
	say "Checksum matches" "" "sha256 $(short "$actual")"

	# The signature: only for files from a published release (§6).
	identity='^https://github\.com/koopla-dev/koopla/\.github/workflows/release\.yml@refs/tags/v'
	if [ -n "${KOOPLA_DOWNLOAD_URL:-}" ]; then
		aside "Signature not checked: KOOPLA_DOWNLOAD_URL isn't a published release" "$dim"
	elif command -v cosign >/dev/null 2>&1; then
		download checksums.txt.sigstore.json
		if ! cosign verify-blob "$tmp/checksums.txt" \
			--bundle "$tmp/checksums.txt.sigstore.json" \
			--certificate-identity-regexp "$identity" \
			--certificate-oidc-issuer https://token.actions.githubusercontent.com >/dev/null 2>&1; then
			die "The signature on checksums.txt doesn't verify" \
				"cosign couldn't match it to Koopla's release workflow. Nothing was installed." \
				"check it by hand" "https://koopla.dev/docs/self-hosting#verifying-a-release" \
				"if it fails there too, report it" "$issues"
		fi
		say "Signature verified" "" "signed by the koopla-dev/koopla release workflow"
	else
		aside "Signature not checked: install cosign, then run this again to check it" "$dim"
	fi

	if ! tar -xzf "$tmp/$asset" -C "$tmp" koopla-hub; then
		die "Couldn't unpack $asset" "Nothing was installed." "report it" "$issues"
	fi
	installed=$("$tmp/koopla-hub" --version 2>/dev/null) ||
		die "koopla-hub doesn't run on this machine" \
			"The one in $asset didn't print its version. Nothing was installed." \
			"report it" "$issues"
	installed=$(printf '%s\n' "$installed" | sed -n 1p)

	dir=${KOOPLA_INSTALL_DIR:-$HOME/.local/bin}
	case $dir in
	"$HOME"/*) shown="~${dir#"$HOME"}" ;;
	*) shown=$dir ;;
	esac
	# What was there before (§4): its first line of --version, or ? when it doesn't say.
	previous=''
	if [ -f "$dir/koopla-hub" ]; then
		previous=$("$dir/koopla-hub" --version 2>/dev/null) || previous=''
		previous=$(printf '%s\n' "$previous" | sed -n 1p)
		if [ -z "$previous" ]; then previous='?'; fi
	fi

	if ! mkdir -p "$dir" 2>/dev/null || ! cp "$tmp/koopla-hub" "$dir/.koopla-hub.new" 2>/dev/null; then
		die "Can't write to $shown" "Nothing was installed." \
			"install into another folder" "curl -fsSL https://koopla.dev/install.sh | KOOPLA_INSTALL_DIR=~/bin sh"
	fi
	chmod 755 "$dir/.koopla-hub.new"
	mv -f "$dir/.koopla-hub.new" "$dir/koopla-hub"

	old=${previous#koopla-hub }
	case $previous in
	'') say Installed "$installed" "$shown/koopla-hub" ;;
	'?') say Installed "$installed" "$shown/koopla-hub${sep}replaced the old file" ;;
	"$installed") say Installed "$installed" "$shown/koopla-hub${sep}same version as before" ;;
	*)
		say Installed "$installed" "$shown/koopla-hub${sep}replaced $old"
		aside "A running koopla-hub keeps $old until you restart it."
		;;
	esac

	# The PATH (§5). When koopla-hub alone won't run this one, Next names its path.
	run=koopla-hub
	case ":$PATH:" in
	*":$dir:"*)
		found=$(command -v koopla-hub 2>/dev/null || true)
		if [ -n "$found" ] && [ "$found" != "$dir/koopla-hub" ]; then
			warning "$found" "comes first on your PATH" \
				"Typing koopla-hub runs that one. Remove it, or run this one by its path."
			run=''
		fi
		;;
	*)
		case $dir in
		"$HOME"/*) profile="\$HOME${dir#"$HOME"}" ;;
		*) profile=$dir ;;
		esac
		warning "$shown" "isn't on your PATH" \
			"Add it in your shell's profile: ${green}export PATH=\"$profile:\$PATH\"$reset"
		run=''
		;;
	esac
	if [ -z "$run" ]; then
		case $dir in
		*[!A-Za-z0-9_./+-]*) run="'$(printf '%s' "$dir/koopla-hub" | sed "s/'/'\\\\''/g")'" ;;
		*) run=$shown/koopla-hub ;;
		esac
	fi

	if [ -n "$pretty" ]; then
		printf '\n%s%sNext%s\n' "$bar" "$bold" "$reset"
	else
		printf '\n'
	fi
	printf '%s%s1%s  %-23s%s%s%s\n' "$bar" "$dim" "$reset" "Start the hub" "$green" "$run" "$reset"
	printf '%s%s2%s  %-23s%s%s%s\n' "$bar" "$dim" "$reset" "Open the dashboard" "$blue" "http://localhost:7400" "$reset"
	if [ -n "$pretty" ]; then printf '\n'; fi
}

install_koopla_hub "$@"
