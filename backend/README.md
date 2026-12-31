# qb Runtime Migration Lab - backend

FastAPI + WebSocket service that runs the visitor's `npu.py` on the MLX-A1 (ARIES NPU) and streams the output
to the frontend. Message shapes are defined in `docs/CONTRACT.md`; this backend adds fields but never renames one.

## How it works

```
backend/
  src/server.py      HTTP routes + /ws; owns one Runner, one Telemetry loop
  src/tracks.py      loads tracks/<id>/{track.yaml,gpu.py,npu.py}; strips "# [edit...]" markers -> edit_lines
  src/guard.py       locked-line diff + AST allow-list (imports, names, os.* / sys.* attribute chains)
  src/sandbox.py     the unprivileged account scripts run as, and the clean-up after each run
  src/runner.py      one run at a time: fresh /run/qblab/<run_id>, subprocess in its own process group,
                     line streaming, timeout / stop kill, optional server phase (Track A), result image
  src/telemetry.py   mobilint-ml (mbltml) reader, 1 s broadcast to subscribers
  tracks/a|b|c/      the product: gpu.py (reference) and npu.py (template with slot markers), track.yaml
  tests/             pytest, no hardware needed
```

A `run` message goes: `unknown_track` -> `busy` -> `guard.check(template, code, edit_lines)` -> option check ->
`accepted`. Only the options the track declares are kept; for Track A the model must look like a
`mobilint/<name>` repository because it becomes an argument of the server command. The
runner writes the code to `<run_root>/<run_id>/npu.py`, copies the track's `assets/` and helper `*.py`
(`server_fallback.py`), creates `out/`, and spawns `run_command` with `HF_HUB_OFFLINE=1`, `PYTHONUNBUFFERED=1`,
`QBLAB_OUT`, `QBLAB_IMAGE`, `QBLAB_RUN_ID`, `QBLAB_TARGET_DEVICE`, `QBLAB_OPT_<KEY>`. stdout/stderr are read
concurrently, each line becomes `{"type":"line","stream":...,"text":...,"t":<s since spawn>}`; `\r` progress
bars keep their last segment. `exit` carries `code`, `elapsed_s`, `first_output_s`, `killed`, `timeout` and the
extra field `server_ready_s`. When `result_image: true` and `out/result.{jpg,jpeg,png}` exists, an `image`
message precedes `exit`. The last 10 run dirs are kept for debugging (without `out/` and `home/` when sandboxed).

**Track A server phase.** If `server_command` is set the runner first starts it (stream `server`), polls
`ready_url` every 0.5 s with httpx until HTTP 200 (bounded by `server_timeout_s` and the track timeout), then runs
the client. `{model}` in the command is replaced by the selected model option. When `/opt/vllm/bin/vllm` does not
exist (`QBLAB_VLLM_BIN` overrides the path) `server_fallback_command` is used instead:
`tracks/a/server_fallback.py` is a ~100-line OpenAI-compatible server (`GET /v1/models`, streaming and plain
`POST /v1/chat/completions`) on top of `transformers_mblt`. The server is killed with the client.

**Sandbox.** `guard.py` cannot contain a script on its own (numpy, torch, cv2 and PIL do file I/O and unpickle
data), so every process of a run, the Track A server included, is started as the account named by
`QBLAB_SANDBOX_USER` (`visitor`, uid 10001, created in the image) with no supplementary groups. The run directory
is root-owned: the script can read `npu.py` and `assets/` and write only to `out/` and `home/` (its `HOME`, with
`TMPDIR`, the transformers module cache and, for Track C, a private copy of the `.mxq` files). `PYTHONSAFEPATH=1`
keeps the script's directory off `sys.path`. After the run the backend kills every remaining process of the
account (also ones that left the process group: they are frozen first, so forking does not outrun the kill),
deletes its files in `/tmp`, `/var/tmp`, `/dev/shm`, `/dev/mqueue` and `/run/lock` and its System V IPC objects,
removes `home/` and `out/` (everything the script could write in its run directory) and closes what is left
(root's `npu.py` and assets, 0700, kept for debugging). The steps are independent: one that fails is logged and
the others still run. A run is refused while processes of the account are still alive. The result image is read without following symlinks. A backend running as root without
`QBLAB_SANDBOX_USER` refuses to start; a non-root backend without the variable (tests, a developer box) runs
scripts as itself. The container side is in `docker-compose.yml`: no `privileged`, `devices: /dev/aries0` only,
`cap_drop: ALL` plus SETUID / SETGID / KILL / CHOWN / FOWNER / DAC_OVERRIDE for the account switch and clean-up,
`no-new-privileges`, a pids limit, read-only mounts, ports on `127.0.0.1`, and size-limited tmpfs mounts for the
run root (2 GB), `/tmp` (1 GB), `/var/tmp` and `/run/lock`, the only places a script can write, so it cannot fill
the disk. What remains to
a script: the NPU, CPU and memory until the timeout (the container has no memory limit: the models need the
room), and the container's network.

**Origins.** The WebSocket handshake must carry an `Origin` listed in `QBLAB_ALLOWED_ORIGINS`; HTTP requests that
carry another `Origin` get 403. Requests without the header pass only when they read (`GET`, e.g. curl on
`/api/health`); `POST /api/reset` needs an allowed `Origin` too. The header is what a browser cannot forge, so this
stops other web pages; other machines are kept out by the `127.0.0.1` port binding, not by this list. A script
running in the sandbox is neither: it shares the backend's network namespace, so it can reach this API with a
made-up `Origin` (it can stop or reset its own run, and gets `busy` for a new one) and the other containers on
`mblt_int`. Closing that needs a network namespace or firewall rule per run and is not done here.

**Stop / timeout.** Processes start with `start_new_session=True` (Linux) and are killed with `os.killpg`
(SIGTERM, 2 s grace, SIGKILL). On Windows (tests only) `CREATE_NEW_PROCESS_GROUP` + `taskkill /F /T`. A WebSocket
disconnect kills the run that socket started. `POST /api/reset` kills whatever is running.

**Telemetry.** `telemetry.py` initialises `mbltml` once, looks for an `ARIES_RB` device, and reads power /
temperature / memory / utilisation (`mbltmlGetTotalUtilization`; a 0..1 value is scaled to percent). Reads run in
a thread so the event loop never blocks. With `NPU_METRICS_WHILE_BUSY=0` the numeric fields are `null` while a run
is active. Without the SDK the loop still runs and sends `null` values, so the frontend never waits.

**Board.** The demo targets the released `aries-rb` (MLX-A1) with the released SDK from PyPI. LLM repositories on
the Hub carry the board suffix (`mobilint/<name>-aries-rb`; there is no unsuffixed
`mobilint/Llama-3.2-1B-Instruct`), and that is what `track.yaml` and npu.py name. `/api/health` and `/api/tracks`
entries report `board: "aries-rb"`.

## Mounts

| host | container | notes |
|---|---|---|
| `./hf/hub` | `/hf/hub:ro` (`HF_HUB_CACHE`) | LLM repositories, filled by `./download.sh` |
| `./backend/src` | `/src:ro` | live code |
| `./backend/tracks` | `/tracks:ro` | live tracks |
| `./hf/mblt_model_zoo` | `/mblt_model_zoo:ro` | `.mxq` files for Track C |
| `/dev/aries0` | device (`devices:`) | the only host device in the container; `QBLAB_NPU_DEVICE` picks another node |

Why the extra mount: `mblt_vision` downloads artifacts with `hf_hub_download(..., local_dir=~/.mblt_model_zoo)`
and insists the cache dir is writable, `0700` and owned by the current uid (otherwise it silently switches to
`/tmp/mblt_model_zoo-<uid>`). A read-only bind mount fails that check, so the runner copies
`QBLAB_VISION_CACHE_SRC` (default `/mblt_model_zoo`) into `home/.mblt_model_zoo` of every Track C run (a few MB).
Offline `hf_hub_download` with `local_dir` returns the local file when the HEAD request fails, which is what makes
`MBLT_Engine("yolo11n")` work with `HF_HUB_OFFLINE=1`.

The run root `/run/qblab` is a 2 GB tmpfs (`docker-compose.yml`). The last 10 run directories are kept, without
their `out/` and `home/`. Port `5000` is the API, published on
`127.0.0.1` (`QBLAB_BIND_ADDR`).

## Environment variables

| variable | default | meaning |
|---|---|---|
| `QBLAB_TARGET_DEVICE` | `aries-rb` | exported to every child process |
| `QBLAB_SANDBOX_USER` | `visitor` (image) | account every script runs as; required when the backend is root |
| `QBLAB_ALLOWED_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | pages allowed to use the API / WebSocket; `*` disables the check |
| `HF_HUB_CACHE` | `/hf/hub` (image) | read-only model cache |
| `QBLAB_TRACKS_DIR` | `/tracks` (image) | tracks directory |
| `QBLAB_RUN_ROOT` | `/run/qblab` (Linux), `<tmp>/qblab` elsewhere | per-run working dirs |
| `QBLAB_VISION_CACHE_SRC` | `/mblt_model_zoo` | prefetched mblt_vision files copied to `~/.mblt_model_zoo` |
| `QBLAB_VLLM_BIN` | `/opt/vllm/bin/vllm` | existence of this file selects `server_command` vs fallback |
| `QBLAB_STREAM_PARTIAL` | `0` | `1` also sends unterminated chunks (token streams) as `line` messages with `partial: true`; the final `line` for that row follows without the flag |
| `NPU_METRICS_WHILE_BUSY` | `1` | `0` blanks telemetry while a run is active |
| `HF_HUB_OFFLINE` | `1` (image) | passed to every child; set to `0` on a developer box with network |

## Running the tests

```
python -m pytest backend/tests -q
```

Needs `fastapi`, `httpx`, `pyyaml`, `pytest` (no SDK, no hardware; `pip install -e backend[dev]` pulls the SDK
packages too, which only resolve on the box, so a plain venv with those four packages is enough). The runner tests
spawn real `python` subprocesses (`sys.executable`), check line order, exit codes, timeout kill, stop kill, the
server-phase handshake against a tiny HTTP server, and run on Windows through the temp run root.

## Docker

`backend.Dockerfile` follows `aries-llm-demo`: `python:3.12-slim-trixie`, uv, CPU torch, then the
`pyproject.toml` dependencies from PyPI (released `mobilint-qb-runtime`, `mobilint-ml`, `transformers-mblt`,
`mblt-vision-python`; no wheel is bundled); an import check asserts
`qbruntime, mbltml, transformers_mblt, mblt_vision, fastapi, openai` all load. Build from `backend/`:

```
docker build -f backend.Dockerfile -t qblab-backend .
docker build -f backend.Dockerfile --build-arg QBLAB_INSTALL_VLLM=0 -t qblab-backend .   # skip the vllm venv
```

## Decisions

- **Hub ids**: suffixed repositories (`mobilint/Llama-3.2-1B-Instruct-aries-rb`) are the only ones that exist, so
  the visible npu.py shows the suffixed id. Dropdown entries were
  verified against the Hub listing (Llama 3.2 1B, Qwen2.5 1.5B, HyperCLOVA X SEED 0.5B for Track A; plus EXAONE 3.5
  2.4B, Qwen3 0.6B / 1.7B for Track B). Qwen3 models are listed last and labelled "(thinking)": they emit a
  `<think>` block and the minimal template passes no `enable_thinking=False`.
- **Track B load kwargs**: the Hub repos carry an `auto_map` to the `transformers_mblt` classes, so npu.py passes
  `trust_remote_code=True` to the tokenizer and the model and imports nothing else (verified on an RB box: the
  backend is imported lazily by transformers). `transformers_mblt` 0.8.0 has no environment-driven defaults for
  `dev_no`, `core_mode`, `target_clusters` (defaults `dev_no=0`, `core_mode="auto"`). Both
  gpu.py and npu.py use `apply_chat_template(..., return_dict=True)` + `generate(**inputs)` so the same code works
  on transformers 4.5x and 5.x.
- **Track A server**: `vllm serve <repo> --trust-remote-code --port 8000` through `/opt/vllm/bin/vllm`.
  `vllm-mblt` 0.11.0 pins `vllm==0.32.0` whose x86 wheels pull CUDA torch (several GB) and may not resolve
  with the pinned SDK; the Dockerfile installs it best-effort in a separate uv venv and prints
  `vllm-mblt not installed` on failure, in which case `server_fallback.py` serves the same API. The shipped
  `transformers-mblt serve` CLI would also work but is a transformers-internal API; the fallback keeps the OpenAI
  path explicit and small.
- **Track C API** (mblt-vision-python 0.0.6, verified from source): `from mblt_vision import MBLT_Engine`;
  `MBLT_Engine("yolo11n" | "yolo26n" | "yolo11n-pose" | "yolo11n-seg" | "yolo26n-depth" | "yolo26n-sem")`;
  `model.preprocess(path)`, `model(x)`, `model.postprocess(out)` -> `Results` with `.plot(source_path, save_path=)`,
  `.box_cls` (`[N, 6+]` = x1,y1,x2,y2,conf,cls,...; `None` for depth / semantic segmentation);
  `mblt_vision.utils.datasets.get_coco_label(i)`. The model YAMLs default to `conf_thres=0.001` and
  `postprocess()` hands that value to `Results`, so `plot()` draws every candidate box (~250 on bus.jpg, all "0%")
  unless the threshold is raised first: `model.set_postprocess_thresholds(conf_thres=0.25)` (ultralytics' default
  `conf`). The depth and semantic postprocessors have no `set_threshold` and reject a `conf_thres` kwarg, hence the
  `hasattr` guard in npu.py.
- **opencv**: `opencv-python-headless` is not listed because `mblt-vision-python` and `transformers-mblt` require
  `opencv-python`; installing both breaks `cv2`. The image installs `libgl1`/`libglib2.0-0` for the GUI build.
- **Guard** is stricter than the contract minimum: dunder attribute access, `getattr`/`setattr`, `globals`,
  `sys.modules`/`sys.path`, and assignment to `os.environ` are refused as well. It is still only a filter (see
  **Sandbox**): adding names to it is not how a script is contained. Trailing whitespace, CRLF and
  trailing blank lines are tolerated when diffing locked lines.
- **Slots** in Track C cover the whole mblt_vision-specific part (imports, engine, postprocess, printing) so the
  frontend's "only slot lines may differ from gpu.py" invariant holds; the option-backed slots are `image` and
  `task`.
- **Partial lines**: contract-pure by default (a line is sent when `\n` arrives). `QBLAB_STREAM_PARTIAL=1` enables
  token-by-token output for the LLM tracks; the frontend may ignore the `partial` flag.

## Not verified without hardware

- (Since verified on an RB box.) `from_pretrained(..., trust_remote_code=True)` on the NPU, `MBLT_Engine` runs, result
  image rendering, tokens/s figures.
- `vllm-mblt` installation and `vllm serve` start-up time (`server_timeout_s: 150` is a guess).
- `mbltml` readings: field units, whether `mbltmlGetTotalUtilization` returns a ratio or a percent (both handled).
- The container gets `/dev/aries0` only and scripts open it as uid 10001 (`run.sh` refuses to start when the
  node is not `rw` for others). Checked with a pre-release SDK on an
  aries-rc board (telemetry as root, Track B generation as uid 10001); **not yet on an aries-rb box with the
  released SDK**. The node must be readable and writable for others (`crw-rw-rw-`, what the ARIES driver creates);
  `ls -l /dev/aries0` on the box shows it.
- The models must be readable for others on the host (`download.sh` runs `chmod -R a+rX hf`).
- (Since verified: the image builds on x86_64 Linux with the PyPI releases named in `pyproject.toml`.)
- Whether every Hub repository above is public; `download.sh` reports the ones that need `hf auth login`.
