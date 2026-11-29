// Console text model: parses ANSI SGR colours and carriage returns into
// styled line segments. Rendering is done imperatively by ConsoleView.

export type Kind = "stdout" | "stderr" | "system" | "input" | "prompt" | "result" | "error";

export interface Segment {
  text: string;
  cls: string;
}

export interface Line {
  id: number;
  kind: Kind;
  segs: Segment[];
  open: boolean; // still receiving text (no newline yet)
}

const MAX_LINES = 6000;
const FG = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

class Style {
  fg = "";
  bold = false;
  dim = false;
  italic = false;
  underline = false;
  reset() {
    this.fg = "";
    this.bold = this.dim = this.italic = this.underline = false;
  }
  apply(codes: number[]) {
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) this.reset();
      else if (c === 1) this.bold = true;
      else if (c === 2) this.dim = true;
      else if (c === 3) this.italic = true;
      else if (c === 4) this.underline = true;
      else if (c === 22) this.bold = this.dim = false;
      else if (c === 23) this.italic = false;
      else if (c === 24) this.underline = false;
      else if (c >= 30 && c <= 37) this.fg = FG[c - 30];
      else if (c >= 90 && c <= 97) this.fg = "bright-" + FG[c - 90];
      else if (c === 39) this.fg = "";
      else if (c === 38 || c === 48) {
        // 256-colour / truecolour: skip the parameters, keep default colour.
        i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
      }
    }
  }
  cls() {
    let out = "";
    if (this.fg) out += ` a-${this.fg}`;
    if (this.bold) out += " a-bold";
    if (this.dim) out += " a-dim";
    if (this.italic) out += " a-italic";
    if (this.underline) out += " a-underline";
    return out.trim();
  }
}

// eslint-disable-next-line no-control-regex
const ESC_RE = /\x1b\[([0-9;?]*)([A-Za-z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/y;

export class ConsoleModel {
  lines: Line[] = [];
  /** Bumped on every change; lines before `trimmed` ids were dropped. */
  version = 0;
  private nextId = 1;
  private styles: Record<string, Style> = {};
  private carry: Record<string, string> = {};
  private listeners = new Set<() => void>();
  private scheduled = false;
  private cr = false;

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    this.version++;
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      for (const fn of this.listeners) fn();
    });
  }

  clear() {
    this.lines = [];
    this.styles = {};
    this.carry = {};
    this.cr = false;
    this.notify();
  }

  /** Append a complete, pre-styled line (system messages, echoes). */
  line(kind: Kind, text: string) {
    this.closeOpen();
    for (const part of text.split("\n")) {
      this.lines.push({ id: this.nextId++, kind, segs: [{ text: part, cls: "" }], open: false });
    }
    this.trim();
    this.notify();
  }

  /** Echo what the user typed after an input() prompt, on the same line. */
  echoInput(text: string) {
    const last = this.lines[this.lines.length - 1];
    if (last?.open) {
      last.segs.push({ text, cls: "a-input" });
      last.open = false;
    } else {
      this.lines.push({ id: this.nextId++, kind: "stdout", segs: [{ text, cls: "a-input" }], open: false });
    }
    this.cr = false;
    this.notify();
  }

  private closeOpen() {
    const last = this.lines[this.lines.length - 1];
    if (last?.open) last.open = false;
    this.cr = false;
  }

  private current(kind: Kind): Line {
    let last = this.lines[this.lines.length - 1];
    if (!last || !last.open || last.kind !== kind) {
      if (last?.open) last.open = false;
      last = { id: this.nextId++, kind, segs: [], open: true };
      this.lines.push(last);
      this.cr = false;
    }
    return last;
  }

  /** Append raw program output (may contain ANSI escapes, \r and partial lines). */
  write(kind: "stdout" | "stderr", input: string) {
    let text = (this.carry[kind] ?? "") + input;
    this.carry[kind] = "";
    const style = (this.styles[kind] ??= new Style());
    let i = 0;
    let buf = "";
    const flush = () => {
      if (!buf) return;
      const line = this.current(kind);
      if (this.cr) {
        line.segs = [];
        this.cr = false;
      }
      const cls = style.cls();
      const tail = line.segs[line.segs.length - 1];
      if (tail && tail.cls === cls) tail.text += buf;
      else line.segs.push({ text: buf, cls });
      buf = "";
    };
    while (i < text.length) {
      const ch = text.charCodeAt(i);
      if (ch === 10) {
        flush();
        const line = this.current(kind);
        line.open = false;
        this.cr = false;
        i++;
      } else if (ch === 13) {
        flush();
        if (text.charCodeAt(i + 1) !== 10) this.cr = true;
        i++;
      } else if (ch === 27) {
        ESC_RE.lastIndex = i;
        const m = ESC_RE.exec(text);
        if (m) {
          flush();
          if (m[2] === "m") style.apply(m[1] ? m[1].split(";").map(Number) : [0]);
          i = ESC_RE.lastIndex;
        } else if (text.length - i < 24) {
          this.carry[kind] = text.slice(i); // incomplete escape; wait for more
          text = text.slice(0, i);
        } else i++;
      } else if (ch === 8) {
        flush();
        const line = this.current(kind);
        const tail = line.segs[line.segs.length - 1];
        if (tail) tail.text = tail.text.slice(0, -1);
        i++;
      } else {
        buf += text[i++];
      }
    }
    flush();
    this.trim();
    this.notify();
  }

  private trim() {
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
  }
}

export const consoleModel = new ConsoleModel();
