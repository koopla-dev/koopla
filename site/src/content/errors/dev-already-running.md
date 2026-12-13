---
title: koopla dev is already running in this folder
---

## Why it happens

`.env.local` holds the block another `koopla dev` wrote, with that process's pid, and the process is still running. Two runs in one folder would overwrite each other's token, so this one stops before it starts a hub. With `--json`, `pid` names the other process.

A block left by a `koopla dev` that is no longer running is put back without asking.

## What to try

Quit the other `koopla dev`, with `q` `q` or Ctrl-C in its terminal, then run it again here. To run a second app against the same hub, run `koopla dev` in that app's folder: it joins the first one's hub.
