import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConsoleModel } from "../../src/app/console";

const text = (m: ConsoleModel) => m.lines.map((l) => l.segs.map((s) => s.text).join(""));

describe("ConsoleModel", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => (fn(), 0));
  });

  it("joins partial writes into lines", () => {
    const m = new ConsoleModel();
    m.write("stdout", "hel");
    m.write("stdout", "lo\nwor");
    expect(text(m)).toEqual(["hello", "wor"]);
    expect(m.lines[0].open).toBe(false);
    expect(m.lines[1].open).toBe(true);
  });

  it("parses ANSI colours, including escapes split across writes", () => {
    const m = new ConsoleModel();
    m.write("stderr", "\x1b[1;31mError\x1b[0m: bad\x1b[3");
    m.write("stderr", "5mfile\x1b[0m\n");
    const segs = m.lines[0].segs;
    expect(segs.map((s) => s.text)).toEqual(["Error", ": bad", "file"]);
    expect(segs[0].cls).toBe("a-red a-bold");
    expect(segs[1].cls).toBe("");
    expect(segs[2].cls).toBe("a-magenta");
  });

  it("handles carriage returns like a progress bar", () => {
    const m = new ConsoleModel();
    m.write("stdout", "10%\r50%\r100%\ndone\n");
    expect(text(m)).toEqual(["100%", "done"]);
  });

  it("treats CRLF as a single newline", () => {
    const m = new ConsoleModel();
    m.write("stdout", "a\r\nb\r\n");
    expect(text(m)).toEqual(["a", "b"]);
  });

  it("keeps stdout and stderr on separate lines and echoes input inline", () => {
    const m = new ConsoleModel();
    m.write("stdout", "Name? ");
    m.echoInput("Dana");
    m.write("stderr", "oops\n");
    m.line("system", "finished");
    expect(text(m)).toEqual(["Name? Dana", "oops", "finished"]);
    expect(m.lines.map((l) => l.kind)).toEqual(["stdout", "stderr", "system"]);
  });

  it("caps the scrollback", () => {
    const m = new ConsoleModel();
    m.write("stdout", Array.from({ length: 7000 }, (_, i) => `line ${i}`).join("\n") + "\n");
    expect(m.lines.length).toBe(6000);
    expect(text(m).at(-1)).toBe("line 6999");
  });
});
