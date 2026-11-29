import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { RangeSet, RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, gutter, GutterMarker, WidgetType, type DecorationSet } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

// ---- breakpoints -----------------------------------------------------------
export type BpKind = "normal" | "conditional" | "log" | "disabled";
export interface BpInfo {
  id: string;
  line: number;
  kind: BpKind;
}

class BpMarker extends GutterMarker {
  constructor(
    readonly id: string,
    readonly kind: BpKind,
  ) {
    super();
  }
  eq(other: BpMarker) {
    return other.id === this.id && other.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `cm-bp cm-bp-${this.kind}`;
    return el;
  }
}

class SpacerMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-bp-spacer";
    return el;
  }
}

class ArrowMarker extends GutterMarker {
  constructor(readonly kind: string) {
    super();
  }
  eq(other: ArrowMarker) {
    return other.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `cm-debug-arrow cm-debug-arrow-${this.kind}`;
    return el;
  }
}

export const setBreakpoints = StateEffect.define<BpInfo[]>();

export const breakpointField = StateField.define<RangeSet<BpMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setBreakpoints)) {
        const builder = new RangeSetBuilder<BpMarker>();
        const lines = tr.state.doc.lines;
        for (const bp of [...e.value].sort((a, b) => a.line - b.line)) {
          if (bp.line >= 1 && bp.line <= lines) builder.add(tr.state.doc.line(bp.line).from, tr.state.doc.line(bp.line).from, new BpMarker(bp.id, bp.kind));
        }
        set = builder.finish();
      }
    }
    return set;
  },
});

export function breakpointLines(view: EditorView): Record<string, number> {
  const out: Record<string, number> = {};
  const iter = view.state.field(breakpointField).iter();
  for (; iter.value; iter.next()) out[iter.value.id] = view.state.doc.lineAt(iter.from).number;
  return out;
}

export function breakpointSignature(view: EditorView): string {
  const parts: string[] = [];
  const iter = view.state.field(breakpointField).iter();
  for (; iter.value; iter.next()) parts.push(`${iter.value.id}:${view.state.doc.lineAt(iter.from).number}:${iter.value.kind}`);
  return parts.sort().join("|");
}

// ---- current debug line ----------------------------------------------------
export interface DebugLine {
  line: number;
  kind: "current" | "frame" | "exception";
}
export const setDebugLine = StateEffect.define<DebugLine | null>();

export const debugLineField = StateField.define<DebugLine | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setDebugLine)) value = e.value;
    return value;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (value) => (view) => {
      if (!value || value.line < 1 || value.line > view.state.doc.lines) return Decoration.none;
      return Decoration.set([Decoration.line({ class: `cm-debug-line cm-debug-line-${value.kind}` }).range(view.state.doc.line(value.line).from)]);
    }),
});

export interface GutterHandlers {
  toggle(line: number): void;
  edit(line: number, anchor: DOMRect): void;
}

export function breakpointGutter(handlers: GutterHandlers): Extension {
  let pressTimer: number | undefined;
  let longPressed = false;
  const lineOf = (view: EditorView, pos: number) => view.state.doc.lineAt(pos).number;
  const events = {
    mousedown(view: EditorView, block: { from: number }, event: Event) {
      const e = event as MouseEvent;
      if (e.button !== 0 || e.ctrlKey) return false;
      handlers.toggle(lineOf(view, block.from));
      e.preventDefault();
      return true;
    },
    contextmenu(view: EditorView, block: { from: number }, event: Event) {
      const target = (event.target as HTMLElement).getBoundingClientRect();
      handlers.edit(lineOf(view, block.from), target);
      event.preventDefault();
      return true;
    },
    touchstart(view: EditorView, block: { from: number }, event: Event) {
      longPressed = false;
      const rect = (event.target as HTMLElement).getBoundingClientRect();
      window.clearTimeout(pressTimer);
      pressTimer = window.setTimeout(() => {
        longPressed = true;
        handlers.edit(lineOf(view, block.from), rect);
      }, 480);
      return false;
    },
    touchmove() {
      window.clearTimeout(pressTimer);
      longPressed = true; // scrolling, not tapping
      return false;
    },
    touchend(view: EditorView, block: { from: number }, event: Event) {
      window.clearTimeout(pressTimer);
      if (!longPressed) handlers.toggle(lineOf(view, block.from));
      event.preventDefault(); // suppress the synthetic mouse events
      return true;
    },
  };
  return [
    breakpointField,
    debugLineField,
    gutter({
      class: "cm-bp-gutter",
      markers: (view) => view.state.field(breakpointField),
      lineMarker(view, line) {
        const dbg = view.state.field(debugLineField);
        if (dbg && dbg.line <= view.state.doc.lines && view.state.doc.line(dbg.line).from === line.from) return new ArrowMarker(dbg.kind);
        return null;
      },
      lineMarkerChange: (update) => update.startState.field(debugLineField) !== update.state.field(debugLineField),
      initialSpacer: () => new SpacerMarker(),
      domEventHandlers: events,
    }),
  ];
}

export const lineNumberEvents = (handlers: GutterHandlers) => ({
  mousedown(view: EditorView, block: { from: number }, event: Event) {
    const e = event as MouseEvent;
    if (e.button !== 0 || e.ctrlKey) return false;
    handlers.toggle(view.state.doc.lineAt(block.from).number);
    e.preventDefault();
    return true;
  },
  contextmenu(view: EditorView, block: { from: number }, event: Event) {
    handlers.edit(view.state.doc.lineAt(block.from).number, (event.target as HTMLElement).getBoundingClientRect());
    event.preventDefault();
    return true;
  },
});

// ---- inline values ---------------------------------------------------------
class InlineValueWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: InlineValueWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-inline-value";
    el.textContent = this.text;
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

export const setInlineValues = StateEffect.define<{ line: number; text: string }[]>();

export const inlineValuesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setInlineValues)) {
        const ranges = e.value
          .filter((v) => v.line >= 1 && v.line <= tr.state.doc.lines)
          .sort((a, b) => a.line - b.line)
          .map((v) => Decoration.widget({ widget: new InlineValueWidget(v.text), side: 1 }).range(tr.state.doc.line(v.line).to));
        return Decoration.set(ranges);
      }
    }
    return tr.docChanged ? Decoration.none : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;
const STRIP = /#.*$|("""|''')[\s\S]*?\1|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
const indentOf = (s: string) => s.length - s.trimStart().length;

/** Decide which lines get `name = value` hints while paused in a frame. */
export function computeInlineValues(lines: string[], current: number, frameName: string, values: Map<string, string>) {
  if (!values.size || current < 1 || current > lines.length) return [];
  let start = 1;
  if (frameName !== "<module>") {
    const base = indentOf(lines[current - 1]);
    for (let i = current - 1; i >= 1; i--) {
      const text = lines[i - 1];
      if (!text.trim()) continue;
      if (indentOf(text) < base && /^\s*(async\s+def|def|class)\b/.test(text)) {
        start = i;
        break;
      }
    }
  }
  const out: { line: number; text: string }[] = [];
  for (let n = Math.max(start, current - 200); n <= current; n++) {
    const code = lines[n - 1].replace(STRIP, " ");
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const m of code.matchAll(IDENT)) {
      const name = m[0];
      const before = code[m.index - 1];
      if (seen.has(name) || before === "." || !values.has(name)) continue;
      seen.add(name);
      const value = values.get(name)!;
      parts.push(`${name} = ${value.length > 48 ? value.slice(0, 47) + "…" : value}`);
      if (parts.length >= 4) break;
    }
    if (parts.length) out.push({ line: n, text: parts.join("   ") });
  }
  return out;
}

// ---- theme (colours come from CSS variables, so light/dark is pure CSS) -----
export const editorTheme = EditorView.theme({
  "&": { height: "100%", color: "var(--fg)", backgroundColor: "var(--editor-bg)", fontSize: "var(--editor-font-size)" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55", overscrollBehavior: "contain" },
  ".cm-content": { caretColor: "var(--accent)", padding: "8px 0 40vh" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--selection)" },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-gutters": { backgroundColor: "var(--editor-bg)", color: "var(--fg-faint)", border: "none", userSelect: "none" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 4px", minWidth: "34px", cursor: "pointer" },
  ".cm-foldGutter .cm-gutterElement": { color: "var(--fg-faint)", padding: "0 4px" },
  ".cm-matchingBracket": { backgroundColor: "var(--bracket)", outline: "1px solid var(--border-strong)" },
  ".cm-selectionMatch": { backgroundColor: "var(--match)" },
  ".cm-searchMatch": { backgroundColor: "var(--search)", borderRadius: "2px" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--search-active)" },
  ".cm-tooltip": {
    backgroundColor: "var(--surface-raised)", color: "var(--fg)", border: "1px solid var(--border-strong)",
    borderRadius: "10px", boxShadow: "var(--shadow)", overflow: "hidden",
  },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--mono)", fontSize: "0.92em", maxHeight: "16em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "5px 10px", lineHeight: "1.4" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--accent)", color: "var(--on-accent)" },
  ".cm-completionDetail": { opacity: 0.7, fontStyle: "normal", marginLeft: "1em" },
  ".cm-panels": { backgroundColor: "var(--surface)", color: "var(--fg)", borderColor: "var(--border)" },
  ".cm-panel.cm-search": { padding: "8px 10px", display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" },
  ".cm-textfield": {
    backgroundColor: "var(--input-bg)", border: "1px solid var(--border-strong)", borderRadius: "7px",
    color: "var(--fg)", padding: "5px 8px", fontSize: "14px",
  },
  ".cm-button": {
    backgroundImage: "none", backgroundColor: "var(--surface-raised)", border: "1px solid var(--border-strong)",
    borderRadius: "7px", color: "var(--fg)", padding: "5px 10px", fontSize: "13px",
  },
  ".cm-diagnostic": { padding: "6px 10px", fontSize: "13px" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--danger)", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--warn)", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
});

export const highlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: "var(--syn-keyword)" },
    { tag: [t.string, t.special(t.string)], color: "var(--syn-string)" },
    { tag: [t.number, t.bool, t.null, t.atom], color: "var(--syn-number)" },
    { tag: [t.comment, t.lineComment, t.blockComment, t.docString], color: "var(--syn-comment)", fontStyle: "italic" },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], color: "var(--syn-function)" },
    { tag: [t.className, t.definition(t.className), t.typeName], color: "var(--syn-class)" },
    { tag: [t.self, t.standard(t.variableName)], color: "var(--syn-builtin)" },
    { tag: t.meta, color: "var(--syn-decorator)" },
    { tag: [t.operator, t.punctuation, t.bracket], color: "var(--syn-punct)" },
    { tag: t.propertyName, color: "var(--syn-property)" },
    { tag: t.escape, color: "var(--syn-number)" },
    { tag: t.invalid, color: "var(--danger)" },
  ]),
);
