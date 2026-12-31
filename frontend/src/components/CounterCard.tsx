"use client";

import { T, fmt } from "@/i18n";
import type { GuideStep } from "@/lib/types";
import type { Mode } from "./TopBar";

interface Props {
  changed: number;
  total: number;
  steps: GuideStep[];
  step: number; // 0-based
  onStep: (i: number) => void;
  mode: Mode;
}

export default function CounterCard({ changed, total, steps, step, onStep, mode }: Props) {
  const current = steps[step];
  return (
    <section className="card counter">
      <div className="counter__big">
        <div className="counter__row counter__row--zero">
          <span className="counter__num">0</span>
          <span className="counter__word">{T.counter.rewritten}</span>
        </div>
        <div className="counter__row counter__row--changed">
          <span className="counter__num">{changed}</span>
          <span className="counter__word">{T.counter.changed}</span>
        </div>
        <div className="counter__total">{fmt(T.counter.total, { n: total })}</div>
      </div>

      <div className="steps">
        <ol className="steps__list">
          {steps.map((s, i) => (
            <li
              key={i}
              className={"steps__item" + (i === step ? " steps__item--on" : i < step ? " steps__item--done" : "")}
              onClick={() => onStep(i)}
            >
              <span className="steps__idx">{i + 1}</span>
              <span className="steps__title">{s.title}</span>
            </li>
          ))}
        </ol>
        <div className="steps__text">{mode === "handson" ? T.counter.handsonHint : (current?.text ?? "")}</div>
        <div className="steps__nav">
          <button className="btn btn--small" onClick={() => onStep(Math.max(0, step - 1))} disabled={step === 0}>
            ‹ {T.actions.back}
          </button>
          <span className="steps__count">{fmt(T.counter.stepOf, { i: step + 1, n: steps.length })}</span>
          <button
            className="btn btn--small btn--primary"
            onClick={() => onStep(Math.min(steps.length - 1, step + 1))}
            disabled={step >= steps.length - 1}
          >
            {T.actions.next} ›
          </button>
        </div>
      </div>
    </section>
  );
}
