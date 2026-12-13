"""koopla-spec's own checker and signatures against every fixture (ADR-0033 §14)."""

from __future__ import annotations

import dataclasses

import pytest
from koopla_spec.conformance import ConformanceCase, call_sig, checker, conformance_cases

subject = dataclasses.replace(checker, sign=call_sig.sign, verify=call_sig.verify)


@pytest.mark.parametrize("case", conformance_cases(subject), ids=lambda c: c.name)
def test_conformance(case: ConformanceCase) -> None:
    case.check()
