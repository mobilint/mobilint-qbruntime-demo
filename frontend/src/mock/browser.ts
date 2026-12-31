// In-browser fake backend for NEXT_PUBLIC_MOCK=1: same HTTP shapes and the same WebSocket
// message sequence as the real backend, driven by src/mock/sim.mjs.

import { Emitter, type LabSocket } from "@/lib/socket";
import type { ClientMessage, ConnectionState, Health, RejectReason, ServerMessage, Track } from "@/lib/types";
import { buildTracks, svgDataUrl, ASSETS } from "./tracks.mjs";
import { checkRun, createTelemetry, simulateRun } from "./sim.mjs";

const tracks = buildTracks((file: string) => {
  const a = ASSETS.find((x) => x.value === file) ?? ASSETS[0];
  return svgDataUrl(a.label, a.hue);
}) as unknown as Track[];

const shared = {
  busy: false,
  current: null as null | { run_id: string; stop: () => void },
};

export async function mockHealth(): Promise<Health> {
  await delay(60);
  return { ok: true, device: { name: "aries-rb", available: true }, hf_offline: true, busy: shared.busy };
}

export async function mockTracks(): Promise<{ tracks: Track[] }> {
  await delay(120);
  return { tracks };
}

export async function mockReset(): Promise<{ ok: true }> {
  shared.current?.stop();
  return { ok: true };
}

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export class MockSocket implements LabSocket {
  state: ConnectionState = "connecting";
  private messages = new Emitter<ServerMessage>();
  private states = new Emitter<ConnectionState>();
  private telemetry = createTelemetry();
  private telemetryTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor() {
    setTimeout(() => {
      if (this.closed) return;
      this.state = "open";
      this.states.emit("open");
      this.send({ type: "subscribe_telemetry" });
    }, 300);
  }

  private emit(m: ServerMessage) {
    if (!this.closed) this.messages.emit(m);
  }

  send(msg: ClientMessage): boolean {
    if (this.state !== "open") return false;
    if (msg.type === "subscribe_telemetry") {
      if (!this.telemetryTimer) {
        this.telemetryTimer = setInterval(() => this.emit(this.telemetry.tick(shared.busy) as ServerMessage), 1000);
      }
      return true;
    }
    if (msg.type === "stop") {
      if (shared.current && shared.current.run_id === msg.run_id) shared.current.stop();
      return true;
    }
    if (msg.type === "run") {
      const track = tracks.find((t) => t.id === msg.track);
      if (shared.busy) {
        this.emit({ type: "rejected", run_id: msg.run_id, reason: "busy", detail: "another run is in progress" });
        return true;
      }
      const rej = checkRun(track, msg.code) as null | { reason: RejectReason; detail: string };
      if (rej) {
        this.emit({ type: "rejected", run_id: msg.run_id, reason: rej.reason, detail: rej.detail });
        return true;
      }
      shared.busy = true;
      const handle = simulateRun({
        track,
        run_id: msg.run_id,
        code: msg.code,
        options: msg.options,
        send: (m: ServerMessage) => this.emit(m),
        onDone: () => {
          shared.busy = false;
          shared.current = null;
        },
      });
      shared.current = { run_id: msg.run_id, stop: handle.stop };
      return true;
    }
    return false;
  }

  onMessage(cb: (m: ServerMessage) => void) {
    return this.messages.add(cb);
  }

  onState(cb: (s: ConnectionState) => void) {
    return this.states.add(cb);
  }

  close() {
    this.closed = true;
    if (this.telemetryTimer) clearInterval(this.telemetryTimer);
    this.telemetryTimer = null;
    this.state = "closed";
    this.states.emit("closed");
  }
}
