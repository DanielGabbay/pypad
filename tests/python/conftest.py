import json
import os
import sys
import textwrap

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "src", "python")))

from pypad_rt import Session  # noqa: E402


class FakeHost:
    """Scripted stand-in for the JS host: a generator yields the UI's commands."""

    def __init__(self):
        self.events = []
        self.driver = None
        self.async_queue = []

    def send(self, raw):
        self.events.append(json.loads(raw))

    def wait(self):
        try:
            return json.dumps(next(self.driver))
        except StopIteration:
            return json.dumps({"command": "terminate"})

    def poll(self):
        return json.dumps(self.async_queue.pop(0)) if self.async_queue else None

    # helpers
    def of(self, kind):
        return [e for e in self.events if e["event"] == kind]

    def last(self, kind):
        return self.of(kind)[-1]

    def output(self, stream=None):
        return "".join(
            text for e in self.of("output") for s, text in e["chunks"] if stream in (None, s)
        )


class Harness:
    def __init__(self, tmp_path):
        self.root = str(tmp_path)
        self.host = FakeHost()
        self.session = Session(self.host, project_root=self.root)
        self._req = 0

    def write(self, name, source):
        path = os.path.join(self.root, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as fh:
            fh.write(textwrap.dedent(source).lstrip("\n"))
        return path

    def req(self, command, **kw):
        self._req += 1
        return {"command": command, "reqId": self._req, **kw}

    def response(self):
        return self.host.last("response")

    def body(self):
        r = self.response()
        assert r["ok"], r
        return r["body"]

    def debug(self, path, driver=None, breakpoints=(), **opts):
        self.host.driver = driver(self) if driver else iter(())
        bps = [
            {"id": i, "path": bp[0], "line": bp[1], **(bp[2] if len(bp) > 2 else {})}
            for i, bp in enumerate(breakpoints)
        ]
        old = sys.stdout, sys.stderr, sys.stdin
        self.session.install_stdio()
        try:
            self.session.dispatch(json.dumps(
                {"command": "run", "mode": "debug", "path": path, "breakpoints": bps, **opts}
            ))
        finally:
            sys.stdout, sys.stderr, sys.stdin = old
        return self.host

    def run(self, path, driver=None):
        self.host.driver = driver(self) if driver else iter(())
        old = sys.stdout, sys.stderr, sys.stdin
        self.session.install_stdio()
        try:
            self.session.dispatch(json.dumps({"command": "run", "mode": "run", "path": path}))
        finally:
            sys.stdout, sys.stderr, sys.stdin = old
        return self.host

    def stops(self):
        return [(os.path.basename(e["stack"][0]["path"]), e["stack"][0]["line"], e["reason"])
                for e in self.host.of("stopped")]

    def locals(self, frame_id=0):
        """Generator helper: yields requests, returns {name: item} for Locals/Globals[0]."""
        yield self.req("scopes", frameId=frame_id)
        scope = self.body()[0]
        yield self.req("variables", ref=scope["ref"])
        return {item["name"]: item for item in self.body()["items"]}


@pytest.fixture
def h(tmp_path):
    return Harness(tmp_path)
