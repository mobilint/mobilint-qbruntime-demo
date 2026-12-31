"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Editor from "@monaco-editor/react";
import type * as monacoNs from "monaco-editor";
import { setupMonaco, EDITOR_OPTIONS, type Editor as MonacoEditor, type Monaco } from "@/lib/monaco";
import type { LineStatus } from "@/lib/diff";
import type { EditLine } from "@/lib/types";
import { T } from "@/i18n";

setupMonaco();

interface Props {
  /** Current After text (source of truth lives in the parent). */
  code: string;
  /** Parent is told about accepted user edits. */
  onChange: (code: string) => void;
  /** index = 1-based After line */
  status: LineStatus[];
  editLines: EditLine[];
  /** 1-based lines of the current guide step */
  highlight: number[];
  onRun: () => void;
  onReset: () => void;
  /** True while the visitor may type into slot lines (both modes today; kept as a prop for a future "view only"). */
  editable?: boolean;
}

type Deco = monacoNs.editor.IModelDeltaDecoration;

/**
 * Monaco pane for npu.py. Slot lines (`editLines`) are editable; every other line is locked:
 * any change that touches a locked line, or that would add/remove a line, is reverted via the
 * editor's own undo stack and the line flashes red.
 */
export default function AfterPane({ code, onChange, status, editLines, highlight, onRun, onReset, editable = true }: Props) {
  const editorRef = useRef<MonacoEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const diffDecos = useRef<monacoNs.editor.IEditorDecorationsCollection | null>(null);
  const flashDecos = useRef<monacoNs.editor.IEditorDecorationsCollection | null>(null);
  const suppress = useRef(false);
  const lastGood = useRef(code);
  const editableRef = useRef(new Set<number>());
  const callbacks = useRef({ onRun, onReset, onChange });
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monaco mounts asynchronously; the effects below must re-run once the editor exists.
  const [ready, setReady] = useState(false);

  callbacks.current = { onRun, onReset, onChange };
  editableRef.current = new Set(editable ? editLines.map((e) => e.line) : []);
  lastGood.current = code;

  const flashLocked = useCallback((lines: number[]) => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    const decos: Deco[] = lines.map((ln) => ({
      range: new monaco.Range(ln, 1, ln, 1),
      options: {
        isWholeLine: true,
        className: "ln-locked-flash",
        linesDecorationsClassName: "gutter-locked",
        hoverMessage: { value: T.panes.lockedLine },
      },
    }));
    flashDecos.current?.set(decos);
    setToast(T.panes.lockedLine);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => {
      flashDecos.current?.clear();
      setToast(null);
    }, 1400);
  }, []);

  // External code changes (option controls, reset) → push into the model without triggering the lock logic.
  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    if (model.getValue() === code) return;
    suppress.current = true;
    try {
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: code }], () => null);
      editor.pushUndoStop();
    } finally {
      suppress.current = false;
    }
  }, [code, ready]);

  // Diff + slot + step decorations.
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    const stepSet = new Set(highlight);
    const decos: Deco[] = [];
    const total = editor.getModel()?.getLineCount() ?? 0;
    for (let ln = 1; ln <= total; ln++) {
      const s = status[ln] ?? "same";
      const isStep = stepSet.has(ln);
      const isSlot = editableRef.current.has(ln);
      const classes: string[] = [];
      if (s === "added") classes.push("ln-added");
      if (s === "modified") classes.push("ln-modified");
      if (isStep) classes.push("ln-step");
      if (classes.length === 0 && !isSlot) continue;
      decos.push({
        range: new monaco.Range(ln, 1, ln, 1),
        options: {
          isWholeLine: true,
          className: classes.join(" ") || undefined,
          linesDecorationsClassName:
            s === "added" ? "gutter-added" : s === "modified" ? "gutter-modified" : isStep ? "gutter-step" : undefined,
          glyphMarginClassName: isSlot ? "glyph-pencil" : undefined,
          glyphMarginHoverMessage: isSlot ? { value: T.panes.editable } : undefined,
          hoverMessage: s === "added" ? { value: T.panes.added } : s === "modified" ? { value: T.panes.modified } : undefined,
        },
      });
    }
    diffDecos.current?.set(decos);
  }, [status, highlight, editLines, editable, code, ready]);

  // Reveal the current step.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || highlight.length === 0) return;
    editor.revealLinesInCenterIfOutsideViewport(Math.min(...highlight), Math.max(...highlight));
  }, [highlight, ready]);

  const handleMount = (editor: MonacoEditor, monaco: Monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    diffDecos.current = editor.createDecorationsCollection([]);
    flashDecos.current = editor.createDecorationsCollection([]);

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => callbacks.current.onRun());
    editor.addCommand(monaco.KeyCode.Escape, () => callbacks.current.onReset());

    const model = editor.getModel();
    if (!model) return;

    editor.onDidChangeModelContent((e) => {
      if (suppress.current) return;
      const allowed = editableRef.current;
      const touched: number[] = [];
      let illegal = false;
      for (const ch of e.changes) {
        const { startLineNumber, endLineNumber } = ch.range;
        const multiLine = startLineNumber !== endLineNumber || ch.text.includes("\n") || ch.text.includes("\r");
        for (let ln = startLineNumber; ln <= endLineNumber; ln++) if (!allowed.has(ln)) touched.push(ln);
        if (multiLine || touched.length > 0) illegal = true;
      }
      if (!illegal) {
        lastGood.current = model.getValue();
        callbacks.current.onChange(lastGood.current);
        return;
      }
      // Revert through the editor's own undo stack so Ctrl+Z stays coherent; fall back to a hard reset.
      suppress.current = true;
      try {
        if (!e.isUndoing && !e.isRedoing) editor.trigger("qblab", "undo", null);
        if (model.getValue() !== lastGood.current) {
          model.pushEditOperations([], [{ range: model.getFullModelRange(), text: lastGood.current }], () => null);
        }
      } finally {
        suppress.current = false;
      }
      const lines = touched.length > 0 ? Array.from(new Set(touched)) : [e.changes[0]?.range.startLineNumber ?? 1];
      flashLocked(lines.filter((ln) => ln >= 1 && ln <= model.getLineCount()));
    });
    setReady(true);
  };

  return (
    <div className="after-editor">
      <Editor
        defaultValue={code}
        language="python"
        theme="qblab-dark"
        options={{ ...EDITOR_OPTIONS, readOnly: !editable, lineDecorationsWidth: 14 }}
        loading={<div className="editor-loading">Loading editor…</div>}
        onMount={handleMount}
      />
      {toast && (
        <div className="locked-toast" role="status">
          <span className="locked-toast__icon">🔒</span> {toast}
        </div>
      )}
    </div>
  );
}
