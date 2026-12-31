// Edit-slot helpers (see CONTRACT.md "Edit slots").
//  - the backend strips `# [edit:name]` markers and reports `edit_lines`;
//  - option controls write their value into the matching slot line.

import type { EditLine, TrackOption } from "./types";

export const MARKER_RE = /\s*#\s*\[edit(?::([A-Za-z0-9_-]+))?\]\s*$/;

/** Strip `# [edit:name]` markers from a template; returns the clean code and the 1-based slot lines. */
export function stripMarkers(source: string): { code: string; edit_lines: EditLine[] } {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const edit_lines: EditLine[] = [];
  const out = lines.map((line, i) => {
    const m = MARKER_RE.exec(line);
    if (!m) return line;
    edit_lines.push({ line: i + 1, name: m[1] ?? null });
    return line.slice(0, m.index).replace(/\s+$/, "");
  });
  return { code: out.join("\n"), edit_lines };
}

interface Literal {
  start: number; // index of the opening quote
  end: number; // index after the closing quote
  quote: string;
  value: string;
}

/** All (single- or double-quoted) string literals on a line, honouring backslash escapes; stops at a comment. */
export function findQuotedLiterals(line: string): Literal[] {
  const out: Literal[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "#") break; // comment starts; nothing after it counts
    if (ch !== '"' && ch !== "'") {
      i++;
      continue;
    }
    if (line.startsWith(ch.repeat(3), i)) break; // triple quotes are not slot values
    let j = i + 1;
    let value = "";
    let closed = false;
    while (j < line.length) {
      const c = line[j];
      if (c === "\\" && j + 1 < line.length) {
        value += c + line[j + 1];
        j += 2;
        continue;
      }
      if (c === ch) {
        closed = true;
        break;
      }
      value += c;
      j++;
    }
    if (!closed) break; // unterminated
    out.push({ start: i, end: j + 1, quote: ch, value });
    i = j + 1;
  }
  return out;
}

/**
 * Pick the literal an option should write to on a slot line:
 *  1. the literal right after `key=` or `"key":` when the option key appears on the line
 *     (`model="…"`, `{"content": "…"}`),
 *  2. otherwise the last literal on the line: an assignment's value, or the value after the last key in
 *     `messages = [{"role": "user", "content": "Explain edge AI."}]`. (Never "the longest": while a prompt is
 *     being typed it is shorter than "content" and the key would be overwritten.)
 */
export function findQuotedLiteral(line: string, key?: string): Literal | null {
  const lits = findQuotedLiterals(line);
  if (lits.length === 0) return null;
  if (key) {
    const k = escapeRegExp(key);
    const re = new RegExp(`(?:\\b${k}\\s*=|["']${k}["']\\s*:)\\s*`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) {
      const at = m.index + m[0].length;
      const hit = lits.find((l) => l.start === at);
      if (hit) return hit;
    }
  }
  return lits[lits.length - 1];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function escapeForQuote(value: string, quote: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(new RegExp(quote, "g"), "\\" + quote)
    .replace(/\r?\n/g, "\\n");
}

/** Replace the contents of the chosen literal on `line` with `value` (see findQuotedLiteral). */
export function replaceQuotedLiteral(line: string, value: string, key?: string): string {
  const lit = findQuotedLiteral(line, key);
  if (!lit) return line;
  return line.slice(0, lit.start) + lit.quote + escapeForQuote(value, lit.quote) + lit.quote + line.slice(lit.end);
}

/** Read the current value of the chosen literal (what the control should show after a manual edit). */
export function readQuotedLiteral(line: string, key?: string): string | null {
  const lit = findQuotedLiteral(line, key);
  if (!lit) return null;
  return lit.value.replace(/\\n/g, "\n").replace(/\\(["'\\])/g, "$1");
}

const IMPORT_RE = /^(\s*(?:from\s+\S+\s+)?import\s+)(.*)$/;

/** Compute the new text for one slot line given an option and a value. */
export function substituteLine(line: string, option: TrackOption, value: string): string {
  const entry = option.values?.find((v) => v.value === value);
  const template = entry?.template ?? option.template;
  if (template) {
    const indent = /^\s*/.exec(line)?.[0] ?? "";
    const body = template.replace(/\{value\}/g, value);
    return /^\s/.test(body) ? body : indent + body;
  }
  if (findQuotedLiteral(line, option.key)) return replaceQuotedLiteral(line, value, option.key);
  const m = IMPORT_RE.exec(line);
  if (m) return m[1] + value;
  return line;
}

/**
 * Apply one option value to `code`. Only the slot line whose name matches `option.key` is touched;
 * if no such slot exists the code is returned unchanged.
 */
export function applyOption(code: string, editLines: EditLine[], option: TrackOption, value: string): string {
  const slot = editLines.find((e) => e.name === option.key);
  if (!slot) return code;
  const lines = code.replace(/\r\n?/g, "\n").split("\n");
  const idx = slot.line - 1;
  if (idx < 0 || idx >= lines.length) return code;
  const next = substituteLine(lines[idx], option, value);
  if (next === lines[idx]) return code;
  lines[idx] = next;
  return lines.join("\n");
}

/** Apply every option (in order) to the template. */
export function applyAllOptions(
  template: string,
  editLines: EditLine[],
  options: TrackOption[],
  values: Record<string, string>,
): string {
  let code = template;
  for (const opt of options) {
    const v = values[opt.key] ?? opt.default;
    code = applyOption(code, editLines, opt, v);
  }
  return code;
}

export function defaultOptionValues(options: TrackOption[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const o of options) out[o.key] = o.default;
  return out;
}

/** Lines (1-based) a visitor is allowed to type on. */
export function editableLineSet(editLines: EditLine[]): Set<number> {
  return new Set(editLines.map((e) => e.line));
}

/**
 * Compare a draft against the template line by line and return the first non-slot line that differs
 * (1-based), or null. Same check as the backend `locked_line` guard, so the UI can warn before sending.
 */
export function firstLockedLineChanged(template: string, draft: string, editLines: EditLine[]): number | null {
  const a = template.replace(/\r\n?/g, "\n").split("\n");
  const b = draft.replace(/\r\n?/g, "\n").split("\n");
  const editable = editableLineSet(editLines);
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (editable.has(i + 1)) continue;
    if ((a[i] ?? "") !== (b[i] ?? "")) return i + 1;
  }
  return null;
}
