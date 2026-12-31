import type { ClientMessage, ConnectionState, ServerMessage } from "./types";

export interface LabSocket {
  readonly state: ConnectionState;
  send(msg: ClientMessage): boolean;
  onMessage(cb: (m: ServerMessage) => void): () => void;
  onState(cb: (s: ConnectionState) => void): () => void;
  close(): void;
}

type Listener<T> = (v: T) => void;

export class Emitter<T> {
  private set = new Set<Listener<T>>();
  add(cb: Listener<T>): () => void {
    this.set.add(cb);
    return () => this.set.delete(cb);
  }
  emit(v: T): void {
    for (const cb of Array.from(this.set)) cb(v);
  }
}

const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 5000;

/**
 * WebSocket client for `/ws` with auto-reconnect (1 s → 5 s backoff, +1 s per failed attempt).
 * Sends `subscribe_telemetry` on every (re)open.
 */
export class WsSocket implements LabSocket {
  state: ConnectionState = "connecting";
  private ws: WebSocket | null = null;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private messages = new Emitter<ServerMessage>();
  private states = new Emitter<ConnectionState>();

  constructor(private url: string) {
    this.connect();
  }

  private setState(s: ConnectionState) {
    if (this.state === s) return;
    this.state = s;
    this.states.emit(s);
  }

  private connect() {
    if (this.closed) return;
    this.setState("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.setState("open");
      this.send({ type: "subscribe_telemetry" });
    };
    ws.onmessage = (ev) => {
      let data: unknown;
      try {
        data = JSON.parse(typeof ev.data === "string" ? ev.data : "");
      } catch {
        return;
      }
      if (data && typeof data === "object" && "type" in data) this.messages.emit(data as ServerMessage);
    };
    ws.onerror = () => {
      // onclose follows; nothing to do here
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.setState("closed");
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect() {
    if (this.closed || this.timer) return;
    this.attempt += 1;
    const delay = Math.min(BACKOFF_MIN_MS * this.attempt, BACKOFF_MAX_MS);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  send(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  onMessage(cb: (m: ServerMessage) => void) {
    return this.messages.add(cb);
  }

  onState(cb: (s: ConnectionState) => void) {
    return this.states.add(cb);
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.ws?.close();
    this.ws = null;
    this.setState("closed");
  }
}
