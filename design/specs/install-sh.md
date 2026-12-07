# `install.sh`: every line, every state (BORG-418)

`curl -fsSL https://koopla.dev/install.sh | sh` is the first Koopla output most people who self-host see. The canvas has no board for it: the Docs board's "Binary" tab shows only the command. This spec is the target for its copy and layout until a board exists.

It builds on [`cli/OUTPUT.md`](../../cli/OUTPUT.md), so the installer reads like the CLI it sits beside: the same symbols, plain words, colours, indents, Next block and error block. [ADR-0029 §7](../../docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#7-installsh) decides what the script does. `release/install.sh` implements this spec and `release/test/install.test.ts` checks it. Change the copy here first.

Samples are pretty mode shown without ANSI, as in OUTPUT.md. Styles are named by role: **bold** subject, _dim_ (bright black) detail, green commands, blue links. Every sample fits 80 columns. Sample data is made up.

---

## 1. Modes

The mode is chosen per stream, as in OUTPUT.md §4. Results go to stdout, errors to stderr.

| Mode   | When                                                                                                                                     | Looks like                                                                                                 |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| pretty | the stream is a TTY, or `FORCE_COLOR` is set and not `0`; and `NO_COLOR` is unset or empty, `TERM` isn't `dumb`, and the locale is UTF-8 | glyphs, colour, `·` between details, one blank line before the header                                      |
| plain  | anything else                                                                                                                            | words in a 6-character column (`ok`, `warn`, `next`, `error`), `, ` between details, no leading blank line |

- **Colour** follows the same rules without the locale: a TTY with no UTF-8 locale gets plain words, in colour.
- **The locale** is the first of `LC_ALL`, `LC_CTYPE` and `LANG` that is set. It is UTF-8 when it contains `UTF-8` or `utf8`, in any case. Without it the short checksum uses `...` instead of `…`.
- **No JSON mode and no flags.** The script takes its settings from `KOOPLA_VERSION`, `KOOPLA_INSTALL_DIR` and `KOOPLA_DOWNLOAD_URL` only, because `curl … | sh` can't pass arguments easily.
- **No spinner or progress line.** The archive is about 8 MB, and a POSIX `sh` spinner needs a background process to clean up. Each step's result line prints when the step ends.
- **Exit codes:** 0 installed, 1 anything failed, 130 Ctrl-C, 143 SIGTERM. A signal prints nothing more and leaves nothing installed.

## 2. The first install (the default)

```text
$ curl -fsSL https://koopla.dev/install.sh | sh

  koopla-hub · latest release · macOS arm64

✓ Downloaded koopla-hub_darwin_arm64.tar.gz  7.8 MB
✓ Checksum matches  sha256 3f9a…c21e
  Signature not checked: install cosign, then run this again to check it
✓ Installed koopla-hub 0.1.0  ~/.local/bin/koopla-hub

┃ Next
┃ 1  Start the hub          koopla-hub
┃ 2  Open the dashboard     http://localhost:7400
```

Line by line:

- **Header** (OUTPUT.md §9.1), indent 2: `koopla-hub` bold, the rest dim.
  - No pinned version: `· latest release`. The script can't learn the latest version without an API call (ADR-0029 §4), so it never prints a number it doesn't know. The **Installed** line gives the real version.
  - `KOOPLA_VERSION=0.1.0` (or `v0.1.0`): `koopla-hub 0.1.0 · macOS arm64`.
  - `KOOPLA_DOWNLOAD_URL` set and no version: `koopla-hub · from KOOPLA_DOWNLOAD_URL · Linux amd64`. Those files aren't a release, so "latest release" would be false.
  - The platform is `Linux` or `macOS`, then `amd64` or `arm64`: the names in the archive's file name, so the user can match them on the releases page.
- **Results** start at column 0, as every CLI step does (OUTPUT.md §9). Verbs are capitalised and past tense, subjects bold, details dim after two spaces.
  - `Downloaded` + the archive's name + its size in MB with one decimal (`7.8 MB`), or `<0.1 MB` under 0.05 MB.
  - `Checksum matches` + `sha256` and the first and last 4 hex digits.
  - The **signature line** is an aside (OUTPUT.md §9.3): indent 2, dim, no symbol. It isn't a warning: the checksum already matched, and cosign is optional. Its text is in §3.
  - `Installed` + **`koopla-hub 0.1.0`**, exactly what the new binary's `--version` printed, then the path dim, with `$HOME` shown as `~`.
- **Next** is the kit's numbered Next block (OUTPUT.md §9.7): green `┃`, bold `Next`, dim numbers, labels in default fg padded to the longest label plus 5, the command green and the URL blue. Two steps, because the hub keeps running in the first terminal and the second step happens in a browser. The dashboard's sign-in panel explains the operator token the hub prints, so the installer doesn't repeat it.
- **No trailing hint line.** The Next block is the end. Pretty mode ends with one blank line, so the shell prompt doesn't sit against the block.

Plain (`NO_COLOR=1`, or piped):

```text
  koopla-hub, latest release, macOS arm64

ok    Downloaded koopla-hub_darwin_arm64.tar.gz  7.8 MB
ok    Checksum matches  sha256 3f9a…c21e
  Signature not checked: install cosign, then run this again to check it
ok    Installed koopla-hub 0.1.0  ~/.local/bin/koopla-hub

next  1  Start the hub          koopla-hub
next  2  Open the dashboard     http://localhost:7400
```

Plain has no `Next` title line and no `next  Next` row: the word `next` already says it, as in the kit's `block-next-many` snapshot.

## 3. The signature

| Case                                   | Line                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------- |
| cosign on the PATH, signature verifies | `✓ Signature verified  signed by the koopla-dev/koopla release workflow`        |
| cosign isn't installed                 | aside: `Signature not checked: install cosign, then run this again to check it` |
| `KOOPLA_DOWNLOAD_URL` set              | aside: `Signature not checked: KOOPLA_DOWNLOAD_URL isn't a published release`   |
| cosign on the PATH, signature fails    | error (§6)                                                                      |

The verified line has no `·` in its detail, so it reads the same in plain. The docs' "Verifying a release" (`koopla.dev/docs/self-hosting#verifying-a-release`) has the manual check. The aside doesn't link it: the line would pass 80 columns, and "install cosign, then run this again" is the whole action.

## 4. Installing over an existing `koopla-hub`

The installer runs the old binary's `--version` before it replaces it.

```text
✓ Installed koopla-hub 0.2.0  ~/.local/bin/koopla-hub · replaced 0.1.0
  A running koopla-hub keeps 0.1.0 until you restart it.
```

| What was there                 | Detail after the path      | Aside under it                                                                                    |
| ------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------- |
| nothing                        | none                       | none                                                                                              |
| another version                | `· replaced 0.1.0`         | `A running koopla-hub keeps 0.1.0 until you restart it.`, default fg (it's an action, so not dim) |
| the same version               | `· same version as before` | none                                                                                              |
| a file whose `--version` fails | `· replaced the old file`  | none                                                                                              |

The verb stays `Installed` in every case, so a script or a reader searching the log finds one word. Downgrades read the same as upgrades: `replaced 0.2.0`.

## 5. Warnings: the PATH

Warnings sit after the Installed line, after one blank line, at column 0 with a fix line at indent 4 (plain: under the word column), as `block-warnings-shared-fix` does. They go to stdout and never change the exit code. When a warning prints, Next step 1 runs `koopla-hub` by its path, so it works in this shell as it is.

**The folder isn't on the PATH:**

```text
✓ Installed koopla-hub 0.1.0  ~/.local/bin/koopla-hub

! ~/.local/bin isn't on your PATH
    Add it in your shell's profile: export PATH="$HOME/.local/bin:$PATH"

┃ Next
┃ 1  Start the hub          ~/.local/bin/koopla-hub
┃ 2  Open the dashboard     http://localhost:7400
```

- The folder is the subject, bold. The `export` line is green: it's the command to copy. A folder under `$HOME` is written `$HOME/…` in it, so the line works pasted into any profile; any other folder is written as it is.

**Another `koopla-hub` comes first on the PATH** (the folder is on the PATH, but `command -v koopla-hub` finds a different file):

```text
! /usr/local/bin/koopla-hub comes first on your PATH
    Typing koopla-hub runs that one. Remove it, or run this one by its path.
```

- Next step 1 is then `~/.local/bin/koopla-hub`.
- A path that needs shell quoting is single-quoted in the Next command (OUTPUT.md §8), using the full path instead of `~`.

## 6. Errors

On stderr, in the kit's error layout (OUTPUT.md §5): `✕` and the bold headline at indent 2, the why dim at indent 4, then `Try` and its items. Plain is one record per line: `error`, `why:`, `try:`. Every error ends with exit 1, and every error after the platform check says nothing was installed, because nothing was.

```text

  ✕ Checksum doesn't match for koopla-hub_darwin_arm64.tar.gz
    Expected 3f9a…c21e, got 77b0…9d14. Nothing was installed.

    Try
    · run it again, in case the download was damaged
    · if it fails again, report it: github.com/koopla-dev/koopla/issues

```

```text
error Checksum doesn't match for koopla-hub_darwin_arm64.tar.gz
      why: Expected 3f9a…c21e, got 77b0…9d14. Nothing was installed.
      try: run it again, in case the download was damaged
      try: if it fails again, report it: https://github.com/koopla-dev/koopla/issues
```

- A try item is a label, and optionally `: ` and a command (green) or a link (blue). In pretty mode links to `github.com/koopla-dev` and `koopla.dev` drop `https://`, as the kit's do; plain keeps the full URL.
- **No code and no docs footer.** The CLI's `E-` codes live in its registry and each has a docs page. The installer's errors have neither, and a shell script can't share the registry. Its errors are few enough that the headline names each one. Deviation from OUTPUT.md §5, on purpose.

| When                                                                 | Headline                                                            | Why                                                                                         | Try                                                                                                                                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows (Git Bash, MSYS, Cygwin)                                     | `install.sh doesn't install on Windows`                             | `Each release has a zip for Windows on amd64 and arm64.`                                    | `download it: github.com/koopla-dev/koopla/releases/latest` (pinned: `…/releases/tag/v0.1.0`)                                                                                               |
| Another OS or architecture                                           | `koopla-hub has no build for FreeBSD amd64`                         | `Builds exist for Linux and macOS on amd64 and arm64, and for Windows.`                     | `see every build: github.com/koopla-dev/koopla/releases`                                                                                                                                    |
| No `curl` or `wget`                                                  | `install.sh needs curl or wget`                                     | `Neither is on your PATH.`                                                                  | `install one, then run this again`                                                                                                                                                          |
| No `sha256sum` or `shasum`                                           | `install.sh needs sha256sum or shasum to check the download`        | `Neither is on your PATH. Nothing was installed.`                                           | `install one, then run this again`                                                                                                                                                          |
| A download failed (archive, `checksums.txt` or the signature bundle) | `Couldn't download koopla-hub_linux_amd64.tar.gz` (the file's name) | `Tried <the full URL>. Nothing was installed.`                                              | pinned: `check that 1.2.3 is a release: github.com/koopla-dev/koopla/releases`. `KOOPLA_DOWNLOAD_URL`: `check KOOPLA_DOWNLOAD_URL`. Otherwise: `check your connection, then run this again` |
| `checksums.txt` doesn't list the archive                             | `checksums.txt doesn't list koopla-hub_linux_amd64.tar.gz`          | `The release has no checksum for it. Nothing was installed.`                                | `report it: github.com/koopla-dev/koopla/issues`                                                                                                                                            |
| Checksum mismatch                                                    | `Checksum doesn't match for koopla-hub_linux_amd64.tar.gz`          | `Expected 3f9a…c21e, got 77b0…9d14. Nothing was installed.`                                 | `run it again, in case the download was damaged`, then `if it fails again, report it: github.com/koopla-dev/koopla/issues`                                                                  |
| cosign rejects the signature                                         | `The signature on checksums.txt doesn't verify`                     | `cosign couldn't match it to Koopla's release workflow. Nothing was installed.`             | `check it by hand: koopla.dev/docs/self-hosting#verifying-a-release`, then `if it fails there too, report it: github.com/koopla-dev/koopla/issues`                                          |
| The archive won't unpack                                             | `Couldn't unpack koopla-hub_linux_amd64.tar.gz`                     | `Nothing was installed.`                                                                    | `report it: github.com/koopla-dev/koopla/issues`                                                                                                                                            |
| The binary doesn't run                                               | `koopla-hub doesn't run on this machine`                            | `The one in koopla-hub_linux_amd64.tar.gz didn't print its version. Nothing was installed.` | `report it: github.com/koopla-dev/koopla/issues`                                                                                                                                            |
| The folder isn't writable                                            | `Can't write to /opt/koopla` (with `~` for `$HOME`)                 | `Nothing was installed.`                                                                    | `install into another folder: curl -fsSL https://koopla.dev/install.sh \| KOOPLA_INSTALL_DIR=~/bin sh`                                                                                      |

- **The cosign error doesn't accuse.** cosign also fails when it can't reach Sigstore, so the why says it "couldn't match", not that the file is forged.
- **Platform errors print before the header,** so stdout stays empty and the error is the only output.

## 7. Long and odd data

- **Long paths** in `KOOPLA_INSTALL_DIR` are printed whole, never cut (OUTPUT.md §8). Plain never wraps.
- **A pinned version with a `v`** (`v0.1.0`) prints as `0.1.0`. The URL uses `v0.1.0`.
- **Untrusted text:** the only text the script didn't write is the new and old binaries' `--version` output. It prints the first line only.

## 8. Accessibility

- Every coloured line starts with a symbol or a word, so meaning never rests on colour (OUTPUT.md §2).
- `NO_COLOR=1` gives plain words with no glyph names for a screen reader to read out.
- Nothing moves: no spinner, no cursor movement, no line rewritten in place.
- Colours are the five ANSI roles OUTPUT.md §2 maps to `design/tokens.json`, so the user's terminal theme sets the contrast.

## 9. Tests

`release/test/install.test.ts` runs the script with a fake `uname` against fixture archives on a `file://` base. It checks the plain output line for line for the first install, and covers: Rosetta, a pinned version's URL and header, `KOOPLA_DOWNLOAD_URL`'s header, a checksum mismatch's error block, the three platform errors, replacing another and the same version, the folder not on the PATH, another `koopla-hub` first on the PATH, no UTF-8 locale, `FORCE_COLOR`, and no ANSI under `NO_COLOR` or a pipe.
