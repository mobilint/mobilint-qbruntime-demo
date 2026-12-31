import asyncio
import os
import sys
import time
from types import SimpleNamespace

import pytest

from runner import Runner, RunnerBusy


def _track(timeout_s=30.0, **extra):
    fields = dict(id="t", dir=None, run_command=[sys.executable, "npu.py"], timeout_s=timeout_s,
                  server_command=None, server_fallback_command=None, ready_url=None, server_timeout_s=10.0,
                  env={}, result_image=False)
    fields.update(extra)
    return SimpleNamespace(**fields)


def _collect():
    messages = []

    async def send(message):
        messages.append(message)

    return messages, send


def _run(runner, run_id, track, code, options=None):
    messages, send = _collect()
    exit_msg = asyncio.run(runner.run(run_id, track, code, options or {}, send))
    return messages, exit_msg


def test_lines_in_order_and_exit_code(tmp_path):
    runner = Runner(run_root=tmp_path)
    code = (
        "import sys\n"
        "for i in range(5):\n"
        "    print('out', i, flush=True)\n"
        "print('oops', file=sys.stderr, flush=True)\n"
        "sys.exit(3)\n"
    )
    messages, exit_msg = _run(runner, "run-1", _track(), code, {"prompt": "hi"})

    assert messages[0]["type"] == "accepted"
    assert messages[0]["command"] == [sys.executable, "npu.py"]
    assert messages[0]["cwd"].endswith("run-1")
    stdout = [m["text"] for m in messages if m["type"] == "line" and m["stream"] == "stdout"]
    assert stdout == [f"out {i}" for i in range(5)]
    assert [m["text"] for m in messages if m["type"] == "line" and m["stream"] == "stderr"] == ["oops"]
    ts = [m["t"] for m in messages if m["type"] == "line"]
    assert all(isinstance(t, float) and t >= 0 for t in ts)
    assert messages[-1] is exit_msg
    assert exit_msg["type"] == "exit"
    assert exit_msg["code"] == 3
    assert exit_msg["killed"] is False and exit_msg["timeout"] is False
    assert exit_msg["first_output_s"] is not None
    assert exit_msg["elapsed_s"] >= exit_msg["first_output_s"]
    assert not runner.busy


def test_environment_and_run_dir(tmp_path):
    runner = Runner(run_root=tmp_path, base_env={"QBLAB_TARGET_DEVICE": "aries-rb"})
    code = (
        "import os\n"
        "print(os.environ['HF_HUB_OFFLINE'], os.environ['PYTHONUNBUFFERED'])\n"
        "print(os.environ['QBLAB_OPT_MODEL'], os.environ['QBLAB_TARGET_DEVICE'])\n"
        "print(os.path.basename(os.environ['QBLAB_IMAGE']))\n"
        "print(os.path.isdir(os.environ['QBLAB_OUT']), os.path.basename(os.getcwd()))\n"
    )
    messages, exit_msg = _run(runner, "run-env", _track(), code, {"model": "m", "image": "assets/bus.jpg"})
    stdout = [m["text"] for m in messages if m["type"] == "line" and m["stream"] == "stdout"]
    assert exit_msg["code"] == 0, messages
    assert stdout == ["1 1", "m aries-rb", "bus.jpg", "True run-env"]
    assert (tmp_path / "run-env" / "npu.py").read_text() == code


def test_timeout_kills(tmp_path):
    runner = Runner(run_root=tmp_path)
    code = "import time\nprint('start', flush=True)\ntime.sleep(60)\nprint('never')\n"
    started = time.monotonic()
    messages, exit_msg = _run(runner, "run-timeout", _track(timeout_s=1.5), code)
    assert time.monotonic() - started < 15
    assert exit_msg["timeout"] is True and exit_msg["killed"] is True
    assert [m["text"] for m in messages if m["type"] == "line"] == ["start"]
    assert not runner.busy


def test_stop_kills_and_busy_rejects(tmp_path):
    runner = Runner(run_root=tmp_path)
    code = "import time\nprint('start', flush=True)\ntime.sleep(60)\n"

    async def scenario():
        messages, send = _collect()
        task = runner.start("run-stop", _track(), code, {}, send)
        assert task is not None
        assert runner.busy and runner.current_run_id == "run-stop"
        assert runner.start("run-other", _track(), code, {}, send) is None
        with pytest.raises(RunnerBusy):
            await runner.run("run-other", _track(), code, {}, send)
        while not any(m["type"] == "line" for m in messages):
            await asyncio.sleep(0.05)
        assert await runner.stop("wrong-id") is False
        assert await runner.stop("run-stop") is True
        exit_msg = await asyncio.wait_for(task, 15)
        return messages, exit_msg

    started = time.monotonic()
    messages, exit_msg = asyncio.run(scenario())
    assert time.monotonic() - started < 15
    assert exit_msg["killed"] is True and exit_msg["timeout"] is False
    assert messages[-1]["type"] == "exit"
    assert not runner.busy


def test_result_image_sent_before_exit(tmp_path):
    runner = Runner(run_root=tmp_path)
    code = "import os\nopen(os.path.join(os.environ['QBLAB_OUT'], 'result.png'), 'wb').write(b'\\x89PNG fake')\n"
    messages, exit_msg = _run(runner, "run-img", _track(result_image=True), code)
    kinds = [m["type"] for m in messages]
    assert kinds[-2:] == ["image", "exit"]
    image = messages[-2]
    assert image["mime"] == "image/png" and image["data_base64"]
    assert exit_msg["code"] == 0


def test_server_phase_streams_and_polls_ready(tmp_path):
    """Track A shape: a tiny HTTP server is started, polled on ready_url, then the client runs."""
    port = 18765
    server = tmp_path / "server_fallback.py"
    server.write_text(
        "import sys\n"
        "from http.server import BaseHTTPRequestHandler, HTTPServer\n"
        "class H(BaseHTTPRequestHandler):\n"
        "    def do_GET(self):\n"
        "        self.send_response(200); self.end_headers(); self.wfile.write(b'{}')\n"
        "    def log_message(self, *a): pass\n"
        "print('server up', flush=True)\n"
        f"HTTPServer(('127.0.0.1', {port}), H).serve_forever()\n"
    )
    track_dir = tmp_path / "track"
    track_dir.mkdir()
    (track_dir / "assets").mkdir()
    (track_dir / "assets" / "bus.jpg").write_bytes(b"jpg")
    (track_dir / "server_fallback.py").write_text(server.read_text())
    track = _track(dir=track_dir, server_command=["/nonexistent/vllm", "serve", "{model}"],
                   server_fallback_command=[sys.executable, "server_fallback.py", "{model}"],
                   ready_url=f"http://127.0.0.1:{port}/v1/models", server_timeout_s=20.0)
    code = "import os\nprint('client', os.path.exists('assets/bus.jpg'))\n"
    messages, exit_msg = _run(Runner(run_root=tmp_path / "runs"), "run-srv", track, code, {"model": "mobilint/x"})
    server_lines = [m["text"] for m in messages if m["type"] == "line" and m["stream"] == "server"]
    assert server_lines[0].endswith("server_fallback.py mobilint/x")
    assert "server up" in server_lines
    assert [m["text"] for m in messages if m["type"] == "line" and m["stream"] == "stdout"] == ["client True"]
    assert exit_msg["code"] == 0 and exit_msg["server_ready_s"] is not None


def test_server_never_ready(tmp_path):
    track = _track(server_command=[sys.executable, "-c", "import time; print('slow'); time.sleep(60)"],
                   ready_url="http://127.0.0.1:18766/v1/models", server_timeout_s=1.5)
    messages, exit_msg = _run(Runner(run_root=tmp_path), "run-noready", track, "print('client')\n")
    assert exit_msg["timeout"] is True and exit_msg["killed"] is True
    assert not any(m["type"] == "line" and m["stream"] == "stdout" for m in messages)


def test_script_directory_is_not_an_import_path(tmp_path):
    """A file named like an allowed module next to npu.py is not what `import` picks up."""
    track_dir = tmp_path / "track"
    track_dir.mkdir()
    (track_dir / "json.py").write_text("print('shadowed')\n")  # copied next to npu.py like a track helper
    code = "import json\nprint(json.dumps([1]))\n"
    messages, exit_msg = _run(Runner(run_root=tmp_path / "runs"), "run-shadow", _track(dir=track_dir), code)
    assert exit_msg["code"] == 0, messages
    assert [m["text"] for m in messages if m["type"] == "line"] == ["[1]"]


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks need privileges on Windows")
def test_result_image_symlink_is_not_followed(tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text("not an image")
    code = f"import os\nos.symlink({str(secret)!r}, os.path.join(os.environ['QBLAB_OUT'], 'result.jpg'))\n"
    messages, exit_msg = _run(Runner(run_root=tmp_path / "runs"), "run-link", _track(result_image=True), code)
    assert exit_msg["code"] == 0, messages
    assert not any(m["type"] == "image" for m in messages)


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX sessions")
def test_detached_child_holding_the_pipe_does_not_block_the_run(tmp_path, monkeypatch):
    """A child in its own session keeps stdout open after npu.py exits; the run must still end."""
    import runner as runner_module

    monkeypatch.setattr(runner_module, "DRAIN_TIMEOUT_S", 0.5)
    pid_file = tmp_path / "child.pid"
    code = ("import subprocess, sys\n"
            "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(20)'], start_new_session=True)\n"
            f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n"
            "print('parent done', flush=True)\n")
    started = time.monotonic()
    try:
        messages, exit_msg = _run(Runner(run_root=tmp_path), "run-detached", _track(), code)
    finally:
        # Without a sandbox account nothing reaches a child in another session; do not leave it to the test host.
        try:
            os.kill(int(pid_file.read_text()), 9)
        except (OSError, ValueError):
            pass
    assert time.monotonic() - started < 10
    assert exit_msg["code"] == 0 and exit_msg["killed"] is False
    assert [m["text"] for m in messages if m["type"] == "line"] == ["parent done"]


def test_run_that_cannot_start_still_exits(tmp_path):
    track = _track(run_command=[str(tmp_path / "no-such-interpreter"), "npu.py"])
    runner = Runner(run_root=tmp_path / "runs")
    messages, exit_msg = _run(runner, "run-nostart", track, "print(1)\n")
    assert messages[-1] is exit_msg and exit_msg["type"] == "exit" and exit_msg["code"] == -1
    assert not runner.busy


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX modes")
def test_copied_files_are_readable_whatever_their_mode_was(tmp_path):
    track_dir = tmp_path / "track"
    (track_dir / "assets").mkdir(parents=True)
    (track_dir / "assets" / "bus.jpg").write_bytes(b"jpg")
    (track_dir / "helper.py").write_text("x = 1\n")
    os.chmod(track_dir / "assets" / "bus.jpg", 0o600)
    os.chmod(track_dir / "assets", 0o700)
    os.chmod(track_dir / "helper.py", 0o600)
    _run(Runner(run_root=tmp_path / "runs"), "run-modes", _track(dir=track_dir), "print(1)\n")
    run_dir = tmp_path / "runs" / "run-modes"
    modes = {p.name: p.stat().st_mode & 0o777 for p in (run_dir / "assets", run_dir / "assets" / "bus.jpg",
                                                         run_dir / "helper.py", run_dir / "npu.py")}
    assert modes == {"assets": 0o755, "bus.jpg": 0o644, "helper.py": 0o644, "npu.py": 0o644}


def test_output_backlog_is_forwarded_even_when_the_client_is_slow(tmp_path, monkeypatch):
    """Forwarding continues after the process exited for as long as lines keep moving."""
    import runner as runner_module

    monkeypatch.setattr(runner_module, "DRAIN_TIMEOUT_S", 0.3)
    messages = []

    async def slow_send(message):
        await asyncio.sleep(0.002)
        messages.append(message)

    code = "for i in range(600):\n    print('line', i)\n"
    exit_msg = asyncio.run(Runner(run_root=tmp_path).run("run-backlog", _track(), code, {}, slow_send))
    lines = [m["text"] for m in messages if m["type"] == "line" and not m.get("partial")]
    assert exit_msg["code"] == 0
    assert lines == [f"line {i}" for i in range(600)]


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX process groups")
def test_child_left_in_the_process_group_is_killed(tmp_path):
    pid_file = tmp_path / "child.pid"
    code = ("import subprocess, sys\n"
            "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'],\n"
            "                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)\n"
            f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n")
    _, exit_msg = _run(Runner(run_root=tmp_path / "runs"), "run-group", _track(), code)
    assert exit_msg["code"] == 0
    pid = int(pid_file.read_text())

    def alive() -> bool:
        try:  # killed and waiting to be reaped by init counts as dead
            return "State:\tZ" not in open(f"/proc/{pid}/status").read()
        except OSError:
            return False

    deadline = time.monotonic() + 5
    while alive() and time.monotonic() < deadline:
        time.sleep(0.05)
    if alive():
        os.kill(pid, 9)
        pytest.fail("the child in the script's process group survived the run")


def test_runner_is_freed_when_clean_up_fails(tmp_path, monkeypatch):
    runner = Runner(run_root=tmp_path)

    def boom(run_id):
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(runner, "_clean_up", boom)
    _, exit_msg = _run(runner, "run-cleanup", _track(), "print(1)\n")
    assert exit_msg["code"] == 0 and not runner.busy


def test_runner_is_free_when_exit_arrives(tmp_path):
    """A client may send its next run as soon as it has seen `exit`."""
    runner = Runner(run_root=tmp_path)
    busy_at_exit = []

    async def send(message):
        if message["type"] == "exit":
            busy_at_exit.append(runner.busy)

    asyncio.run(runner.run("run-free", _track(), "print(1)\n", {}, send))
    assert busy_at_exit == [False]
