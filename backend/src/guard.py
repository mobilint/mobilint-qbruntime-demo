"""Checks the code a visitor submits before it is executed.

1. Slot diff: every line that is not an edit slot must match the stripped template (`locked_line`).
2. AST whitelist over the whole file (`forbidden_code`): only the listed imports, no file / process / network
   primitives, `os` limited to reading the environment.
"""
import ast
from dataclasses import dataclass
from typing import Iterable, List, Optional, Sequence

ALLOWED_IMPORTS = {
    "transformers", "transformers_mblt", "mblt_vision", "openai", "torch", "PIL", "numpy", "cv2",
    "time", "sys", "json", "os",
}
# `os` is allowed only for these attribute chains (read access).
ALLOWED_OS_ATTRS = {"environ", "getenv"}
ALLOWED_OS_ENVIRON_ATTRS = {"get", "items", "keys", "values"}
FORBIDDEN_NAMES = {
    "open", "exec", "eval", "compile", "__import__", "subprocess", "socket", "shutil", "pathlib", "importlib",
    "globals", "locals", "vars", "getattr", "setattr", "delattr", "breakpoint", "input", "__builtins__", "builtins",
    "memoryview", "exit", "quit",
}
# sys stays read-only diagnostics (sys.argv, sys.stdout.flush); the import machinery is off limits.
FORBIDDEN_SYS_ATTRS = {"modules", "path", "meta_path", "path_hooks", "settrace", "setprofile", "_getframe"}


@dataclass
class GuardResult:
    ok: bool
    reason: Optional[str] = None  # "locked_line" | "forbidden_code"
    detail: Optional[str] = None


def _lines(text: str) -> List[str]:
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    while lines and lines[-1] == "":
        lines.pop()
    return lines


def check_locked_lines(template: str, submitted: str, edit_lines: Iterable[dict]) -> GuardResult:
    """Every non-slot line of `submitted` must equal the template line (trailing whitespace ignored)."""
    slots = {entry["line"] for entry in edit_lines}
    expected = _lines(template)
    actual = _lines(submitted)
    if len(actual) != len(expected):
        return GuardResult(False, "locked_line", f"the file must keep its {len(expected)} lines (got {len(actual)})")
    for number, (want, got) in enumerate(zip(expected, actual), start=1):
        if number in slots:
            continue
        if want != got:
            return GuardResult(False, "locked_line", f"line {number} is read-only")
    return GuardResult(True)


def _root_module(name: str) -> str:
    return name.split(".", 1)[0]


def _attr_chain(node: ast.AST) -> Optional[List[str]]:
    """['os', 'environ', 'get'] for os.environ.get; None when the chain does not start at a plain name."""
    parts: List[str] = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
        return parts[::-1]
    return None


def _forbidden(lineno: int, what: str) -> GuardResult:
    return GuardResult(False, "forbidden_code", f"line {lineno}: {what} is not allowed")


def check_ast(code: str) -> GuardResult:
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        return GuardResult(False, "forbidden_code", f"syntax error on line {exc.lineno}: {exc.msg}")

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if _root_module(alias.name) not in ALLOWED_IMPORTS:
                    return _forbidden(node.lineno, f"import {alias.name}")
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if node.level or _root_module(module) not in ALLOWED_IMPORTS:
                return _forbidden(node.lineno, f"from {module or '.'} import")
            if module == "os":
                bad = [a.name for a in node.names if a.name not in ALLOWED_OS_ATTRS]
                if bad:
                    return _forbidden(node.lineno, f"os.{bad[0]}")
            if module == "sys":
                bad = [a.name for a in node.names if a.name in FORBIDDEN_SYS_ATTRS]
                if bad:
                    return _forbidden(node.lineno, f"sys.{bad[0]}")
        elif isinstance(node, ast.Name):
            if node.id in FORBIDDEN_NAMES:
                return _forbidden(node.lineno, node.id)
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("__") and node.attr.endswith("__"):
                return _forbidden(node.lineno, f".{node.attr}")
            chain = _attr_chain(node)
            if chain and chain[0] == "os":
                if len(chain) < 2 or chain[1] not in ALLOWED_OS_ATTRS:
                    return _forbidden(node.lineno, ".".join(chain))
                if len(chain) >= 3 and (chain[1] != "environ" or chain[2] not in ALLOWED_OS_ENVIRON_ATTRS):
                    return _forbidden(node.lineno, ".".join(chain))
            if chain and chain[0] == "sys" and len(chain) >= 2 and chain[1] in FORBIDDEN_SYS_ATTRS:
                return _forbidden(node.lineno, ".".join(chain))
        elif isinstance(node, (ast.Assign, ast.AugAssign, ast.AnnAssign, ast.Delete)):
            targets: Sequence[ast.AST]
            if isinstance(node, (ast.Assign, ast.Delete)):
                targets = node.targets
            else:
                targets = [node.target]
            for target in targets:
                base = target.value if isinstance(target, ast.Subscript) else target
                chain = _attr_chain(base)
                if chain and chain[0] == "os":
                    return GuardResult(False, "forbidden_code", f"line {node.lineno}: os.environ is read-only")
    return GuardResult(True)


def check(template: str, submitted: str, edit_lines: Iterable[dict]) -> GuardResult:
    result = check_locked_lines(template, submitted, list(edit_lines))
    if not result.ok:
        return result
    return check_ast(submitted)
