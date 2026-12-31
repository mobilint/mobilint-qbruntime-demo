// Shapes from docs/CONTRACT.md. Keep in sync with the backend.

export type TrackId = "a" | "b" | "c" | (string & {});

export interface EditLine {
  line: number; // 1-based
  name: string | null;
}

export interface OptionValue {
  value: string;
  label: string;
  url?: string; // image options: thumbnail / asset url relative to the backend
  template?: string; // optional: whole-line template with {value} (value-level override)
}

export interface TrackOption {
  key: string;
  label: string;
  type: "select" | "text" | "image";
  default: string;
  values?: OptionValue[];
  template?: string; // optional: whole-line template with {value}; else quoted-literal substitution
}

export interface GuideStep {
  title: string;
  text: string;
  highlight: number[]; // 1-based After lines
}

export interface Track {
  id: TrackId;
  title: string;
  subtitle: string;
  badge: string;
  audience: string;
  gpu_steps: string[];
  npu_steps: string[];
  gpu_code: string;
  npu_code: string;
  edit_lines: EditLine[];
  options: TrackOption[];
  steps: GuideStep[];
  run_command: string;
  server_command: string | null;
  result_image: boolean;
  default_prompt: string;
  source_path?: string; // optional: absolute path of npu.py on the box (for "Open in VS Code")
}

export interface Health {
  ok: boolean;
  device: { name: string | null; available: boolean };
  hf_offline: boolean;
  busy: boolean;
}

export interface TelemetryNpu {
  name: string | null;
  util_pct: number | null;
  power_w: number | null;
  temp_c: number | null;
  mem_used_mb: number | null;
  mem_total_mb: number | null;
}

// Client → server
export type ClientMessage =
  | { type: "run"; run_id: string; track: TrackId; code: string; options: Record<string, string> }
  | { type: "stop"; run_id: string }
  | { type: "subscribe_telemetry" };

// Server → client
export type RejectReason = "busy" | "locked_line" | "forbidden_code" | "unknown_track";

export type ServerMessage =
  | { type: "accepted"; run_id: string; command: string[]; cwd: string }
  | { type: "rejected"; run_id: string; reason: RejectReason; detail?: string }
  | { type: "line"; run_id: string; stream: "stdout" | "stderr" | "server"; text: string; t: number; partial?: boolean }
  | { type: "image"; run_id: string; mime: string; data_base64: string }
  | {
      type: "exit";
      run_id: string;
      code: number;
      elapsed_s: number;
      first_output_s: number | null;
      killed: boolean;
      timeout: boolean;
    }
  | { type: "telemetry"; ts: number; npu: TelemetryNpu };

export type ConnectionState = "connecting" | "open" | "closed";
