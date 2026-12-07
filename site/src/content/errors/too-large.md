---
title: The request body is too large
---

## Why it happens

Both ends of Koopla limit what they read, and answer `413` with the code `too_large` past the limit.

**The hub** reads at most 1 MiB in a request body, and at most 64 KiB for a rule draft or a rule preview. The detail says which: `Send at most 1 MiB.` or `Send at most 64 KiB.` Nothing is stored. A manifest with very large schemas, or a large event payload, is the usual cause.

**An app on the SDK** reads at most 1 MiB (1,048,576 bytes) in a call from the hub, and answers with the detail `The body is larger than 1048576 bytes.` The action doesn't run. The hub records the attempt as `unreachable`, with HTTP status 413, and retries it as the rule's `retry` allows. The retries fail the same way, because the input doesn't change.

## What to try

- For a manifest, look for schemas that are copied many times. Use `$ref` to `$defs` instead: see [the manifest](/docs/manifest/).
- For an event or a call's input, send a reference, such as an id or a URL, instead of the data itself. The receiving app fetches it.
- For a rule draft, keep the rule to what it maps. A rule is usually about 1 KiB.
