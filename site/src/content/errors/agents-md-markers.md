---
title: AGENTS.md markers don't pair up
---

## Why it happens

`koopla init` owns one block of `AGENTS.md`, between two markers:

```text
<!-- koopla:begin -->

…
<!-- koopla:end -->
```

It replaces only what's between them, and never touches the rest of the file. Here it found one marker without the other, more than one of either, or the end marker before the begin marker. It can't tell which text is its own, so it left `AGENTS.md` alone:

```console
! left AGENTS.md alone  its koopla markers don't pair up
    Keep one <!-- koopla:begin --> and one <!-- koopla:end -->, or delete both.
```

Everything else in the run still happened: `koopla.json` was written as usual.

## What to try

Open `AGENTS.md` and do one of these, then run `npx koopla init` again:

- Keep exactly one `<!-- koopla:begin -->` and one `<!-- koopla:end -->` after it, around the old block.
- Or delete both markers and the old block. Init then appends a fresh block at the end of the file.
