import { describe, expect, it } from "vitest";
import {
  applyAllOptions,
  applyOption,
  findQuotedLiteral,
  firstLockedLineChanged,
  readQuotedLiteral,
  replaceQuotedLiteral,
  stripMarkers,
  substituteLine,
} from "./slots";
import type { TrackOption } from "./types";

describe("stripMarkers", () => {
  it("strips markers and reports 1-based slot lines", () => {
    const src = [
      "import transformers_mblt   # [edit]",
      "from transformers import AutoTokenizer",
      'model_id = "mobilint/Llama-3.2-1B-Instruct"   # [edit:model]',
      "x = 1  # not a marker",
    ].join("\n");
    const { code, edit_lines } = stripMarkers(src);
    expect(code.split("\n")).toEqual([
      "import transformers_mblt",
      "from transformers import AutoTokenizer",
      'model_id = "mobilint/Llama-3.2-1B-Instruct"',
      "x = 1  # not a marker",
    ]);
    expect(edit_lines).toEqual([
      { line: 1, name: null },
      { line: 3, name: "model" },
    ]);
  });
});

describe("findQuotedLiteral / replaceQuotedLiteral", () => {
  it("finds double and single quoted literals", () => {
    expect(findQuotedLiteral('model_id = "a/b"')).toMatchObject({ value: "a/b", quote: '"' });
    expect(findQuotedLiteral("x = 'hi'  # c")).toMatchObject({ value: "hi", quote: "'" });
  });
  it("returns null when there is no literal or only a comment", () => {
    expect(findQuotedLiteral("import os")).toBeNull();
    expect(findQuotedLiteral('# "not code"')).toBeNull();
    expect(findQuotedLiteral('x = "unterminated')).toBeNull();
    expect(findQuotedLiteral('x = """doc"""')).toBeNull();
  });
  it("without a key picks the last literal (the prompt in a messages line)", () => {
    const line = 'messages = [{"role": "user", "content": "Explain edge AI."}]';
    expect(replaceQuotedLiteral(line, "Hi")).toBe('messages = [{"role": "user", "content": "Hi"}]');
    expect(readQuotedLiteral(line)).toBe("Explain edge AI.");
  });
  it("keeps the dict keys while a prompt shorter than 'content' is typed", () => {
    let line = 'messages = [{"role": "user", "content": "Explain edge AI."}]';
    for (const v of ["", "W", "Wh", "What", "What is", "What is an NPU?"]) {
      line = replaceQuotedLiteral(line, v, "prompt");
      expect(line).toBe(`messages = [{"role": "user", "content": "${v}"}]`);
      expect(readQuotedLiteral(line, "prompt")).toBe(v);
    }
  });
  it("with a key picks the literal after key= or \"key\":", () => {
    const call = 'client = OpenAI(base_url="http://localhost:8000/v1", api_key="EMPTY")';
    expect(replaceQuotedLiteral(call, "x", "api_key")).toBe('client = OpenAI(base_url="http://localhost:8000/v1", api_key="x")');
    expect(replaceQuotedLiteral(call, "u", "base_url")).toBe('client = OpenAI(base_url="u", api_key="EMPTY")');
    const dict = 'messages = [{"role": "user", "content": "Explain edge AI."}]';
    expect(replaceQuotedLiteral(dict, "system", "role")).toBe('messages = [{"role": "system", "content": "Explain edge AI."}]');
    expect(readQuotedLiteral(dict, "content")).toBe("Explain edge AI.");
    // key absent on the line → last literal
    expect(replaceQuotedLiteral(dict, "Hi", "prompt")).toBe('messages = [{"role": "user", "content": "Hi"}]');
    // keyword argument inside a call (Track A)
    expect(replaceQuotedLiteral('    model="mobilint/Llama-3.2-1B-Instruct",', "mobilint/Qwen3-0.6B", "model")).toBe(
      '    model="mobilint/Qwen3-0.6B",',
    );
  });
  it("escapes quotes, backslashes and newlines", () => {
    expect(replaceQuotedLiteral('p = "x"', 'say "hi"\\')).toBe('p = "say \\"hi\\"\\\\"');
    expect(replaceQuotedLiteral("p = 'x'", "it's")).toBe("p = 'it\\'s'");
    expect(replaceQuotedLiteral('p = "x"', "a\nb")).toBe('p = "a\\nb"');
  });
  it("reads the literal back (round trip)", () => {
    const line = replaceQuotedLiteral('p = "x"', 'say "hi"');
    expect(readQuotedLiteral(line)).toBe('say "hi"');
  });
});

const modelOpt: TrackOption = {
  key: "model",
  label: "Model",
  type: "select",
  default: "mobilint/Llama-3.2-1B-Instruct",
  values: [
    { value: "mobilint/Llama-3.2-1B-Instruct", label: "Llama" },
    { value: "mobilint/Qwen3-8B", label: "Qwen" },
  ],
};
const promptOpt: TrackOption = { key: "prompt", label: "Prompt", type: "text", default: "Explain edge AI." };
const taskOpt: TrackOption = {
  key: "task",
  label: "Task",
  type: "select",
  default: "detect",
  template: "from mblt_vision import {value}",
  values: [
    { value: "detect", label: "Detect" },
    { value: "segment", label: "Segment", template: "from mblt_vision import {value}  # masks" },
  ],
};

describe("substituteLine", () => {
  it("prefers the value-level template, then the option template", () => {
    expect(substituteLine("from mblt_vision import detect", taskOpt, "detect")).toBe("from mblt_vision import detect");
    expect(substituteLine("from mblt_vision import detect", taskOpt, "segment")).toBe(
      "from mblt_vision import segment  # masks",
    );
  });
  it("keeps indentation when a template has none", () => {
    expect(substituteLine("    from mblt_vision import detect", taskOpt, "detect")).toBe(
      "    from mblt_vision import detect",
    );
  });
  it("falls back to replacing the text after import when there is no literal", () => {
    const opt: TrackOption = { key: "mod", label: "", type: "select", default: "a" };
    expect(substituteLine("import a", opt, "b")).toBe("import b");
    expect(substituteLine("from pkg import a", opt, "b, c")).toBe("from pkg import b, c");
    expect(substituteLine("x = 1", opt, "b")).toBe("x = 1");
  });
});

describe("applyOption / applyAllOptions", () => {
  const template = [
    "import transformers_mblt",
    'model_id = "mobilint/Llama-3.2-1B-Instruct"',
    'prompt = "Explain edge AI."',
  ].join("\n");
  const editLines = [
    { line: 1, name: null },
    { line: 2, name: "model" },
    { line: 3, name: "prompt" },
  ];

  it("writes the value into the slot line that matches the option key", () => {
    const out = applyOption(template, editLines, modelOpt, "mobilint/Qwen3-8B");
    expect(out.split("\n")[1]).toBe('model_id = "mobilint/Qwen3-8B"');
    expect(out.split("\n")[0]).toBe("import transformers_mblt");
  });

  it("returns the code unchanged when no slot matches or the line is out of range", () => {
    expect(applyOption(template, [], modelOpt, "x")).toBe(template);
    expect(applyOption(template, [{ line: 99, name: "model" }], modelOpt, "x")).toBe(template);
  });

  it("applies every option with defaults for missing values", () => {
    const out = applyAllOptions(template, editLines, [modelOpt, promptOpt], { model: "mobilint/Qwen3-8B" });
    expect(out.split("\n")[1]).toBe('model_id = "mobilint/Qwen3-8B"');
    expect(out.split("\n")[2]).toBe('prompt = "Explain edge AI."');
  });

  it("writes the prompt into the content literal of a messages line", () => {
    const code = 'x = 1\nmessages = [{"role": "user", "content": "Explain edge AI."}]';
    const out = applyOption(code, [{ line: 2, name: "prompt" }], promptOpt, "What is an NPU?");
    expect(out.split("\n")[1]).toBe('messages = [{"role": "user", "content": "What is an NPU?"}]');
  });

  it("is idempotent for the same value", () => {
    const once = applyOption(template, editLines, promptOpt, "Hello");
    expect(applyOption(once, editLines, promptOpt, "Hello")).toBe(once);
  });
});

describe("firstLockedLineChanged", () => {
  const template = "a\nb\nc";
  const edit = [{ line: 2, name: "x" }];
  it("ignores slot lines and flags the first locked change", () => {
    expect(firstLockedLineChanged(template, "a\nB\nc", edit)).toBeNull();
    expect(firstLockedLineChanged(template, "a\nb\nC", edit)).toBe(3);
    expect(firstLockedLineChanged(template, "a\nb\nc\nd", edit)).toBe(4);
    expect(firstLockedLineChanged(template, "a\nb", edit)).toBe(3);
  });
});
