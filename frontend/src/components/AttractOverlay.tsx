"use client";

import { useEffect, useMemo, useState } from "react";
import { T, fmt } from "@/i18n";
import type { DiffOp } from "@/lib/diff";
import { buildMorphFrames } from "@/lib/morph";

export interface AttractItem {
  title: string;
  ops: DiffOp[];
  changed: number;
}

interface Props {
  items: AttractItem[];
  startIndex?: number;
}

/** How long the finished After snippet stays before the next track starts. */
const ITEM_HOLD_MS = 4500;

/** Full-screen idle loop: for each track in turn, the Before snippet is typed into the After snippet. */
export default function AttractOverlay({ items, startIndex = 0 }: Props) {
  const [cur, setCur] = useState(() => (items.length ? Math.max(0, startIndex) % items.length : 0));
  const item = items[cur] ?? items[0];
  const frames = useMemo(() => (item ? buildMorphFrames(item.ops) : []), [item]);
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [frames]);

  useEffect(() => {
    if (frames.length === 0) return;
    const last = idx >= frames.length - 1;
    const t = setTimeout(
      () => {
        if (last) {
          if (items.length > 1) setCur((c) => (c + 1) % items.length);
          else setIdx(0);
        } else {
          setIdx((i) => i + 1);
        }
      },
      last ? ITEM_HOLD_MS : (frames[idx]?.hold ?? 50),
    );
    return () => clearTimeout(t);
  }, [idx, frames, items.length]);

  if (!item) return null;
  const frame = frames[idx] ?? frames[0];
  const done = idx === frames.length - 1;

  return (
    <div className="attract" aria-modal>
      <span className="wordmark" role="img" aria-label="Mobilint" />
      <div className="attract__zone">{T.app.zone}</div>
      <div className="attract__sub">{T.app.tagline}</div>
      <div className="attract__code">
        <div className="attract__codehead">
          <span>{item.title}</span>
          <span className={"attract__counter" + (done ? " attract__counter--on" : "")}>
            {fmt(T.attract.counter, { n: item.changed })}
          </span>
        </div>
        <pre className="attract__pre">
          {frame?.lines.map((l, i) => (
            <div key={i} className={"mline mline--" + l.kind}>
              <span className="mline__gutter">{l.kind === "add" || l.kind === "typing" ? "+" : l.kind === "del" ? "-" : l.kind === "mod" ? "~" : " "}</span>
              {l.text || " "}
              {l.kind === "typing" && <span className="caret" />}
            </div>
          ))}
        </pre>
        {items.length > 1 && (
          <div className="attract__dots" aria-hidden>
            {items.map((it, i) => (
              <span key={it.title} className={"attract__dot" + (i === cur ? " attract__dot--on" : "")} />
            ))}
          </div>
        )}
      </div>
      <div className="attract__cta">{T.attract.pressAny}</div>
    </div>
  );
}
