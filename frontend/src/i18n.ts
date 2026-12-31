// All UI strings. English only for now; add `ko`, `ja`, `zh` objects with the same keys later
// and switch `LOCALE` (or read it from a query parameter / env).

export type Locale = "en" | "ko" | "ja" | "zh";

const en = {
  app: {
    title: "qb Runtime Migration Lab",
    zone: "One SDK. Any Model. Zero Rewrites.",
    tagline: "GPU code, logic untouched. Only the target lines change.",
  },
  topbar: {
    guide: "Guide",
    handson: "Hands-on",
    deviceOk: "aries-rb",
    deviceNone: "no NPU",
    connected: "backend connected",
    connecting: "connecting to backend…",
    disconnected: "backend offline",
    busy: "NPU busy",
    loadingTracks: "Loading tracks…",
    tracksError: "Cannot reach the backend",
    attract: "Idle screen",
    attractTitle: "Show the idle screen now",
  },
  panes: {
    beforeTitle: "Before · GPU (PyTorch / CUDA)",
    afterTitle: "After · NPU (MLX-A1 · ARIES)",
    gpuSteps: "GPU deploy steps",
    npuSteps: "NPU deploy steps",
    lockedLine: "This line is locked in the demo",
    editable: "editable",
    added: "added",
    modified: "modified",
    removed: "removed",
  },
  actions: {
    run: "▶ Run on NPU",
    runHint: "Ctrl+Enter",
    stop: "■ Stop",
    reset: "Reset",
    resetHint: "Esc",
    resetToSolution: "Reset to solution",
    openVsCode: "Open in VS Code",
    next: "Next",
    back: "Back",
    fullscreen: "F11 fullscreen",
  },
  output: {
    title: "Output",
    serverPrefix: "[server]",
    waiting: "Press ▶ Run on NPU — a fresh python process starts, nothing is preloaded.",
    running: "running…",
    spawned: "spawned pid {pid} · {cwd}",
    spawnedNoPid: "spawned {command} · {cwd}",
    exitLine: "exit {code} · {elapsed} s · first output {first} s",
    exitKilled: "stopped · {elapsed} s",
    exitTimeout: "timeout after {elapsed} s",
    rejected: "rejected: {reason}",
    rejectedReason: {
      busy: "the NPU is busy with another run",
      locked_line: "a locked line was changed",
      forbidden_code: "code outside the demo allow-list",
      unknown_track: "unknown track",
    } as Record<string, string>,
    resultImage: "Result",
    zoomTitle: "Click to enlarge",
    zoomClose: "Click anywhere or press Esc to close",
    connectionLost: "connection to the backend was lost; reconnecting…",
  },
  counter: {
    rewritten: "lines rewritten",
    changed: "lines changed",
    total: "{n} lines total",
    stepOf: "Step {i} of {n}",
    handsonHint: "Edit the pencil-marked lines, then press Ctrl+Enter.",
  },
  telemetry: {
    title: "NPU Telemetry",
    util: "NPU utilization",
    utilCaption: "across all cores",
    power: "NPU power",
    temp: "Temperature",
    tempCaption: "on-chip sensor",
    unavailable: "not reported",
    mem: "memory",
    none: "—",
    waiting: "waiting for telemetry…",
  },
  attract: {
    pressAny: "Press any key or touch to try",
    counter: "0 lines rewritten · {n} lines changed",
    modelsOnHub: "NPU-ready models on Hugging Face",
  },
  errors: {
    wsClosed: "Backend connection closed",
  },
};

export type Strings = typeof en;

const dictionaries: Partial<Record<Locale, Strings>> = { en };

export const LOCALE: Locale = "en";

export function strings(locale: Locale = LOCALE): Strings {
  return dictionaries[locale] ?? en;
}

/** `fmt("exit {code}", { code: 0 })` → "exit 0" */
export function fmt(template: string, vars: Record<string, string | number | null | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k];
    return v === null || v === undefined ? "—" : String(v);
  });
}

export const T = strings();
