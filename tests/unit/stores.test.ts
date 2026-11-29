import { beforeEach, describe, expect, it, vi } from "vitest";

const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
vi.stubGlobal("localStorage", localStorage);
vi.mock("idb-keyval", () => ({ get: async () => undefined, set: async () => {} }));
vi.stubGlobal("window", { clearTimeout, setTimeout, innerWidth: 1200, localStorage });

const { useBreakpoints } = await import("../../src/store/debug");
const { normalizePath, useFiles } = await import("../../src/store/files");

describe("breakpoint store", () => {
  beforeEach(() => useBreakpoints.setState({ breakpoints: [], watches: [] }));

  it("toggles and follows edits", () => {
    const s = useBreakpoints.getState();
    s.toggle("main.py", 4);
    s.toggle("main.py", 9);
    s.toggle("other.py", 2);
    const [a, b] = useBreakpoints.getState().breakpoints;
    // two lines inserted above line 4; line 9's breakpoint was deleted with its line
    useBreakpoints.getState().setLines("main.py", { [a.id]: 6 });
    const after = useBreakpoints.getState().breakpoints;
    expect(after.map((x) => [x.file, x.line])).toEqual([["main.py", 6], ["other.py", 2]]);
    expect(after.find((x) => x.id === b.id)).toBeUndefined();
    useBreakpoints.getState().toggle("main.py", 6);
    expect(useBreakpoints.getState().breakpoints).toHaveLength(1);
  });

  it("merges breakpoints that end up on the same line and follows renames", () => {
    const s = useBreakpoints.getState();
    s.toggle("pkg/a.py", 1);
    s.toggle("pkg/a.py", 2);
    const [a, b] = useBreakpoints.getState().breakpoints;
    useBreakpoints.getState().setLines("pkg/a.py", { [a.id]: 1, [b.id]: 1 });
    expect(useBreakpoints.getState().breakpoints).toHaveLength(1);
    useBreakpoints.getState().renameFile("pkg", "lib");
    expect(useBreakpoints.getState().breakpoints[0].file).toBe("lib/a.py");
  });
});

describe("file store", () => {
  beforeEach(async () => {
    useFiles.setState({ files: {}, folders: [], tabs: [], active: null });
    await useFiles.getState().load();
  });

  it("starts with the sample project", () => {
    expect(Object.keys(useFiles.getState().files).sort()).toEqual(["main.py", "plot_demo.py", "shapes.py"]);
    expect(useFiles.getState().active).toBe("main.py");
  });

  it("normalises paths and refuses duplicates", () => {
    expect(normalizePath(" ./a//b/../c.py ")).toBe("a/b/c.py");
    expect(useFiles.getState().create("main.py")).toBeNull();
    expect(useFiles.getState().create("pkg/new.py", "x = 1")).toBe("pkg/new.py");
    expect(useFiles.getState().active).toBe("pkg/new.py");
  });

  it("renames folders with their contents and open tabs", () => {
    const s = useFiles.getState();
    s.create("pkg/a.py");
    s.create("pkg/sub/b.py");
    expect(useFiles.getState().rename("pkg", "lib")).toBe("lib");
    const now = useFiles.getState();
    expect(Object.keys(now.files)).toEqual(expect.arrayContaining(["lib/a.py", "lib/sub/b.py"]));
    expect(now.tabs).toEqual(expect.arrayContaining(["lib/a.py", "lib/sub/b.py"]));
    expect(now.rename("lib/a.py", "main.py")).toBeNull(); // would overwrite
  });

  it("applies files written by the program and drops deleted ones", () => {
    const s = useFiles.getState();
    s.open("shapes.py");
    s.applyFsChanges([{ path: "out.csv", text: "a,b" }, { path: "img.png", bytes: new Uint8Array([1, 2]) }], ["shapes.py"]);
    const now = useFiles.getState();
    expect(now.files["out.csv"].text).toBe("a,b");
    expect(now.files["img.png"].bytes).toHaveLength(2);
    expect(now.files["shapes.py"]).toBeUndefined();
    expect(now.tabs).not.toContain("shapes.py");
  });
});
