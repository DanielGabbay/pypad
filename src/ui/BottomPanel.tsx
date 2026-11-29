import { ChevronDown, ChevronUp, CircleAlert, CornerDownLeft, Download, Eraser, TriangleAlert, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { consoleModel, type Line } from "../app/console";
import { inputMode, resetRepl, sendEof, submitInput } from "../app/controller";
import { fromFsPath } from "../runtime/protocol";
import { useSession } from "../store/debug";
import { useFiles } from "../store/files";

const TRACE_RE = /File "([^"]+)", line (\d+)/;

function renderLine(line: Line, el: HTMLDivElement) {
  el.className = `cl cl-${line.kind}`;
  el.replaceChildren();
  let plain = "";
  for (const seg of line.segs) {
    plain += seg.text;
    if (seg.cls) {
      const span = document.createElement("span");
      span.className = seg.cls;
      span.textContent = seg.text;
      el.append(span);
    } else el.append(seg.text);
  }
  if (!line.segs.length) el.append("​");
  const m = TRACE_RE.exec(plain);
  if (m && (m[1].startsWith("/project/") || m[1].startsWith("/lib/"))) {
    el.classList.add("cl-link");
    el.dataset.path = m[1];
    el.dataset.line = m[2];
  } else {
    delete el.dataset.path;
  }
}

function ConsoleView() {
  const box = useRef<HTMLDivElement>(null);
  const rendered = useRef<{ ids: number[]; open: Set<number> }>({ ids: [], open: new Set() });

  useLayoutEffect(() => {
    const el = box.current!;
    const sync = () => {
      const state = rendered.current;
      const lines = consoleModel.lines;
      const stick = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      if (!lines.length || (state.ids.length && lines[0].id > state.ids[state.ids.length - 1])) {
        el.replaceChildren();
        state.ids = [];
        state.open.clear();
      }
      // Drop lines trimmed from the top of the model.
      while (state.ids.length && lines.length && state.ids[0] < lines[0].id) {
        el.firstElementChild?.remove();
        state.ids.shift();
      }
      const lastId = state.ids[state.ids.length - 1] ?? 0;
      const frag = document.createDocumentFragment();
      for (let i = Math.max(0, lines.length - 6000); i < lines.length; i++) {
        const line = lines[i];
        if (line.id <= lastId) {
          if (state.open.has(line.id)) {
            const node = el.children[state.ids.indexOf(line.id)] as HTMLDivElement | undefined;
            if (node) renderLine(line, node);
            if (!line.open) state.open.delete(line.id);
          }
          continue;
        }
        const node = document.createElement("div");
        renderLine(line, node);
        frag.append(node);
        state.ids.push(line.id);
        if (line.open) state.open.add(line.id);
      }
      el.append(frag);
      if (stick) el.scrollTop = el.scrollHeight;
    };
    sync();
    return consoleModel.subscribe(sync) as () => void;
  }, []);

  const onClick = (e: React.MouseEvent) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>(".cl-link");
    if (!target?.dataset.path || window.getSelection()?.toString()) return;
    const rel = fromFsPath(target.dataset.path);
    const files = useFiles.getState();
    if (rel && files.files[rel]) files.open(rel, Number(target.dataset.line));
  };

  return <div className="console-out" ref={box} onClick={onClick} data-testid="console" tabIndex={0} aria-label="Console output" />;
}

function InputBar() {
  const status = useSession((s) => s.status);
  const waiting = useSession((s) => s.waitingInput);
  const more = useSession((s) => s.replMore);
  const [value, setValue] = useState("");
  const history = useRef<string[]>([]);
  const cursor = useRef(-1);
  const input = useRef<HTMLTextAreaElement>(null);
  const mode = inputMode();
  void status;

  useEffect(() => {
    if (waiting) input.current?.focus();
  }, [waiting]);

  const prompt = mode === "stdin" ? "input" : mode === "debug" ? "debug" : more ? "..." : ">>>";
  const placeholder =
    mode === "stdin" ? "Type a reply for the program and press Return" :
    mode === "debug" ? "Evaluate an expression in the selected frame" :
    mode === "repl" ? "Python console" : "Program is running…";

  const submit = () => {
    const text = value;
    if (mode === "busy") return;
    if (text.trim()) {
      history.current.push(text);
      if (history.current.length > 200) history.current.shift();
    }
    cursor.current = -1;
    setValue("");
    void submitInput(text);
  };

  return (
    <div className={`console-input mode-${mode}`}>
      <span className="prompt">{prompt}</span>
      <textarea
        ref={input}
        rows={1}
        value={value}
        disabled={mode === "busy"}
        placeholder={placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        aria-label="Console input"
        data-testid="console-input"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          } else if (e.key === "d" && e.ctrlKey && mode === "stdin" && !value) {
            e.preventDefault();
            sendEof();
          } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !value.includes("\n")) {
            const h = history.current;
            if (!h.length) return;
            e.preventDefault();
            if (e.key === "ArrowUp") cursor.current = cursor.current < 0 ? h.length - 1 : Math.max(0, cursor.current - 1);
            else cursor.current = cursor.current < 0 || cursor.current >= h.length - 1 ? -1 : cursor.current + 1;
            setValue(cursor.current < 0 ? "" : h[cursor.current]);
          }
        }}
      />
      <button type="button" className="icon-btn sm send" aria-label="Send" disabled={mode === "busy"} onPointerDown={(e) => e.preventDefault()} onClick={submit}>
        <CornerDownLeft size={16} />
      </button>
    </div>
  );
}

function Plots() {
  const plots = useSession((s) => s.plots);
  const [zoom, setZoom] = useState<string | null>(null);
  if (!plots.length) return <p className="empty-note pad">Figures from matplotlib appear here when your program calls plt.show().</p>;
  return (
    <div className="plots">
      {plots.map((p) => (
        <figure key={p.id}>
          <img src={p.src} alt={p.title} onClick={() => setZoom(p.src)} />
          <figcaption>
            <span>{p.title}</span>
            <a className="icon-btn sm" href={p.src} download={`${p.title.replace(/\W+/g, "_")}.png`} aria-label={`Download ${p.title}`}>
              <Download size={15} />
            </a>
          </figcaption>
        </figure>
      ))}
      {zoom && (
        <div className="lightbox" onClick={() => setZoom(null)} role="dialog" aria-label="Figure">
          <img src={zoom} alt="Figure" />
          <button type="button" className="icon-btn" aria-label="Close">
            <X size={20} />
          </button>
        </div>
      )}
    </div>
  );
}

function Problems() {
  const problems = useSession((s) => s.problems);
  const files = useFiles((s) => s.files);
  const open = useFiles((s) => s.open);
  const rows = Object.entries(problems).filter(([f]) => files[f]).flatMap(([file, list]) => list.map((d) => ({ file, ...d })));
  if (!rows.length) return <p className="empty-note pad">No problems detected.</p>;
  return (
    <div className="problems">
      {rows.map((d, i) => (
        <button type="button" key={i} className={`problem ${d.severity}`} onClick={() => open(d.file, d.line, d.col)}>
          {d.severity === "error" ? <CircleAlert size={15} /> : <TriangleAlert size={15} />}
          <span className="msg">{d.message}</span>
          <span className="loc">
            {d.file}:{d.line}
          </span>
        </button>
      ))}
    </div>
  );
}

export function BottomPanel({ collapsed, onToggle }: { collapsed: boolean; onToggle(): void }) {
  const tab = useSession((s) => s.bottomTab);
  const patch = useSession((s) => s.patch);
  const unseen = useSession((s) => s.unseenPlots);
  const status = useSession((s) => s.status);
  const problemCount = useSession((s) => Object.values(s.problems).reduce((n, l) => n + l.length, 0));
  const errorCount = useSession((s) => Object.values(s.problems).reduce((n, l) => n + l.filter((d) => d.severity === "error").length, 0));

  const pick = (t: typeof tab) => {
    patch({ bottomTab: t, ...(t === "plots" ? { unseenPlots: 0 } : {}) });
    if (collapsed) onToggle();
  };

  return (
    <section className={`bottom ${collapsed ? "collapsed" : ""}`}>
      <header className="bottom-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "console"} className={tab === "console" ? "on" : ""} onClick={() => pick("console")}>
          Console
        </button>
        <button type="button" role="tab" aria-selected={tab === "plots"} className={tab === "plots" ? "on" : ""} onClick={() => pick("plots")}>
          Plots {unseen > 0 && <span className="badge">{unseen}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "problems"} className={tab === "problems" ? "on" : ""} onClick={() => pick("problems")}>
          Problems {problemCount > 0 && <span className={`badge ${errorCount ? "err" : "warn"}`}>{problemCount}</span>}
        </button>
        <span className="spacer" />
        {tab === "console" && (
          <button type="button" className="icon-btn sm" title="Clear console" aria-label="Clear console" onClick={() => (status === "idle" ? resetRepl() : consoleModel.clear())}>
            <Eraser size={16} />
          </button>
        )}
        {tab === "plots" && (
          <button type="button" className="icon-btn sm" title="Clear plots" aria-label="Clear plots" onClick={() => patch({ plots: [], unseenPlots: 0 })}>
            <Eraser size={16} />
          </button>
        )}
        <button type="button" className="icon-btn sm" title={collapsed ? "Show panel" : "Hide panel"} aria-label={collapsed ? "Show panel" : "Hide panel"} onClick={onToggle}>
          {collapsed ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
        </button>
      </header>
      {!collapsed && (
        <div className="bottom-body">
          <div className="console" style={{ display: tab === "console" ? undefined : "none" }}>
            <ConsoleView />
            <InputBar />
          </div>
          {tab === "plots" && <Plots />}
          {tab === "problems" && <Problems />}
        </div>
      )}
    </section>
  );
}
