"""Lazy, reference-based variable inspection (modelled on DAP variablesReference)."""

from __future__ import annotations

import itertools
import reprlib
import types

PAGE = 100
_LEAF_TYPES = (int, float, complex, bool, str, bytes, bytearray, type(None), type(Ellipsis), range)
_FUNC_TYPES = (
    types.FunctionType,
    types.BuiltinFunctionType,
    types.MethodType,
    types.MethodDescriptorType,
    types.WrapperDescriptorType,
)


class _Repr(reprlib.Repr):
    def __init__(self):
        super().__init__()
        self.maxlevel = 3
        self.maxlist = self.maxtuple = self.maxset = self.maxfrozenset = 12
        self.maxdict = 8
        self.maxdeque = self.maxarray = 12
        self.maxstring = 160
        self.maxlong = 80
        self.maxother = 200


_repr = _Repr()


def safe_repr(obj, limit: int = 240) -> str:
    try:
        text = _repr.repr(obj)
    except BaseException as exc:  # repr() of user objects may raise anything
        text = f"<repr failed: {type(exc).__name__}: {exc}>"
    if len(text) > limit:
        text = text[: limit - 1] + "…"
    return text


def type_name(obj) -> str:
    tp = type(obj)
    mod = getattr(tp, "__module__", "")
    name = getattr(tp, "__qualname__", tp.__name__)
    if mod in ("builtins", "__main__", "", None):
        return name
    return f"{mod}.{name}"


def _module_of(obj) -> str:
    return (getattr(type(obj), "__module__", "") or "").split(".")[0]


def _is_simple_key(key) -> bool:
    return isinstance(key, (str, int, float, bool, bytes, type(None)))


class Inspector:
    """Hands out integer references for expandable objects while the debugger is paused."""

    def __init__(self):
        self.reset()

    def reset(self):
        self._refs: dict[int, tuple] = {}
        self._setters: dict[int, tuple] = {}
        self._next = itertools.count(1)

    # -- public API -------------------------------------------------------
    def scopes(self, frame, return_info=None):
        is_module = frame.f_locals is frame.f_globals
        out = []
        if not is_module:
            ref = self._new_ref(("scope", frame, "local", return_info))
            out.append({"name": "Locals", "ref": ref, "expanded": True})
            return_info = None
        ref = self._new_ref(("scope", frame, "global", return_info))
        out.append({"name": "Globals", "ref": ref, "expanded": is_module})
        return out

    def describe(self, name, obj, setter=None, eval_name=None):
        item = {
            "name": str(name),
            "value": safe_repr(obj),
            "type": type_name(obj),
            "ref": self._new_ref(("obj", obj, eval_name)) if self._expandable(obj) else 0,
        }
        if eval_name:
            item["evalName"] = eval_name
        if setter is not None:
            sid = next(self._next)
            self._setters[sid] = setter
            item["sid"] = sid
        try:
            if hasattr(obj, "__len__") and not isinstance(obj, (str, bytes, bytearray, type)):
                item["len"] = len(obj)
        except BaseException:
            pass
        return item

    def children(self, ref: int, start: int = 0, count: int = PAGE):
        entry = self._refs.get(ref)
        if entry is None:
            return {"items": [], "total": 0}
        kind = entry[0]
        if kind == "scope":
            pairs = self._scope_items(entry[1], entry[2], entry[3])
        elif kind == "group":
            pairs = entry[1]
        else:
            pairs = self._object_items(entry[1], entry[2])
        total = None
        if isinstance(pairs, tuple):  # (lazy generator factory, total)
            factory, total = pairs
            chunk = list(itertools.islice(factory(start), count))
        else:
            total = len(pairs)
            chunk = pairs[start : start + count]
        items = []
        for name, value, setter, eval_name in chunk:
            if isinstance(value, _Group):
                gref = self._new_ref(("group", value.items))
                items.append({"name": name, "value": "", "type": "", "ref": gref, "group": True})
            else:
                items.append(self.describe(name, value, setter, eval_name))
        return {"items": items, "total": total, "start": start}

    def set_value(self, sid: int, value):
        setter = self._setters.get(sid)
        if setter is None:
            raise KeyError("variable is no longer available")
        kind, target, key = setter
        if kind == "local":
            target.f_locals[key] = value
        elif kind == "global":
            target.f_globals[key] = value
        elif kind == "item":
            target[key] = value
        elif kind == "attr":
            setattr(target, key, value)
        else:
            raise ValueError(f"cannot assign to this variable ({kind})")
        return setter

    # -- internals --------------------------------------------------------
    def _new_ref(self, entry) -> int:
        ref = next(self._next)
        self._refs[ref] = entry
        return ref

    @staticmethod
    def _expandable(obj) -> bool:
        if isinstance(obj, _LEAF_TYPES) or isinstance(obj, _FUNC_TYPES):
            return False
        if isinstance(obj, (list, tuple, dict, set, frozenset)):
            return len(obj) > 0
        return True

    def _scope_items(self, frame, which, return_info):
        mapping = frame.f_locals if which == "local" else frame.f_globals
        kind = "local" if which == "local" else "global"
        plain, funcs, classes, modules, special = [], [], [], [], []
        for name in sorted(mapping.keys(), key=str):
            try:
                value = mapping[name]
            except KeyError:
                continue
            row = (name, value, (kind, frame, name), name if str(name).isidentifier() else None)
            sname = str(name)
            if sname.startswith("__") and sname.endswith("__"):
                special.append(row)
            elif isinstance(value, types.ModuleType):
                modules.append(row)
            elif isinstance(value, type):
                classes.append(row)
            elif isinstance(value, _FUNC_TYPES):
                funcs.append(row)
            else:
                plain.append(row)
        out = []
        if return_info is not None:
            out.append((f"(return) {return_info[0]}", return_info[1], None, None))
        out.extend(plain)
        for label, rows in (
            ("Functions", funcs),
            ("Classes", classes),
            ("Modules", modules),
            ("Special", special),
        ):
            if rows:
                out.append((label, _Group(rows), None, None))
        return out

    def _object_items(self, obj, base):
        def sub(suffix):
            return f"{base}{suffix}" if base else None

        if isinstance(obj, dict):
            def gen(start):
                for key, value in itertools.islice(obj.items(), start, None):
                    simple = _is_simple_key(key)
                    yield (
                        safe_repr(key, 80),
                        value,
                        ("item", obj, key),
                        sub(f"[{key!r}]") if simple else None,
                    )

            return gen, len(obj)

        if isinstance(obj, (list, tuple)):
            settable = isinstance(obj, list)

            def gen(start):
                for i in range(start, len(obj)):
                    yield (f"[{i}]", obj[i], ("item", obj, i) if settable else None, sub(f"[{i}]"))

            return gen, len(obj)

        if isinstance(obj, (set, frozenset)):
            def gen(start):
                for i, value in enumerate(itertools.islice(obj, start, None), start):
                    yield (f"{{{i}}}", value, None, None)

            return gen, len(obj)

        rows = []
        mod = _module_of(obj)
        tname = type(obj).__name__
        if mod == "numpy" and tname == "ndarray":
            for attr in ("shape", "dtype", "size", "ndim"):
                rows.append((attr, getattr(obj, attr, None), None, sub(f".{attr}")))
            return self._with_sequence(rows, obj, base)
        if mod == "pandas" and tname == "DataFrame":
            for attr in ("shape", "dtypes", "index"):
                rows.append((attr, getattr(obj, attr, None), None, sub(f".{attr}")))
            try:
                for col in list(obj.columns)[:200]:
                    rows.append((safe_repr(col, 60), obj[col], None, sub(f"[{col!r}]")))
            except BaseException:
                pass
            return rows
        if mod == "pandas" and tname == "Series":
            for attr in ("shape", "dtype", "name", "index"):
                rows.append((attr, getattr(obj, attr, None), None, sub(f".{attr}")))
            try:
                values = obj.iloc
                n = len(obj)

                def gen(start, rows=rows, values=values, n=n):
                    yield from rows[start:]
                    for i in range(max(0, start - len(rows)), n):
                        yield (f"[{i}]", values[i], None, sub(f".iloc[{i}]"))

                return gen, len(rows) + n
            except BaseException:
                return rows

        if isinstance(obj, (type, types.ModuleType)):
            ns = getattr(obj, "__dict__", {})
            for name in sorted(ns, key=str):
                sname = str(name)
                if sname.startswith("__") and sname.endswith("__"):
                    continue
                rows.append((sname, ns[name], None, sub(f".{sname}")))
            return rows[:2000]

        seen = set()
        inst = getattr(obj, "__dict__", None)
        if isinstance(inst, dict):
            for name in inst:
                sname = str(name)
                seen.add(sname)
                rows.append((sname, inst[name], ("attr", obj, sname), sub(f".{sname}")))
        for klass in type(obj).__mro__:
            slots = klass.__dict__.get("__slots__", ())
            if isinstance(slots, str):
                slots = (slots,)
            for name in slots:
                if name in seen or name in ("__dict__", "__weakref__"):
                    continue
                seen.add(name)
                try:
                    rows.append((name, getattr(obj, name), ("attr", obj, name), sub(f".{name}")))
                except AttributeError:
                    pass
        # Read-only properties are cheap to show and often the most useful part.
        for klass in type(obj).__mro__:
            for name, member in klass.__dict__.items():
                if isinstance(member, property) and name not in seen and not name.startswith("_"):
                    seen.add(name)
                    try:
                        rows.append((name, getattr(obj, name), None, sub(f".{name}")))
                    except BaseException as exc:
                        rows.append((name, _Failed(exc), None, None))
        if not rows and inst is None:
            for name in dir(obj):
                if name.startswith("_"):
                    continue
                try:
                    value = getattr(obj, name)
                except BaseException:
                    continue
                if isinstance(value, _FUNC_TYPES) or callable(value):
                    continue
                rows.append((name, value, None, sub(f".{name}")))
        if hasattr(obj, "__len__") and hasattr(obj, "__getitem__") and not isinstance(inst, dict):
            return self._with_sequence(rows, obj, base)
        return rows

    @staticmethod
    def _with_sequence(rows, obj, base):
        try:
            n = len(obj)
            obj[0] if n else None
        except BaseException:
            return rows

        def gen(start):
            yield from rows[start:]
            for i in range(max(0, start - len(rows)), n):
                try:
                    yield (f"[{i}]", obj[i], None, f"{base}[{i}]" if base else None)
                except BaseException:
                    return

        return gen, len(rows) + n


class _Group:
    def __init__(self, items):
        self.items = items


class _Failed:
    def __init__(self, exc):
        self._text = f"<{type(exc).__name__}: {exc}>"

    def __repr__(self):
        return self._text
