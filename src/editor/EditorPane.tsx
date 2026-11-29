import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { globalCompletion, localCompletionSource, python } from "@codemirror/lang-python";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxTree } from "@codemirror/language";
import { forceLinting, linter, lintKeymap, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, Facet, Prec, StateEffect, StateField, type Text } from "@codemirror/state";
import {
  drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, hoverTooltip, keymap,
  lineNumbers, showTooltip, type Tooltip,
} from "@codemirror/view";
import { useEffect, useRef, useState } from "react";
import { continueRun, evaluate, formatActive, goToDefinition, languageRequest, lint, start } from "../app/controller";
import type { Diagnostic, Variable } from "../runtime/protocol";
import { fromFsPath } from "../runtime/protocol";
import { useBreakpoints, useSession, type Breakpoint } from "../store/debug";
import { isLibraryTab, useFiles } from "../store/files";
import { useSettings } from "../store/settings";
import {
  breakpointGutter, breakpointLines, breakpointSignature, computeInlineValues, editorTheme, highlighting,
  inlineValuesField, lineNumberEvents, setBreakpoints, setDebugLine, setInlineValues, type BpInfo, type DebugLine,
} from "./extensions";
import { BreakpointEditor } from "./BreakpointEditor";

const tabFacet = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
const wrapCompartment = new Compartment();
const externalChange = Annotation.define<boolean>();
const states = new Map<string, EditorState>();
const scrolls = new Map<string, number>();
const appliedRev = new Map<string, number>();
const lastDiagnostics = new Map<string, Diagnostic[]>();

export const editorApi = {
  view: null as EditorView | null,
  focus() {
    this.view?.focus();
  },
  insert(text: string) {
    const view = this.view;
    if (!view || view.state.readOnly) return;
    view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: "input.type" });
  },
  run(command: (view: EditorView) => boolean) {
    if (this.view) command(this.view);
  },
  cursorLine() {
    const view = this.view;
    return view ? view.state.doc.lineAt(view.state.selection.main.head).number : 1;
  },
  forgetState(tab: string) {
    states.delete(tab);
    scrolls.delete(tab);
  },
};

// ---- completion ------------------------------------------------------------
async function completionSource(ctx: CompletionContext): Promise<CompletionResult | null> {
  const word = ctx.matchBefore(/\w*$/);
  const from = word ? word.from : ctx.pos;
  const prev = ctx.state.sliceDoc(Math.max(0, from - 1), from);
  if (!ctx.explicit && from === ctx.pos && prev !== ".") return null;
  const node = syntaxTree(ctx.state).resolveInner(ctx.pos, -1);
  if (!ctx.explicit && (node.name === "Comment" || node.name === "String")) return null;
  const tab = ctx.state.facet(tabFacet);
  const line = ctx.state.doc.lineAt(ctx.pos);
  const r = await languageRequest<{ items: { label: string; type: string }[] }>(
    "complete", tab, ctx.state.doc.toString(), line.number, ctx.pos - line.from,
  );
  if (ctx.aborted) return null;
  if (r && r.items.length) {
    return { from, options: r.items.map((i) => ({ label: i.label, type: i.type })), validFor: /^\w*$/ };
  }
  if (r) return null;
  // Python is busy: fall back to names found in the document plus builtins.
  const local = localCompletionSource(ctx);
  const global = await globalCompletion(ctx);
  const options = [...(local?.options ?? []), ...(global?.options ?? [])];
  return options.length ? { from, options, validFor: /^\w*$/ } : null;
}

// ---- hover / value peek ----------------------------------------------------
function expressionAt(state: EditorState, pos: number, side: -1 | 0 | 1) {
  const node = syntaxTree(state).resolveInner(pos, side);
  if (node.name !== "VariableName" && node.name !== "PropertyName") return null;
  let from = node.from;
  if (node.name === "PropertyName" && node.parent?.name === "MemberExpression") from = node.parent.from;
  const text = state.sliceDoc(from, node.to);
  return /^[\w.]+$/.test(text) ? { from, to: node.to, text } : null;
}

function valueDom(expr: string, v: Variable) {
  const dom = document.createElement("div");
  dom.className = "cm-value-tip";
  const head = document.createElement("div");
  head.className = "cm-value-tip-head";
  head.textContent = `${expr}: ${v.type}${v.len !== undefined ? `  (len ${v.len})` : ""}`;
  const body = document.createElement("pre");
  body.textContent = v.value;
  dom.append(head, body);
  return dom;
}

function docDom(info: { signature: string; doc: string; name: string; kind: string }) {
  const dom = document.createElement("div");
  dom.className = "cm-value-tip";
  const head = document.createElement("div");
  head.className = "cm-value-tip-head";
  head.textContent = `${info.kind} ${info.name}`;
  dom.append(head);
  if (info.signature) {
    const sig = document.createElement("pre");
    sig.textContent = info.signature;
    dom.append(sig);
  }
  if (info.doc) {
    const doc = document.createElement("div");
    doc.className = "cm-value-tip-doc";
    doc.textContent = info.doc;
    dom.append(doc);
  }
  return dom;
}

async function tooltipAt(view: EditorView, pos: number, side: -1 | 0 | 1): Promise<Tooltip | null> {
  const expr = expressionAt(view.state, pos, side);
  if (!expr) return null;
  if (useSession.getState().status === "paused") {
    try {
      const r = await evaluate(expr.text, "hover");
      if (!r.result) return null;
      const v = r.result;
      return { pos: expr.from, end: expr.to, above: true, create: () => ({ dom: valueDom(expr.text, v) }) };
    } catch {
      return null;
    }
  }
  const line = view.state.doc.lineAt(pos);
  const info = await languageRequest<{ signature: string; doc: string; name: string; kind: string }>(
    "hover", view.state.facet(tabFacet), view.state.doc.toString(), line.number, pos - line.from,
  );
  if (!info) return null;
  return { pos: expr.from, end: expr.to, above: true, create: () => ({ dom: docDom(info) }) };
}

const setPeek = StateEffect.define<Tooltip | null>();
const peekField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPeek)) return e.value;
    return tr.docChanged || tr.selection ? null : value;
  },
  provide: (f) => showTooltip.from(f),
});

// ---- lint ------------------------------------------------------------------
function toCmDiagnostics(doc: Text, list: Diagnostic[]): CmDiagnostic[] {
  return list.map((d) => {
    const line = doc.line(Math.min(Math.max(d.line, 1), doc.lines));
    const from = Math.min(line.from + Math.max(d.col, 0), line.to);
    let to = from;
    if (d.endLine && d.endCol && d.endLine <= doc.lines) {
      const endLine = doc.line(d.endLine);
      to = Math.min(endLine.from + d.endCol, endLine.to);
    }
    if (to <= from) {
      const m = /^\w+/.exec(doc.sliceString(from, line.to));
      to = m ? from + m[0].length : Math.min(from + 1, line.to);
    }
    return { from, to, severity: d.severity, message: d.message };
  });
}

const lintSource = linter(
  async (view) => {
    const tab = view.state.facet(tabFacet);
    if (!useSettings.getState().lint || isLibraryTab(tab) || !tab.endsWith(".py")) return [];
    const fresh = await lint(tab, view.state.doc.toString());
    if (fresh) lastDiagnostics.set(tab, fresh);
    return toCmDiagnostics(view.state.doc, fresh ?? lastDiagnostics.get(tab) ?? []);
  },
  { delay: 550 },
);

// ---- state factory ---------------------------------------------------------
function bpKind(b: Breakpoint): BpInfo["kind"] {
  if (!b.enabled) return "disabled";
  if (b.logMessage) return "log";
  if (b.condition || b.hitCondition) return "conditional";
  return "normal";
}

function createState(tab: string, text: string, onEdit: (line: number, rect: DOMRect) => void) {
  const readOnly = isLibraryTab(tab);
  const handlers = {
    toggle: (line: number) => useBreakpoints.getState().toggle(tab, line),
    edit: onEdit,
  };
  return EditorState.create({
    doc: text,
    extensions: [
      tabFacet.of(tab),
      lineNumbers({ domEventHandlers: lineNumberEvents(handlers) }),
      breakpointGutter(handlers),
      foldGutter(),
      history(),
      drawSelection(),
      dropCursor(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlightSelectionMatches(),
      search({ top: true }),
      python(),
      indentUnit.of("    "),
      EditorState.tabSize.of(4),
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      autocompletion({ override: [completionSource], icons: true }),
      lintSource,
      hoverTooltip((view, pos, side) => tooltipAt(view, pos, side), { hoverTime: 320 }),
      peekField,
      inlineValuesField,
      editorTheme,
      highlighting,
      wrapCompartment.of(useSettings.getState().wordWrap ? EditorView.lineWrapping : []),
      EditorView.contentAttributes.of({ autocorrect: "off", autocapitalize: "off", spellcheck: "false", "aria-label": `Editor: ${tab}` }),
      Prec.highest(
        keymap.of([
          { key: "Mod-Enter", run: () => (start("run"), true) },
          { key: "Shift-Mod-Enter", run: () => (start("debug"), true) },
          { key: "Shift-Alt-f", run: () => (void formatActive(), true) },
          { key: "F9", run: (view) => (handlers.toggle(view.state.doc.lineAt(view.state.selection.main.head).number), true) },
          { key: "F5", run: () => (useSession.getState().status === "paused" ? continueRun() : start("debug"), true) },
          {
            key: "F12",
            run: (view) => {
              const pos = view.state.selection.main.head;
              const line = view.state.doc.lineAt(pos);
              void goToDefinition(tab, view.state.doc.toString(), line.number, pos - line.from);
              return true;
            },
          },
        ]),
      ),
      keymap.of([
        ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap,
        ...completionKeymap, ...lintKeymap, indentWithTab,
      ]),
      EditorView.domEventHandlers({
        mousedown(event, view) {
          if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos == null) return false;
          const line = view.state.doc.lineAt(pos);
          void goToDefinition(tab, view.state.doc.toString(), line.number, pos - line.from);
          event.preventDefault();
          return true;
        },
        click(event, view) {
          // Touch has no hover: while paused, tapping a name shows its value.
          const pointer = (event as PointerEvent).pointerType;
          if ((pointer !== "touch" && pointer !== "pen") || useSession.getState().status !== "paused") return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos == null) return false;
          void tooltipAt(view, pos, 0).then((tip) => {
            if (tip) view.dispatch({ effects: setPeek.of(tip) });
          });
          return false;
        },
      }),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged || readOnly) return;
        if (update.transactions.some((tr) => tr.annotation(externalChange))) return;
        useFiles.getState().setText(tab, update.state.doc.toString());
        useBreakpoints.getState().setLines(tab, breakpointLines(update.view));
      }),
    ],
  });
}

// ---- component -------------------------------------------------------------
const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

function BinaryPreview({ tab, bytes }: { tab: string; bytes: Uint8Array }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!IMAGE_RE.test(tab)) return;
    const type = tab.toLowerCase().endsWith(".svg") ? "image/svg+xml" : undefined;
    const u = URL.createObjectURL(new Blob([bytes as BlobPart], type ? { type } : undefined));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [tab, bytes]);
  return (
    <div className="binary-preview">
      {url ? <img src={url} alt={tab} /> : <p>Binary file · {bytes.length.toLocaleString()} bytes</p>}
    </div>
  );
}

export function EditorPane() {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const shownTab = useRef<string | null>(null);
  const active = useFiles((s) => s.active);
  const entry = useFiles((s) => (s.active && !isLibraryTab(s.active) ? s.files[s.active] : undefined));
  const libraryText = useFiles((s) => (s.active && isLibraryTab(s.active) ? s.library[s.active] : undefined));
  const rev = useFiles((s) => (s.active ? (s.externalRev[s.active] ?? 0) : 0));
  const reveal = useFiles((s) => s.reveal);
  const breakpoints = useBreakpoints((s) => s.breakpoints);
  const wordWrap = useSettings((s) => s.wordWrap);
  const inlineOn = useSettings((s) => s.inlineValues);
  const stack = useSession((s) => s.stack);
  const frameId = useSession((s) => s.frameId);
  const exception = useSession((s) => s.exception);
  const status = useSession((s) => s.status);
  const toolsReady = useSession((s) => s.toolsReady);
  const scopes = useSession((s) => s.scopes);
  const children = useSession((s) => s.children);
  const [bpEdit, setBpEdit] = useState<{ tab: string; line: number; rect: DOMRect } | null>(null);

  const isBinary = !!entry?.bytes;
  const text = isBinary ? undefined : (entry?.text ?? libraryText);

  // Mount the view once.
  useEffect(() => {
    const view = new EditorView({ parent: host.current! });
    viewRef.current = view;
    editorApi.view = view;
    return () => {
      view.destroy();
      viewRef.current = null;
      editorApi.view = null;
      shownTab.current = null;
    };
  }, []);

  // Swap documents when the active tab (or its external revision) changes.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const prev = shownTab.current;
    if (prev && prev !== active) {
      states.set(prev, view.state);
      scrolls.set(prev, view.scrollDOM.scrollTop);
    }
    if (!active || text === undefined) {
      shownTab.current = null;
      return;
    }
    const onEdit = (line: number, rect: DOMRect) => setBpEdit({ tab: active, line, rect });
    if (prev === active) {
      if (appliedRev.get(active) !== rev && view.state.doc.toString() !== text) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, annotations: externalChange.of(true) });
      }
    } else {
      let state = states.get(active);
      if (!state || appliedRev.get(active) !== rev || state.doc.toString() !== text) state = createState(active, text, onEdit);
      view.setState(state);
      const top = scrolls.get(active) ?? 0;
      requestAnimationFrame(() => (view.scrollDOM.scrollTop = top));
      shownTab.current = active;
    }
    appliedRev.set(active, rev);
  }, [active, rev, text === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  // Breakpoint markers.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !active || shownTab.current !== active) return;
    const list: BpInfo[] = breakpoints.filter((b) => b.file === active).map((b) => ({ id: b.id, line: b.line, kind: bpKind(b) }));
    const want = list.map((b) => `${b.id}:${b.line}:${b.kind}`).sort().join("|");
    if (want !== breakpointSignature(view)) view.dispatch({ effects: setBreakpoints.of(list) });
  }, [breakpoints, active, rev, text === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  // Current execution line + inline values.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !active || shownTab.current !== active) return;
    const frame = stack[frameId];
    const frameTab = frame ? (fromFsPath(frame.path) ?? frame.path) : null;
    let line: DebugLine | null = null;
    if (frame && frameTab === active) {
      line = { line: frame.line, kind: frameId === 0 ? (exception ? "exception" : "current") : "frame" };
    }
    const effects: StateEffect<unknown>[] = [setDebugLine.of(line)];
    let hints: { line: number; text: string }[] = [];
    if (line && inlineOn && scopes.length) {
      const values = new Map<string, string>();
      for (const item of children[scopes[0].ref]?.items ?? []) if (!item.group && !item.name.startsWith("(")) values.set(item.name, item.value);
      hints = computeInlineValues(view.state.doc.toString().split("\n"), frame.line, frame.name.split(".").pop() ?? "", values);
    }
    effects.push(setInlineValues.of(hints));
    view.dispatch({ effects });
  }, [stack, frameId, exception, active, scopes, children, inlineOn, text === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  // Jump to a location (traceback links, frames, search results).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !reveal || reveal.tab !== active || shownTab.current !== active) return;
    const lineNo = Math.min(Math.max(reveal.line, 1), view.state.doc.lines);
    const line = view.state.doc.line(lineNo);
    const pos = Math.min(line.from + (reveal.col ?? 0), line.to);
    requestAnimationFrame(() => {
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    });
  }, [reveal, active, text === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    viewRef.current?.dispatch({ effects: wrapCompartment.reconfigure(wordWrap ? EditorView.lineWrapping : []) });
  }, [wordWrap, active]);

  // Re-lint once Python is free again.
  useEffect(() => {
    if (status === "idle" && toolsReady && viewRef.current && shownTab.current) forceLinting(viewRef.current);
  }, [status, toolsReady, active]);

  const bp = bpEdit ? breakpoints.find((b) => b.file === bpEdit.tab && b.line === bpEdit.line) : undefined;

  return (
    <div className="editor-pane">
      <div ref={host} className="editor-host" style={{ display: text === undefined ? "none" : undefined }} />
      {isBinary && active && <BinaryPreview tab={active} bytes={entry!.bytes!} />}
      {!active && (
        <div className="editor-empty">
          <h2>No file open</h2>
          <p>Pick a file from the sidebar, or create a new one.</p>
        </div>
      )}
      {bpEdit && <BreakpointEditor tab={bpEdit.tab} line={bpEdit.line} anchor={bpEdit.rect} existing={bp} onClose={() => setBpEdit(null)} />}
    </div>
  );
}
