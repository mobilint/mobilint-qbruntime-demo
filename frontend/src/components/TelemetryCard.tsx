"use client";

import { T } from "@/i18n";
import type { TelemetryNpu } from "@/lib/types";
import Gauge from "./Gauge";

interface Props {
  npu: TelemetryNpu | null;
  stale: boolean;
}

// Gauge full scale only (not a spec). The aries-rb in the MLX-A1 reports the NPU rail alone (1 W idle, 6-7 W under
// load), so the 30 W scale of aries-llm-demo (board input power) would leave the ring almost empty.
const POWER_MAX_W: Record<string, number> = { "aries-rb": 10 };
const POWER_MAX_DEFAULT_W = 30;
const TEMP_MAX_C = 100;

function ofMax(value: number, max: number, unit: string): string {
  return `${Math.round(Math.min(100, (value / max) * 100))}% of ${max} ${unit}`;
}

function mb(v: number | null): string {
  if (v === null) return T.telemetry.none;
  return v >= 1024 ? (v / 1024).toFixed(1) + " GB" : v + " MB";
}

export default function TelemetryCard({ npu, stale }: Props) {
  const powerMax = (npu?.name && POWER_MAX_W[npu.name]) || POWER_MAX_DEFAULT_W;
  return (
    <section className={"card telemetry" + (stale ? " telemetry--stale" : "")}>
      <header className="card__header">
        <span className="card__title">{T.telemetry.title}</span>
        <span className="telemetry__device">{npu?.name ?? T.telemetry.none}</span>
      </header>
      <div className="gauges">
        <Gauge
          label={T.telemetry.util}
          caption={npu?.util_pct == null ? T.telemetry.unavailable : T.telemetry.utilCaption}
          value={npu?.util_pct ?? null}
          max={100}
          unit="%"
        />
        <Gauge
          label={T.telemetry.power}
          caption={npu?.power_w == null ? T.telemetry.unavailable : ofMax(npu.power_w, powerMax, "W")}
          value={npu?.power_w ?? null}
          max={powerMax}
          unit="W"
          decimals={1}
        />
        <Gauge
          label={T.telemetry.temp}
          caption={npu?.temp_c == null ? T.telemetry.unavailable : T.telemetry.tempCaption}
          value={npu?.temp_c ?? null}
          max={TEMP_MAX_C}
          unit="°C"
        />
      </div>
      <div className="telemetry__mem">
        <span>{T.telemetry.mem}</span>
        <span className="telemetry__memval">
          {mb(npu?.mem_used_mb ?? null)} / {mb(npu?.mem_total_mb ?? null)}
        </span>
      </div>
      {!npu && <div className="telemetry__waiting">{T.telemetry.waiting}</div>}
    </section>
  );
}
