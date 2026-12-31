from pathlib import Path

import guard
from tracks import load_track

TRACKS = Path(__file__).resolve().parents[1] / "tracks"


def _track_b():
    return load_track(TRACKS / "b")


def _replace_line(code: str, number: int, text: str) -> str:
    lines = code.split("\n")
    lines[number - 1] = text
    return "\n".join(lines)


def test_template_passes():
    track = _track_b()
    assert guard.check(track.npu_code, track.npu_code, track.edit_lines).ok


def test_slot_edit_passes():
    track = _track_b()
    model_line = next(e["line"] for e in track.edit_lines if e["name"] == "model")
    prompt_line = next(e["line"] for e in track.edit_lines if e["name"] == "prompt")
    code = _replace_line(track.npu_code, model_line, 'model_id = "mobilint/Qwen2.5-1.5B-Instruct-aries-rb"')
    code = _replace_line(code, prompt_line, 'messages = [{"role": "user", "content": "Why is the sky blue?"}]')
    assert guard.check(track.npu_code, code, track.edit_lines).ok


def test_trailing_whitespace_and_crlf_are_tolerated():
    track = _track_b()
    code = track.npu_code.replace("\n", "  \r\n") + "\r\n\r\n"
    assert guard.check(track.npu_code, code, track.edit_lines).ok


def test_locked_line_rejected():
    track = _track_b()
    locked = next(n for n in range(1, len(track.npu_code.split("\n")) + 1)
                  if n not in {e["line"] for e in track.edit_lines} and track.npu_code.split("\n")[n - 1].strip())
    code = _replace_line(track.npu_code, locked, "print('hacked')")
    result = guard.check(track.npu_code, code, track.edit_lines)
    assert not result.ok
    assert result.reason == "locked_line"
    assert f"line {locked}" in result.detail


def test_added_line_rejected():
    track = _track_b()
    result = guard.check(track.npu_code, track.npu_code + "print('extra')\n", track.edit_lines)
    assert (result.ok, result.reason) == (False, "locked_line")


def test_forbidden_import_rejected():
    track = _track_b()
    line = next(e["line"] for e in track.edit_lines if e["name"] is None)
    code = _replace_line(track.npu_code, line, "import subprocess")
    result = guard.check(track.npu_code, code, track.edit_lines)
    assert (result.ok, result.reason) == (False, "forbidden_code")
    assert "subprocess" in result.detail


def test_forbidden_calls_rejected():
    for snippet in [
        "open('/etc/passwd').read()",
        "eval('1')",
        "__import__('os').system('ls')",
        "import os\nos.system('ls')",
        "import os\nos.remove('x')",
        "import os\nos.environ['HF_HUB_OFFLINE'] = '0'",
        "from os import system",
        "import sys\nsys.modules['x'] = None",
        "().__class__.__bases__",
        "from pathlib import Path",
        "import time\ntime.sleep(1",
    ]:
        result = guard.check_ast(snippet)
        assert not result.ok, snippet
        assert result.reason == "forbidden_code", snippet


def test_allowed_code_passes():
    snippet = (
        "import os, sys, json, time\n"
        "from transformers import AutoModelForCausalLM\n"
        "import mblt_vision\n"
        "image = os.environ.get('QBLAB_IMAGE', os.getenv('X', 'assets/bus.jpg'))\n"
        "print(json.dumps({'t': time.time()}), file=sys.stderr)\n"
    )
    assert guard.check_ast(snippet).ok
