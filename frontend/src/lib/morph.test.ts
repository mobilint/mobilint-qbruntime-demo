import { describe, expect, it } from "vitest";
import { diffLines } from "./diff";
import { buildMorphFrames } from "./morph";

describe("buildMorphFrames", () => {
  it("starts with the Before text and ends with the After text", () => {
    const before = "a\nold line\nc";
    const after = "x\na\nnew line\nc";
    const frames = buildMorphFrames(diffLines(before, after).ops, 10, 10);
    expect(frames[0].lines.map((l) => l.text)).toEqual(["a", "old line", "c"]);
    expect(frames[frames.length - 1].lines.map((l) => l.text)).toEqual(["x", "a", "new line", "c"]);
    expect(frames.length).toBeGreaterThan(4);
  });

  it("keeps the line order of the After text when adds sit between equals", () => {
    const frames = buildMorphFrames(diffLines("a\nb", "a\nmid\nb\nend").ops, 1, 1);
    expect(frames[frames.length - 1].lines.map((l) => l.text)).toEqual(["a", "mid", "b", "end"]);
  });
});
