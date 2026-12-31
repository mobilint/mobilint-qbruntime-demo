// Monaco, fully offline: the editor comes from the `monaco-editor` npm package (bundled by webpack)
// and its worker is emitted by webpack through `new Worker(new URL(...))`. @monaco-editor/react is
// told to use this instance instead of its default CDN loader. Import this module only on the client.

import * as monaco from "monaco-editor";
import { loader } from "@monaco-editor/react";

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment;
  }
}

let configured = false;

export function setupMonaco(): typeof monaco {
  if (configured || typeof window === "undefined") return monaco;
  configured = true;

  window.MonacoEnvironment = {
    getWorker() {
      // Python only needs the generic editor worker (no language service); a single worker is enough.
      return new Worker(new URL("monaco-editor/esm/vs/editor/editor.worker.js", import.meta.url));
    },
  };

  monaco.editor.defineTheme("qblab-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "8a8f99", fontStyle: "italic" },
      { token: "keyword", foreground: "8fb8ff" },
      { token: "string", foreground: "ffb05c" },
      { token: "number", foreground: "5dd6a6" },
      { token: "identifier", foreground: "ffffff" },
      { token: "type", foreground: "dadde2" },
    ],
    colors: {
      "editor.background": "#1a1c20",
      "editor.foreground": "#ffffff",
      "editor.lineHighlightBackground": "#24272d",
      "editor.lineHighlightBorder": "#00000000",
      "editorLineNumber.foreground": "#5a5f69",
      "editorLineNumber.activeForeground": "#b0b4bc",
      "editorGutter.background": "#1a1c20",
      "editor.selectionBackground": "#006aff40",
      "editorCursor.foreground": "#8fb8ff",
      "editorIndentGuide.background1": "#2a2d34",
      "editorWhitespace.foreground": "#2a2d34",
      "scrollbarSlider.background": "#ffffff14",
      "scrollbarSlider.hoverBackground": "#ffffff22",
      "editorWidget.background": "#474c55",
      "editorOverviewRuler.border": "#00000000",
      "focusBorder": "#00000000",
    },
  });

  loader.config({ monaco });
  return monaco;
}

export type Monaco = typeof monaco;
export type Editor = monaco.editor.IStandaloneCodeEditor;

export const EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  language: "python",
  theme: "qblab-dark",
  fontFamily: '"JetBrains Mono Variable", ui-monospace, "Cascadia Code", "JetBrains Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
  fontSize: 16,
  lineHeight: 26,
  fontLigatures: false,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderLineHighlight: "line",
  lineNumbersMinChars: 3,
  glyphMargin: true,
  folding: false,
  wordWrap: "off",
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  overviewRulerBorder: false,
  scrollbar: { vertical: "auto", horizontal: "auto", verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
  padding: { top: 10, bottom: 10 },
  contextmenu: false,
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
  parameterHints: { enabled: false },
  hover: { enabled: true, delay: 200 },
  occurrencesHighlight: "off",
  selectionHighlight: false,
  renderWhitespace: "none",
  guides: { indentation: false },
  automaticLayout: true,
  smoothScrolling: true,
  cursorBlinking: "smooth",
  tabSize: 4,
  links: false,
  stickyScroll: { enabled: false },
};
