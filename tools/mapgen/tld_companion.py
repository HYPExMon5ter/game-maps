"""Reading TLD-Companion's data out of its built bundle.

TLD-Companion (<https://github.com/XAHTEP-BNA/TLD-Companion>) ships only a built web app:
its data are JavaScript object literals inside `docs/app.js`. `literals` finds every literal
assigned to a name (`x={...}`, `x=[...]`) that is plain data (strings, numbers, `!0`,
`null`, objects and arrays: no code) and reads it as Python values, so
`tools/mapgen/tld_guide.py` can check it against the game's own files.
"""
from __future__ import annotations

import json
import re

_NAME_ASSIGN = re.compile(r"([A-Za-z_$][\w$]*)\s*=\s*(?=[\[{])")
_JSON_PARSE = re.compile(r"JSON\.parse\((?=[`'\"])")
_IDENT = re.compile(r"[A-Za-z_$][\w$]*")
_NUMBER = re.compile(r"-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?")
_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f", "v": "\v", "0": "\0"}


class NotData(Exception):
    pass


class _Reader:
    def __init__(self, text: str, at: int):
        self.s, self.i = text, at

    def space(self) -> None:
        s, i = self.s, self.i
        while i < len(s) and s[i] in " \t\r\n":
            i += 1
        self.i = i

    def value(self):
        self.space()
        s, i = self.s, self.i
        if i >= len(s):
            raise NotData
        c = s[i]
        if c == "{":
            return self.obj()
        if c == "[":
            return self.arr()
        if c in "\"'`":
            return self.string()
        if s.startswith("!0", i):
            self.i += 2
            return True
        if s.startswith("!1", i):
            self.i += 2
            return False
        if s.startswith("void 0", i):
            self.i += 6
            return None
        m = _NUMBER.match(s, i)
        if m:
            self.i = m.end()
            text = m.group()
            return float(text) if any(ch in text for ch in ".eE") else int(text)
        m = _IDENT.match(s, i)
        if m and m.group() in ("null", "true", "false"):
            self.i = m.end()
            return {"null": None, "true": True, "false": False}[m.group()]
        raise NotData

    def string(self) -> str:
        s, quote = self.s, self.s[self.i]
        i, out = self.i + 1, []
        while True:
            j = i
            while j < len(s) and s[j] != quote and s[j] != "\\" and not (quote == "`" and s[j] == "$" and s.startswith("${", j)):
                j += 1
            if j >= len(s):
                raise NotData
            out.append(s[i:j])
            c = s[j]
            if c == quote:
                self.i = j + 1
                return "".join(out)
            if c == "$":  # a template with code in it
                raise NotData
            e = s[j + 1]
            if e == "u":
                if s[j + 2] == "{":
                    end = s.index("}", j)
                    out.append(chr(int(s[j + 3:end], 16)))
                    i = end + 1
                else:
                    out.append(chr(int(s[j + 2:j + 6], 16)))
                    i = j + 6
            elif e == "x":
                out.append(chr(int(s[j + 2:j + 4], 16)))
                i = j + 4
            elif e == "\n":
                i = j + 2
            else:
                out.append(_ESCAPES.get(e, e))
                i = j + 2

    def key(self) -> str:
        self.space()
        s, i = self.s, self.i
        if s[i] in "\"'`":
            return self.string()
        m = _IDENT.match(s, i) or _NUMBER.match(s, i)
        if not m:
            raise NotData
        self.i = m.end()
        return m.group()

    def expect(self, c: str) -> None:
        self.space()
        if self.s[self.i] != c:
            raise NotData
        self.i += 1

    def obj(self) -> dict:
        self.i += 1
        out = {}
        while True:
            self.space()
            if self.s[self.i] == "}":
                self.i += 1
                return out
            k = self.key()
            self.expect(":")
            out[k] = self.value()
            self.space()
            if self.s[self.i] == ",":
                self.i += 1
            elif self.s[self.i] != "}":
                raise NotData

    def arr(self) -> list:
        self.i += 1
        out = []
        while True:
            self.space()
            if self.s[self.i] == "]":
                self.i += 1
                return out
            out.append(self.value())
            self.space()
            if self.s[self.i] == ",":
                self.i += 1
            elif self.s[self.i] != "]":
                raise NotData


def parse(text: str, at: int = 0):
    """The literal starting at `at` and where it ends."""
    r = _Reader(text, at)
    try:
        v = r.value()
    except (IndexError, ValueError) as e:
        raise NotData from e
    return v, r.i


def literals(text: str, min_size: int = 2000) -> list[tuple[str, object]]:
    """(name, value) of every data literal of at least `min_size` characters assigned to a name,
    and of every `JSON.parse` of a string (named `JSON`)."""
    out = []
    end = 0
    for m in _NAME_ASSIGN.finditer(text):
        if m.end() < end:
            continue
        try:
            value, stop = parse(text, m.end())
        except NotData:
            continue
        if stop - m.end() >= min_size:
            out.append((m.group(1), value))
            end = stop
    for m in _JSON_PARSE.finditer(text):
        try:
            source, stop = parse(text, m.end())
            value = json.loads(source)
        except (NotData, json.JSONDecodeError):
            continue
        if stop - m.end() >= min_size:
            out.append(("JSON", value))
    return out
