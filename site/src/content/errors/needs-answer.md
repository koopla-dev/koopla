---
title: A question has no one to answer it
---

## Why it happens

The command needed to ask you something, and couldn't. `koopla` asks only when stdin and stderr are both terminals and `--json` isn't set. In CI, in a pipe, in a script or with `--json`, it never picks an answer silently. It stops with exit code 2 and names the flag that answers the question.

`koopla init`, `pair`, `rules apply`, `rules rollback` and `replay` ask questions:

```console
$ npx koopla init --json
```

```json
{
  "ok": false,
  "error": {
    "code": "E-NEEDS-ANSWER",
    "message": "Can't ask: Which of these should other apps be able to call?",
    "why": "There's no terminal to ask in.",
    "try": [
      {
        "label": "answer it with",
        "command": "--actions refund_order,get_order,create_discount"
      },
      { "label": "take the default with", "command": "--yes" }
    ],
    "docs": "https://koopla.dev/docs/errors/needs-answer",
    "flag": "--actions"
  },
  "warnings": [],
  "next": []
}
```

## What to try

- Pass the flag the error names, with your answer. `error.flag` holds it in JSON.
- Or add `--yes`. It answers every confirmation with yes and every other question with its default.
- A question with no default, such as the pairing code, needs its flag: `--yes` alone isn't enough.

:::warning
`--yes` also confirms changes to a hub, such as `koopla rules apply`. Check the plan first, or run it from a job you trust.
:::
