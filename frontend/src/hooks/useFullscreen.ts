"use client";

import { useCallback, useEffect } from "react";

export function toggleFullscreen(): void {
  if (typeof document === "undefined") return;
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => undefined);
  } else {
    void document.documentElement.requestFullscreen().catch(() => undefined);
  }
}

/**
 * F11 toggles fullscreen through the Fullscreen API. With `?kiosk=1` the first user gesture also
 * requests fullscreen (browsers only allow it from a gesture).
 */
export function useFullscreen() {
  const onKey = useCallback((e: KeyboardEvent) => {
    if (e.key === "F11") {
      e.preventDefault();
      toggleFullscreen();
    }
  }, []);

  useEffect(() => {
    window.addEventListener("keydown", onKey);
    const kiosk = new URLSearchParams(window.location.search).get("kiosk") === "1";
    let first: (() => void) | null = null;
    if (kiosk) {
      first = () => {
        if (!document.fullscreenElement) void document.documentElement.requestFullscreen().catch(() => undefined);
        window.removeEventListener("pointerdown", first!);
        window.removeEventListener("keydown", first!);
      };
      window.addEventListener("pointerdown", first);
      window.addEventListener("keydown", first);
    }
    return () => {
      window.removeEventListener("keydown", onKey);
      if (first) {
        window.removeEventListener("pointerdown", first);
        window.removeEventListener("keydown", first);
      }
    };
  }, [onKey]);
}
