---
title: Audit log is broken
---

## Why it happens

Every audit entry holds the hash of the entry before it, so the log is one chain of hashes. `koopla audit verify` asks the hub to walk that chain from the first entry. The hub never edits or deletes an entry, so a break means something changed the hub's database outside the hub, such as a hand edit of the SQLite file.

The error lists each break by entry number, id, time and action, and says what happened:

- **changed after it was written**: the entry's contents no longer match its hash.
- **the entry before it was rewritten, hash included**: someone rewrote an entry and its hash, and the next entry still points at the old hash.
- **entries #95–#96 are missing**: numbers are skipped, so entries were removed.

One edit gives one break. The hub lists the first 100 breaks and counts the rest.

## What to try

- Open the first break in the dashboard's Audit page: the error's first try links to it.
- Compare the entries around each break with a copy kept outside the hub: the receiver of the audit webhook, or a CSV export you saved earlier.
- Find out who can write the hub's database file, and treat the break as a security incident.

:::tip[Keep the head]
When the log is intact, `koopla audit verify` prints its head: the newest entry's number and hash. Write it down somewhere else. Someone who rewrites the whole chain from one point onwards leaves no break, but the head you noted won't match any more.
:::

See [`koopla audit verify`](/docs/cli/audit-verify/) and [Security](/docs/security/).
