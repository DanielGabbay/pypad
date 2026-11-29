"""A sys.settrace based debugger designed to block inside a Web Worker.

The debugger never returns to the event loop while the program is paused: it
calls ``session.pause_loop`` which blocks on the host channel until the UI
sends a resume command.
"""

from __future__ import annotations

import os
import re
import sys

CONTINUE, STEP_IN, STEP_OVER, STEP_OUT = "continue", "stepIn", "next", "stepOut"
RESUME_COMMANDS = {CONTINUE, STEP_IN, STEP_OVER, STEP_OUT, "runTo"}
_IGNORED_EXCEPTIONS = (StopIteration, StopAsyncIteration, GeneratorExit)
_HIT_RE = re.compile(r"^\s*(==|>=|<=|>|<|%)?\s*(\d+)\s*$")
_LOG_RE = re.compile(r"\{([^{}]+)\}")

RUNTIME_DIR = os.path.dirname(os.path.abspath(__file__))


class DebuggerExit(BaseException):
    """Raised inside the debuggee to unwind it when the user stops the session."""


class Breakpoint:
    __slots__ = (
        "id", "path", "line", "requested", "condition", "cond_code", "hit_condition",
        "log_message", "enabled", "hits", "temp", "verified",
    )

    def __init__(self, spec: dict):
        self.id = spec.get("id")
        self.path = spec["path"]
        self.requested = int(spec["line"])
        self.line = self.requested
        self.condition = (spec.get("condition") or "").strip() or None
        self.cond_code = None
        self.hit_condition = (spec.get("hitCondition") or "").strip() or None
        self.log_message = spec.get("logMessage") or None
        self.enabled = spec.get("enabled", True)
        self.hits = 0
        self.temp = bool(spec.get("temp"))
        self.verified = False


def hit_condition_met(expr: str, hits: int) -> bool:
    m = _HIT_RE.match(expr)
    if not m:
        return True
    op, num = m.group(1) or "==", int(m.group(2))
    if op == "==":
        return hits == num
    if op == ">=":
        return hits >= num
    if op == "<=":
        return hits <= num
    if op == ">":
        return hits > num
    if op == "<":
        return hits < num
    return num != 0 and hits % num == 0


def executable_lines(path: str) -> set[int] | None:
    """Line numbers in ``path`` that can actually trigger a 'line' trace event."""
    try:
        with open(path, "rb") as fh:
            code = compile(fh.read(), path, "exec", dont_inherit=True)
    except (OSError, SyntaxError, ValueError):
        return None
    lines: set[int] = set()
    stack = [code]
    while stack:
        co = stack.pop()
        for _start, _end, line in co.co_lines():
            if line:
                lines.add(line)
        for const in co.co_consts:
            if hasattr(const, "co_lines"):
                stack.append(const)
    return lines


class Debugger:
    def __init__(self, session, project_root: str):
        self.session = session
        self.project_root = project_root.rstrip("/") + "/"
        self.just_my_code = True
        self.break_raised = False
        self.break_uncaught = True
        self.stop_on_entry = False
        self.active = False
        self._bps: dict[str, dict[int, Breakpoint]] = {}
        self._hits_by_id: dict = {}
        self._traceable_cache: dict[str, bool] = {}
        self._reset()

    # -- configuration ----------------------------------------------------
    def configure(self, msg: dict):
        if "justMyCode" in msg:
            self.just_my_code = bool(msg["justMyCode"])
            self._traceable_cache.clear()
        if "breakRaised" in msg:
            self.break_raised = bool(msg["breakRaised"])
        if "breakUncaught" in msg:
            self.break_uncaught = bool(msg["breakUncaught"])
        if "stopOnEntry" in msg:
            self.stop_on_entry = bool(msg["stopOnEntry"])

    def set_breakpoints(self, specs: list[dict], notify: bool = True):
        old_hits = {bp.id: bp.hits for lines in self._bps.values() for bp in lines.values()}
        table: dict[str, dict[int, Breakpoint]] = {}
        report = []
        valid_cache: dict[str, set[int] | None] = {}
        for spec in specs:
            bp = Breakpoint(spec)
            bp.hits = old_hits.get(bp.id, 0)
            if bp.path not in valid_cache:
                valid_cache[bp.path] = executable_lines(bp.path)
            valid = valid_cache[bp.path]
            if valid is None:
                bp.verified = False
            elif bp.line in valid:
                bp.verified = True
            else:
                later = [ln for ln in valid if ln > bp.line]
                if later:
                    bp.line = min(later)
                    bp.verified = True
            if bp.condition:
                try:
                    bp.cond_code = compile(bp.condition, "<breakpoint condition>", "eval")
                except SyntaxError as exc:
                    self.session.write(
                        "stderr",
                        f"Breakpoint {os.path.basename(bp.path)}:{bp.requested}: "
                        f"invalid condition ({exc.msg})\n",
                    )
                    bp.condition = None
            table.setdefault(bp.path, {})[bp.line] = bp
            report.append({"id": bp.id, "line": bp.line, "verified": bp.verified})
        self._bps = table
        if notify:
            self.session.send({"event": "breakpoints", "breakpoints": report})

    # -- running ----------------------------------------------------------
    def _reset(self):
        self._mode = CONTINUE
        self._stop_frame = None
        self._pause_requested = False
        self._suspended = False
        self._tick = 0
        self._last_exc = None
        self._return_info = None
        self._frames: list[tuple] = []
        self._post_mortem_active = False

    def run(self, code, namespace: dict):
        self._reset()
        for lines in self._bps.values():
            for bp in lines.values():
                bp.hits = 0
        self._mode = STEP_IN if self.stop_on_entry else CONTINUE
        self.active = True
        sys.settrace(self._global_trace)
        try:
            try:
                exec(code, namespace)
            finally:
                sys.settrace(None)
        except (SystemExit, KeyboardInterrupt, DebuggerExit):
            raise
        except BaseException as exc:
            if self.break_uncaught:
                self._post_mortem(exc)
            raise
        finally:
            self.active = False
            self._frames = []
            self._stop_frame = None
            self._last_exc = None
            self._return_info = None

    def request_pause(self):
        self._pause_requested = True

    # -- trace functions --------------------------------------------------
    def _traceable(self, filename: str) -> bool:
        cached = self._traceable_cache.get(filename)
        if cached is None:
            if filename.startswith(self.project_root):
                cached = True
            elif self.just_my_code or filename.startswith("<") or filename.startswith(RUNTIME_DIR):
                cached = False
            else:
                cached = os.path.isabs(filename)
            self._traceable_cache[filename] = cached
        return cached

    def _global_trace(self, frame, event, arg):
        if self._suspended or event != "call":
            return None
        if not self._traceable(frame.f_code.co_filename):
            return None
        return self._local_trace

    def _local_trace(self, frame, event, arg):
        if self._suspended:
            return self._local_trace
        if event == "line":
            self._tick += 1
            if not (self._tick & 31):
                self.session.poll_async()
            reason = None
            lines = self._bps.get(frame.f_code.co_filename)
            if lines is not None:
                bp = lines.get(frame.f_lineno)
                if bp is not None and self._breakpoint_hit(bp, frame):
                    reason = "breakpoint"
            if reason is None:
                if self._pause_requested:
                    reason = "pause"
                elif self._mode == STEP_IN:
                    reason = "step"
                elif self._mode == STEP_OVER and frame is self._stop_frame:
                    reason = "step"
            if reason is not None:
                self._stop(frame, reason)
        elif event == "return":
            mode = self._mode
            if frame is self._stop_frame and (mode == STEP_OVER or mode == STEP_OUT):
                self._return_info = (frame.f_code.co_name, arg)
                caller = frame.f_back
                if caller is not None and self._traceable(caller.f_code.co_filename):
                    self._stop_frame = caller
                    self._mode = STEP_OVER
                else:
                    # Returning into library/runtime code: stop at the next user line.
                    self._stop_frame = None
                    self._mode = STEP_IN
            elif mode == STEP_IN:
                self._return_info = (frame.f_code.co_name, arg)
        elif event == "exception":
            if self.break_raised:
                value = arg[1]
                if value is not self._last_exc and not isinstance(value, _IGNORED_EXCEPTIONS):
                    self._last_exc = value
                    self._stop(frame, "exception", exc=value)
        return self._local_trace

    def _breakpoint_hit(self, bp: Breakpoint, frame) -> bool:
        if not bp.enabled:
            return False
        self._suspended = True
        try:
            if bp.cond_code is not None:
                try:
                    if not eval(bp.cond_code, frame.f_globals, frame.f_locals):
                        return False
                except Exception as exc:
                    self.session.write(
                        "stderr",
                        f"Breakpoint condition '{bp.condition}' failed: "
                        f"{type(exc).__name__}: {exc}\n",
                    )
            bp.hits += 1
            if bp.hit_condition and not hit_condition_met(bp.hit_condition, bp.hits):
                return False
            if bp.log_message:
                def interpolate(match):
                    try:
                        return str(eval(match.group(1), frame.f_globals, frame.f_locals))
                    except Exception as exc:
                        return f"<{type(exc).__name__}: {exc}>"

                self.session.write("stdout", _LOG_RE.sub(interpolate, bp.log_message) + "\n")
                return False
        finally:
            self._suspended = False
        if bp.temp:
            self._bps.get(bp.path, {}).pop(bp.line, None)
        return True

    # -- stopping ---------------------------------------------------------
    def _is_runtime(self, filename: str) -> bool:
        return filename.startswith(RUNTIME_DIR)

    def _frame_info(self, index: int, frame, lineno: int) -> dict:
        code = frame.f_code
        filename = code.co_filename
        return {
            "id": index,
            "name": getattr(code, "co_qualname", code.co_name),
            "path": filename,
            "line": lineno,
            "user": filename.startswith(self.project_root),
        }

    def _stop(self, frame, reason: str, exc=None):
        frames = []
        f = frame
        while f is not None:
            if self._is_runtime(f.f_code.co_filename):
                break
            frames.append((f, f.f_lineno))
            f = f.f_back
        self._enter_pause(frames, reason, exc)

    def _post_mortem(self, exc: BaseException):
        frames = []
        tb = exc.__traceback__
        while tb is not None:
            if not self._is_runtime(tb.tb_frame.f_code.co_filename):
                frames.append((tb.tb_frame, tb.tb_lineno))
            tb = tb.tb_next
        if not frames:
            return
        frames.reverse()
        self._post_mortem_active = True
        try:
            self._enter_pause(frames, "exception", exc, uncaught=True)
        finally:
            self._post_mortem_active = False

    def _enter_pause(self, frames, reason, exc=None, uncaught=False):
        self._pause_requested = False
        self._suspended = True
        self._frames = frames
        body = {
            "event": "stopped",
            "reason": reason,
            "stack": [self._frame_info(i, f, ln) for i, (f, ln) in enumerate(frames)],
        }
        if exc is not None:
            body["exception"] = {
                "type": type(exc).__name__,
                "message": str(exc),
                "uncaught": uncaught,
            }
        try:
            self.session.send(body)
            command, msg = self.session.pause_loop(self)
        finally:
            self._frames = []
            self._return_info = None
            self.session.inspector.reset()
            self._suspended = False
        self._apply_resume(command, msg, frames[0][0])

    def _apply_resume(self, command: str, msg: dict, top_frame):
        self._stop_frame = None
        if command == STEP_OVER:
            self._mode = STEP_OVER
            self._stop_frame = top_frame
        elif command == STEP_OUT:
            self._mode = STEP_OUT
            self._stop_frame = top_frame
        elif command == STEP_IN:
            self._mode = STEP_IN
        else:
            self._mode = CONTINUE
            if command == "runTo":
                spec = {"id": "__runto__", "path": msg["path"], "line": msg["line"], "temp": True}
                bp = Breakpoint(spec)
                valid = executable_lines(bp.path)
                if valid and bp.line not in valid:
                    later = [ln for ln in valid if ln > bp.line]
                    if later:
                        bp.line = min(later)
                existing = self._bps.setdefault(bp.path, {})
                existing.setdefault(bp.line, bp)

    # -- queries used by the session while paused -------------------------
    def frame(self, index):
        try:
            return self._frames[int(index or 0)][0]
        except (IndexError, ValueError, TypeError):
            return self._frames[0][0] if self._frames else None

    @property
    def return_info(self):
        return self._return_info
