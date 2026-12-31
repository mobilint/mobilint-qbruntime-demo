// Frames for the attract overlay: the Before snippet is "retyped" into the After snippet,
// following the line diff (deleted lines vanish, modified lines are retyped, added lines typed in).

import type { DiffOp } from "./diff";

export type MorphKind = "same" | "del" | "mod" | "add" | "typing";

export interface MorphLine {
  text: string;
  kind: MorphKind;
}

export interface MorphFrame {
  lines: MorphLine[];
  /** how long to show this frame (ms) */
  hold: number;
}

const CHARS_PER_FRAME = 2;
const TYPE_MS = 26;
const LINE_PAUSE_MS = 180;
const DELETE_FLASH_MS = 420;

export function buildMorphFrames(ops: DiffOp[], holdBefore = 1400, holdAfter = 3600): MorphFrame[] {
  // Working list of lines; each entry remembers which op it belongs to.
  type Work = { op: DiffOp; text: string; kind: MorphKind };
  const work: Work[] = ops
    .filter((op) => op.type !== "add")
    .map((op) => ({ op, text: op.beforeText ?? "", kind: "same" as MorphKind }));

  const frames: MorphFrame[] = [];
  const snapshot = (hold: number) => frames.push({ lines: work.map((w) => ({ text: w.text, kind: w.kind })), hold });

  snapshot(holdBefore);

  let insertAt = 0; // index in `work` where the next add goes (after the last processed op)
  for (const op of ops) {
    if (op.type === "equal") {
      insertAt = work.findIndex((w) => w.op === op) + 1;
      continue;
    }
    if (op.type === "del") {
      const i = work.findIndex((w) => w.op === op);
      if (i < 0) continue;
      work[i].kind = "del";
      snapshot(DELETE_FLASH_MS);
      work.splice(i, 1);
      insertAt = i;
      snapshot(LINE_PAUSE_MS);
      continue;
    }
    if (op.type === "mod") {
      const i = work.findIndex((w) => w.op === op);
      if (i < 0) continue;
      const target = op.afterText ?? "";
      const common = commonPrefix(work[i].text, target);
      work[i].kind = "del";
      snapshot(DELETE_FLASH_MS);
      work[i].kind = "typing";
      work[i].text = target.slice(0, common);
      snapshot(TYPE_MS);
      for (let c = common + CHARS_PER_FRAME; c < target.length + CHARS_PER_FRAME; c += CHARS_PER_FRAME) {
        work[i].text = target.slice(0, Math.min(c, target.length));
        snapshot(TYPE_MS);
      }
      work[i].kind = "mod";
      insertAt = i + 1;
      snapshot(LINE_PAUSE_MS);
      continue;
    }
    // add
    const target = op.afterText ?? "";
    const w: Work = { op, text: "", kind: "typing" };
    work.splice(insertAt, 0, w);
    snapshot(TYPE_MS);
    for (let c = CHARS_PER_FRAME; c < target.length + CHARS_PER_FRAME; c += CHARS_PER_FRAME) {
      w.text = target.slice(0, Math.min(c, target.length));
      snapshot(TYPE_MS);
    }
    w.kind = "add";
    insertAt += 1;
    snapshot(LINE_PAUSE_MS);
  }
  snapshot(holdAfter);
  return frames;
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  // retype from the start of the last word boundary so the change is visible
  while (i > 0 && /\w/.test(a[i - 1] ?? "")) i--;
  return i;
}
