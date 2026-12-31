// Line-level LCS diff of two texts. Used for:
//  - decorating the After pane (added / modified lines) and the Before pane (removed / modified),
//  - the "N lines changed" counter (After lines that are added or modified),
//  - the attract-overlay morph animation.

export type LineStatus = "same" | "added" | "modified" | "removed";

export interface DiffOp {
  type: "equal" | "add" | "del" | "mod";
  /** 1-based line in `before` (del / mod / equal) */
  before?: number;
  /** 1-based line in `after` (add / mod / equal) */
  after?: number;
  beforeText?: string;
  afterText?: string;
}

export interface LineDiff {
  ops: DiffOp[];
  /** index = 1-based After line */
  afterStatus: LineStatus[];
  /** index = 1-based Before line */
  beforeStatus: LineStatus[];
  /** After lines that are added or modified */
  changed: number;
  added: number;
  modified: number;
  removed: number;
  afterTotal: number;
  beforeTotal: number;
}

export function splitLines(text: string): string[] {
  const t = text.replace(/\r\n?/g, "\n");
  if (t === "") return [];
  const lines = t.split("\n");
  // A trailing newline does not create an extra "line" for our purposes.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Dice coefficient over character bigrams; 0..1. Used to pair deleted and added lines. */
export function lineSimilarity(a: string, b: string): number {
  const x = a.trim();
  const y = b.trim();
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const grams = new Map<string, number>();
  for (let i = 0; i < x.length - 1; i++) {
    const g = x.slice(i, i + 2);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < y.length - 1; i++) {
    const g = y.slice(i, i + 2);
    const c = grams.get(g) ?? 0;
    if (c > 0) {
      hits++;
      grams.set(g, c - 1);
    }
  }
  return (2 * hits) / (x.length - 1 + (y.length - 1));
}

const PAIR_THRESHOLD = 0.45;

function normalize(line: string): string {
  return line.replace(/\s+$/, "");
}

/** Classic O(n*m) LCS table; the snippets are a few dozen lines, so this is plenty. */
function lcsOps(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  const na = a.map(normalize);
  const nb = b.map(normalize);
  const dp: Uint16Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = na[i] === nb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const raw: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (na[i] === nb[j]) {
      raw.push({ type: "equal", before: i + 1, after: j + 1, beforeText: a[i], afterText: b[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ type: "del", before: i + 1, beforeText: a[i] });
      i++;
    } else {
      raw.push({ type: "add", after: j + 1, afterText: b[j] });
      j++;
    }
  }
  while (i < n) {
    raw.push({ type: "del", before: i + 1, beforeText: a[i] });
    i++;
  }
  while (j < m) {
    raw.push({ type: "add", after: j + 1, afterText: b[j] });
    j++;
  }
  return raw;
}

/**
 * Pair deletes and adds inside each change run into "mod" ops. Pairs are chosen greedily by
 * similarity (most similar first, above a threshold); leftovers stay plain del / add.
 * Output order follows the After side so decorations and animations read top-to-bottom.
 */
function pairModifications(raw: DiffOp[]): DiffOp[] {
  const out: DiffOp[] = [];
  let k = 0;
  while (k < raw.length) {
    if (raw[k].type === "equal") {
      out.push(raw[k]);
      k++;
      continue;
    }
    const dels: DiffOp[] = [];
    const adds: DiffOp[] = [];
    while (k < raw.length && raw[k].type !== "equal") {
      (raw[k].type === "del" ? dels : adds).push(raw[k]);
      k++;
    }
    const candidates: { d: number; a: number; s: number }[] = [];
    for (let d = 0; d < dels.length; d++) {
      for (let a = 0; a < adds.length; a++) {
        const s = lineSimilarity(dels[d].beforeText ?? "", adds[a].afterText ?? "");
        if (s >= PAIR_THRESHOLD) candidates.push({ d, a, s });
      }
    }
    candidates.sort((p, q) => q.s - p.s || p.a - q.a || p.d - q.d);
    const usedD = new Set<number>();
    const usedA = new Set<number>();
    const pairedWith = new Map<number, number>(); // add index -> del index
    for (const c of candidates) {
      if (usedD.has(c.d) || usedA.has(c.a)) continue;
      usedD.add(c.d);
      usedA.add(c.a);
      pairedWith.set(c.a, c.d);
    }
    // unpaired deletes first (they vanish), then the After-side lines in order
    for (let d = 0; d < dels.length; d++) if (!usedD.has(d)) out.push(dels[d]);
    for (let a = 0; a < adds.length; a++) {
      const d = pairedWith.get(a);
      if (d === undefined) {
        out.push(adds[a]);
      } else {
        out.push({
          type: "mod",
          before: dels[d].before,
          after: adds[a].after,
          beforeText: dels[d].beforeText,
          afterText: adds[a].afterText,
        });
      }
    }
  }
  return out;
}

export function diffLines(before: string, after: string): LineDiff {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = pairModifications(lcsOps(a, b));
  const afterStatus: LineStatus[] = new Array<LineStatus>(b.length + 1).fill("same");
  const beforeStatus: LineStatus[] = new Array<LineStatus>(a.length + 1).fill("same");
  let added = 0;
  let modified = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === "add") {
      afterStatus[op.after!] = "added";
      added++;
    } else if (op.type === "mod") {
      afterStatus[op.after!] = "modified";
      beforeStatus[op.before!] = "modified";
      modified++;
    } else if (op.type === "del") {
      beforeStatus[op.before!] = "removed";
      removed++;
    }
  }
  return {
    ops,
    afterStatus,
    beforeStatus,
    changed: added + modified,
    added,
    modified,
    removed,
    afterTotal: b.length,
    beforeTotal: a.length,
  };
}
