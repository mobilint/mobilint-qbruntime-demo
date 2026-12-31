// Run / telemetry simulation shared by the in-browser mock and scripts/mock-backend.mjs.
// Emits the exact server→client messages from docs/CONTRACT.md.

import { ASSETS, DETECTIONS, svgResult } from "./tracks.mjs";

const FORBIDDEN = /\b(open|exec|eval|compile|__import__|subprocess|socket|shutil|pathlib|importlib)\b|os\.(system|popen|remove|unlink|rmdir|makedirs|chdir)/;

/** Stand-in for the backend guard: locked-line diff against the template, then a crude allow-list. */
export function checkRun(track, code) {
  if (!track) return { reason: "unknown_track", detail: "no such track" };
  const tmpl = track.npu_code.replace(/\r\n?/g, "\n").split("\n");
  const draft = (code ?? "").replace(/\r\n?/g, "\n").split("\n");
  const editable = new Set(track.edit_lines.map((e) => e.line));
  const n = Math.max(tmpl.length, draft.length);
  for (let i = 0; i < n; i++) {
    if (editable.has(i + 1)) continue;
    if ((tmpl[i] ?? "") !== (draft[i] ?? "")) return { reason: "locked_line", detail: `line ${i + 1} is read-only` };
  }
  const m = FORBIDDEN.exec(code ?? "");
  if (m) return { reason: "forbidden_code", detail: `'${m[0]}' is not allowed in the demo` };
  return null;
}

function firstQuoted(line) {
  const m = /["']([^"']*)["']/.exec(line ?? "");
  return m ? m[1] : null;
}

const LLM_ANSWERS = [
  "An NPU (Neural Processing Unit) is a processor designed specifically for the matrix math behind neural networks.",
  "Instead of the general-purpose cores of a CPU or the graphics pipeline of a GPU, it packs thousands of small multiply-accumulate units",
  "and moves data through them with very little overhead, so inference runs at a fraction of the power.",
  "On the MLX-A1 the ARIES NPU delivers 80 TOPS under 70 W, which is why the same model that needed a data-centre GPU",
  "can answer this question on a box the size of a book.",
];

const EDGE_AI = [
  "Edge AI runs machine-learning models directly on devices such as cameras, robots or industrial controllers",
  "instead of streaming data to a remote data centre. Decisions are made in milliseconds, private data never leaves the site,",
  "and the system keeps working when the network does not. The trade-off is a tight power and memory budget,",
  "which is exactly what dedicated NPUs and compact, quantised models are designed for.",
];

/**
 * Simulate one run. Calls `send(message)` with contract messages; returns { stop() }.
 * Timeline ≈ 3 s: accepted → (server lines) → stdout lines → (image) → exit.
 */
export function simulateRun({ track, run_id, code, options, send, onDone }) {
  const timers = [];
  const t0 = Date.now();
  let firstOut = null;
  let finished = false;
  const at = (ms, fn) => {
    timers.push(setTimeout(fn, ms));
  };
  const line = (ms, stream, text) =>
    at(ms, () => {
      if (finished) return;
      if (firstOut === null && stream !== "server") firstOut = (Date.now() - t0) / 1000;
      send({ type: "line", run_id, stream, text, t: Math.round(((Date.now() - t0) / 1000) * 1000) / 1000 });
    });
  const finish = (ms, code, extra = {}) =>
    at(ms, () => {
      if (finished) return;
      finished = true;
      send({
        type: "exit",
        run_id,
        code,
        elapsed_s: Math.round(((Date.now() - t0) / 1000) * 10) / 10,
        first_output_s: firstOut === null ? null : Math.round(firstOut * 10) / 10,
        killed: false,
        timeout: false,
        ...extra,
      });
      onDone?.();
    });

  send({ type: "accepted", run_id, command: ["python", "npu.py"], cwd: `/run/qblab/${run_id}` });

  const lines = (code ?? "").split("\n");
  const slot = (name) => {
    const e = track.edit_lines.find((x) => x.name === name);
    return e ? lines[e.line - 1] : undefined;
  };

  if (track.id === "a") {
    const model = firstQuoted(slot("model")) ?? options?.model ?? "mobilint/Llama-3.2-1B-Instruct";
    line(100, "server", `INFO 12-29 10:04:01 [api_server.py:1000] vLLM API server version 0.32.0 (mblt)`);
    line(300, "server", `INFO 12-29 10:04:01 [config.py:552] Loading ${model} for aries-rb`);
    line(900, "server", `INFO 12-29 10:04:02 [mblt_model_runner.py:88] mxq loaded in 0.6 s (8 cores)`);
    line(1200, "server", `INFO:     Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)`);
    line(1400, "server", `INFO:     127.0.0.1:51234 - "POST /v1/chat/completions HTTP/1.1" 200 OK`);
    LLM_ANSWERS.forEach((t, i) => line(1600 + i * 320, "stdout", t));
    line(1600 + LLM_ANSWERS.length * 320, "stdout", "");
    line(1700 + LLM_ANSWERS.length * 320, "server", `INFO 12-29 10:04:05 [metrics.py:220] 41.8 tokens/s · 19.6 W`);
    finish(1900 + LLM_ANSWERS.length * 320, 0);
    return { stop: () => stopRun() };
  }

  if (track.id === "b") {
    const model = firstQuoted(slot("model")) ?? options?.model ?? "mobilint/Llama-3.2-1B-Instruct";
    const known = (track.options.find((o) => o.key === "model")?.values ?? []).some((v) => v.value === model);
    line(150, "stderr", `[transformers_mblt] registered MBLT backend (qb runtime 1.7, device aries-rb)`);
    if (!known) {
      line(500, "stderr", "Traceback (most recent call last):");
      line(550, "stderr", '  File "npu.py", line 6, in <module>');
      line(600, "stderr", "    tokenizer = AutoTokenizer.from_pretrained(model_id)");
      line(
        700,
        "stderr",
        `OSError: We couldn't connect to 'https://huggingface.co' to load '${model}' and HF_HUB_OFFLINE=1 is set. Check the model id or pull it first.`,
      );
      finish(900, 1);
      return { stop: () => stopRun() };
    }
    line(600, "stderr", `Loading checkpoint shards: 100%|██████████| 1/1 [00:00<00:00,  3.1it/s]`);
    line(1000, "stderr", `[transformers_mblt] ${model}: mxq mapped to 8 cores in 0.4 s`);
    EDGE_AI.forEach((t, i) => line(1300 + i * 380, "stdout", t));
    line(1300 + EDGE_AI.length * 380, "stdout", "");
    line(1400 + EDGE_AI.length * 380, "stderr", `generated 118 tokens in 2.9 s (40.7 tok/s)`);
    finish(1600 + EDGE_AI.length * 380, 0);
    return { stop: () => stopRun() };
  }

  // track c (and any other): vision
  const image = options?.image ?? "bus.jpg";
  const asset = ASSETS.find((x) => x.value === image) ?? ASSETS[0];
  const dets = DETECTIONS[asset.value] ?? DETECTIONS["bus.jpg"];
  line(200, "stderr", `[mblt_vision] YOLO11n: using precompiled yolo11n.mxq (aries-rb, 8 cores)`);
  line(700, "stdout", `image 1/1 ${image}: 640x480 ${dets.length} objects, 3.4ms`);
  dets.forEach((d, i) => line(900 + i * 220, "stdout", `${d.name} ${d.conf.toFixed(2)}`));
  const tImg = 1000 + dets.length * 220;
  at(tImg, () => {
    if (finished) return;
    const svg = svgResult(asset.label, asset.hue, dets);
    send({ type: "image", run_id, mime: "image/svg+xml", data_base64: toBase64(svg) });
  });
  finish(tImg + 250, 0);

  function stopRun() {
    if (finished) return;
    finished = true;
    for (const t of timers) clearTimeout(t);
    send({
      type: "exit",
      run_id,
      code: -9,
      elapsed_s: Math.round(((Date.now() - t0) / 1000) * 10) / 10,
      first_output_s: firstOut === null ? null : Math.round(firstOut * 10) / 10,
      killed: true,
      timeout: false,
    });
    onDone?.();
  }
  return { stop: stopRun };
}

function toBase64(str) {
  if (typeof Buffer !== "undefined") return Buffer.from(str, "utf8").toString("base64");
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Stateful telemetry generator: util climbs while `busy`, drifts otherwise. */
export function createTelemetry() {
  let util = 3;
  let power = 11.5;
  let temp = 41;
  let mem = 640;
  return {
    tick(busy) {
      const target = busy ? 55 + Math.random() * 35 : 1 + Math.random() * 4;
      util += (target - util) * 0.45;
      power += ((busy ? 18 + util * 0.08 : 11.2) - power) * 0.3 + (Math.random() - 0.5) * 0.4;
      temp += ((busy ? 52 : 41) - temp) * 0.08 + (Math.random() - 0.5) * 0.3;
      mem += ((busy ? 2900 : 640) - mem) * 0.35;
      return {
        type: "telemetry",
        ts: Date.now() / 1000,
        npu: {
          name: "aries-rb",
          util_pct: Math.round(util * 10) / 10,
          power_w: Math.round(power * 10) / 10,
          temp_c: Math.round(temp * 10) / 10,
          mem_used_mb: Math.round(mem),
          mem_total_mb: 16384,
        },
      };
    },
  };
}
