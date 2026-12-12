`koopla audit verify` asks the hub to check its audit log. Each entry holds the hash of the one before it, so a chain of hashes runs through the whole log. The hub walks the chain and reports every entry that was changed, rewritten or removed after it was written. The command only words the answer.

Run it when you want proof that nobody edited the hub's database by hand, and keep the head it prints somewhere else. It needs the operator token, `KOOPLA_OPERATOR_TOKEN`, from the environment or `.env.local`, or on the [local daemon](/docs/local-daemon/) from its `operator-token` file. It finds the hub in `--hub`, then `KOOPLA_HUB`, then `.env.local`, then `http://localhost:7400`. See [Security](/docs/security/) for what the audit log records.

## Examples

Check the hub in `.env.local`, or the one on this machine:

```console
$ npx koopla audit verify
```

Check another hub, with the operator token from the environment:

```console
$ KOOPLA_OPERATOR_TOKEN=… npx koopla audit verify --hub https://hub.example.com
```

## What it prints

An intact log names the head, the newest entry, with its number, local time and the first 12 characters of its hash:

```console
$ npx koopla audit verify

✓ Verified 1204 entries on hub.local  the chain is intact

    head   #1204 · 2026-12-07 11:21:40
    hash   5e8848a1c0d2

Note the head somewhere else: a later check can show a rewrite against it
```

A hub with no entries yet prints `✓ Nothing to verify  hub.local has no audit entries yet`.

A broken log ends in [`E-AUDIT-CHAIN-BROKEN`](/docs/errors/audit-chain-broken/), with each break by entry:

```console
$ npx koopla audit verify

  ✕ The audit log on hub.local is broken in 1 place
    1204 entries checked. Something changed the hub's database outside the hub.

    Entry #42  aud_01KBXC3M8N9P0Q1R2S3T4V5W6X
    · changed after it was written
    · 2026-12-07 10:12:03 · rule.applied

    Try
    · see the first one:
      http://localhost:7400/audit?q=aud_01KBXC3M8N9P0Q1R2S3T4V5W6X
    · compare with a copy kept outside the hub: your webhook's log, or a CSV
      export

  E-AUDIT-CHAIN-BROKEN · koopla.dev/docs/errors/audit-chain-broken
```

Times are shown in the time zone the command runs in. Set `TZ` to choose another.

### Exit codes

| Code | When                                                                            |
| ---- | ------------------------------------------------------------------------------- |
| 0    | The chain is intact, or there are no entries yet                                |
| 1    | The chain is broken, the token is missing or refused, or the hub couldn't check |
| 3    | The hub can't be reached                                                        |

### JSON

With `--json`, the object is the same for an intact and a broken log: `hub`, `intact`, `entries`, `head` (`seq`, `id`, `at` and the full `hash`, or `null` for an empty log), `breaks` and `more`. Each break has `problem` (`entry_changed`, `link_broken` or `entries_missing`), `seq`, `id`, `at`, `action`, and `missing` (`from` and `to`) for missing entries. The hub lists the first 100 breaks, and `more` counts the rest.

```json
{
  "ok": true,
  "hub": "http://localhost:7400",
  "intact": true,
  "entries": 1204,
  "head": {
    "seq": 1204,
    "id": "aud_01KBY4M8N9P0Q1R2S3T4V5W6X7",
    "at": "2026-12-07T11:21:40.002Z",
    "hash": "5e8848a1c0d2f3b4a5968778695a4b3c2d1e0f9e8d7c6b5a49382716f5e4d3c2"
  },
  "breaks": [],
  "more": 0,
  "warnings": [],
  "next": []
}
```
