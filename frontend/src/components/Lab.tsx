"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { T, fmt } from "@/i18n";
import { createSocket, getHealth, getTracks } from "@/lib/api";
import { ATTRACT_IDLE_MS, HEALTH_POLL_MS, RESET_IDLE_MS } from "@/lib/config";
import { diffLines } from "@/lib/diff";
import { IDLE_RUN, newRunId, type OutputKind, type OutputLine, type RunState } from "@/lib/run";
import { applyAllOptions, applyOption, defaultOptionValues, readQuotedLiteral, substituteLine } from "@/lib/slots";
import type { LabSocket } from "@/lib/socket";
import type { ConnectionState, Health, ServerMessage, TelemetryNpu, Track, TrackOption } from "@/lib/types";
import { useFullscreen } from "@/hooks/useFullscreen";
import { useIdle } from "@/hooks/useIdle";
import AttractOverlay, { type AttractItem } from "./AttractOverlay";
import CounterCard from "./CounterCard";
import OptionControls from "./OptionControls";
import OutputTerminal from "./OutputTerminal";
import RunBar from "./RunBar";
import TelemetryCard from "./TelemetryCard";
import TopBar, { type Mode } from "./TopBar";

// Monaco touches `window` at import time → client only.
const BeforePane = dynamic(() => import("./BeforePane"), { ssr: false, loading: () => <div className="editor-loading" /> });
const AfterPane = dynamic(() => import("./AfterPane"), { ssr: false, loading: () => <div className="editor-loading" /> });

const MAX_LINES = 2000;

/** Values the option controls should display: read back from the slot line when one exists. */
function valuesFromCode(track: Track, code: string, extra: Record<string, string>): Record<string, string> {
  const lines = code.split("\n");
  const out: Record<string, string> = {};
  for (const opt of track.options) {
    const slot = track.edit_lines.find((e) => e.name === opt.key);
    if (!slot) {
      out[opt.key] = extra[opt.key] ?? opt.default;
      continue;
    }
    const line = lines[slot.line - 1] ?? "";
    out[opt.key] = valueFromLine(line, opt) ?? extra[opt.key] ?? opt.default;
  }
  return out;
}

function valueFromLine(line: string, opt: TrackOption): string | null {
  if (opt.template || opt.values?.some((v) => v.template)) {
    for (const v of opt.values ?? []) if (substituteLine(line, opt, v.value) === line) return v.value;
    return null;
  }
  return readQuotedLiteral(line, opt.key);
}

function templateCode(track: Track): string {
  return applyAllOptions(track.npu_code, track.edit_lines, track.options, defaultOptionValues(track.options));
}

export default function Lab() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [tracksError, setTracksError] = useState(false);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("guide");
  const [step, setStep] = useState(0);
  const [afterCode, setAfterCode] = useState("");
  const [extraValues, setExtraValues] = useState<Record<string, string>>({});
  const [health, setHealth] = useState<Health | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [telemetry, setTelemetry] = useState<TelemetryNpu | null>(null);
  const [telemetryAt, setTelemetryAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [run, setRun] = useState<RunState>(IDLE_RUN);
  const [lines, setLines] = useState<OutputLine[]>([]);
  const [image, setImage] = useState<string | null>(null);
  const [attract, setAttract] = useState(false);

  const socketRef = useRef<LabSocket | null>(null);
  const runRef = useRef(run);
  runRef.current = run;
  const trackRef = useRef<Track | null>(null);
  const pendingIdleReset = useRef(false);
  const lineId = useRef(0);

  const track = useMemo(() => tracks?.find((t) => t.id === currentId) ?? null, [tracks, currentId]);
  trackRef.current = track;
  const running = run.phase === "pending" || run.phase === "running";

  useFullscreen();

  // ---------- output helpers ----------
  const pushLine = useCallback((kind: OutputKind, text: string, partial = false) => {
    setLines((prev) => {
      // Each stream has at most one unfinished line; a newer chunk (or the finished line) rewrites it in place,
      // like a terminal would. Search from the end: a stderr progress bar may interleave with stdout tokens.
      for (let i = prev.length - 1; i >= 0 && i >= prev.length - 8; i--) {
        const l = prev[i];
        if (l.partial && l.kind === kind) {
          const next = prev.slice();
          next[i] = { id: l.id, kind, text, partial };
          return next;
        }
      }
      const next = prev.length >= MAX_LINES ? prev.slice(prev.length - MAX_LINES + 1) : prev.slice();
      next.push({ id: ++lineId.current, kind, text, partial });
      return next;
    });
  }, []);

  // ---------- track init / reset ----------
  const loadTrack = useCallback((t: Track) => {
    setAfterCode(templateCode(t));
    setExtraValues(defaultOptionValues(t.options));
    setStep(0);
    setLines([]);
    setImage(null);
  }, []);

  const resetEditor = useCallback(() => {
    const t = trackRef.current;
    if (!t) return;
    loadTrack(t);
    setRun((r) => (r.phase === "pending" || r.phase === "running" ? r : IDLE_RUN));
  }, [loadTrack]);

  const resetToSolution = useCallback(() => {
    const t = trackRef.current;
    if (!t) return;
    setAfterCode((prev) => applyAllOptions(t.npu_code, t.edit_lines, t.options, valuesFromCode(t, prev, extraValues)));
    setRun(IDLE_RUN);
  }, [extraValues]);

  const selectTrack = useCallback(
    (id: string) => {
      const t = tracks?.find((x) => x.id === id);
      if (!t || t.id === currentId) return;
      setCurrentId(id);
      loadTrack(t);
    },
    [tracks, currentId, loadTrack],
  );

  // ---------- data loading ----------
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try {
        const list = await getTracks();
        if (cancelled) return;
        setTracks(list);
        setTracksError(false);
        if (list.length > 0) {
          setCurrentId(list[0].id);
          loadTrack(list[0]);
        }
      } catch {
        if (cancelled) return;
        setTracksError(true);
        timer = setTimeout(load, 5000);
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [loadTrack]);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const h = await getHealth();
        if (!cancelled) setHealth(h);
      } catch {
        if (!cancelled) setHealth(null);
      }
    };
    void poll();
    const id = setInterval(poll, HEALTH_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  // ---------- websocket ----------
  const handleMessage = useCallback(
    (m: ServerMessage) => {
      if (m.type === "telemetry") {
        setTelemetry(m.npu);
        setTelemetryAt(Date.now());
        return;
      }
      const cur = runRef.current;
      if (!cur.runId || m.run_id !== cur.runId) return; // stale or foreign run
      switch (m.type) {
        case "accepted":
          pushLine("sys", fmt(T.output.spawnedNoPid, { command: m.command.join(" "), cwd: m.cwd }));
          setRun({ phase: "running", runId: m.run_id, exitCode: null });
          break;
        case "rejected": {
          const why = T.output.rejectedReason[m.reason] ?? m.reason;
          pushLine("err", fmt(T.output.rejected, { reason: `${m.reason} — ${why}` }) + (m.detail ? ` · ${m.detail}` : ""));
          setRun({ phase: "done", runId: m.run_id, exitCode: -1 });
          break;
        }
        case "line":
          pushLine(m.stream, m.text, m.partial === true);
          break;
        case "image":
          setImage(`data:${m.mime};base64,${m.data_base64}`);
          break;
        case "exit": {
          const elapsed = m.elapsed_s.toFixed(1);
          const first = m.first_output_s === null || m.first_output_s === undefined ? "—" : m.first_output_s.toFixed(1);
          if (m.killed) pushLine("err", fmt(T.output.exitKilled, { elapsed }));
          else if (m.timeout) pushLine("err", fmt(T.output.exitTimeout, { elapsed }));
          else pushLine(m.code === 0 ? "ok" : "err", fmt(T.output.exitLine, { code: m.code, elapsed, first }));
          setRun({ phase: "done", runId: m.run_id, exitCode: m.killed || m.timeout ? (m.code || -1) : m.code });
          if (pendingIdleReset.current) {
            pendingIdleReset.current = false;
            setMode("guide");
            resetEditor();
          }
          break;
        }
      }
    },
    [pushLine, resetEditor],
  );
  const handleMessageRef = useRef(handleMessage);
  handleMessageRef.current = handleMessage;

  useEffect(() => {
    let disposed = false;
    let sock: LabSocket | null = null;
    void createSocket().then((s) => {
      if (disposed) {
        s.close();
        return;
      }
      sock = s;
      socketRef.current = s;
      setConnection(s.state);
      s.onState((st) => {
        setConnection(st);
        if (st === "closed") {
          const cur = runRef.current;
          if (cur.phase === "pending" || cur.phase === "running") pushLine("err", T.output.connectionLost);
        }
      });
      s.onMessage((m) => handleMessageRef.current(m));
    });
    return () => {
      disposed = true;
      sock?.close();
      socketRef.current = null;
    };
  }, [pushLine]);

  // telemetry staleness clock
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // ---------- actions ----------
  const doRun = useCallback(() => {
    const t = trackRef.current;
    const cur = runRef.current;
    if (!t || cur.phase === "pending" || cur.phase === "running") return;
    const run_id = newRunId();
    setLines([]);
    setImage(null);
    setRun({ phase: "pending", runId: run_id, exitCode: null });
    const sock = socketRef.current;
    const ok = sock?.send({ type: "run", run_id, track: t.id, code: afterCode, options: valuesFromCode(t, afterCode, extraValues) });
    if (!ok) {
      pushLine("err", T.errors.wsClosed);
      setRun(IDLE_RUN);
    }
  }, [afterCode, extraValues, pushLine]);

  const doStop = useCallback(() => {
    const cur = runRef.current;
    if (!cur.runId || !(cur.phase === "pending" || cur.phase === "running")) return;
    socketRef.current?.send({ type: "stop", run_id: cur.runId });
  }, []);

  const doReset = useCallback(() => {
    doStop();
    resetEditor();
  }, [doStop, resetEditor]);

  const onOption = useCallback((key: string, value: string) => {
    const t = trackRef.current;
    if (!t) return;
    const opt = t.options.find((o) => o.key === key);
    if (!opt) return;
    const hasSlot = t.edit_lines.some((e) => e.name === key);
    if (hasSlot) setAfterCode((prev) => applyOption(prev, t.edit_lines, opt, value));
    else setExtraValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  // ---------- idle / attract ----------
  const idleReset = useCallback(() => {
    const cur = runRef.current;
    if (cur.phase === "pending" || cur.phase === "running") {
      pendingIdleReset.current = true; // do not kill the run; reset when it ends
      return;
    }
    setMode("guide");
    resetEditor();
  }, [resetEditor]);

  const showAttract = useCallback(() => {
    const cur = runRef.current;
    if (cur.phase === "pending" || cur.phase === "running") return; // never cover a live run
    if (trackRef.current) setAttract(true);
  }, []);

  useIdle({
    attractMs: ATTRACT_IDLE_MS,
    onAttract: showAttract,
    resetMs: RESET_IDLE_MS,
    onReset: idleReset,
    onInput: (type) => {
      if (type === "mousemove" || type === "wheel") return;
      setAttract(false);
    },
  });

  // While the overlay is up, swallow the dismissing key / click so it does not reach the editor.
  useEffect(() => {
    if (!attract) return;
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      setAttract(false);
    };
    window.addEventListener("keydown", swallow, { capture: true });
    window.addEventListener("pointerdown", swallow, { capture: true });
    return () => {
      window.removeEventListener("keydown", swallow, { capture: true });
      window.removeEventListener("pointerdown", swallow, { capture: true });
    };
  }, [attract]);

  // Global shortcuts (Monaco has its own bindings; skip events coming from inside it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.(".monaco-editor")) return;
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        doRun();
      } else if (e.key === "Escape") {
        e.preventDefault();
        doReset();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doRun, doReset]);

  // ---------- derived ----------
  const liveDiff = useMemo(() => (track ? diffLines(track.gpu_code, afterCode) : null), [track, afterCode]);
  const templateDiff = useMemo(() => (track ? diffLines(track.gpu_code, track.npu_code) : null), [track]);
  // The idle loop walks every track (A -> B -> C), starting from the one on screen.
  const attractItems = useMemo<AttractItem[]>(
    () =>
      (tracks ?? []).map((t) => {
        const d = diffLines(t.gpu_code, t.npu_code);
        return { title: `${t.id.toUpperCase()} · ${t.title}`, ops: d.ops, changed: d.changed };
      }),
    [tracks],
  );
  const displayValues = useMemo(() => (track ? valuesFromCode(track, afterCode, extraValues) : {}), [track, afterCode, extraValues]);
  const highlight = useMemo(() => track?.steps[step]?.highlight ?? [], [track, step]);
  const telemetryStale = telemetryAt === 0 || now - telemetryAt > 4000;

  if (!tracks || !track || !liveDiff || !templateDiff) {
    return (
      <div className="lab lab--loading">
        <TopBar tracks={[]} currentId={null} onSelect={() => undefined} mode={mode} onMode={setMode} health={health} connection={connection} />
        <div className="loading">
          <div className="loading__title">{T.app.title}</div>
          <div className="loading__msg">{tracksError ? T.topbar.tracksError : T.topbar.loadingTracks}</div>
        </div>
      </div>
    );
  }

  return (
    <div className={"lab" + (mode === "handson" ? " lab--handson" : "")}>
      <TopBar tracks={tracks} currentId={track.id} onSelect={selectTrack} mode={mode} onMode={setMode} health={health} connection={connection} onAttract={showAttract} />

      <main className="panes">
        <section className="pane pane--before">
          <header className="pane__header">
            <span className="pane__title">{T.panes.beforeTitle}</span>
            <span className="pane__file">gpu.py</span>
          </header>
          <div className="pane__editor">
            <BeforePane code={track.gpu_code} status={liveDiff.beforeStatus} />
          </div>
          <footer className="pane__footer pane__footer--before">
            <div className="chips-row">
              <span className="chips-row__label">{T.panes.gpuSteps}</span>
              <div className="chips chips--gpu">
                {track.gpu_steps.map((s, i) => (
                  <span key={i} className="chip">
                    {s}
                  </span>
                ))}
              </div>
            </div>
            <div className="chips-row">
              <span className="chips-row__label">{T.panes.npuSteps}</span>
              <div className="chips chips--npu">
                {track.npu_steps.map((s, i) => (
                  <span key={i} className="chip chip--npu">
                    {s}
                  </span>
                ))}
              </div>
            </div>
          </footer>
        </section>

        <section className="pane pane--after">
          <header className="pane__header">
            <span className="pane__title">{T.panes.afterTitle}</span>
            <span className="pane__legend">
              <i className="legend legend--added" /> {T.panes.added}
              <i className="legend legend--modified" /> {T.panes.modified}
              <i className="legend legend--slot" /> {T.panes.editable}
            </span>
            <span className="pane__file">npu.py</span>
          </header>
          <div className="pane__editor">
            <AfterPane
              key={track.id}
              code={afterCode}
              onChange={setAfterCode}
              status={liveDiff.afterStatus}
              editLines={track.edit_lines}
              highlight={highlight}
              onRun={doRun}
              onReset={doReset}
              editable={mode === "handson"}
            />
          </div>
          <footer className="pane__footer pane__footer--after">
            <OptionControls options={track.options} values={displayValues} onChange={onOption} disabled={running} />
            <RunBar phase={run.phase} canRun={connection === "open"} onRun={doRun} onStop={doStop} onReset={doReset} sourcePath={track.source_path} />
          </footer>
        </section>
      </main>

      <footer className="bottom">
        <OutputTerminal
          runCommand={track.run_command}
          serverCommand={track.server_command}
          lines={lines}
          run={run}
          image={image}
          showImage={track.result_image}
          onResetToSolution={resetToSolution}
        />
        <CounterCard changed={liveDiff.changed} total={liveDiff.afterTotal} steps={track.steps} step={step} onStep={setStep} mode={mode} />
        <TelemetryCard npu={telemetry} stale={telemetryStale} />
      </footer>

      {attract && <AttractOverlay items={attractItems} startIndex={Math.max(0, tracks.findIndex((t) => t.id === track.id))} />}
    </div>
  );
}
