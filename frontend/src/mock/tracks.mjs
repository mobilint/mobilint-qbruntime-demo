// Three realistic tracks for mock mode (NEXT_PUBLIC_MOCK=1 in the browser, scripts/mock-backend.mjs in node).
// Plain ESM so node can import it without a TypeScript step. Shapes follow docs/CONTRACT.md.
//
// npu.py sources carry `# [edit:name]` markers exactly like the real tracks; `stripMarkers` below does
// what the backend does before sending `npu_code` / `edit_lines`.

const MARKER_RE = /\s*#\s*\[edit(?::([A-Za-z0-9_-]+))?\]\s*$/;

/** @param {string} source */
export function stripMarkers(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  /** @type {{line:number,name:string|null}[]} */
  const edit_lines = [];
  const out = lines.map((line, i) => {
    const m = MARKER_RE.exec(line);
    if (!m) return line;
    edit_lines.push({ line: i + 1, name: m[1] ?? null });
    return line.slice(0, m.index).replace(/\s+$/, "");
  });
  return { code: out.join("\n"), edit_lines };
}

/** Inline SVG placeholder images for the image option (no binary assets in the mock). */
export function svgImage(label, hue) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},45%,28%)"/><stop offset="1" stop-color="hsl(${hue},35%,12%)"/></linearGradient></defs>
  <rect width="640" height="480" fill="url(#g)"/>
  <circle cx="520" cy="90" r="40" fill="hsl(${(hue + 40) % 360},70%,70%)" opacity="0.8"/>
  <rect x="60" y="300" width="520" height="120" rx="10" fill="hsl(${hue},30%,40%)" opacity="0.7"/>
  <text x="320" y="250" text-anchor="middle" font-family="system-ui" font-size="40" fill="#e5e7eb">${label}</text>
  <text x="320" y="460" text-anchor="middle" font-family="monospace" font-size="16" fill="#9ca3af">mock asset</text>
</svg>`;
  return svg;
}

export function svgDataUrl(label, hue) {
  return "data:image/svg+xml;utf8," + encodeURIComponent(svgImage(label, hue));
}

/** Detection result for the image option (drawn boxes); returned as base64 SVG by the `image` message. */
export function svgResult(label, hue, boxes) {
  const rects = boxes
    .map(
      (b) =>
        `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="none" stroke="#22d3ee" stroke-width="4"/>` +
        `<rect x="${b.x}" y="${b.y - 26}" width="${b.name.length * 11 + 70}" height="26" fill="#22d3ee"/>` +
        `<text x="${b.x + 6}" y="${b.y - 7}" font-family="monospace" font-size="18" fill="#04202a">${b.name} ${b.conf.toFixed(2)}</text>`,
    )
    .join("");
  return svgImage(label, hue).replace("</svg>", rects + "</svg>");
}

export const ASSETS = [
  { value: "bus.jpg", label: "Bus", hue: 205 },
  { value: "street.jpg", label: "Street", hue: 28 },
  { value: "office.jpg", label: "Office", hue: 140 },
];

export const DETECTIONS = {
  "bus.jpg": [
    { name: "bus", conf: 0.91, x: 80, y: 120, w: 420, h: 250 },
    { name: "person", conf: 0.84, x: 520, y: 200, w: 70, h: 170 },
    { name: "person", conf: 0.62, x: 20, y: 220, w: 50, h: 150 },
  ],
  "street.jpg": [
    { name: "car", conf: 0.93, x: 60, y: 260, w: 220, h: 120 },
    { name: "car", conf: 0.88, x: 330, y: 250, w: 200, h: 110 },
    { name: "traffic light", conf: 0.71, x: 480, y: 40, w: 40, h: 100 },
  ],
  "office.jpg": [
    { name: "person", conf: 0.95, x: 220, y: 90, w: 160, h: 330 },
    { name: "laptop", conf: 0.89, x: 60, y: 300, w: 180, h: 110 },
    { name: "cup", conf: 0.58, x: 540, y: 330, w: 50, h: 60 },
  ],
};

const A_GPU = `from openai import OpenAI

client = OpenAI(base_url="http://gpu-server:8000/v1", api_key="EMPTY")

stream = client.chat.completions.create(
    model="meta-llama/Llama-3.2-1B-Instruct",
    messages=[{"role": "user", "content": "What is an NPU?"}],
    max_tokens=200,
    stream=True,
)
for chunk in stream:
    delta = chunk.choices[0].delta.content
    if delta:
        print(delta, end="", flush=True)
print()
`;

const A_NPU = `from openai import OpenAI

client = OpenAI(base_url="http://localhost:8000/v1", api_key="EMPTY")

stream = client.chat.completions.create(
    model="mobilint/Llama-3.2-1B-Instruct",   # [edit:model]
    messages=[{"role": "user", "content": "What is an NPU?"}],   # [edit:prompt]
    max_tokens=200,
    stream=True,
)
for chunk in stream:
    delta = chunk.choices[0].delta.content
    if delta:
        print(delta, end="", flush=True)
print()
`;

const B_GPU = `from transformers import AutoTokenizer, AutoModelForCausalLM, TextStreamer

model_id = "meta-llama/Llama-3.2-1B-Instruct"
tokenizer = AutoTokenizer.from_pretrained(model_id)
model = AutoModelForCausalLM.from_pretrained(model_id, torch_dtype="auto").to("cuda")

messages = [{"role": "user", "content": "Explain edge AI in one paragraph."}]
inputs = tokenizer.apply_chat_template(messages, add_generation_prompt=True,
                                       return_tensors="pt").to("cuda")
model.generate(inputs, max_new_tokens=256, streamer=TextStreamer(tokenizer))
`;

const B_NPU = `import transformers_mblt   # [edit]
from transformers import AutoTokenizer, AutoModelForCausalLM, TextStreamer

transformers_mblt.register()
model_id = "mobilint/Llama-3.2-1B-Instruct"   # [edit:model]
tokenizer = AutoTokenizer.from_pretrained(model_id)
model = AutoModelForCausalLM.from_pretrained(model_id)

messages = [{"role": "user", "content": "Explain edge AI in one paragraph."}]   # [edit:prompt]
inputs = tokenizer.apply_chat_template(messages, add_generation_prompt=True,
                                       return_tensors="pt")
model.generate(inputs, max_new_tokens=256, streamer=TextStreamer(tokenizer))
`;

const C_GPU = `import os
from ultralytics import YOLO

model = YOLO("yolo11n.pt").to("cuda")
results = model.predict(os.environ["QBLAB_IMAGE"], conf=0.25, half=True)
results[0].save(os.path.join(os.environ["QBLAB_OUT"], "result.jpg"))
for box in results[0].boxes:
    print(results[0].names[int(box.cls)], f"{float(box.conf):.2f}")
`;

const C_NPU = `import os
from mblt_vision import YOLO11n as YOLO   # [edit:task]

model = YOLO()
results = model.predict(os.environ["QBLAB_IMAGE"], conf=0.25)
results[0].save(os.path.join(os.environ["QBLAB_OUT"], "result.jpg"))
for box in results[0].boxes:
    print(results[0].names[int(box.cls)], f"{float(box.conf):.2f}")
`;

/**
 * @param {(file:string)=>string} assetUrl  maps an asset file name to the url the frontend should load
 */
export function buildTracks(assetUrl = (f) => `/api/assets/c/${f}`) {
  const a = stripMarkers(A_NPU);
  const b = stripMarkers(B_NPU);
  const c = stripMarkers(C_NPU);
  return [
    {
      id: "a",
      title: "LLM Serving",
      subtitle: "OpenAI-compatible API",
      badge: "0 lines rewritten",
      audience: "App developers",
      gpu_steps: ["Provision GPU server", "vllm serve", "Point client"],
      npu_steps: ["vllm serve", "Point client"],
      gpu_code: A_GPU,
      npu_code: a.code,
      edit_lines: a.edit_lines,
      options: [
        {
          key: "model",
          label: "Model",
          type: "select",
          default: "mobilint/Llama-3.2-1B-Instruct",
          values: [{ value: "mobilint/Llama-3.2-1B-Instruct", label: "Llama 3.2 1B Instruct" }],
        },
        { key: "prompt", label: "Prompt", type: "text", default: "What is an NPU?" },
      ],
      steps: [
        { title: "Same client library", text: "The OpenAI SDK stays. Nothing in your app changes.", highlight: [1] },
        { title: "Point at the box", text: "base_url now targets vllm-mblt on the MLX-A1.", highlight: [3] },
        { title: "Pick the NPU build", text: "The model id is the only other change.", highlight: [6] },
        {
          title: "Run",
          text: "Press Run on NPU. vllm serve starts live, then the client streams tokens.",
          highlight: [],
        },
      ],
      run_command: "python npu.py",
      server_command: "vllm serve mobilint/Llama-3.2-1B-Instruct --trust-remote-code",
      result_image: false,
      default_prompt: "What is an NPU?",
    },
    {
      id: "b",
      title: "Transformers",
      subtitle: "Hugging Face pipeline on the NPU",
      badge: "0 lines rewritten",
      audience: "ML engineers",
      gpu_steps: ["Export", "TensorRT build", "INT8 calibration", "Tune"],
      npu_steps: ["Pull from Hub", "Run"],
      gpu_code: B_GPU,
      npu_code: b.code,
      edit_lines: b.edit_lines,
      options: [
        {
          key: "model",
          label: "Model",
          type: "select",
          default: "mobilint/Llama-3.2-1B-Instruct",
          values: [
            { value: "mobilint/Llama-3.2-1B-Instruct", label: "Llama 3.2 1B Instruct" },
            { value: "mobilint/Qwen3-0.6B", label: "Qwen3 0.6B" },
            { value: "mobilint/Qwen3-1.7B", label: "Qwen3 1.7B" },
            { value: "mobilint/HyperCLOVAX-SEED-Text-Instruct-0.5B", label: "HyperCLOVA X SEED 0.5B" },
          ],
        },
        { key: "prompt", label: "Prompt", type: "text", default: "Explain edge AI in one paragraph." },
      ],
      steps: [
        { title: "Register the NPU backend", text: "One import, one call.", highlight: [1, 4] },
        { title: "Point at the NPU build", text: "Same architecture, published under huggingface.co/mobilint.", highlight: [5] },
        { title: 'Drop .to("cuda")', text: "Tensors stay where the runtime wants them.", highlight: [7, 11] },
        {
          title: "Run",
          text: "Press Run on NPU. A fresh python process starts; nothing was preloaded.",
          highlight: [],
        },
      ],
      run_command: "python npu.py",
      server_command: null,
      result_image: false,
      default_prompt: "Explain edge AI in one paragraph.",
    },
    {
      id: "c",
      title: "Vision",
      subtitle: "YOLO11 detection with mblt_vision",
      badge: "0 lines rewritten",
      audience: "Embedded / CV engineers",
      gpu_steps: ["Export ONNX", "trtexec build", "INT8 calibration", "Layer tuning", "Deploy"],
      npu_steps: ["qbcompiler (once)", "Run"],
      gpu_code: C_GPU,
      npu_code: c.code,
      edit_lines: c.edit_lines,
      options: [
        {
          key: "task",
          label: "Task",
          type: "select",
          default: "YOLO11n",
          template: "from mblt_vision import {value} as YOLO",
          values: [
            { value: "YOLO11n", label: "Detect" },
            { value: "YOLO11nPose", label: "Pose" },
            { value: "YOLO11nSeg", label: "Segment" },
          ],
        },
        {
          key: "image",
          label: "Image",
          type: "image",
          default: "bus.jpg",
          values: ASSETS.map((x) => ({ value: x.value, label: x.label, url: assetUrl(x.value) })),
        },
      ],
      steps: [
        { title: "Swap the import", text: "mblt_vision ships the same YOLO call shape.", highlight: [2] },
        { title: "No weights file, no device", text: "The precompiled .mxq is resolved for you.", highlight: [4] },
        { title: "Same predict / save loop", text: "Post-processing code is untouched.", highlight: [5, 6, 7, 8] },
        { title: "Run", text: "Press Run on NPU. The result image appears next to the output.", highlight: [] },
      ],
      run_command: "python npu.py",
      server_command: null,
      result_image: true,
      default_prompt: "",
    },
  ];
}
