"""Blocking asyncio support for a Web Worker (no JSPI needed, so it works in Safari)."""

import asyncio
import time


class _SleepSelector:
    def select(self, timeout=None):
        if timeout is None:
            timeout = 0.05
        if timeout > 0:
            time.sleep(min(timeout, 0.25))
        return []

    def close(self):
        pass


class BlockingEventLoop(asyncio.BaseEventLoop):
    """A selector-less loop: timers and tasks work, the worker thread simply sleeps."""

    def __init__(self):
        super().__init__()
        self._selector = _SleepSelector()

    def _process_events(self, event_list):
        pass

    def _write_to_self(self):
        pass


def install():
    def run(main, *, debug=None, loop_factory=None):
        # Pyodide keeps its WebLoop permanently marked as running; step around it.
        outer = asyncio.events._get_running_loop()
        asyncio.events._set_running_loop(None)
        try:
            with asyncio.Runner(debug=debug, loop_factory=BlockingEventLoop) as runner:
                return runner.run(main)
        finally:
            asyncio.events._set_running_loop(outer)

    asyncio.run = run
