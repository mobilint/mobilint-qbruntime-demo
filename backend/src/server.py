"""qb Runtime Migration Lab backend: FastAPI on :5000 (HTTP + WebSocket), see docs/CONTRACT.md."""
import asyncio
import logging
import os
import re
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional, Tuple

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

import guard
from runner import Runner
from telemetry import NPUMetrics, Telemetry
from tracks import BOARD, Track, load_tracks, tracks_root

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
log = logging.getLogger("qblab")

# Pages allowed to talk to this backend (the kiosk frontend). A browser sends Origin with every WebSocket handshake
# and cross-site request, so a page from anywhere else cannot start or reset a run through the visitor's browser.
# QBLAB_ALLOWED_ORIGINS is a comma-separated list; "*" turns the check off (development only).
ALLOWED_ORIGINS: List[str] = [origin.strip().rstrip("/") for origin in os.environ.get(
    "QBLAB_ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",") if origin.strip()]
HUB_REPO_RE = re.compile(r"mobilint/[A-Za-z0-9][A-Za-z0-9._-]{0,95}")
OPTION_VALUE_MAX = 4096


def origin_allowed(origin: Optional[str], required: bool) -> bool:
    if "*" in ALLOWED_ORIGINS:
        return True
    if origin is None:
        return not required
    return origin.rstrip("/") in ALLOWED_ORIGINS


def clean_options(track: Track, options: Any) -> Tuple[Dict[str, str], Optional[str]]:
    """Keeps the options the track declares, as strings. Returns (options, reason the run is refused or None).

    The values end up in the child environment and, for Track A, in the server command line, so nothing but a
    Hub repository id may stand in for {model}: not a local directory, not a command-line switch.
    """
    declared = {str(option.get("key")) for option in track.options}
    cleaned: Dict[str, str] = {}
    for key, value in (options.items() if isinstance(options, dict) else []):
        if key not in declared or isinstance(value, (dict, list)) or value is None:
            continue
        text = str(value)
        if len(text) > OPTION_VALUE_MAX or "\x00" in text:
            return {}, f"option {key} is not valid"
        cleaned[key] = text
    if track.server_command:
        model = cleaned.get("model") or track.option_default("model") or ""
        if not HUB_REPO_RE.fullmatch(model):
            return {}, "the model must be a mobilint/<name> repository"
        cleaned["model"] = model
    return cleaned, None


class State:
    tracks: Dict[str, Track] = {}
    board: str = BOARD
    metrics: Optional[NPUMetrics] = None
    runner: Optional[Runner] = None
    telemetry: Optional[Telemetry] = None
    telemetry_task: Optional[asyncio.Task] = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    State.metrics = NPUMetrics()
    State.tracks = load_tracks(tracks_root())
    State.runner = Runner(base_env={"QBLAB_TARGET_DEVICE": State.board})
    State.telemetry = Telemetry(State.metrics, lambda: bool(State.runner and State.runner.busy))
    State.telemetry_task = asyncio.create_task(State.telemetry.run())
    log.info("board=%s tracks=%s run_root=%s scripts run as %s", State.board, sorted(State.tracks),
             State.runner.run_root, State.runner.sandbox.user if State.runner.sandbox else "the backend user")
    try:
        yield
    finally:
        State.telemetry_task.cancel()
        await State.runner.stop()


app = FastAPI(title="qb Runtime Migration Lab", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=ALLOWED_ORIGINS, allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def refuse_foreign_origins(request: Request, call_next):
    # Reads without an Origin header are not cross-site browser requests (curl, health checks) and pass. Anything
    # that changes state (POST /api/reset) must come from an allowed page, like the WebSocket.
    must_name_origin = request.method not in ("GET", "HEAD", "OPTIONS")
    if not origin_allowed(request.headers.get("origin"), required=must_name_origin):
        return JSONResponse({"detail": "origin not allowed"}, status_code=403)
    return await call_next(request)


@app.get("/api/health")
async def health() -> Dict[str, Any]:
    return {
        "ok": True,
        "device": {"name": State.metrics.name if State.metrics else None,
                   "available": bool(State.metrics and State.metrics.available)},
        "board": State.board,
        "hf_offline": os.environ.get("HF_HUB_OFFLINE", "0") == "1",
        "busy": bool(State.runner and State.runner.busy),
        "run_id": State.runner.current_run_id if State.runner else None,
    }


@app.get("/api/tracks")
async def tracks() -> Dict[str, Any]:
    return {"tracks": [track.to_dict() for track in State.tracks.values()]}


@app.get("/api/assets/{track_id}/{file}")
async def asset(track_id: str, file: str):
    track = State.tracks.get(track_id)
    if track is None or "/" in file or "\\" in file or file.startswith("."):
        raise HTTPException(404)
    path = track.dir / "assets" / file
    if not path.is_file():
        raise HTTPException(404)
    return FileResponse(path)


@app.post("/api/reset")
async def reset() -> Dict[str, Any]:
    killed = await State.runner.stop() if State.runner else False
    return {"ok": True, "killed": killed}


@app.websocket("/ws")
async def websocket(ws: WebSocket) -> None:
    if not origin_allowed(ws.headers.get("origin"), required=True):
        await ws.close(code=1008)  # refused before the handshake completes (HTTP 403)
        return
    await ws.accept()
    runner = State.runner
    telemetry = State.telemetry
    own_run_id: Optional[str] = None

    async def send(message: Dict[str, Any]) -> None:
        try:
            await ws.send_json(message)
        except Exception:
            pass  # the socket went away; the run finishes on its own and the runner frees itself

    try:
        while True:
            msg = await ws.receive_json()
            kind = msg.get("type")
            if kind == "subscribe_telemetry":
                telemetry.subscribe(ws)
                await send(await telemetry.snapshot())
            elif kind == "stop":
                await runner.stop(msg.get("run_id"))
            elif kind == "run":
                run_id = str(msg.get("run_id") or "")
                track = State.tracks.get(str(msg.get("track")))
                code = str(msg.get("code") or "")
                if track is None:
                    await send({"type": "rejected", "run_id": run_id, "reason": "unknown_track", "detail": f"no track {msg.get('track')!r}"})
                    continue
                if runner.busy:
                    await send({"type": "rejected", "run_id": run_id, "reason": "busy", "detail": f"run {runner.current_run_id} is still active"})
                    continue
                verdict = guard.check(track.npu_code, code, track.edit_lines)
                if not verdict.ok:
                    await send({"type": "rejected", "run_id": run_id, "reason": verdict.reason, "detail": verdict.detail})
                    continue
                options, refused = clean_options(track, msg.get("options"))
                if refused:
                    await send({"type": "rejected", "run_id": run_id, "reason": "forbidden_code", "detail": refused})
                    continue
                if runner.start(run_id, track, code, options, send) is None:
                    await send({"type": "rejected", "run_id": run_id, "reason": "busy", "detail": f"run {runner.current_run_id} is still active"})
                    continue
                own_run_id = run_id
            else:
                await send({"type": "rejected", "run_id": str(msg.get("run_id") or ""), "reason": "unknown_track",
                            "detail": f"unknown message type {kind!r}"})
    except WebSocketDisconnect:
        pass
    except Exception:
        log.exception("websocket handler failed")
    finally:
        telemetry.unsubscribe(ws)
        if own_run_id and runner.current_run_id == own_run_id:
            # The browser that started the run is gone (reload / navigation): free the NPU for the next visitor.
            await runner.stop(own_run_id)
