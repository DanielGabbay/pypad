"""Command dispatcher: runs programs, drives the debugger, REPL and stdio."""

from __future__ import annotations

import builtins
import codeop
import importlib
import io
import json
import linecache
import os
import sys
import time
import traceback
import types

from .debugger import RESUME_COMMANDS, RUNTIME_DIR, Debugger, DebuggerExit
from .inspector import Inspector, safe_repr

FLUSH_CHARS = 8192
FLUSH_SECONDS = 0.04
CURRENT = None


class _OutStream(io.TextIOBase):
    def __init__(self, session, name):
        self._session = session
        self._name = name

    encoding = "utf-8"
    errors = "replace"

    def writable(self):
        return True

    def isatty(self):
        return True  # enables colour output in tracebacks and many libraries

    def write(self, text):
        if not isinstance(text, str):
            raise TypeError(f"write() argument must be str, not {type(text).__name__}")
        if text:
            self._session.write(self._name, text)
        return len(text)

    def flush(self):
        self._session.flush()


class _InStream(io.TextIOBase):
    def __init__(self, session):
        self._session = session

    encoding = "utf-8"

    def readable(self):
        return True

    def isatty(self):
        return False

    def readline(self, size=-1):
        return self._session.read_line()

    def read(self, size=-1):
        if size is not None and size >= 0:
            return self.readline()
        chunks = []
        while True:
            line = self.readline()
            if not line:
                break
            chunks.append(line)
        return "".join(chunks)


class Session:
    def __init__(self, host, project_root="/project"):
        self.host = host
        self.project_root = project_root.rstrip("/")
        self.inspector = Inspector()
        self.debugger = Debugger(self, self.project_root)
        self.main_ns: dict | None = None
        self._out: list[list] = []
        self._out_size = 0
        self._last_flush = time.monotonic()
        self._running = False
        self._lang = None
        self.stdout = _OutStream(self, "stdout")
        self.stderr = _OutStream(self, "stderr")
        self.stdin = _InStream(self)
        global CURRENT
        CURRENT = self

    def install_stdio(self):
        sys.stdout, sys.stderr, sys.stdin = self.stdout, self.stderr, self.stdin
        os.environ.setdefault("MPLBACKEND", "module://pypad_rt.mpl_backend")
        os.environ.setdefault("FORCE_COLOR", "1")

    # -- host channel -----------------------------------------------------
    def send(self, obj: dict):
        self.host.send(json.dumps(obj, default=_json_default))

    def _wait(self) -> dict:
        return json.loads(self.host.wait())

    def poll_async(self):
        """Handle commands that arrive while user code is running."""
        while True:
            raw = self.host.poll()
            if not raw:
                return
            self._handle_async(json.loads(raw))

    def _handle_async(self, msg: dict):
        cmd = msg.get("command")
        if cmd == "terminate":
            raise DebuggerExit()
        if cmd == "pause":
            self.debugger.request_pause()
        elif cmd == "setBreakpoints":
            self.debugger.set_breakpoints(msg.get("breakpoints", []))
        elif cmd == "configure":
            self.debugger.configure(msg)

    # -- stdio ------------------------------------------------------------
    def write(self, stream: str, text: str):
        out = self._out
        if out and out[-1][0] == stream:
            out[-1][1] += text
        else:
            out.append([stream, text])
        self._out_size += len(text)
        if self._out_size >= FLUSH_CHARS or time.monotonic() - self._last_flush > FLUSH_SECONDS:
            self.flush()

    def flush(self):
        if self._out:
            chunks, self._out, self._out_size = self._out, [], 0
            self.send({"event": "output", "chunks": chunks})
        self._last_flush = time.monotonic()

    def read_line(self) -> str:
        self.flush()
        self.send({"event": "stdin"})
        while True:
            msg = self._wait()
            if msg.get("command") == "stdin":
                text = msg.get("text")
                return "" if text is None else text + "\n"
            if msg.get("command") == "terminate" and not self.debugger.active:
                raise KeyboardInterrupt
            self._handle_async(msg)

    # -- paused loop ------------------------------------------------------
    def pause_loop(self, dbg: Debugger):
        self.flush()
        while True:
            msg = self._wait()
            cmd = msg.get("command")
            if cmd in RESUME_COMMANDS:
                self.send({"event": "continued"})
                return cmd, msg
            if cmd == "terminate":
                raise DebuggerExit()
            try:
                body = self._paused_request(cmd, msg, dbg)
            except BaseException as exc:
                if isinstance(exc, (DebuggerExit, KeyboardInterrupt)):
                    raise
                self.flush()
                self._respond(msg, False, f"{type(exc).__name__}: {exc}")
            else:
                self.flush()
                self._respond(msg, True, body)

    def _respond(self, msg, ok, body):
        if "reqId" in msg:
            self.send({"event": "response", "reqId": msg["reqId"], "ok": ok, "body": body})

    def _paused_request(self, cmd, msg, dbg: Debugger):
        if cmd == "scopes":
            fid = int(msg.get("frameId") or 0)
            return self.inspector.scopes(dbg.frame(fid), dbg.return_info if fid == 0 else None)
        if cmd == "variables":
            return self.inspector.children(msg["ref"], msg.get("start", 0), msg.get("count", 100))
        if cmd == "evaluate":
            return self._evaluate(dbg.frame(msg.get("frameId")), msg["expr"], msg.get("context"))
        if cmd == "setVariable":
            frame = dbg.frame(msg.get("frameId"))
            value = eval(msg["value"], frame.f_globals, frame.f_locals)
            self.inspector.set_value(msg["sid"], value)
            return self.inspector.describe(msg.get("name", ""), value)
        if cmd == "source":
            # linecache understands sources inside the zipped standard library.
            path = msg["path"]
            lines = []
            for frame, _line in dbg._frames:
                if frame.f_code.co_filename == path:
                    lines = linecache.getlines(path, frame.f_globals)
                    break
            lines = lines or linecache.getlines(path)
            if not lines:
                raise FileNotFoundError(path)
            return {"text": "".join(lines)}
        if cmd in ("setBreakpoints", "configure", "pause"):
            self._handle_async(msg)
            return None
        if cmd in ("complete", "hover", "signature", "definition"):
            return self._language(cmd, msg)
        return None

    def _evaluate(self, frame, expr: str, context):
        if frame is None:
            globs, locs = self._repl_namespace(), None
        else:
            globs, locs = frame.f_globals, frame.f_locals
        try:
            code = compile(expr, "<debug console>", "eval")
        except SyntaxError:
            if context != "repl":
                raise
            code = compile(expr, "<debug console>", "exec")
            exec(code, globs, locs) if locs is not None else exec(code, globs)
            return {"result": None}
        value = eval(code, globs, locs) if locs is not None else eval(code, globs)
        return {"result": self.inspector.describe(expr, value, eval_name=f"({expr})")}

    # -- idle commands ----------------------------------------------------
    def dispatch(self, raw: str):
        msg = json.loads(raw)
        cmd = msg.get("command")
        try:
            if cmd == "run":
                self._run(msg)
            elif cmd == "repl":
                self._repl(msg)
            elif cmd == "resetRepl":
                self.main_ns = None
            elif cmd in ("complete", "hover", "signature", "definition", "lint", "format"):
                try:
                    self._respond(msg, True, self._language(cmd, msg))
                except Exception as exc:
                    self._respond(msg, False, f"{type(exc).__name__}: {exc}")
            elif cmd == "evaluate":
                try:
                    self._respond(msg, True, self._evaluate(None, msg["expr"], msg.get("context")))
                except Exception as exc:
                    self._respond(msg, False, f"{type(exc).__name__}: {exc}")
        finally:
            self.flush()

    def import_closure(self, path: str) -> str:
        """Project files reachable from ``path`` through imports, as JSON.

        ``missing`` lists imported top-level modules that are not installed yet,
        so the host only goes looking for packages when there is something to load.
        """
        import ast
        import importlib.util

        root = self.project_root
        seen, todo, external = [], [path], set()
        while todo:
            current = todo.pop()
            if current in seen or not os.path.isfile(current):
                continue
            seen.append(current)
            try:
                with open(current, encoding="utf-8") as fh:
                    tree = ast.parse(fh.read())
            except (SyntaxError, ValueError, OSError):
                continue
            bases = [os.path.dirname(current), root]
            for node in ast.walk(tree):
                names = []
                if isinstance(node, ast.Import):
                    names = [a.name for a in node.names]
                elif isinstance(node, ast.ImportFrom):
                    prefix = node.module or ""
                    names = [prefix] + [f"{prefix}.{a.name}" if prefix else a.name for a in node.names]
                    if node.level:
                        base = os.path.dirname(current)
                        for _ in range(node.level - 1):
                            base = os.path.dirname(base)
                        bases = [base, *bases]
                for name in names:
                    rel = name.replace(".", "/")
                    local = False
                    for base in bases:
                        for cand in (f"{base}/{rel}.py", f"{base}/{rel}/__init__.py"):
                            if cand.startswith(root + "/") and os.path.isfile(cand):
                                todo.append(cand)
                                local = True
                    if not local and name and not getattr(node, "level", 0):
                        external.add(name.split(".")[0])
        missing = []
        for top in sorted(external):
            if top in sys.modules:
                continue
            try:
                if importlib.util.find_spec(top) is None:
                    missing.append(top)
            except (ImportError, ValueError):
                missing.append(top)
        return json.dumps({"files": seen, "missing": missing})

    def _language(self, cmd, msg):
        if self._lang is None:
            from . import langservice

            self._lang = langservice.LanguageService(self.project_root)
        return getattr(self._lang, cmd)(msg)

    def _prepare(self, path: str, argv):
        root = self.project_root
        prefix = root + "/"
        for name, mod in list(sys.modules.items()):
            origin = getattr(mod, "__file__", None)
            if isinstance(origin, str) and origin.startswith(prefix):
                del sys.modules[name]
        importlib.invalidate_caches()
        linecache.clearcache()
        script_dir = os.path.dirname(path) or root
        sys.path[:] = [p for p in sys.path if not (p == root or p.startswith(prefix))]
        sys.path.insert(0, script_dir)
        if script_dir != root:
            sys.path.insert(1, root)
        try:
            os.chdir(script_dir)
        except OSError:
            pass
        sys.argv = [path, *(argv or [])]
        _close_figures()

    def _run(self, msg: dict):
        path = msg["path"]
        debug = msg.get("mode") == "debug"
        self._prepare(path, msg.get("argv"))
        module = types.ModuleType("__main__")
        module.__file__ = path
        module.__builtins__ = builtins
        sys.modules["__main__"] = module
        namespace = module.__dict__
        status, exit_code = "ok", 0
        started = time.perf_counter()
        try:
            with open(path, encoding="utf-8") as fh:
                source = fh.read()
            code = compile(source, path, "exec", dont_inherit=True)
            if debug:
                self.debugger.configure(msg)
                self.debugger.set_breakpoints(msg.get("breakpoints", []))
                self.send({"event": "started", "mode": "debug"})
                self.debugger.run(code, namespace)
            else:
                self.send({"event": "started", "mode": "run"})
                exec(code, namespace)
            _show_figures()
        except SystemExit as exc:
            status = "exit"
            if exc.code is None:
                exit_code = 0
            elif isinstance(exc.code, int):
                exit_code = exc.code
            else:
                self.write("stderr", f"{exc.code}\n")
                exit_code = 1
        except KeyboardInterrupt:
            status = "interrupted"
        except DebuggerExit:
            status = "terminated"
        except BaseException as exc:
            status = "error"
            self.write("stderr", format_exception(exc))
        finally:
            sys.settrace(None)
            self.main_ns = namespace
            elapsed = time.perf_counter() - started
            self.flush()
            self.send({"event": "finished", "status": status, "exitCode": exit_code,
                       "elapsed": elapsed})

    def _repl_namespace(self) -> dict:
        if self.main_ns is None:
            module = types.ModuleType("__main__")
            module.__builtins__ = builtins
            sys.modules["__main__"] = module
            self.main_ns = module.__dict__
            if self.project_root not in sys.path:
                sys.path.insert(0, self.project_root)
        return self.main_ns

    def _repl(self, msg: dict):
        source = msg["source"]
        namespace = self._repl_namespace()
        more = False
        status = "ok"
        try:
            try:
                code = codeop.compile_command(source, "<console>", "single")
            except SyntaxError:
                # Pasted multi-statement blocks are not valid in 'single' mode.
                code = compile(source, "<console>", "exec")
            if code is None:
                more = True
            else:
                old_hook = sys.displayhook
                sys.displayhook = self._displayhook
                try:
                    exec(code, namespace)
                finally:
                    sys.displayhook = old_hook
                _show_figures()
        except SystemExit:
            pass
        except KeyboardInterrupt:
            status = "interrupted"
            self.write("stderr", "KeyboardInterrupt\n")
        except BaseException as exc:
            status = "error"
            self.write("stderr", format_exception(exc))
        self.flush()
        self.send({"event": "replDone", "more": more, "status": status})

    def _displayhook(self, value):
        if value is None:
            return
        builtins._ = value
        try:
            text = repr(value)
        except BaseException as exc:
            text = f"<repr failed: {type(exc).__name__}: {exc}>"
        self.write("stdout", text + "\n")


def format_exception(exc: BaseException) -> str:
    tb = exc.__traceback__
    trimmed = tb
    while trimmed is not None and trimmed.tb_frame.f_code.co_filename.startswith(RUNTIME_DIR):
        trimmed = trimmed.tb_next
    if trimmed is None and not isinstance(exc, SyntaxError):
        trimmed = tb
    te = traceback.TracebackException(type(exc), exc, trimmed)
    try:
        return "".join(te.format(colorize=True))
    except TypeError:
        return "".join(te.format())


def _show_figures():
    if "matplotlib.pyplot" in sys.modules:
        try:
            from . import mpl_backend

            mpl_backend.show_all()
        except Exception:
            pass


def _close_figures():
    if "matplotlib.pyplot" in sys.modules:
        try:
            sys.modules["matplotlib.pyplot"].close("all")
        except Exception:
            pass


def _json_default(obj):
    return safe_repr(obj)
