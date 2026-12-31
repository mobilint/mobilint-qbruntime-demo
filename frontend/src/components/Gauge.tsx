"use client";

interface Props {
  label: string;
  caption: string;
  value: number | null;
  max: number;
  unit: string;
  decimals?: number;
}

const SIZE = 100;
const STROKE = 9;
const R = (SIZE - STROKE) / 2;
const CIRC = 2 * Math.PI * R;

/** Ring gauge in the aries-llm-demo layout: value centred in a full ring, label and caption to the right. */
export default function Gauge({ label, caption, value, max, unit, decimals = 0 }: Props) {
  const frac = value === null ? 0 : Math.max(0, Math.min(1, value / max));
  const hot = value !== null && frac > 0.85;
  return (
    <div className={"gauge" + (value === null ? " gauge--none" : "") + (hot ? " gauge--hot" : "")}>
      <div className="gauge__ring">
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="gauge__svg" aria-hidden>
          <circle cx={SIZE / 2} cy={SIZE / 2} r={R} className="gauge__track" />
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={R}
            className="gauge__fill"
            strokeDasharray={`${CIRC * frac} ${CIRC}`}
          />
        </svg>
        <span className="gauge__value">
          {value === null ? "—" : value.toFixed(decimals)}
          <span className="gauge__unit">{unit}</span>
        </span>
      </div>
      <div className="gauge__text">
        <span className="gauge__label">{label}</span>
        <span className="gauge__caption">{caption}</span>
      </div>
    </div>
  );
}
