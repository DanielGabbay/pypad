import { describe, expect, it } from "vitest";
import { computeInlineValues } from "../../src/editor/extensions";

const SRC = [
  "def outer():", //            1
  "    x = 1", //                2
  "    return x", //             3
  "", //                         4
  "def area(w, h):", //          5
  "    # w is the width", //     6
  "    label = 'w x h'", //      7
  "    result = w * h", //       8
  "    return result", //        9
];

describe("computeInlineValues", () => {
  it("annotates only the current function, up to the current line", () => {
    const values = new Map([["w", "2"], ["h", "3"], ["result", "6"], ["x", "99"], ["label", "'w x h'"]]);
    const out = computeInlineValues(SRC, 9, "area", values);
    expect(out.map((o) => o.line)).toEqual([5, 7, 8, 9]);
    expect(out[0].text).toBe("w = 2   h = 3");
    expect(out[1].text).toBe("label = 'w x h'"); // names inside strings and comments are ignored
    expect(out[2].text).toBe("result = 6   w = 2   h = 3");
  });

  it("covers the whole file for module-level frames and skips attributes", () => {
    const src = ["count = 3", "obj.count = count", "print(count)", "later = count"];
    const out = computeInlineValues(src, 3, "<module>", new Map([["count", "3"]]));
    expect(out.map((o) => o.line)).toEqual([1, 2, 3]);
    expect(out[1].text).toBe("count = 3");
  });

  it("truncates long values and returns nothing without variables", () => {
    const long = "'" + "a".repeat(100) + "'";
    const out = computeInlineValues(["s = 1"], 1, "<module>", new Map([["s", long]]));
    expect(out[0].text.length).toBeLessThan(60);
    expect(computeInlineValues(["s = 1"], 1, "<module>", new Map())).toEqual([]);
  });
});
