"use client";

/* eslint-disable @next/next/no-img-element -- base64 result image from the WebSocket */

import { useEffect } from "react";
import { T } from "@/i18n";

interface Props {
  src: string;
  alt: string;
  onClose: () => void;
}

/** Full-screen view of the result image. Click anywhere or press Escape to close. */
export default function Lightbox({ src, alt, onClose }: Props) {
  useEffect(() => {
    // Capture phase so Escape closes the image instead of reaching Lab's global shortcut (which resets the code).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onClose]);

  return (
    <div className="lightbox" role="dialog" aria-modal aria-label={alt} onClick={onClose}>
      <img className="lightbox__img" src={src} alt={alt} />
      <div className="lightbox__hint">{T.output.zoomClose}</div>
    </div>
  );
}
