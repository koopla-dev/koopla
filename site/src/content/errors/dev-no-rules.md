---
title: No rule files in rules/
---

## Why it happens

`koopla dev` loads every rule file in `rules/`, the folder `koopla rules apply` uses by default, and found none. The hub runs with no rules, so events arrive but nothing is called. A warning never changes the exit code.

## What to try

Add a rule file there. `koopla dev` watches the folder, so the file loads as soon as you save it. [Rules](/docs/rules/) shows what a rule file holds.
