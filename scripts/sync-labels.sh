#!/bin/sh
# Makes the repository's labels match .github/labels.json.
#
#   scripts/sync-labels.sh [--dry-run] [--prune] [--repo owner/name]
#
# Each label in the file is created, or updated to the file's name, colour and
# description. A label the file lists under "previously" is renamed rather than
# replaced, so the issues that carry it keep it. Labels on GitHub that the file
# doesn't name are listed, and deleted only with --prune. --dry-run prints each
# gh command instead of running it. Needs gh (signed in, or GH_TOKEN) and jq.
set -eu

usage="usage: sync-labels.sh [--dry-run] [--prune] [--repo owner/name]"
dry=0
prune=0
repo=
while [ $# -gt 0 ]; do
	case $1 in
	--dry-run) dry=1 ;;
	--prune) prune=1 ;;
	--repo)
		[ $# -ge 2 ] || {
			echo "$usage" >&2
			exit 2
		}
		repo=$2
		shift
		;;
	*)
		echo "$usage" >&2
		exit 2
		;;
	esac
	shift
done

file="$(cd "$(dirname "$0")/.." && pwd)/.github/labels.json"
[ -n "$repo" ] || repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)

# The file is checked before anything changes on GitHub.
problems=$(jq -r '
	(map(.name | ascii_downcase) | group_by(.) | map(select(length > 1) | "\(.[0]): named twice"))[],
	(.[] | select((.color | test("^[0-9a-f]{6}$")) | not) | "\(.name): colour must be 6 lowercase hex digits"),
	(.[] | select((.description | length) > 100) | "\(.name): description is over 100 characters")
' "$file")
if [ -n "$problems" ]; then
	printf '%s\n' "$problems" | sed 's/^/labels.json: /' >&2
	exit 1
fi

current=$(gh label list --repo "$repo" --limit 1000 --json name,color,description)

# One line per step: action, the label's name on GitHub, then the file's name,
# colour and description, separated by the unit separator so that no field can
# collapse into another.
us=$(printf '\037')
plan=$(jq -r --argjson cur "$current" '
	. as $want
	| ($cur | map({key: (.name | ascii_downcase), value: .}) | from_entries) as $have
	| ($want | map(.name | ascii_downcase)) as $names
	| [$want[] as $l
		| $have[$l.name | ascii_downcase] as $h
		| if $h then
			if $h.name != $l.name or ($h.color | ascii_downcase) != $l.color or ($h.description // "") != $l.description
			then ["update", $h.name, $l.name, $l.color, $l.description]
			else empty end
		else
			([$l.previously[]? | ascii_downcase | . as $p | select($have[$p] and ($names | index($p) | not))] | first) as $old
			| if $old then ["rename", $have[$old].name, $l.name, $l.color, $l.description]
			else ["create", $l.name, $l.name, $l.color, $l.description] end
		end
	] as $steps
	| ($steps | map(select(.[0] == "rename") | .[1] | ascii_downcase)) as $renamed
	| ($steps[], ($cur[] | (.name | ascii_downcase) as $n
		| select(($names | index($n) | not) and ($renamed | index($n) | not))
		| ["extra", .name, "", "", ""]))
	| join("\u001f")
' "$file")

run() {
	if [ "$dry" = 1 ]; then
		printf '  would run:'
		printf " '%s'" "$@"
		printf '\n'
	else
		"$@"
	fi
}

echo "Labels for $repo from .github/labels.json$([ "$dry" = 1 ] && echo ', dry run')"
changes=0
extras=0
while IFS="$us" read -r action old name color description; do
	case $action in
	create)
		echo "+ $name"
		run gh label create "$name" --repo "$repo" --color "$color" --description "$description"
		;;
	update | rename)
		if [ "$old" = "$name" ]; then echo "~ $name"; else echo "~ $old → $name"; fi
		run gh label edit "$old" --repo "$repo" --name "$name" --color "$color" --description "$description"
		;;
	extra)
		extras=$((extras + 1))
		if [ "$prune" = 1 ]; then
			echo "- $old"
			run gh label delete "$old" --repo "$repo" --yes
		else
			echo "! $old isn't in labels.json: add it, or delete it with --prune"
		fi
		continue
		;;
	*) continue ;;
	esac
	changes=$((changes + 1))
done <<EOF
$plan
EOF

echo "$changes to change, $extras not in the file$([ "$prune" = 1 ] && [ "$extras" -gt 0 ] && echo ', deleted')"
