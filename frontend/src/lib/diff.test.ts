import { describe, expect, it } from "vitest";
import { diffLines, splitLines } from "./diff";

describe("splitLines", () => {
  it("drops a single trailing newline and normalises CRLF", () => {
    expect(splitLines("a\r\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("")).toEqual([]);
    expect(splitLines("\n")).toEqual([""]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
});

describe("diffLines", () => {
  it("reports no changes for identical text", () => {
    const d = diffLines("a\nb\nc", "a\nb\nc");
    expect(d.changed).toBe(0);
    expect(d.afterStatus.slice(1)).toEqual(["same", "same", "same"]);
    expect(d.ops.map((o) => o.type)).toEqual(["equal", "equal", "equal"]);
  });

  it("marks pure insertions as added", () => {
    const d = diffLines(
      "from x import y\nmodel = y()",
      "import transformers_mblt\nfrom x import y\ntransformers_mblt.register()\nmodel = y()",
    );
    expect(d.afterStatus.slice(1)).toEqual(["added", "same", "added", "same"]);
    expect(d.added).toBe(2);
    expect(d.modified).toBe(0);
    expect(d.changed).toBe(2);
    expect(d.afterTotal).toBe(4);
  });

  it("pairs by similarity, not by position, inside a change run", () => {
    const d = diffLines(
      'x = 1\nmodel_id = "Qwen/Qwen3-8B"\ny = 2',
      'x = 1\nregister()\nmodel_id = "mobilint/Qwen3-8B"\ny = 2',
    );
    expect(d.afterStatus.slice(1)).toEqual(["same", "added", "modified", "same"]);
    expect(d.beforeStatus.slice(1)).toEqual(["same", "modified", "same"]);
    expect(d.changed).toBe(2);
  });

  it("leaves dissimilar del+add as removed + added", () => {
    const d = diffLines("a\ncompletely different line\nc", "a\nzzz\nc");
    expect(d.afterStatus[2]).toBe("added");
    expect(d.beforeStatus[2]).toBe("removed");
    expect(d.changed).toBe(1);
  });

  it("pairs a delete+add run into a modification", () => {
    const d = diffLines('model_id = "Qwen/Qwen3-8B"\nx = 1', 'model_id = "mobilint/Qwen3-8B"\nx = 1');
    expect(d.afterStatus[1]).toBe("modified");
    expect(d.beforeStatus[1]).toBe("modified");
    expect(d.modified).toBe(1);
    expect(d.ops[0]).toMatchObject({ type: "mod", before: 1, after: 1 });
  });

  it("marks pure deletions as removed on the Before side only", () => {
    const d = diffLines("a\nb\nc", "a\nc");
    expect(d.beforeStatus.slice(1)).toEqual(["same", "removed", "same"]);
    expect(d.afterStatus.slice(1)).toEqual(["same", "same"]);
    expect(d.changed).toBe(0);
    expect(d.removed).toBe(1);
  });

  it("handles the Track B example", () => {
    const before = [
      "from transformers import AutoTokenizer, AutoModelForCausalLM, TextStreamer",
      "",
      'model_id = "Qwen/Qwen3-8B"',
      "tokenizer = AutoTokenizer.from_pretrained(model_id)",
      'model = AutoModelForCausalLM.from_pretrained(model_id, torch_dtype="auto").to("cuda")',
      "",
      'messages = [{"role": "user", "content": "Explain edge AI in one paragraph."}]',
      "inputs = tokenizer.apply_chat_template(messages, add_generation_prompt=True,",
      '                                       return_tensors="pt").to("cuda")',
      "model.generate(inputs, max_new_tokens=256, streamer=TextStreamer(tokenizer))",
    ].join("\n");
    const after = [
      "import transformers_mblt",
      "from transformers import AutoTokenizer, AutoModelForCausalLM, TextStreamer",
      "",
      "transformers_mblt.register()",
      'model_id = "mobilint/Qwen3-8B"',
      "tokenizer = AutoTokenizer.from_pretrained(model_id)",
      "model = AutoModelForCausalLM.from_pretrained(model_id)",
      "",
      'messages = [{"role": "user", "content": "Explain edge AI in one paragraph."}]',
      "inputs = tokenizer.apply_chat_template(messages, add_generation_prompt=True,",
      '                                       return_tensors="pt")',
      "model.generate(inputs, max_new_tokens=256, streamer=TextStreamer(tokenizer))",
    ].join("\n");
    const d = diffLines(before, after);
    expect(d.afterStatus[1]).toBe("added");
    expect(d.afterStatus[4]).toBe("added");
    expect(d.afterStatus[5]).toBe("modified");
    expect(d.afterStatus[7]).toBe("modified");
    expect(d.afterStatus[11]).toBe("modified");
    expect(d.changed).toBe(5);
    expect(d.afterTotal).toBe(12);
    expect(d.beforeTotal).toBe(10);
  });

  it("ignores trailing whitespace differences", () => {
    const d = diffLines("a   \nb", "a\nb");
    expect(d.changed).toBe(0);
  });

  it("treats an empty Before as all added", () => {
    const d = diffLines("", "a\nb");
    expect(d.afterStatus.slice(1)).toEqual(["added", "added"]);
  });
});
