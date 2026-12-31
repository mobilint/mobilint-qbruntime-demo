"use client";

import { T } from "@/i18n";
import type { RunPhase } from "@/lib/run";

interface Props {
  phase: RunPhase;
  canRun: boolean;
  onRun: () => void;
  onStop: () => void;
  onReset: () => void;
  sourcePath?: string;
}

export default function RunBar({ phase, canRun, onRun, onStop, onReset, sourcePath }: Props) {
  const running = phase === "pending" || phase === "running";
  return (
    <div className="runbar">
      <button className="btn btn--primary" onClick={onRun} disabled={!canRun || running} title={T.actions.runHint}>
        {T.actions.run}
        <kbd>{T.actions.runHint}</kbd>
      </button>
      <button className="btn btn--danger" onClick={onStop} disabled={!running}>
        {T.actions.stop}
      </button>
      <button className="btn" onClick={onReset} title={T.actions.resetHint}>
        {T.actions.reset}
        <kbd>{T.actions.resetHint}</kbd>
      </button>
      {sourcePath && (
        <a className="btn btn--ghost" href={`vscode://file/${sourcePath.replace(/^\//, "")}`} title={sourcePath}>
          {T.actions.openVsCode}
        </a>
      )}
    </div>
  );
}
