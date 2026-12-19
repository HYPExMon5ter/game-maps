"""Names from an IL2CPP game's `global-metadata.dat` (metadata v29 to v31).

The game's code is compiled away, but its metadata keeps every class's name, fields and
methods, the values of its enums and the program's string literals. That is enough to name
the numbers in the game's assets (an item's `m_Type` 8 is `GearType.Tool`) and to see
whether a method or a console command is still in the game.
"""
from __future__ import annotations

import struct
from dataclasses import dataclass, field

SANITY = 0xFAB11BAF
# The header's (offset, size) pairs, in order.
SECTIONS = ["stringLiteral", "stringLiteralData", "string", "events", "properties", "methods", "parameterDefaultValues",
            "fieldDefaultValues", "fieldAndParameterDefaultValueData", "fieldMarshaledSizes", "parameters", "fields",
            "genericParameters", "genericParameterConstraints", "genericContainers", "nestedTypes", "interfaces",
            "vtableMethods", "interfaceOffsets", "typeDefinitions", "images", "assemblies"]
TYPE_SIZE = 88  # Il2CppTypeDefinition
FIELD_SIZE = 12  # Il2CppFieldDefinition: name, type, token
DEFAULT_SIZE = 12  # Il2CppFieldDefaultValue: field, type, data
ENUM_BIT = 1 << 1  # in a type's bitfield


@dataclass
class TypeDef:
    name: str
    namespace: str
    declaring: int  # the index of the type this one is nested in, -1 if none
    field_start: int
    field_count: int
    method_start: int
    method_count: int
    is_enum: bool
    fields: list[str] = field(default_factory=list)


class Metadata:
    def __init__(self, data: bytes):
        sanity, self.version = struct.unpack_from("<Ii", data, 0)
        if sanity != SANITY or not 29 <= self.version <= 31:
            raise ValueError(f"not IL2CPP metadata v29 to v31 (version {self.version})")
        self.data = data
        pairs = struct.unpack_from(f"<{2 * len(SECTIONS)}i", data, 8)
        self.sections = {name: (pairs[2 * i], pairs[2 * i + 1]) for i, name in enumerate(SECTIONS)}
        self.method_size = 36 if self.version >= 31 else 32
        self.types = self._types()

    @classmethod
    def open(cls, path: str) -> Metadata:
        with open(path, "rb") as f:
            return cls(f.read())

    def string(self, index: int) -> str:
        start = self.sections["string"][0] + index
        return self.data[start:self.data.index(b"\0", start)].decode("utf-8", "replace")

    def _types(self) -> list[TypeDef]:
        start, size = self.sections["typeDefinitions"]
        out = []
        for i in range(size // TYPE_SIZE):
            v = struct.unpack_from("<16i8H2I", self.data, start + i * TYPE_SIZE)
            name, namespace, declaring = v[0], v[1], v[3]
            out.append(TypeDef(self.string(name), self.string(namespace), declaring, v[8], v[18], v[9], v[16],
                               bool(v[24] & ENUM_BIT)))
        return out

    def field_name(self, index: int) -> str:
        start = self.sections["fields"][0] + index * FIELD_SIZE
        return self.string(struct.unpack_from("<i", self.data, start)[0])

    def method_name(self, index: int) -> str:
        start = self.sections["methods"][0] + index * self.method_size
        return self.string(struct.unpack_from("<i", self.data, start)[0])

    def find(self, name: str, namespace: str | None = None) -> list[TypeDef]:
        return [t for t in self.types if t.name == name and (namespace is None or t.namespace == namespace)]

    def methods(self, t: TypeDef) -> list[str]:
        return [self.method_name(t.method_start + i) for i in range(t.method_count)]

    def fields(self, t: TypeDef) -> list[str]:
        return [self.field_name(t.field_start + i) for i in range(t.field_count)]

    def _defaults(self) -> dict[int, int]:
        """Field index -> where its default value's data starts."""
        if not hasattr(self, "_default_index"):
            start, size = self.sections["fieldDefaultValues"]
            self._default_index = {}
            for i in range(size // DEFAULT_SIZE):
                fi, _, data = struct.unpack_from("<3i", self.data, start + i * DEFAULT_SIZE)
                self._default_index[fi] = data
        return self._default_index

    def enum(self, name: str, namespace: str | None = None) -> dict[int, str]:
        """An enum's values and names (for int-sized enums, the game's usual kind)."""
        found = [t for t in self.find(name, namespace) if t.is_enum]
        if len(found) != 1:
            raise KeyError(f"{len(found)} enums named {name}")
        t = found[0]
        defaults = self._defaults()
        base = self.sections["fieldAndParameterDefaultValueData"][0]
        out = {}
        for i in range(t.field_count):
            fi = t.field_start + i
            if fi in defaults:
                out[compressed_int(self.data, base + defaults[fi])] = self.field_name(fi)
        return out

    def literals(self) -> list[str]:
        """The program's string literals."""
        start, size = self.sections["stringLiteral"]
        data = self.sections["stringLiteralData"][0]
        out = []
        for i in range(size // 8):
            length, index = struct.unpack_from("<Ii", self.data, start + i * 8)
            out.append(self.data[data + index:data + index + length].decode("utf-8", "replace"))
        return out


def compressed_uint(data: bytes, at: int) -> tuple[int, int]:
    """IL2CPP's compressed unsigned int: the value and its length in bytes."""
    b = data[at]
    if b & 0x80 == 0:
        return b, 1
    if b & 0xC0 == 0x80:
        return ((b & 0x3F) << 8) | data[at + 1], 2
    if b & 0xE0 == 0xC0:
        return ((b & 0x1F) << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3], 4
    if b == 0xF0:
        return struct.unpack_from("<I", data, at + 1)[0], 5
    if b == 0xFE:
        return 0xFFFFFFFE, 1
    if b == 0xFF:
        return 0xFFFFFFFF, 1
    raise ValueError(f"bad compressed int at {at}")


def compressed_int(data: bytes, at: int) -> int:
    """IL2CPP's compressed signed int: the sign in the lowest bit."""
    u, _ = compressed_uint(data, at)
    if u == 0xFFFFFFFF:
        return -(2 ** 31)
    return -(u >> 1) - 1 if u & 1 else u >> 1
