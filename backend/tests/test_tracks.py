import ast
import json
from pathlib import Path

from tracks import load_tracks, strip_markers

TRACKS = Path(__file__).resolve().parents[1] / "tracks"
CONTRACT_KEYS = {
    "id", "title", "subtitle", "badge", "audience", "gpu_steps", "npu_steps", "gpu_code", "npu_code", "edit_lines",
    "options", "steps", "run_command", "server_command", "result_image", "default_prompt",
}


def test_strip_markers():
    code = 'import x   # [edit]\ny = "a"  # [edit:model]\nz = 1\n'
    stripped, edits = strip_markers(code)
    assert stripped == 'import x\ny = "a"\nz = 1\n'
    assert edits == [{"line": 1, "name": None}, {"line": 2, "name": "model"}]


def test_every_track_loads():
    tracks = load_tracks(TRACKS)
    assert sorted(tracks) == ["a", "b", "c"]
    for track in tracks.values():
        data = track.to_dict()
        assert CONTRACT_KEYS <= set(data)
        json.dumps(data)  # serialisable
        assert "[edit" not in data["npu_code"]
        assert "[edit" not in data["gpu_code"]
        ast.parse(data["npu_code"])
        ast.parse(data["gpu_code"])
        assert data["run_command"] == "python npu.py"
        # Every option targets a slot name that exists in npu.py.
        slot_names = {e["name"] for e in data["edit_lines"]}
        for option in data["options"]:
            assert option["key"] in slot_names, (track.id, option["key"])
            if option["type"] == "image":
                for value in option["values"]:
                    assert value["url"].startswith(f"/api/assets/{track.id}/")
                    assert (track.dir / "assets" / Path(value["value"]).name).is_file()
            if option["type"] in ("select", "image"):
                assert option["default"] in {v["value"] for v in option["values"]}
        # Every Hub repository the track names is the aries-rb build.
        assert data["board"] == "aries-rb"
        for option in data["options"]:
            for value in option.get("values", []):
                if value["value"].startswith("mobilint/"):
                    assert value["value"].endswith("-aries-rb"), value
        for step in data["steps"]:
            for line in step["highlight"]:
                assert 1 <= line <= len(data["npu_code"].split("\n"))


def test_edit_lines_match_files():
    tracks = load_tracks(TRACKS)
    raw = {tid: (TRACKS / tid / "npu.py").read_text().split("\n") for tid in tracks}
    for tid, track in tracks.items():
        for entry in track.edit_lines:
            assert "# [edit" in raw[tid][entry["line"] - 1]
        stripped = track.npu_code.split("\n")
        for number, line in enumerate(raw[tid], start=1):
            if "# [edit" not in line:
                assert stripped[number - 1] == line
    names = lambda tid: {e["name"] for e in tracks[tid].edit_lines if e["name"]}
    assert names("a") == {"model", "prompt"}
    assert names("b") == {"model", "prompt"}
    assert names("c") == {"image", "task"}
    # Every line that differs from gpu.py is an editable slot (the "After" pane edits only those).
    for tid, track in tracks.items():
        gpu = set(track.gpu_code.split("\n"))
        slot_lines = {e["line"] for e in track.edit_lines}
        for number, line in enumerate(track.npu_code.split("\n"), start=1):
            if line.strip() and line not in gpu:
                assert number in slot_lines, (tid, number, line)


def test_track_a_server_settings():
    track = load_tracks(TRACKS)["a"]
    assert track.server_command[0] == "/opt/vllm/bin/vllm" and "{model}" in track.server_command
    assert track.server_fallback_command[:2] == ["python", "server_fallback.py"]
    assert (track.dir / "server_fallback.py").is_file()
    ast.parse((track.dir / "server_fallback.py").read_text())
    assert track.ready_url == "http://127.0.0.1:8000/v1/models"
    assert track.server_timeout_s == 150 and track.timeout_s == 180
    assert track.to_dict()["server_command"].startswith("/opt/vllm/bin/vllm serve mobilint/Llama-3.2-1B-Instruct-aries-rb")


def test_track_c_assets_small():
    for path in (TRACKS / "c" / "assets").glob("*.jpg"):
        assert path.stat().st_size < 300 * 1024, path
    assert len(list((TRACKS / "c" / "assets").glob("*.jpg"))) == 3
    track = load_tracks(TRACKS)["c"]
    assert track.result_image is True
    assert {m["name"] for m in track.vision_models} == {
        "yolo11n", "yolo26n", "yolo11n-pose", "yolo11n-seg", "yolo26n-depth", "yolo26n-sem"}
    task_values = {v["value"] for o in track.options if o["key"] == "task" for v in o["values"]}
    assert {m["name"] for m in track.vision_models} == task_values
