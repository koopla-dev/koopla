---
title: Rule file can't be read
---

## Why it happens

`koopla rules apply` reads every `.yaml`, `.yml` and `.json` file under the rules folder, including subfolders, and skips names that start with a dot. One or more of them isn't valid YAML or JSON, or holds more than one rule. Nothing is sent to the hub until every file reads.

The error names each file with the line and column the parser stopped at:

```console
  ✕ rules/invoice-on-order.yaml isn't valid YAML
    Nothing was sent to the hub.

    · rules/invoice-on-order.yaml:6:11  nested mappings are not allowed in
      compact mappings
```

A YAML file with a `---` line starts a second document, and a rule file holds exactly one rule:

```console
  ✕ rules/digests.yaml holds 2 rules
    A rule file holds one rule.

    · rules/digests.yaml:6:1  a second document starts here
```

Files are read as YAML 1.2, and a key that appears twice is an error.

## What to try

- Open the file at the line and column shown and fix it. Indentation and a missing space after `:` are the usual causes.
- Split a file with several rules into one file per rule.
- Move notes and drafts that aren't rules out of the folder, or start their names with a dot.

Then run the same command again. Once every file reads, the rules are checked against the schema and the live contracts: see [`E-RULES-INVALID`](/docs/errors/rules-invalid/) and [rules](/docs/rules/).
