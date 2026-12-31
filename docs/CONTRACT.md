# Frontend ↔ Backend contract

Backend: FastAPI on port 5000 (container `qblab_backend`). Frontend: Next.js on port 3000 (container `qblab_frontend`).
The browser talks to the backend directly at `http://<host>:5000` (`NEXT_PUBLIC_BACKEND_URL`, default `http://localhost:5000`).

## Repository layout

```
backend/
  backend.Dockerfile      python:3.12-slim-trixie + uv; installs the pyproject deps (released SDK from PyPI)
  pyproject.toml
  src/server.py           FastAPI app (HTTP + WebSocket)
  src/tracks.py           loads backend/tracks/*/track.yaml + gpu.py + npu.py
  src/runner.py           one run at a time: spawn `python npu.py`, stream lines, kill on stop/timeout
  src/guard.py            slot-diff check + AST whitelist
  src/sandbox.py          unprivileged account the scripts run as
  src/telemetry.py        NPU utilisation / power / temperature via mobilint-ml (mbltml)
  tracks/<id>/track.yaml  metadata (see below)
  tracks/<id>/gpu.py      "Before" code, read-only, never executed
  tracks/<id>/npu.py      "After" code, executed verbatim (after slot substitution by the frontend)
  tracks/<id>/assets/     sample images
frontend/                 Next.js (app router, TypeScript), @monaco-editor/react, no MUI
docker-compose.yml
```

## Edit slots

In `npu.py`, a line that the visitor may change ends with a marker comment:

```python
model_id = "mobilint/Llama-3.2-1B-Instruct"   # [edit:model]
messages = [{"role": "user", "content": "Explain edge AI."}]   # [edit:prompt]
from mblt_vision import MBLT_Engine   # [edit]
```

The backend strips the markers before sending `npu_code` and reports them as `edit_lines`.
The frontend substitutes dropdown / text-field values into the matching slot line (string replacement of the
quoted literal on that line). In guide mode the whole After editor is read-only: the controls are the only way
to change the code. In hands-on mode the slot lines are freely editable; the other lines stay read-only.

On `run`, the backend compares the submitted code with the stripped template line by line: a non-slot line that
differs → `rejected` with reason `locked_line`. Then an AST whitelist runs over the whole file:
allowed imports `transformers, transformers_mblt, mblt_vision, openai, torch, PIL, numpy, cv2, time, sys, json, os.environ (read only via os.environ / os.getenv)`;
forbidden names/calls `open, exec, eval, compile, __import__, subprocess, socket, shutil, pathlib, importlib, os.system, os.popen, os.remove, os.unlink, os.rmdir, os.makedirs, os.chdir`.
Violation → `rejected` with reason `forbidden_code` and a one-line `detail`.
The whitelist is a filter, not the security boundary: the script runs as an unprivileged account in a container
without host devices other than the NPU (backend/README.md, "Sandbox").

## HTTP

- `GET /api/health` → `{ "ok": true, "device": {"name": "aries-rb" | null, "available": bool}, "hf_offline": bool, "busy": bool }`
- `GET /api/tracks` → `{ "tracks": [Track] }`

```jsonc
Track = {
  "id": "a" | "b" | "c",
  "title": "LLM Serving",
  "subtitle": "OpenAI-compatible API",
  "badge": "0 lines rewritten",
  "audience": "App developers",
  "gpu_steps": ["Export", "TensorRT build", "INT8 calibration", "Tune"],   // shown under the Before pane
  "npu_steps": ["Pull from Hub", "Run"],
  "gpu_code": "...",            // Before pane, read-only
  "npu_code": "...",            // After pane, markers stripped
  "edit_lines": [{"line": 4, "name": "model"}, {"line": 7, "name": "prompt"}, {"line": 1, "name": null}],  // 1-based
  "options": [                  // UI controls; each targets a slot name
    {"key": "model", "label": "Model", "type": "select", "default": "mobilint/Llama-3.2-1B-Instruct",
     "values": [{"value": "mobilint/Llama-3.2-1B-Instruct", "label": "Llama 3.2 1B"}]},
    {"key": "prompt", "label": "Prompt", "type": "text", "default": "Explain edge AI in one paragraph."},
    {"key": "image", "label": "Image", "type": "image", "default": "bus.jpg",
     "values": [{"value": "bus.jpg", "label": "Bus", "url": "/api/assets/c/bus.jpg"}]}
  ],
  "steps": [                    // guide mode
    {"title": "Register the NPU backend", "text": "One import, one call.", "highlight": [1, 4]},
    {"title": "Point at the NPU build", "text": "...", "highlight": [6]},
    {"title": "Drop .to(\"cuda\")", "text": "...", "highlight": [8, 13]},
    {"title": "Run", "text": "Press Run on NPU. A fresh python process starts; nothing was preloaded.", "highlight": []}
  ],
  "run_command": "python npu.py",
  "server_command": "vllm serve mobilint/Llama-3.2-1B-Instruct --trust-remote-code" | null,   // display only
  "result_image": bool,         // track c: expect an image at exit
  "default_prompt": "..."
}
```

- `GET /api/assets/{track}/{file}` → static file from `tracks/<track>/assets/`
- `POST /api/reset` → kills any running process → `{ "ok": true }` (403 without an allowed `Origin`)

## WebSocket `/ws`

Client → server:

```jsonc
{ "type": "run",  "run_id": "uuid", "track": "b", "code": "<full npu.py text>", "options": {"model": "...", "prompt": "...", "image": "bus.jpg"} }
{ "type": "stop", "run_id": "uuid" }
{ "type": "subscribe_telemetry" }
```

Server → client:

```jsonc
{ "type": "accepted", "run_id": "uuid", "command": ["python", "npu.py"], "cwd": "/run/qblab/<run_id>" }
{ "type": "rejected", "run_id": "uuid", "reason": "busy" | "locked_line" | "forbidden_code" | "unknown_track", "detail": "line 9 is read-only" }
{ "type": "line",     "run_id": "uuid", "stream": "stdout" | "stderr" | "server", "text": "loading model...", "t": 1.234 }   // t = seconds since spawn
{ "type": "line",     "run_id": "uuid", "stream": "stdout", "text": "Edge AI is", "t": 2.1, "partial": true }   // unfinished line (token stream); the client replaces its last partial line of that stream; the finished line follows without the flag
{ "type": "image",    "run_id": "uuid", "mime": "image/jpeg", "data_base64": "..." }
{ "type": "exit",     "run_id": "uuid", "code": 0, "elapsed_s": 12.3, "first_output_s": 2.8, "killed": false, "timeout": false }
{ "type": "telemetry", "ts": 1767000000.0, "npu": {"name": "aries-rb", "util_pct": 58.0, "power_w": 19.2, "temp_c": 46.0, "mem_used_mb": 812, "mem_total_mb": 16384} }   // every 1 s after subscribe; fields null when unknown
```

Rules:
- The WebSocket handshake is refused (HTTP 403) unless its `Origin` is listed in `QBLAB_ALLOWED_ORIGINS`
  (default: the frontend at `http://localhost:3000`).
- One run at a time. `run` while busy → `rejected: busy`.
- `options`: keys the track does not declare are dropped. Track `a`: `model` must be a `mobilint/<name>` repository
  → otherwise `rejected: forbidden_code`.
- The script runs in a fresh working directory `/run/qblab/<run_id>` containing `npu.py` and a copy of `assets/`
  (both read-only to the script; `out/` is writable).
  Environment: `HF_HUB_OFFLINE=1`, `QBLAB_OUT=<cwd>/out`, `QBLAB_IMAGE=<cwd>/assets/<image>`, `PYTHONUNBUFFERED=1`, plus the
  backend's own environment (device selection variables). Options are also exported as `QBLAB_OPT_<KEY>`.
- Timeout: 180 s for track `a` (server start + client), 120 s for `b` and `c` → process group killed, `exit.timeout = true`.
- Track `a`: the runner first starts the server command (`vllm serve ...`, or `transformers-mblt serve ...` when
  `/opt/vllm/bin/vllm` does not exist), streams its lines with `stream: "server"`, polls `ready_url` until HTTP 200,
  (once the client process has exited the server is killed and its remaining output is not forwarded: nanobind /
  resource_tracker shutdown noise never reaches the screen),
  then spawns the client `npu.py`. The server is killed when the client exits.
- Track `c`: when `QBLAB_OUT/result.jpg` (or `.png`) exists at exit, the runner sends one `image` message before `exit`.
- `stop` and `POST /api/reset` kill the process group; the `exit` message carries `killed: true`.

## Frontend behaviour

- Tabs A / B / C. Guide mode (default) and Hands-on toggle. Keyboard: `Ctrl+Enter` run, `Esc` reset, `F11` fullscreen.
- Before pane (read-only Monaco, python) and After pane (Monaco; slot lines editable, others read-only via
  `onDidChangeModelContent` revert). Changed lines highlighted (added / modified) using a line diff of `gpu_code` vs `npu_code`.
- Counter: `0 lines rewritten · N lines changed` where N = number of After lines that differ from Before (LCS line diff);
  `M lines total` beneath.
- Output pane: terminal look, autoscroll, `server` lines dimmed with a `[server]` prefix; `exit` prints
  `exit 0 · 12.3 s · first output 2.8 s`. Result image (track c) shown next to the output.
- Telemetry gauges (util %, W, °C) from the `telemetry` stream; show `—` when null.
- Idle 90 s without input → back to guide mode step 1 with the template code (does not kill a running process).
- Idle 30 s on the attract overlay: typed Before→After animation, "Press any key to try". Any key or click dismisses.
- QR code (bottom-right) for `NEXT_PUBLIC_REPO_URL` (default `https://github.com/mobilint/mobilint-qbruntime-demo`).
- Language: English UI strings in one `i18n.ts` file so Korean / Japanese / Chinese can be added later.
- 1920×1080 is the design target; it must still be usable at 1280 wide.
