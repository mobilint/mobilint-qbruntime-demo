# qb Runtime Migration Lab

**One SDK. Any Model. Zero Rewrites.**

A hands-on demo for the SDK qb zone at CES 2027 (Booth #10326, LVCC North Hall). It runs on an
MLX-A1 edge AI box (Mobilint ARIES NPU, Ubuntu 22.04). Visitors see GPU code on the left, the
NPU version on the right, count the lines that changed, and press **Run on NPU**. Every run spawns
a fresh Python process on the box; nothing is preloaded and nothing is simulated.

| Track | What changes | Model |
|---|---|---|
| A · LLM Serving | `base_url` and model id of an OpenAI client; `vllm serve` starts live | Llama-3.2-1B-Instruct |
| B · Transformers | `import transformers_mblt`, `register()`, model id, drop `.to("cuda")` | Llama-3.2-1B, Qwen3-0.6B/1.7B, HyperCLOVA X SEED 0.5B |
| C · Vision | Ultralytics `YOLO(...)` becomes `mblt_vision` `YOLO11n()` with the same call shape | YOLO11n (detect / pose / seg) |

The code shown on screen is the code that runs: [`backend/tracks/<a|b|c>/gpu.py`](backend/tracks)
is the "Before" pane and `npu.py` is the "After" pane.

## Install (online, once)

```bash
git clone https://github.com/mobilint/mobilint-qbruntime-demo.git ~/mobilint-qbruntime-demo
cd ~/mobilint-qbruntime-demo
./update.sh   # driver, Docker images, model download into ./hf/hub
./run.sh      # offline from here on (HF_HUB_OFFLINE=1); then open http://localhost:3000 (F11 = fullscreen)
```

`update.sh` installs the ARIES driver and `mobilint-cli` from the Mobilint apt repository (like the other
ARIES demos), downloads every model referenced by the tracks with `download.sh` (uv venv + huggingface-hub),
and builds the two Docker images. `run.sh` starts the containers with `--no-build --pull never`; like the other
demos it does not open a browser, so open http://localhost:3000 yourself (F11 for fullscreen). `stop.sh` stops
them. A desktop launcher (`qbruntime-demo.desktop`) is installed for the booth.

## Layout

```
backend/     FastAPI + WebSocket. Spawns one python process per run, streams its stdout, reads NPU telemetry.
  tracks/    a/ b/ c/: track.yaml, gpu.py (Before), npu.py (After), assets/
frontend/    Next.js kiosk: Monaco diff panes, edit-slot locking, output terminal, gauges, attract loop.
docs/        CONTRACT.md (frontend ↔ backend)
scripts/     download_models.py (called by download.sh)
```

## Hands-on safety

Only the lines that differ between GPU and NPU code are editable. The backend rejects any other
change (`locked_line`) and runs an AST allowlist over the submitted file (`forbidden_code`). That
check keeps visitors on the migration story; it is not what protects the box, because the allowed
libraries (numpy, torch, cv2, PIL) can read and write files themselves. Accepted code is therefore
treated as untrusted:

- it runs as the unprivileged `visitor` account, never as root, in a fresh directory it cannot write
  to except `out/` and a per-run home; whatever it leaves running or in `/tmp` is removed after the run;
- the backend container is not `privileged`, sees only the NPU device node (`/dev/aries0`) instead of
  the host's `/dev`, and mounts the source, the tracks and the models read-only;
- ports 3000 / 5000 / 8000 are published on `127.0.0.1` only, and the backend accepts browser
  connections only from the kiosk page (`QBLAB_ALLOWED_ORIGINS`).

A script can still use the NPU, the CPU, memory and the container's network for the length of its
run (per-run timeout); what it can write is capped by size-limited tmpfs mounts. Real errors are shown as they are; **Reset** restores the solution.

## Development

- Backend tests: `python -m pytest backend/tests -q`
- Frontend: `cd frontend && npm ci && NEXT_PUBLIC_MOCK=1 npm run dev` (in-browser fake backend),
  or `node scripts/mock-backend.mjs` for the WebSocket contract without a box.
- Contract between the two halves: [`docs/CONTRACT.md`](docs/CONTRACT.md).

## Related

- [transformers-mblt](https://github.com/mobilint/transformers-mblt) ·
  [vllm-mblt](https://github.com/mobilint/vllm-mblt) ·
  [mblt-vision-python](https://github.com/mobilint/mblt-vision-python) ·
  [huggingface.co/mobilint](https://huggingface.co/mobilint) ·
  [qb Runtime docs](https://docs.mobilint.com)

## License

MIT, see [LICENSE](LICENSE). The Mobilint SDK packages (installed from PyPI when the image is built)
and the ARIES driver follow their own terms.
