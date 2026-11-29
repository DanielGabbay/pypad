import os

from pypad_rt.debugger import executable_lines, hit_condition_met

PROGRAM = """
def add(a, b):
    total = a + b
    return total

def main():
    x = add(1, 2)
    y = add(x, 10)
    print("result", y)

main()
"""


def test_run_without_debugger(h):
    path = h.write("main.py", PROGRAM)
    host = h.run(path)
    assert host.output("stdout") == "result 13\n"
    assert host.last("finished")["status"] == "ok"


def test_breakpoint_and_continue(h):
    path = h.write("main.py", PROGRAM)

    def driver(h):
        yield {"command": "continue"}
        yield {"command": "continue"}

    host = h.debug(path, driver, breakpoints=[(path, 2)])
    assert h.stops() == [("main.py", 2, "breakpoint"), ("main.py", 2, "breakpoint")]
    assert host.last("finished")["status"] == "ok"
    assert host.output("stdout") == "result 13\n"
    assert [f["name"] for f in host.of("stopped")[0]["stack"]] == ["add", "main", "<module>"]


def test_stepping(h):
    path = h.write("main.py", PROGRAM)

    def driver(h):
        yield {"command": "stepIn"}   # 6 -> 2 (into add)
        yield {"command": "next"}     # 2 -> 3
        yield {"command": "next"}     # 3 -> return -> caller line 7
        yield {"command": "next"}     # 7 -> 8 (steps over add)
        yield {"command": "stepIn"}   # 8 -> into print? no: builtin, so -> return to module
        yield {"command": "continue"}

    h.debug(path, driver, breakpoints=[(path, 6)])
    lines = [s[1] for s in h.stops()]
    assert lines[:5] == [6, 2, 3, 7, 8]


def test_step_out(h):
    path = h.write("main.py", PROGRAM)

    def driver(h):
        yield {"command": "stepOut"}
        scope = yield from h.locals()
        assert scope["(return) add"]["value"] == "3"
        yield {"command": "continue"}
        yield {"command": "continue"}

    h.debug(path, driver, breakpoints=[(path, 2)])
    assert h.stops()[:2] == [("main.py", 2, "breakpoint"), ("main.py", 7, "step")]


def test_variables_and_evaluate(h):
    path = h.write("main.py", """
        class Point:
            def __init__(self, x, y):
                self.x = x
                self.y = y

        def work():
            data = {"a": [1, 2, 3], "b": Point(1, 2)}
            name = "pypad"
            return data, name

        work()
    """)

    def driver(h):
        loc = yield from h.locals()
        assert loc["name"]["value"] == "'pypad'"
        assert loc["name"]["ref"] == 0
        assert loc["data"]["type"] == "dict" and loc["data"]["ref"] > 0
        yield h.req("variables", ref=loc["data"]["ref"])
        items = {i["name"]: i for i in h.body()["items"]}
        assert items["'a'"]["value"] == "[1, 2, 3]"
        assert items["'a'"]["evalName"] == "data['a']"
        yield h.req("variables", ref=items["'b'"]["ref"])
        attrs = {i["name"]: i for i in h.body()["items"]}
        assert attrs["x"]["value"] == "1" and attrs["y"]["evalName"] == "data['b'].y"
        yield h.req("evaluate", expr="len(data['a']) + 1", frameId=0, context="watch")
        assert h.body()["result"]["value"] == "4"
        yield h.req("evaluate", expr="undefined_name", frameId=0, context="watch")
        assert not h.response()["ok"] and "NameError" in h.response()["body"]
        yield h.req("evaluate", expr="name = name.upper()", frameId=0, context="repl")
        yield h.req("evaluate", expr="name", frameId=0, context="repl")
        assert h.body()["result"]["value"] == "'PYPAD'"
        # frame 1 is the module frame: Point should be listed under Classes
        yield h.req("scopes", frameId=1)
        scopes = h.body()
        assert [s["name"] for s in scopes] == ["Globals"]
        yield h.req("variables", ref=scopes[0]["ref"])
        names = [i["name"] for i in h.body()["items"]]
        assert "Classes" in names and "Functions" in names and "Point" not in names
        yield {"command": "continue"}

    h.debug(path, driver, breakpoints=[(path, 9)])
    assert h.stops() == [("main.py", 9, "breakpoint")]


def test_set_variable(h):
    path = h.write("main.py", """
        def f():
            n = 1
            items = [1, 2]
            print(n, items)
        f()
    """)

    def driver(h):
        loc = yield from h.locals()
        yield h.req("setVariable", sid=loc["n"]["sid"], value="n + 41", frameId=0)
        assert h.body()["value"] == "42"
        yield h.req("variables", ref=loc["items"]["ref"])
        first = h.body()["items"][0]
        yield h.req("setVariable", sid=first["sid"], value="'x'", frameId=0)
        yield {"command": "continue"}

    host = h.debug(path, driver, breakpoints=[(path, 4)])
    assert host.output("stdout") == "42 ['x', 2]\n"


def test_conditional_hit_and_logpoint(h):
    path = h.write("main.py", """
        total = 0
        for i in range(10):
            total += i
        print(total)
    """)

    def driver(h):
        loc = yield from h.locals()
        assert loc["i"]["value"] == "7"
        yield {"command": "continue"}

    host = h.debug(path, driver, breakpoints=[(path, 3, {"condition": "i == 7"})])
    assert h.stops() == [("main.py", 3, "breakpoint")]

    h2 = type(h)(os.path.join(h.root))
    path = h2.write("main.py", open(path).read())

    def driver2(h):
        loc = yield from h.locals()
        assert loc["i"]["value"] == "4"
        yield {"command": "continue"}

    h2.debug(path, driver2, breakpoints=[(path, 3, {"hitCondition": "5"})])
    assert len(h2.stops()) == 1

    h3 = type(h)(os.path.join(h.root))
    host = h3.debug(path, None, breakpoints=[(path, 3, {"logMessage": "i={i} total={total}"})])
    assert h3.stops() == []
    assert "i=0 total=0\ni=1 total=0\ni=2 total=1\n" in host.output("stdout")
    assert host.output("stdout").endswith("45\n")


def test_hit_condition_parser():
    assert hit_condition_met("3", 3) and not hit_condition_met("3", 4)
    assert hit_condition_met(">= 3", 5) and not hit_condition_met(">3", 3)
    assert hit_condition_met("%2", 4) and not hit_condition_met("%2", 3)
    assert hit_condition_met("garbage", 1)


def test_breakpoint_moves_to_executable_line(h):
    path = h.write("main.py", """
        x = 1

        # a comment
        y = 2
        print(x + y)
    """)
    assert executable_lines(path) == {1, 4, 5}

    def driver(h):
        yield {"command": "continue"}

    host = h.debug(path, driver, breakpoints=[(path, 2)])
    assert host.of("breakpoints")[0]["breakpoints"] == [{"id": 0, "line": 4, "verified": True}]
    assert h.stops() == [("main.py", 4, "breakpoint")]


def test_uncaught_exception_post_mortem(h):
    path = h.write("main.py", """
        def boom(n):
            denominator = n - n
            return 1 / denominator

        boom(5)
    """)

    def driver(h):
        st = h.host.last("stopped")
        assert st["exception"] == {"type": "ZeroDivisionError", "message": "division by zero",
                                   "uncaught": True}
        loc = yield from h.locals()
        assert loc["denominator"]["value"] == "0"
        yield {"command": "continue"}

    host = h.debug(path, driver)
    assert h.stops() == [("main.py", 3, "exception")]
    assert host.last("finished")["status"] == "error"
    import re
    err = re.sub(r"\x1b\[[0-9;]*m", "", host.output("stderr"))
    assert "ZeroDivisionError" in err and "pypad_rt" not in err and 'main.py", line 5' in err


def test_raised_exception_breaks_once_and_caught_is_fine(h):
    path = h.write("main.py", """
        def risky():
            raise ValueError("nope")

        try:
            risky()
        except ValueError:
            print("handled")
    """)

    def driver(h):
        yield {"command": "continue"}

    host = h.debug(path, driver, breakRaised=True)
    assert h.stops() == [("main.py", 2, "exception")]
    assert host.output("stdout") == "handled\n"
    assert host.last("finished")["status"] == "ok"

    h2 = type(h)(h.root)
    h2.debug(path, None)  # default: only uncaught
    assert h2.stops() == []


def test_pause_and_async_breakpoints(h):
    path = h.write("main.py", """
        i = 0
        while i < 100000:
            i += 1
        print("done")
    """)
    h.host.async_queue.append({"command": "pause"})

    def driver(h):
        st = h.host.last("stopped")
        assert st["reason"] == "pause"
        yield h.req("setBreakpoints", breakpoints=[{"id": 9, "path": path, "line": 4}])
        yield {"command": "continue"}
        yield {"command": "continue"}

    host = h.debug(path, driver)
    assert [s[2] for s in h.stops()] == ["pause", "breakpoint"]
    assert host.output("stdout") == "done\n"


def test_terminate_while_paused_and_running(h):
    path = h.write("main.py", """
        try:
            while True:
                pass
        except Exception:
            print("should not catch")
        finally:
            print("cleanup")
    """)

    def driver(h):
        yield {"command": "terminate"}

    host = h.debug(path, driver, breakpoints=[(path, 3)])
    assert host.last("finished")["status"] == "terminated"
    assert host.output("stdout") == "cleanup\n"

    h2 = type(h)(h.root)
    h2.host.async_queue.append({"command": "terminate"})
    host = h2.debug(path, None)
    assert host.last("finished")["status"] == "terminated"


def test_run_to_cursor(h):
    path = h.write("main.py", PROGRAM)

    def driver(h):
        yield {"command": "runTo", "path": path, "line": 8}
        yield {"command": "continue"}

    h.debug(path, driver, breakpoints=[(path, 6)])
    assert [s[1] for s in h.stops()] == [6, 8]


def test_recursion_step_over(h):
    path = h.write("main.py", """
        def fact(n):
            if n <= 1:
                return 1
            sub = fact(n - 1)
            return n * sub

        print(fact(4))
    """)

    def driver(h):
        yield {"command": "next"}
        st = h.host.last("stopped")
        assert st["stack"][0]["line"] == 5 and len(st["stack"]) == 2
        loc = yield from h.locals()
        assert loc["sub"]["value"] == "6"
        yield {"command": "continue"}

    h.debug(path, driver, breakpoints=[(path, 4, {"condition": "n == 4"})])
    assert len(h.stops()) == 2


def test_generators_and_imports(h):
    h.write("helper.py", """
        def gen(n):
            for i in range(n):
                yield i * 2
    """)
    path = h.write("main.py", """
        from helper import gen
        out = []
        for v in gen(3):
            out.append(v)
        print(out)
    """)
    helper = os.path.join(h.root, "helper.py")

    def driver(h):
        for _ in range(3):
            yield {"command": "continue"}

    host = h.debug(path, driver, breakpoints=[(helper, 3)])
    assert h.stops() == [("helper.py", 3, "breakpoint")] * 3
    assert host.output("stdout") == "[0, 2, 4]\n"


def test_stdin(h):
    path = h.write("main.py", """
        name = input("Name? ")
        print("Hi", name)
    """)

    def driver(h):
        assert h.host.last("stdin")
        assert h.host.output("stdout") == "Name? "
        yield {"command": "stdin", "text": "Dana"}

    host = h.run(path, driver)
    assert host.output("stdout") == "Name? Hi Dana\n"


def test_syntax_error_and_exit(h):
    path = h.write("main.py", "def broken(:\n    pass\n")
    host = h.run(path)
    assert host.last("finished")["status"] == "error"
    assert "SyntaxError" in host.output("stderr")

    h2 = type(h)(h.root)
    path = h2.write("main.py", "import sys\nprint('a')\nsys.exit(3)\n")
    host = h2.run(path)
    assert host.last("finished")["status"] == "exit" and host.last("finished")["exitCode"] == 3


def test_repl(h):
    import json
    import sys

    s, host = h.session, h.host
    old = sys.stdout, sys.stderr, sys.stdin
    s.install_stdio()
    try:
        for src in ["x = 20", "x + 1", "def f():", "def f():\n    return x * 2\n", "f()", "1/0"]:
            s.dispatch(json.dumps({"command": "repl", "source": src}))
    finally:
        sys.stdout, sys.stderr, sys.stdin = old
    done = host.of("replDone")
    assert [d["more"] for d in done] == [False, False, True, False, False, False]
    assert host.output("stdout") == "21\n40\n"
    assert "ZeroDivisionError" in host.output("stderr")


def test_large_collections_page(h):
    path = h.write("main.py", """
        big = list(range(1000))
        d = {i: str(i) for i in range(250)}
        pass
    """)

    def driver(h):
        loc = yield from h.locals()
        assert loc["big"]["len"] == 1000
        yield h.req("variables", ref=loc["big"]["ref"])
        page = h.body()
        assert page["total"] == 1000 and len(page["items"]) == 100
        yield h.req("variables", ref=loc["big"]["ref"], start=950, count=100)
        assert [i["name"] for i in h.body()["items"]][-1] == "[999]"
        yield h.req("variables", ref=loc["d"]["ref"], start=200)
        assert len(h.body()["items"]) == 50
        yield {"command": "continue"}

    h.debug(path, driver, breakpoints=[(path, 3)])
    assert len(h.stops()) == 1


def test_lint(h):
    from pypad_rt.langservice import LanguageService

    ls = LanguageService(h.root)
    diags = ls.lint({"source": "def f(:\n  pass\n", "path": "x.py"})["diagnostics"]
    assert diags[0]["severity"] == "error" and diags[0]["line"] == 1


def test_import_closure(h):
    import json

    h.write("pkg/__init__.py", "")
    h.write("pkg/tools.py", "from . import extra\n")
    h.write("pkg/extra.py", "import json\nimport surely_not_installed_pkg\n")
    h.write("unused.py", "import numpy\n")
    main = h.write("main.py", "import os\nfrom pkg import tools\n")
    result = json.loads(h.session.import_closure(main))
    found = {os.path.relpath(p, h.root) for p in result["files"]}
    assert found == {"main.py", "pkg/__init__.py", "pkg/tools.py", "pkg/extra.py"}
    assert result["missing"] == ["surely_not_installed_pkg"]
