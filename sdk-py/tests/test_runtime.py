"""The koopla-io thread (ADR-0033 §5)."""

from __future__ import annotations

import asyncio
import logging
import os
import subprocess
import sys
import textwrap
import threading
from typing import TYPE_CHECKING

import pytest
from koopla._runtime import THREAD_NAME, Runtime

if TYPE_CHECKING:
    from collections.abc import Iterator


@pytest.fixture
def runtime() -> Iterator[Runtime]:
    rt = Runtime()
    yield rt
    if rt.started:
        loop = rt.loop()
        loop.call_soon_threadsafe(loop.stop)
        assert rt._thread is not None
        rt._thread.join(5)
        loop.close()


async def where() -> str:
    return threading.current_thread().name


def test_starts_on_first_use(runtime: Runtime) -> None:
    assert not runtime.started
    assert runtime.run_sync(where(), logging.getLogger("koopla")) == THREAD_NAME
    assert runtime.started


def test_import_and_koopla_start_no_thread() -> None:
    script = textwrap.dedent(
        """
        import threading
        from koopla import Koopla
        app = Koopla(name="shop")
        app.action("create_invoice", dict)(lambda params: params)
        app.close()
        assert [t.name for t in threading.enumerate()] == ["MainThread"], threading.enumerate()
        """
    )
    subprocess.run(  # noqa: S603 - this interpreter
        [sys.executable, "-c", script], check=True, env={**os.environ, "KOOPLA_TOKEN": ""}
    )


def test_a_sync_call_on_the_io_thread_raises(runtime: Runtime) -> None:
    logger = logging.getLogger("koopla")

    async def nested() -> str:
        return runtime.run_sync(where(), logger)

    with pytest.raises(RuntimeError, match="apublish"):
        runtime.run_sync(nested(), logger)


def test_a_sync_call_from_a_running_loop_warns_once(
    runtime: Runtime, caplog: pytest.LogCaptureFixture
) -> None:
    logger = logging.getLogger("koopla")

    async def app_code() -> list[str]:
        return [runtime.run_sync(where(), logger), runtime.run_sync(where(), logger)]

    assert asyncio.run(app_code()) == [THREAD_NAME, THREAD_NAME]
    assert [r.getMessage()[:40] for r in caplog.records] == [
        "A sync Koopla method was called while an"
    ]


def test_arun_from_another_loop(runtime: Runtime) -> None:
    assert asyncio.run(runtime.arun(where())) == THREAD_NAME


def test_arun_on_the_io_loop(runtime: Runtime) -> None:
    async def nested() -> str:
        return await runtime.arun(where())

    assert runtime.run_sync(nested(), logging.getLogger("koopla")) == THREAD_NAME


@pytest.mark.skipif(not hasattr(os, "fork"), reason="fork is POSIX")
@pytest.mark.filterwarnings("ignore:This process .* is multi-threaded:DeprecationWarning")
def test_a_fork_resets() -> None:
    script = textwrap.dedent(
        """
        import os
        from koopla import Koopla
        from koopla._runtime import RUNTIME
        app = Koopla(name="shop", token="t", hub="http://127.0.0.1:9")
        app.event("order.paid", dict)
        app._replays.add("call_1", 1)
        RUNTIME.run_sync(__import__("asyncio").sleep(0), app._logger)
        app._state = "online"
        assert RUNTIME.started
        pid = os.fork()
        if pid == 0:
            ok = not RUNTIME.started and app.connection == "idle" and not app._replays.has("call_1", 1)
            os._exit(0 if ok else 1)
        _, status = os.waitpid(pid, 0)
        assert os.waitstatus_to_exitcode(status) == 0
        assert RUNTIME.started and app.connection == "online"
        """
    )
    subprocess.run([sys.executable, "-W", "ignore::DeprecationWarning", "-c", script], check=True)  # noqa: S603 - this interpreter
