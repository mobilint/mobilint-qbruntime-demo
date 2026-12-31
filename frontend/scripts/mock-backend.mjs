#!/usr/bin/env node
// Stand-in for the FastAPI backend (docs/CONTRACT.md) on port 5000, so `npm run dev` can be exercised
// end to end without the MLX-A1. Usage: `node scripts/mock-backend.mjs [--port 5000]`.

import http from "node:http";
import { WebSocketServer } from "ws";
import { buildTracks, svgImage, ASSETS } from "../src/mock/tracks.mjs";
import { checkRun, createTelemetry, simulateRun } from "../src/mock/sim.mjs";

const portArg = process.argv.indexOf("--port");
const PORT = Number(portArg > -1 ? process.argv[portArg + 1] : process.env.PORT || 5000);

const tracks = buildTracks((file) => `/api/assets/c/${file}`);
const state = { busy: false, current: /** @type {null | {run_id:string, stop:()=>void}} */ (null) };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", ...CORS });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  if (url.pathname === "/api/health") {
    return json(res, 200, {
      ok: true,
      device: { name: "aries-rb", available: true },
      hf_offline: true,
      busy: state.busy,
    });
  }
  if (url.pathname === "/api/tracks") return json(res, 200, { tracks });
  if (url.pathname === "/api/reset" && req.method === "POST") {
    state.current?.stop();
    return json(res, 200, { ok: true });
  }
  const m = /^\/api\/assets\/([a-z0-9_-]+)\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
  if (m) {
    const asset = ASSETS.find((a) => a.value === m[2]);
    if (!asset) return json(res, 404, { detail: "not found" });
    res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store", ...CORS });
    res.end(svgImage(asset.label, asset.hue));
    return;
  }
  json(res, 404, { detail: "not found" });
});

const wss = new WebSocketServer({ server, path: "/ws" });
const telemetry = createTelemetry();

wss.on("connection", (ws) => {
  let telemetryTimer = null;
  const send = (m) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
  };
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "subscribe_telemetry") {
      if (!telemetryTimer) telemetryTimer = setInterval(() => send(telemetry.tick(state.busy)), 1000);
      return;
    }
    if (msg.type === "stop") {
      if (state.current && state.current.run_id === msg.run_id) state.current.stop();
      return;
    }
    if (msg.type === "run") {
      const track = tracks.find((t) => t.id === msg.track);
      if (state.busy) return send({ type: "rejected", run_id: msg.run_id, reason: "busy", detail: "another run is in progress" });
      const rej = checkRun(track, msg.code);
      if (rej) return send({ type: "rejected", run_id: msg.run_id, ...rej });
      state.busy = true;
      console.log(`[run] ${msg.run_id} track=${msg.track} options=${JSON.stringify(msg.options)}`);
      const handle = simulateRun({
        track,
        run_id: msg.run_id,
        code: msg.code,
        options: msg.options,
        send,
        onDone: () => {
          state.busy = false;
          state.current = null;
          console.log(`[run] ${msg.run_id} done`);
        },
      });
      state.current = { run_id: msg.run_id, stop: handle.stop };
    }
  });
  ws.on("close", () => {
    if (telemetryTimer) clearInterval(telemetryTimer);
  });
});

server.listen(PORT, () => {
  console.log(`mock qblab backend listening on http://localhost:${PORT}  (ws://localhost:${PORT}/ws)`);
});
