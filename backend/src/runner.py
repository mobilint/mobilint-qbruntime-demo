"""Runs one visitor script at a time in a fresh directory and streams its output.

Every run gets `<run_root>/<run_id>/` with `npu.py`, a copy of the track's `assets/` and an empty `out/`. The process
starts in its own session (process group) so stop / timeout can kill it together with anything it spawned.
With a sandbox account (sandbox.py, always in the image) every process of a run is started as that account: the run
directory stays root-owned and read-only to it, `out/` and a per-run `home/` are the only places it owns, and
whatever it left running or wrote to /tmp is removed when the run ends.
Track A first starts the OpenAI-compatible server (vllm, or the track's fallback command when /opt/vllm/bin/vllm is
missing), polls `ready_url` until HTTP 200, then runs the client; the server is killed when the client exits.
"""
import asyncio
import base64
import concurrent.futures
import functools
import logging
import os
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

import httpx

import sandbox as sandboxing
from sandbox import Sandbox

Send = Callable[[Dict[str, Any]], Awaitable[None]]
log = logging.getLogger("qblab.runner")

IS_WINDOWS = sys.platform == "win32"
VLLM_BIN = os.environ.get("QBLAB_VLLM_BIN", "/opt/vllm/bin/vllm")
RESULT_IMAGES = (("result.jpg", "image/jpeg"), ("result.jpeg", "image/jpeg"), ("result.png", "image/png"))
# QBLAB_STREAM_PARTIAL=1 (default) also sends unfinished lines (token streams printed with end="") as
# {"type": "line", ..., "partial": true}; the finished line follows without the flag.
STREAM_PARTIAL = os.environ.get("QBLAB_STREAM_PARTIAL", "1") == "1"
KILL_GRACE_S = 2.0
DRAIN_TIMEOUT_S = 3.0
DRAIN_MAX_S = 60.0
RESULT_IMAGE_MAX_BYTES = 32 * 1024 * 1024
# Prefetched mblt_vision artifacts (README "Mounts"). mblt_vision only trusts a 0700 cache directory owned by the
# current user, so each Track C run gets a private copy in its home instead of the read-only mount.
VISION_CACHE_SRC = Path(os.environ.get("QBLAB_VISION_CACHE_SRC", "/mblt_model_zoo"))


def default_run_root() -> Path:
    configured = os.environ.get("QBLAB_RUN_ROOT")
    if configured:
        return Path(configured)
    if sys.platform.startswith("linux"):
        return Path("/run/qblab")
    return Path(tempfile.gettempdir()) / "qblab"


class RunnerBusy(Exception):
    pass


class _Run:
    def __init__(self, run_id: str):
        self.run_id = run_id
        self.stopped = False
        self.procs: List[asyncio.subprocess.Process] = []
        self.first_output_s: Optional[float] = None
        self.last_output = time.monotonic()  # when a reader last received or forwarded output
        # Streams whose further output is dropped: the Track A server once the client has finished (its
        # shutdown prints interpreter teardown noise such as nanobind leak reports that mean nothing to a visitor).
        self.quiet_streams: set = set()


class Runner:
    def __init__(self, run_root: Optional[Path] = None, base_env: Optional[Dict[str, str]] = None, keep_runs: int = 10,
                 sandbox: Optional[Sandbox] = None):
        self.run_root = Path(run_root) if run_root else default_run_root()
        # Raises SandboxError for a root backend without an account to drop to: visitor code never runs as root.
        self.sandbox = sandbox if sandbox is not None else sandboxing.from_env()
        if self.sandbox is None:
            _sync_vision_cache()
        self.base_env = dict(base_env or {})
        self.keep_runs = keep_runs
        self._current: Optional[_Run] = None
        self._worker = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="qblab-runner")
        self._worker.submit(lambda: None).result()  # start the thread now

    # ---- public -------------------------------------------------------------------------------------------------
    @property
    def busy(self) -> bool:
        return self._current is not None

    @property
    def current_run_id(self) -> Optional[str]:
        return self._current.run_id if self._current else None

    def start(self, run_id: str, track: Any, code: str, options: Dict[str, Any], send: Send) -> Optional[asyncio.Task]:
        """Marks the runner busy right away and runs the script in a task. None when a run is already active."""
        if self.busy:
            return None
        self._current = _Run(run_id)
        return asyncio.get_running_loop().create_task(self._guarded(run_id, track, code, options, send))

    async def run(self, run_id: str, track: Any, code: str, options: Dict[str, Any], send: Send) -> Dict[str, Any]:
        """Awaitable variant of start(); returns the exit message. Raises RunnerBusy."""
        task = self.start(run_id, track, code, options, send)
        if task is None:
            raise RunnerBusy(self.current_run_id)
        return await task

    async def stop(self, run_id: Optional[str] = None) -> bool:
        """Kills the current run (any run when run_id is None). Returns whether something was killed."""
        state = self._current
        if state is None or (run_id is not None and state.run_id != run_id):
            return False
        state.stopped = True
        for proc in list(state.procs):
            await _kill(proc)
        return True

    # ---- run ----------------------------------------------------------------------------------------------------
    async def _guarded(self, run_id: str, track: Any, code: str, options: Dict[str, Any], send: Send) -> Dict[str, Any]:
        state = self._current
        assert state is not None and state.run_id == run_id
        try:
            try:
                exit_msg = await self._run(state, track, code, options, send)
            except Exception as exc:
                # The run could not be set up or started; the client still gets an exit instead of waiting for one.
                log.exception("run %s failed", run_id)
                await send({"type": "line", "run_id": run_id, "stream": "stderr", "t": 0.0,
                            "text": f"the run could not be started ({type(exc).__name__})"})
                exit_msg = {"type": "exit", "run_id": run_id, "code": -1, "elapsed_s": 0.0, "first_output_s": None,
                            "killed": False, "timeout": False, "server_ready_s": None}
        finally:
            # Whatever goes wrong while cleaning up, the runner is freed: a kiosk that stays busy is a dead kiosk.
            try:
                for proc in list(state.procs):
                    await _kill(proc)
                await self._off_loop(self._clean_up, run_id)
            except Exception:
                log.exception("clean-up after run %s failed", run_id)
            finally:
                self._current = None
                try:
                    self._prune()
                except Exception:
                    log.exception("pruning old runs failed")
        # `exit` goes out once the runner is free again, so a client may start its next run as soon as it sees it.
        await send(exit_msg)
        return exit_msg

    async def _run(self, state: _Run, track: Any, code: str, options: Dict[str, Any], send: Send) -> Dict[str, Any]:
        cwd = await self._off_loop(self._prepare_dir, state.run_id, track, code)
        env = self._environment(track, options, cwd)
        command = [str(part) for part in track.run_command]
        await send({"type": "accepted", "run_id": state.run_id, "command": command, "cwd": str(cwd)})

        deadline = time.monotonic() + float(track.timeout_s)
        server: Optional[asyncio.subprocess.Process] = None
        server_pumps: List[asyncio.Task] = []
        server_ready_s: Optional[float] = None
        if getattr(track, "server_command", None):
            server_cmd = self._server_command(track, options)
            server_t0 = time.monotonic()
            server = await _spawn(server_cmd, cwd, env, self.sandbox)
            state.procs.append(server)
            await send({"type": "line", "run_id": state.run_id, "stream": "server", "text": "$ " + " ".join(server_cmd), "t": 0.0})
            server_pumps = _pumps(server, state, send, server_t0, stream_names=("server", "server"), mark_first=False)
            ready = await self._wait_ready(state, server, track, min(deadline, server_t0 + float(track.server_timeout_s)))
            server_ready_s = round(time.monotonic() - server_t0, 3)
            if not ready:
                server_exited = server.returncode is not None
                timed_out = not state.stopped and not server_exited
                await _kill(server)
                await self._drain(state, server_pumps)
                code_ = server.returncode if server_exited and server.returncode else 1
                if state.stopped:
                    reason = "server stopped"
                elif server_exited:
                    reason = f"server exited with code {code_} before it was ready; client not started"
                else:
                    reason = f"server not ready after {server_ready_s:.0f} s; client not started"
                await send({"type": "line", "run_id": state.run_id, "stream": "server", "text": reason, "t": server_ready_s})
                # Stop or the ready timeout kill the server; a server that died on its own is an ordinary failure.
                exit_msg = {"type": "exit", "run_id": state.run_id, "code": code_, "elapsed_s": server_ready_s, "first_output_s": None,
                            "killed": bool(state.stopped or timed_out), "timeout": timed_out, "server_ready_s": None}
                return exit_msg
            await send({"type": "line", "run_id": state.run_id, "stream": "server", "text": f"ready after {server_ready_s:.1f} s", "t": server_ready_s})

        t0 = time.monotonic()
        timeout = False
        pumps: List[asyncio.Task] = []
        if state.stopped:
            exit_code: Optional[int] = -1
        else:
            proc = await _spawn(command, cwd, env, self.sandbox)
            state.procs.append(proc)
            pumps = _pumps(proc, state, send, t0)
            if not await _exited(proc, max(0.1, deadline - time.monotonic())):
                timeout = True
                await _kill(proc)
            exit_code = proc.returncode
            _kill_group(proc)  # children the script left in its process group
        elapsed = round(time.monotonic() - t0, 3)

        if server is not None:
            state.quiet_streams.add("server")
            await _kill(server)
        await self._drain(state, pumps + server_pumps)

        if getattr(track, "result_image", False) and not state.stopped:
            image = _result_image(cwd / "out")
            if image is not None:
                await send({"type": "image", "run_id": state.run_id, **image})

        exit_msg = {
            "type": "exit",
            "run_id": state.run_id,
            "code": exit_code if exit_code is not None else -1,
            "elapsed_s": elapsed,
            "first_output_s": state.first_output_s,
            "killed": bool(state.stopped or timeout),
            "timeout": timeout,
            "server_ready_s": server_ready_s,
        }
        return exit_msg

    # ---- helpers ------------------------------------------------------------------------------------------------
    async def _off_loop(self, function: Callable, *args: Any) -> Any:
        """Runs a blocking step on the runner's own worker thread.

        The thread exists from start-up: a script that forks up to the container's pids limit keeps new threads
        from starting, and killing its processes must not depend on one.
        """
        return await asyncio.get_running_loop().run_in_executor(self._worker, functools.partial(function, *args))

    async def _drain(self, state: _Run, pumps: List[asyncio.Task]) -> None:
        """Waits for the output readers once the processes of a run are gone.

        A script can leave a child behind that moved to its own session and still holds the output pipe: killing
        the process group does not reach it and the pipe never reports end-of-file. Such leftovers are killed
        through the sandbox account first. The readers then finish forwarding what was printed; they are only
        given up when nothing has moved for DRAIN_TIMEOUT_S (a pipe held open by something silent) or after
        DRAIN_MAX_S in all, so a run always ends and the next visitor is not locked out.
        """
        if self.sandbox is not None:
            await self._off_loop(self.sandbox.kill_all, 2.0)
        if not pumps:
            return
        started = state.last_output = time.monotonic()
        pending = set(pumps)
        while pending:
            _, pending = await asyncio.wait(pending, timeout=0.1)
            now = time.monotonic()
            if now - state.last_output > DRAIN_TIMEOUT_S or now - started > DRAIN_MAX_S:
                break
        for task in pending:
            task.cancel()
        await asyncio.gather(*pumps, return_exceptions=True)

    def _run_dir(self, run_id: str) -> Path:
        safe_id = "".join(c for c in run_id if c.isalnum() or c in "-_")[:64] or "run"
        return self.run_root / safe_id

    def _prepare_dir(self, run_id: str, track: Any, code: str) -> Path:
        # A script never starts next to processes an earlier one left behind.
        if self.sandbox is not None and not self.sandbox.kill_all():
            raise RuntimeError(f"processes of {self.sandbox.user} are still running")
        cwd = self._run_dir(run_id)
        if cwd.exists():
            sandboxing.remove_tree(cwd)
        (cwd / "out").mkdir(parents=True)
        (cwd / "npu.py").write_text(code.replace("\r\n", "\n"), encoding="utf-8")
        track_dir = Path(getattr(track, "dir", "")) if getattr(track, "dir", None) else None
        if track_dir and track_dir.is_dir():
            assets = track_dir / "assets"
            if assets.is_dir():
                shutil.copytree(assets, cwd / "assets")
            # Support files such as tracks/a/server_fallback.py; gpu.py / npu.py are never copied.
            for path in track_dir.glob("*.py"):
                if path.name not in ("gpu.py", "npu.py"):
                    shutil.copy(path, cwd / path.name)
        # The copies keep the modes they have on the host; whoever runs the script must be able to read them.
        _make_readable(cwd)
        if self.sandbox is not None:
            # The script may read its directory but only write to out/ and its home, so it cannot drop a module next
            # to npu.py. The home is where transformers, matplotlib and mblt_vision keep their per-user files.
            home = cwd / "home"
            (home / "tmp").mkdir(parents=True)
            if getattr(track, "vision_models", None) and VISION_CACHE_SRC.is_dir():
                shutil.copytree(VISION_CACHE_SRC, home / ".mblt_model_zoo")
                os.chmod(home / ".mblt_model_zoo", 0o700)  # mblt_vision ignores a cache other users can enter
            self.sandbox.own_tree(home)
            self.sandbox.own(home)
            self.sandbox.own(cwd / "out")
        return cwd

    def _clean_up(self, run_id: str) -> None:
        """After a run nothing the script could shape is left: its processes, scratch files and IPC objects are
        gone, and so are the two directories it owned. What stays for debugging is root's own (npu.py, assets),
        closed to later scripts. Every step runs even when another one fails."""
        if self.sandbox is None:
            return
        cwd = self._run_dir(run_id)
        steps = (
            ("close the run directory", lambda: os.chmod(cwd, 0o700)),
            ("kill leftover processes", self._kill_leftovers),
            ("remove home/", lambda: sandboxing.remove_tree(cwd / "home")),
            ("remove out/", lambda: sandboxing.remove_tree(cwd / "out")),
            ("purge scratch directories", self.sandbox.purge_scratch),
            ("purge IPC objects", self.sandbox.purge_ipc),
        )
        for name, step in steps:
            try:
                step()
            except Exception:
                log.exception("clean-up after run %s: could not %s", run_id, name)

    def _kill_leftovers(self) -> None:
        if not self.sandbox.kill_all():
            log.error("processes of %s are still alive; the next run is refused until they are gone",
                      self.sandbox.user)

    def _environment(self, track: Any, options: Dict[str, Any], cwd: Path) -> Dict[str, str]:
        env = dict(os.environ)
        env.update(self.base_env)
        env.update(getattr(track, "env", {}) or {})
        env["HF_HUB_OFFLINE"] = "1"
        env["PYTHONUNBUFFERED"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        # Imports resolve from the installed packages only, never from the directory of the script.
        env["PYTHONSAFEPATH"] = "1"
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        if self.sandbox is not None:
            home = cwd / "home"
            env.update({"HOME": str(home), "USER": self.sandbox.user, "LOGNAME": self.sandbox.user,
                        "TMPDIR": str(home / "tmp"), "HF_HOME": str(home / ".cache" / "huggingface")})
        # transformers' advisory logger output (clean_up_tokenization_spaces, pad_token_id defaults) is not part of
        # the migration story; real errors still surface as exceptions and non-zero exits.
        env.setdefault("TRANSFORMERS_VERBOSITY", "error")
        # Same for huggingface_hub: with HF_HUB_OFFLINE=1 every cached download logs a "Couldn't access the Hub to
        # check for update" warning on stderr (Track C, one per model); errors still raise.
        env.setdefault("HF_HUB_VERBOSITY", "error")
        # qb Runtime prints "Model constructed / launched / disposed" (model_impl.cc) at Info level on every
        # load; QBRUNTIME_LOG_LEVEL=warn keeps warnings and errors (value verified against qbruntime 1.x: "warn",
        # "off" or 3+ silence Info; "error"/"ERROR" are not recognised).
        env.setdefault("QBRUNTIME_LOG_LEVEL", "warn")
        env["QBLAB_RUN_ID"] = cwd.name
        env["QBLAB_OUT"] = str(cwd / "out")
        for key, value in (options or {}).items():
            env[f"QBLAB_OPT_{str(key).upper()}"] = str(value)
        image = (options or {}).get("image")
        if image:
            env["QBLAB_IMAGE"] = str(cwd / "assets" / Path(str(image)).name)
        return env

    def _server_command(self, track: Any, options: Dict[str, Any]) -> List[str]:
        command = list(track.server_command)
        if not Path(VLLM_BIN).exists() and getattr(track, "server_fallback_command", None):
            command = list(track.server_fallback_command)
        model = str((options or {}).get("model") or "")
        if not model and hasattr(track, "option_default"):
            model = track.option_default("model") or ""
        return [part.replace("{model}", model) for part in command]

    async def _wait_ready(self, state: _Run, server: asyncio.subprocess.Process, track: Any, deadline: float) -> bool:
        url = getattr(track, "ready_url", None)
        async with httpx.AsyncClient(timeout=2.0) as client:
            while time.monotonic() < deadline and not state.stopped and server.returncode is None:
                if url:
                    try:
                        response = await client.get(url)
                        if response.status_code == 200:
                            return True
                    except httpx.HTTPError:
                        pass
                else:
                    return True
                await asyncio.sleep(0.5)
        return False

    def _prune(self) -> None:
        try:
            dirs = sorted((p for p in self.run_root.iterdir() if p.is_dir()), key=lambda p: p.stat().st_mtime)
        except OSError:
            return
        for old in dirs[: max(0, len(dirs) - self.keep_runs)]:
            sandboxing.remove_tree(old)


def _make_readable(root: Path) -> None:
    """Directories 0755 and files 0644 below a freshly prepared run directory (nothing in it is a symlink we follow)."""
    for directory, _, files in os.walk(root):
        os.chmod(directory, 0o755)
        for name in files:
            path = os.path.join(directory, name)
            if not os.path.islink(path):
                os.chmod(path, 0o644)


def _sync_vision_cache() -> None:
    """Without a sandbox account (a developer box) scripts use the backend user's own ~/.mblt_model_zoo; fill it
    once from the prefetched artifacts. With an account every Track C run gets its own copy (_prepare_dir)."""
    if not VISION_CACHE_SRC.is_dir():
        return
    target = Path(os.path.expanduser("~/.mblt_model_zoo"))
    try:
        shutil.copytree(VISION_CACHE_SRC, target, dirs_exist_ok=True)
        os.chmod(target, 0o700)
    except OSError:
        log.warning("Could not copy mblt_vision artifacts from %s", VISION_CACHE_SRC, exc_info=True)


# ---- process helpers ------------------------------------------------------------------------------------------------
async def _spawn(command: List[str], cwd: Path, env: Dict[str, str],
                 sandbox: Optional[Sandbox] = None) -> asyncio.subprocess.Process:
    kwargs: Dict[str, Any] = {"cwd": str(cwd), "env": env, "stdout": subprocess.PIPE, "stderr": subprocess.PIPE,
                              "stdin": subprocess.DEVNULL, "limit": 1 << 20}
    if sandbox is not None:
        command = sandbox.wrap(command)
    if IS_WINDOWS:
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    return await asyncio.create_subprocess_exec(*command, **kwargs)


def _kill_group(proc: asyncio.subprocess.Process) -> None:
    if IS_WINDOWS:
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


async def _exited(proc: asyncio.subprocess.Process, timeout: float) -> bool:
    """Whether the process itself exits within `timeout` seconds.

    Not `proc.wait()`: that also waits for the output pipes to close, and a child the script left behind in another
    session can hold them open for as long as it likes.
    """
    deadline = time.monotonic() + timeout
    while proc.returncode is None:
        if time.monotonic() >= deadline:
            return False
        await asyncio.sleep(0.02)
    return True


async def _kill(proc: asyncio.subprocess.Process) -> None:
    """Terminates the whole process group, SIGKILL after a grace period."""
    if proc.returncode is not None:
        return
    if IS_WINDOWS:
        try:
            tk = await asyncio.create_subprocess_exec("taskkill", "/F", "/T", "/PID", str(proc.pid),
                                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            await tk.wait()
        except (OSError, FileNotFoundError):
            pass
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        await proc.wait()
        return
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            pass
        if await _exited(proc, KILL_GRACE_S):
            return


def _pumps(proc: asyncio.subprocess.Process, state: _Run, send: Send, t0: float,
           stream_names=("stdout", "stderr"), mark_first: bool = True) -> List[asyncio.Task]:
    loop = asyncio.get_running_loop()
    return [
        loop.create_task(_pump(proc.stdout, stream_names[0], state, send, t0, mark_first)),
        loop.create_task(_pump(proc.stderr, stream_names[1], state, send, t0, mark_first)),
    ]


async def _pump(stream: Optional[asyncio.StreamReader], name: str, state: _Run, send: Send, t0: float,
                mark_first: bool) -> None:
    if stream is None:
        return
    buffer = b""
    partial_sent = ""

    async def emit(raw: bytes, partial: bool = False) -> None:
        nonlocal partial_sent
        if name in state.quiet_streams:
            return
        text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        # Progress bars rewrite the line with \r; keep what the terminal would show.
        if "\r" in text:
            text = text.split("\r")[-1]
        if partial:
            if text == partial_sent:
                return
            partial_sent = text
        else:
            partial_sent = ""
        t = round(time.monotonic() - t0, 3)
        state.last_output = time.monotonic()
        if mark_first and state.first_output_s is None:
            state.first_output_s = t
        message: Dict[str, Any] = {"type": "line", "run_id": state.run_id, "stream": name, "text": text, "t": t}
        if partial:
            message["partial"] = True
        await send(message)

    while True:
        if STREAM_PARTIAL:
            try:
                chunk = await asyncio.wait_for(stream.read(4096), timeout=0.1)
            except asyncio.TimeoutError:
                if buffer:
                    await emit(buffer, partial=True)
                continue
        else:
            chunk = await stream.read(4096)
        if not chunk:
            break
        state.last_output = time.monotonic()
        buffer += chunk
        while b"\n" in buffer:
            line, buffer = buffer.split(b"\n", 1)
            await emit(line)
        if len(buffer) > 65536:
            await emit(buffer)
            buffer = b""
    if buffer:
        await emit(buffer)


def _result_image(out_dir: Path) -> Optional[Dict[str, str]]:
    """out/ belongs to the script, so only a regular file of a sane size is read: a symlink planted there must not
    make the backend send some other file to the browser."""
    for name, mime in RESULT_IMAGES:
        try:
            fd = os.open(out_dir / name, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        except OSError:
            continue
        with os.fdopen(fd, "rb") as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= RESULT_IMAGE_MAX_BYTES:
                continue
            return {"mime": mime, "data_base64": base64.b64encode(handle.read(RESULT_IMAGE_MAX_BYTES)).decode("ascii")}
    return None
