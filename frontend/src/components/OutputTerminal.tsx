"use client";

/* eslint-disable @next/next/no-img-element -- base64 result image from the WebSocket */

import { useEffect, useRef, useState } from "react";
import Lightbox from "./Lightbox";
import { T } from "@/i18n";
import type { OutputLine, RunState } from "@/lib/run";

interface Props {
  runCommand: string;
  serverCommand: string | null;
  lines: OutputLine[];
  run: RunState;
  image: string | null; // data: url
  showImage: boolean;
  onResetToSolution: () => void;
}

export default function OutputTerminal({ runCommand, serverCommand, lines, run, image, showImage, onResetToSolution }: Props) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const [zoomed, setZoomed] = useState(false);

  // A new run replaces the image; drop the enlarged view of the old one.
  useEffect(() => {
    setZoomed(false);
  }, [image]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
  }, [lines]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  const running = run.phase === "pending" || run.phase === "running";
  const failed = run.phase === "done" && run.exitCode !== null && run.exitCode !== 0;

  return (
    <section className={"card terminal" + (showImage && image ? " terminal--with-image" : "")}>
      <header className="card__header terminal__header">
        <span className="card__title">{T.output.title}</span>
        <span className={"terminal__status" + (running ? " terminal__status--on" : "")}>{running ? T.output.running : ""}</span>
      </header>
      <div className="terminal__cmds">
        {serverCommand && (
          <div className="terminal__cmd terminal__cmd--server">
            <span className="prompt">$</span> {serverCommand}
          </div>
        )}
        <div className="terminal__cmd">
          <span className="prompt">$</span> {runCommand}
        </div>
      </div>
      <div className="terminal__split">
        <div className="terminal__body" ref={bodyRef} onScroll={onScroll}>
          {lines.length === 0 && <div className="terminal__hint">{T.output.waiting}</div>}
          {lines.map((l) => (
            <div key={l.id} className={"tline tline--" + l.kind}>
              {l.kind === "server" && <span className="tline__prefix">{T.output.serverPrefix} </span>}
              {l.text || " "}
            </div>
          ))}
          {failed && (
            <div className="tline tline--action">
              <button className="btn btn--small" onClick={onResetToSolution}>
                {T.actions.resetToSolution}
              </button>
            </div>
          )}
        </div>
        {showImage && image && (
          <div className="terminal__image">
            <button type="button" className="terminal__zoom" onClick={() => setZoomed(true)} title={T.output.zoomTitle}>
              <img src={image} alt={T.output.resultImage} />
            </button>
          </div>
        )}
      </div>
      {zoomed && image && <Lightbox src={image} alt={T.output.resultImage} onClose={() => setZoomed(false)} />}
    </section>
  );
}
