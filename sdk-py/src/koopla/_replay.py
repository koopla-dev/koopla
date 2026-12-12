"""The calls this process has run, by id and attempt, so a replayed call is refused.

Spec §7, ADR-0011 §5. Best effort: each process has its own. It is the one
structure request threads and the I/O thread both touch, so it sits behind a
lock (ADR-0033 §5).
"""

from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from collections.abc import Callable

REPLAY_WINDOW_S: Final = 10 * 60
"""Twice the signature's 5-minute tolerance."""

REPLAY_CAPACITY: Final = 10_000
"""Entries beyond this drop the oldest."""


class ReplayCache:
    """The attempts run in the window, oldest first."""

    def __init__(
        self,
        window_s: float = REPLAY_WINDOW_S,
        capacity: int = REPLAY_CAPACITY,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._window_s = window_s
        self._capacity = capacity
        self._clock = clock
        self._seen: OrderedDict[tuple[str, int], float] = OrderedDict()
        self._lock = threading.Lock()

    def has(self, call_id: str, attempt: int) -> bool:
        """Whether the attempt has run in the window."""
        with self._lock:
            self._expire()
            return (call_id, attempt) in self._seen

    def add(self, call_id: str, attempt: int) -> bool:
        """Records the attempt. False when it was already there."""
        with self._lock:
            self._expire()
            key = (call_id, attempt)
            if key in self._seen:
                return False
            self._seen[key] = self._clock() + self._window_s
            while len(self._seen) > self._capacity:
                self._seen.popitem(last=False)
            return True

    def after_fork(self) -> None:
        """Forgets every attempt, as a forked child does, and the lock another thread may have held at the fork."""
        self._lock = threading.Lock()
        self._seen.clear()

    def _expire(self) -> None:
        now = self._clock()
        while self._seen:
            key, expires = next(iter(self._seen.items()))
            if expires > now:
                return
            del self._seen[key]
