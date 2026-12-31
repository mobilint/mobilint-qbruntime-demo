"use client";

import { useEffect, useRef } from "react";

const INPUT_EVENTS: (keyof WindowEventMap)[] = ["keydown", "mousedown", "mousemove", "wheel", "touchstart", "pointerdown"];

interface Options {
  /** Fires once per idle period when no input for `attractMs`. */
  attractMs: number;
  onAttract: () => void;
  /** Fires once per idle period when no input for `resetMs` (independent timer, same clock). */
  resetMs: number;
  onReset: () => void;
  /** Called on every user input with the event type (used to dismiss the attract overlay). */
  onInput?: (type: string) => void;
}

/** Two idle timers counting from the last keyboard / mouse / touch input. */
export function useIdle({ attractMs, onAttract, resetMs, onReset, onInput }: Options) {
  const cbs = useRef({ onAttract, onReset, onInput });
  cbs.current = { onAttract, onReset, onInput };

  useEffect(() => {
    let last = Date.now();
    let attractFired = false;
    let resetFired = false;
    const onAny = (e: Event) => {
      last = Date.now();
      attractFired = false;
      resetFired = false;
      cbs.current.onInput?.(e.type);
    };
    for (const ev of INPUT_EVENTS) window.addEventListener(ev, onAny, { passive: true, capture: true });
    const id = setInterval(() => {
      const idle = Date.now() - last;
      if (!attractFired && idle >= attractMs) {
        attractFired = true;
        cbs.current.onAttract();
      }
      if (!resetFired && idle >= resetMs) {
        resetFired = true;
        cbs.current.onReset();
      }
    }, 500);
    return () => {
      clearInterval(id);
      for (const ev of INPUT_EVENTS) window.removeEventListener(ev, onAny, { capture: true });
    };
  }, [attractMs, resetMs]);
}
