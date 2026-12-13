"""serve sends only codes spec/problem-codes.json lists for apps, with their statuses (ADR-0028 §6)."""

from __future__ import annotations

import typing

from koopla._serve import ProblemCode, problem
from koopla_spec import load


def test_every_code_listed_for_apps_is_sent_with_its_status() -> None:
    codes = load("problem-codes.json")["codes"]  # type: ignore[index]
    listed = {
        code: entry["status"]["app"]
        for code, entry in codes.items()
        if "app" in (entry.get("status") or {})
    }
    # The framework answers 405 itself: each integration registers POST only (ADR-0033 §6).
    del listed["method_not_allowed"]
    sent = set(typing.get_args(ProblemCode))
    assert sent == set(listed)
    for code in sent:
        answer = problem(listed[code], code, "x")
        assert answer.status == listed[code]
