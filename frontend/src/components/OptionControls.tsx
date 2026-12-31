"use client";

/* eslint-disable @next/next/no-img-element -- backend-served thumbnails, no image optimiser in the kiosk */

import { assetUrl } from "@/lib/config";
import type { TrackOption } from "@/lib/types";

interface Props {
  options: TrackOption[];
  /** values as the controls should display them (derived from the code where a slot exists) */
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  disabled?: boolean;
}

export default function OptionControls({ options, values, onChange, disabled }: Props) {
  if (options.length === 0) return null;
  return (
    <div className="options">
      {options.map((opt) => {
        const value = values[opt.key] ?? opt.default;
        if (opt.type === "select") {
          const known = (opt.values ?? []).some((v) => v.value === value);
          return (
            <label key={opt.key} className="option">
              <span className="option__label">{opt.label}</span>
              <select
                className="option__select"
                value={value}
                disabled={disabled}
                onChange={(e) => onChange(opt.key, e.target.value)}
              >
                {!known && (
                  <option value={value} disabled>
                    {value || "—"}
                  </option>
                )}
                {(opt.values ?? []).map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          );
        }
        if (opt.type === "image") {
          return (
            <div key={opt.key} className="option option--image">
              <span className="option__label">{opt.label}</span>
              <div className="thumbs" role="radiogroup" aria-label={opt.label}>
                {(opt.values ?? []).map((v) => (
                  <button
                    key={v.value}
                    role="radio"
                    aria-checked={v.value === value}
                    className={"thumb" + (v.value === value ? " thumb--on" : "")}
                    title={v.label}
                    disabled={disabled}
                    onClick={() => onChange(opt.key, v.value)}
                  >
                    {v.url ? <img src={assetUrl(v.url)} alt={v.label} /> : <span className="thumb__fallback">{v.label}</span>}
                    <span className="thumb__label">{v.label}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        }
        return (
          <label key={opt.key} className="option option--text">
            <span className="option__label">{opt.label}</span>
            <input
              className="option__input"
              type="text"
              value={value}
              disabled={disabled}
              spellCheck={false}
              onChange={(e) => onChange(opt.key, e.target.value)}
            />
          </label>
        );
      })}
    </div>
  );
}
