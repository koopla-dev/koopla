"""The koopla-io thread: the SDK's own asyncio loop, and how other threads reach it (ADR-0033 §5).

The thread starts on the first connect(), call or publish, never on import.
Sync code waits on it with run_sync, async code awaits it with arun, and a
forked child starts without it.
"""

from __future__ import annotations

import asyncio
import os
import threading
import weakref
from typing import TYPE_CHECKING, Final, TypeVar

if TYPE_CHECKING:
    import concurrent.futures
    import logging
    from collections.abc import Callable, Coroutine

T = TypeVar("T")

THREAD_NAME: Final = "koopla-io"


class Runtime:
    """The koopla-io thread and its loop, started on first use."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None
        self._warned_blocking = False

    @property
    def started(self) -> bool:
        """Whether the thread runs."""
        return self._thread is not None

    def loop(self) -> asyncio.AbstractEventLoop:
        """The I/O loop, starting its thread if it doesn't run yet."""
        with self._lock:
            if self._loop is None:
                loop = asyncio.new_event_loop()
                thread = threading.Thread(target=loop.run_forever, name=THREAD_NAME, daemon=True)
                thread.start()
                self._loop, self._thread = loop, thread
            return self._loop

    def on_loop(self) -> bool:
        """Whether the caller runs on the koopla-io thread."""
        return self._thread is not None and threading.current_thread() is self._thread

    def submit(self, coro: Coroutine[object, object, T]) -> concurrent.futures.Future[T]:
        """Schedules a coroutine on the I/O loop from any thread."""
        return asyncio.run_coroutine_threadsafe(coro, self.loop())

    def run_sync(self, coro: Coroutine[object, object, T], logger: logging.Logger) -> T:
        """Runs a coroutine on the I/O loop and waits for it, from sync code.

        Raises:
            RuntimeError: on the koopla-io thread, where waiting would deadlock.
        """
        if self.on_loop():
            coro.close()
            msg = (
                "A sync Koopla method was called on the SDK's own thread, where it would wait forever. "
                "Use the async form: await apublish(...)."
            )
            raise RuntimeError(msg)
        if _loop_running() and not self._warned_blocking:
            self._warned_blocking = True
            logger.warning(
                "A sync Koopla method was called while an event loop runs in this thread, so it blocks the loop "
                "until the hub answers. Use the async form instead: await apublish(...) or await aserve(...)."
            )
        return self.submit(coro).result()

    async def arun(self, coro: Coroutine[object, object, T]) -> T:
        """Runs a coroutine on the I/O loop and awaits it, from async code on any loop."""
        if self.on_loop():
            return await coro
        return await asyncio.wrap_future(self.submit(coro))

    def after_fork(self) -> None:
        """Forgets the thread, which a forked child doesn't have, and the lock it may have held."""
        self._lock = threading.Lock()
        self._loop = None
        self._thread = None


RUNTIME: Final = Runtime()
"""The process's one koopla-io thread, which every app shares."""

_after_fork: Final[list[weakref.WeakMethod[Callable[[], None]]]] = []


def reset_after_fork(method: Callable[[], None]) -> None:
    """Has a forked child call an object's method, while the object lives."""
    _after_fork[:] = [m for m in _after_fork if m() is not None]
    _after_fork.append(weakref.WeakMethod(method))


def _after_fork_in_child() -> None:
    RUNTIME.after_fork()
    for ref in _after_fork:
        method = ref()
        if method is not None:
            method()


def _loop_running() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True


if hasattr(os, "register_at_fork"):  # pragma: no branch - every POSIX Python has it
    os.register_at_fork(after_in_child=_after_fork_in_child)
