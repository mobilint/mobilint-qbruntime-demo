"use client";

import { useEffect, useRef, useState } from "react";
import Editor from "@monaco-editor/react";
import type * as monacoNs from "monaco-editor";
import { setupMonaco, EDITOR_OPTIONS, type Editor as MonacoEditor, type Monaco } from "@/lib/monaco";
import type { LineStatus } from "@/lib/diff";
import { T } from "@/i18n";

setupMonaco();

interface Props {
  code: string;
  /** index = 1-based Before line */
  status: LineStatus[];
  /** 1-based lines to emphasise (same lines as the guide step, optional) */
  highlight?: number[];
}

export default function BeforePane({ code, status, highlight = [] }: Props) {
  const editorRef = useRef<MonacoEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const decorations = useRef<ReturnType<MonacoEditor["createDecorationsCollection"]> | null>(null);
  // Monaco mounts asynchronously; effects below must re-run once the editor exists.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    const decos: monacoNs.editor.IModelDeltaDecoration[] = [];
    for (let ln = 1; ln < status.length; ln++) {
      const s = status[ln];
      if (s === "removed") {
        decos.push({
          range: new monaco.Range(ln, 1, ln, 1),
          options: {
            isWholeLine: true,
            className: "ln-removed",
            linesDecorationsClassName: "gutter-removed",
            hoverMessage: { value: T.panes.removed },
          },
        });
      } else if (s === "modified") {
        decos.push({
          range: new monaco.Range(ln, 1, ln, 1),
          options: { isWholeLine: true, className: "ln-modified-before", linesDecorationsClassName: "gutter-modified" },
        });
      }
    }
    if (!decorations.current) decorations.current = editor.createDecorationsCollection([]);
    decorations.current.set(decos);
  }, [status, code, ready]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || highlight.length === 0) return;
    editor.revealLinesInCenterIfOutsideViewport(Math.min(...highlight), Math.max(...highlight));
  }, [highlight, ready]);

  return (
    <Editor
      value={code}
      language="python"
      theme="qblab-dark"
      options={{ ...EDITOR_OPTIONS, readOnly: true, domReadOnly: true, glyphMargin: false, lineDecorationsWidth: 14 }}
      loading={<div className="editor-loading">Loading editor…</div>}
      onMount={(editor, monaco) => {
        editorRef.current = editor;
        monacoRef.current = monaco;
        decorations.current = editor.createDecorationsCollection([]);
        setReady(true);
      }}
    />
  );
}
