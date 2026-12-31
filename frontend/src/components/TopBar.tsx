"use client";

import { T } from "@/i18n";
import type { ConnectionState, Health, Track } from "@/lib/types";

export type Mode = "guide" | "handson";

interface Props {
  tracks: Track[];
  currentId: string | null;
  onSelect: (id: string) => void;
  mode: Mode;
  onMode: (m: Mode) => void;
  health: Health | null;
  connection: ConnectionState;
  onAttract?: () => void;
}

export default function TopBar({ tracks, currentId, onSelect, mode, onMode, health, connection, onAttract }: Props) {
  const deviceOk = !!health?.device.available;
  const deviceName = health?.device.name ?? null;
  return (
    <header className="topbar">
      <div className="topbar__brand">
        <span className="wordmark" role="img" aria-label="Mobilint" />
        <span className="topbar__divider" aria-hidden />
        <div>
          <div className="topbar__title">{T.app.title}</div>
          <div className="topbar__zone">{T.app.zone}</div>
        </div>
      </div>

      <nav className="tabs" aria-label="tracks">
        {tracks.map((t) => (
          <button
            key={t.id}
            className={"tab" + (t.id === currentId ? " tab--active" : "")}
            onClick={() => onSelect(t.id)}
            title={t.subtitle}
          >
            <span className="tab__letter">{t.id.toUpperCase()}</span>
            <span className="tab__dot">·</span>
            <span className="tab__title">{t.title}</span>
          </button>
        ))}
      </nav>

      <div className="topbar__right">
        {onAttract && (
          <button className="topbar__idle" onClick={onAttract} title={T.topbar.attractTitle}>
            {T.topbar.attract}
          </button>
        )}
        <div className="segmented" role="radiogroup" aria-label="mode">
          <button
            role="radio"
            aria-checked={mode === "guide"}
            className={"segmented__btn" + (mode === "guide" ? " segmented__btn--on" : "")}
            onClick={() => onMode("guide")}
          >
            {T.topbar.guide}
          </button>
          <span className="segmented__sep">⇄</span>
          <button
            role="radio"
            aria-checked={mode === "handson"}
            className={"segmented__btn" + (mode === "handson" ? " segmented__btn--on" : "")}
            onClick={() => onMode("handson")}
          >
            {T.topbar.handson}
          </button>
        </div>

        <span
          className={"badge " + (deviceOk ? "badge--ok" : "badge--err")}
          title={health ? JSON.stringify(health.device) : "waiting for /api/health"}
        >
          {deviceOk ? (deviceName ?? T.topbar.deviceOk) : T.topbar.deviceNone}
          {health?.busy && <span className="badge__busy"> · {T.topbar.busy}</span>}
        </span>

        <span
          className={"conn conn--" + connection}
          title={
            connection === "open" ? T.topbar.connected : connection === "connecting" ? T.topbar.connecting : T.topbar.disconnected
          }
        />
      </div>
    </header>
  );
}
