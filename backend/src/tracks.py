"""Loads backend/tracks/<id>/{track.yaml,gpu.py,npu.py} into the `Track` objects served by /api/tracks.

Slot markers (`# [edit]`, `# [edit:model]`) are stripped from npu.py and reported as `edit_lines`. The Hub
repositories named in the tracks are the aries-rb builds (`mobilint/<name>-aries-rb`).
"""
import os
import re
import shlex
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

MARKER_RE = re.compile(r"[ \t]*#[ \t]*\[edit(?::([A-Za-z0-9_]+))?\][ \t]*$")
# The released ARIES board the demo runs on; reported by the API and exported to every run as QBLAB_TARGET_DEVICE.
BOARD = "aries-rb"
DEFAULT_TIMEOUTS = {"a": 180.0, "b": 120.0, "c": 120.0}


def tracks_root() -> Path:
    """QBLAB_TRACKS_DIR, else ../tracks next to this file (the repo layout), else /tracks (the image)."""
    for candidate in (os.environ.get("QBLAB_TRACKS_DIR"), Path(__file__).resolve().parent.parent / "tracks", "/tracks"):
        if candidate and Path(candidate).is_dir():
            return Path(candidate)
    raise FileNotFoundError("tracks directory not found; set QBLAB_TRACKS_DIR")


def strip_markers(code: str):
    """Returns (code without markers, edit_lines) where edit_lines = [{"line": 1-based, "name": str | None}]."""
    lines: List[str] = []
    edit_lines: List[Dict[str, Any]] = []
    for number, line in enumerate(code.replace("\r\n", "\n").split("\n"), start=1):
        match = MARKER_RE.search(line)
        if match:
            edit_lines.append({"line": number, "name": match.group(1)})
            line = line[: match.start()]
        lines.append(line)
    return "\n".join(lines), edit_lines


def _options(track_id: str, options: List[dict]) -> List[dict]:
    result = []
    for option in options:
        option = dict(option)
        values = []
        for entry in option.get("values", []) or []:
            entry = dict(entry)
            if option.get("type") == "image" and "url" not in entry:
                entry["url"] = f"/api/assets/{track_id}/{Path(str(entry['value'])).name}"
            values.append(entry)
        if "values" in option or option.get("type") in ("select", "image"):
            option["values"] = values
        result.append(option)
    return result


@dataclass
class Track:
    id: str
    dir: Path
    board: str
    meta: Dict[str, Any]
    gpu_code: str
    npu_code: str
    edit_lines: List[Dict[str, Any]]
    options: List[Dict[str, Any]]
    run_command: List[str]
    timeout_s: float
    server_command: Optional[List[str]] = None
    server_fallback_command: Optional[List[str]] = None
    ready_url: Optional[str] = None
    server_timeout_s: float = 120.0
    env: Dict[str, str] = field(default_factory=dict)
    result_image: bool = False
    vision_models: List[Dict[str, str]] = field(default_factory=list)

    def option_default(self, key: str) -> Optional[str]:
        for option in self.options:
            if option.get("key") == key:
                return option.get("default")
        return None

    def display_server_command(self) -> Optional[str]:
        if not self.server_command:
            return None
        model = self.option_default("model") or ""
        return " ".join(part.replace("{model}", model) for part in self.server_command)

    def to_dict(self) -> Dict[str, Any]:
        meta = self.meta
        prompt_option = self.option_default("prompt")
        return {
            "id": self.id,
            "title": meta.get("title", self.id.upper()),
            "subtitle": meta.get("subtitle", ""),
            "badge": meta.get("badge", ""),
            "audience": meta.get("audience", ""),
            "gpu_steps": list(meta.get("gpu_steps", [])),
            "npu_steps": list(meta.get("npu_steps", [])),
            "gpu_code": self.gpu_code,
            "npu_code": self.npu_code,
            "edit_lines": list(self.edit_lines),
            "options": list(self.options),
            "steps": list(meta.get("steps", [])),
            "run_command": " ".join(self.run_command),
            "server_command": self.display_server_command(),
            "result_image": self.result_image,
            "default_prompt": meta.get("default_prompt", prompt_option or ""),
            "board": self.board,
            "timeout_s": self.timeout_s,
            # Host path of npu.py for the "Open in VS Code" button; QBLAB_HOST_TRACKS_DIR is the host-side
            # directory that is mounted at QBLAB_TRACKS_DIR (unset → button hidden).
            "source_path": _host_source_path(self.id),
        }


def _host_source_path(track_id: str) -> Optional[str]:
    host_dir = os.environ.get("QBLAB_HOST_TRACKS_DIR")
    if not host_dir:
        return None
    return f"{host_dir.rstrip('/')}/{track_id}/npu.py"


def _as_command(value: Any) -> Optional[List[str]]:
    if value is None:
        return None
    if isinstance(value, str):
        return shlex.split(value)
    return [str(part) for part in value]


def load_track(track_dir: Path) -> Track:
    meta = yaml.safe_load((track_dir / "track.yaml").read_text(encoding="utf-8")) or {}
    track_id = str(meta.get("id", track_dir.name))
    gpu_code = (track_dir / "gpu.py").read_text(encoding="utf-8").replace("\r\n", "\n").rstrip("\n") + "\n"
    npu_raw = (track_dir / "npu.py").read_text(encoding="utf-8").rstrip("\n") + "\n"
    npu_code, edit_lines = strip_markers(npu_raw)

    return Track(
        id=track_id,
        dir=track_dir,
        board=BOARD,
        meta=meta,
        gpu_code=gpu_code,
        npu_code=npu_code,
        edit_lines=edit_lines,
        options=_options(track_id, meta.get("options", []) or []),
        run_command=_as_command(meta.get("run_command", "python npu.py")) or ["python", "npu.py"],
        timeout_s=float(meta.get("timeout_s", DEFAULT_TIMEOUTS.get(track_id, 120.0))),
        server_command=_as_command(meta.get("server_command")),
        server_fallback_command=_as_command(meta.get("server_fallback_command")),
        ready_url=meta.get("ready_url"),
        server_timeout_s=float(meta.get("server_timeout_s", 120.0)),
        env={str(k): str(v) for k, v in (meta.get("env") or {}).items()},
        result_image=bool(meta.get("result_image", False)),
        vision_models=list(meta.get("vision_models", []) or []),
    )


def load_tracks(root: Optional[Path] = None) -> Dict[str, Track]:
    root = root or tracks_root()
    tracks: Dict[str, Track] = {}
    for track_dir in sorted(p for p in root.iterdir() if (p / "track.yaml").is_file()):
        track = load_track(track_dir)
        tracks[track.id] = track
    return tracks
