"""Completions, hover, go-to-definition (jedi), linting (pyflakes) and formatting (black)."""

from __future__ import annotations

import os

_KIND = {
    "module": "namespace", "class": "class", "instance": "variable", "function": "function",
    "param": "variable", "path": "text", "keyword": "keyword", "property": "property",
    "statement": "variable",
}


class LanguageService:
    def __init__(self, project_root: str):
        self.project_root = project_root
        self._project = None

    def _script(self, msg):
        import jedi

        if self._project is None:
            self._project = jedi.Project(self.project_root, load_unsafe_extensions=False)
        return jedi.Script(code=msg["source"], path=msg.get("path"), project=self._project)

    def complete(self, msg):
        script = self._script(msg)
        items = []
        for c in script.complete(msg["line"], msg["col"])[:200]:
            items.append({
                "label": c.name,
                "type": _KIND.get(c.type, "variable"),
                "prefix": c.get_completion_prefix_length(),
            })
        return {"items": items}

    def hover(self, msg):
        script = self._script(msg)
        names = script.help(msg["line"], msg["col"])
        for name in names:
            sigs = []
            try:
                sigs = [s.to_string() for s in name.get_signatures()]
            except Exception:
                pass
            doc = name.docstring(raw=True) or ""
            if sigs or doc:
                return {"signature": "\n".join(sigs[:3]), "doc": doc[:1500],
                        "kind": name.type, "name": name.full_name or name.name}
        return None

    def signature(self, msg):
        script = self._script(msg)
        sigs = script.get_signatures(msg["line"], msg["col"])
        if not sigs:
            return None
        sig = sigs[0]
        return {"label": sig.to_string(), "index": sig.index,
                "params": [p.to_string() for p in sig.params]}

    def definition(self, msg):
        script = self._script(msg)
        for name in script.goto(msg["line"], msg["col"], follow_imports=True):
            if name.module_path and name.line:
                return {"path": str(name.module_path), "line": name.line, "col": name.column or 0}
        return None

    def lint(self, msg):
        source = msg["source"]
        path = msg.get("path") or "<file>"
        out = []
        try:
            compile(source, path, "exec", dont_inherit=True)
        except SyntaxError as exc:
            out.append({
                "line": exc.lineno or 1, "col": max((exc.offset or 1) - 1, 0),
                "endLine": exc.end_lineno or exc.lineno or 1,
                "endCol": max((exc.end_offset or 0) - 1, 0),
                "message": f"SyntaxError: {exc.msg}", "severity": "error",
            })
            return {"diagnostics": out}
        except ValueError as exc:
            return {"diagnostics": [{"line": 1, "col": 0, "message": str(exc), "severity": "error"}]}
        try:
            from pyflakes import checker
            import ast
        except ImportError:
            return {"diagnostics": out}
        tree = ast.parse(source, filename=path)
        for m in sorted(checker.Checker(tree, filename=os.path.basename(path)).messages,
                        key=lambda m: (m.lineno, m.col)):
            name = type(m).__name__
            severity = "error" if name in ("UndefinedName", "UndefinedLocal", "UndefinedExport") \
                else "warning"
            out.append({"line": m.lineno, "col": m.col, "message": m.message % m.message_args,
                        "severity": severity, "code": name})
        return {"diagnostics": out}

    def format(self, msg):
        import black

        mode = black.Mode(line_length=int(msg.get("lineLength") or 88))
        try:
            return {"text": black.format_str(msg["source"], mode=mode)}
        except black.NothingChanged:
            return {"text": msg["source"]}
