export type OutputKind = "stdout" | "stderr" | "server" | "sys" | "ok" | "err";

export interface OutputLine {
  id: number;
  kind: OutputKind;
  text: string;
  /** An unfinished line (token stream printed with end=""); the next line of the same kind replaces it. */
  partial?: boolean;
}

export type RunPhase = "idle" | "pending" | "running" | "done";

export interface RunState {
  phase: RunPhase;
  runId: string | null;
  exitCode: number | null;
}

export const IDLE_RUN: RunState = { phase: "idle", runId: null, exitCode: null };

export function newRunId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  // very old WebViews only
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
