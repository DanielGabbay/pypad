import { ChevronDown, ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { loadChildren, refreshWatches, selectFrame, setVariable, start, toggleExpanded } from "../app/controller";
import { fromFsPath, type Variable } from "../runtime/protocol";
import { useBreakpoints, useSession } from "../store/debug";
import { askText } from "../store/dialog";
import { useFiles } from "../store/files";
import { useSettings } from "../store/settings";

function Section(props: { title: string; id: string; actions?: ReactNode; children: ReactNode; count?: number }) {
  const [open, setOpen] = useState(true);
  return (
    <section className={`dbg-section ${open ? "open" : ""}`} data-section={props.id}>
      <header onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <h3>{props.title}</h3>
        {props.count !== undefined && props.count > 0 && <span className="count">{props.count}</span>}
        <span className="spacer" />
        <span onClick={(e) => e.stopPropagation()} className="section-actions">
          {props.actions}
        </span>
      </header>
      {open && <div className="dbg-body">{props.children}</div>}
    </section>
  );
}

function VarRow({ v, path, depth }: { v: Variable; path: string; depth: number }) {
  const key = `${path}/${v.name}`;
  const open = useSession((s) => !!s.expanded[key]);
  const kids = useSession((s) => (v.ref ? s.children[v.ref] : undefined));
  const changed = useSession((s) => s.prevValues[key] !== undefined && s.prevValues[key] !== v.value);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  return (
    <>
      <div
        className={`var-row ${v.group ? "group" : ""} ${changed ? "changed" : ""}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => v.ref && toggleExpanded(key, v.ref)}
        data-var={v.name}
      >
        <span className="twisty">{v.ref ? open ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}</span>
        <span className="var-name">{v.name}</span>
        {!v.group &&
          (editing ? (
            <input
              className="var-edit"
              autoFocus
              value={draft}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => setEditing(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setEditing(false);
                  void setVariable(v, draft);
                } else if (e.key === "Escape") setEditing(false);
              }}
            />
          ) : (
            <span className="var-value" title={`${v.type}: ${v.value}`}>
              {v.value}
            </span>
          ))}
        {!v.group && !editing && <span className="var-type">{v.type}</span>}
        {v.sid && !editing && (
          <button
            type="button"
            className="row-action"
            aria-label={`Edit ${v.name}`}
            onClick={(e) => {
              e.stopPropagation();
              setDraft(v.value);
              setEditing(true);
            }}
          >
            <Pencil size={13} />
          </button>
        )}
      </div>
      {open && v.ref > 0 && <VarChildren refId={v.ref} path={key} depth={depth + 1} kids={kids} />}
    </>
  );
}

function VarChildren({ refId, path, depth, kids }: { refId: number; path: string; depth: number; kids?: { items: Variable[]; total: number | null; loading: boolean } }) {
  if (!kids) {
    void Promise.resolve().then(() => loadChildren(refId, path));
    return <div className="var-row muted" style={{ paddingLeft: 22 + depth * 14 }}>Loading…</div>;
  }
  return (
    <>
      {kids.items.map((item, i) => (
        <VarRow key={`${item.name}:${i}`} v={item} path={path} depth={depth} />
      ))}
      {!kids.items.length && !kids.loading && <div className="var-row muted" style={{ paddingLeft: 22 + depth * 14 }}>empty</div>}
      {kids.total !== null && kids.total > kids.items.length && (
        <button type="button" className="var-more" style={{ marginLeft: 22 + depth * 14 }} onClick={() => void loadChildren(refId, path, kids.items.length)} disabled={kids.loading}>
          {kids.loading ? "Loading…" : `Show more (${kids.items.length} of ${kids.total})`}
        </button>
      )}
    </>
  );
}

function Variables() {
  const scopes = useSession((s) => s.scopes);
  const expanded = useSession((s) => s.expanded);
  const children = useSession((s) => s.children);
  const paused = useSession((s) => s.status === "paused");
  if (!paused) return <p className="empty-note">Variables appear here when the program pauses at a breakpoint.</p>;
  return (
    <>
      {scopes.map((scope) => (
        <div key={scope.name} className="scope">
          <div className="var-row scope-row" onClick={() => toggleExpanded(scope.name, scope.ref)}>
            <span className="twisty">{expanded[scope.name] ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
            <span className="scope-name">{scope.name}</span>
          </div>
          {expanded[scope.name] && <VarChildren refId={scope.ref} path={scope.name} depth={1} kids={children[scope.ref]} />}
        </div>
      ))}
    </>
  );
}

function Watches() {
  const watches = useBreakpoints((s) => s.watches);
  const removeWatch = useBreakpoints((s) => s.removeWatch);
  const paused = useSession((s) => s.status === "paused");
  return (
    <>
      {watches.map((w) => (
        <div key={w.id} className="watch">
          {paused && w.result ? (
            <VarRow v={{ ...w.result, name: w.expr }} path="Watch" depth={0} />
          ) : (
            <div className="var-row" style={{ paddingLeft: 8 }}>
              <span className="twisty" />
              <span className="var-name">{w.expr}</span>
              <span className={`var-value ${paused && w.error ? "err" : "muted"}`}>{paused ? (w.error ?? "…") : "not available"}</span>
            </div>
          )}
          <button type="button" className="row-action watch-remove" aria-label={`Remove watch ${w.expr}`} onClick={() => removeWatch(w.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
      {!watches.length && <p className="empty-note">Add expressions to evaluate at every pause.</p>}
    </>
  );
}

function CallStack() {
  const stack = useSession((s) => s.stack);
  const frameId = useSession((s) => s.frameId);
  if (!stack.length) return <p className="empty-note">Not paused.</p>;
  return (
    <>
      {stack.map((f) => (
        <button type="button" key={f.id} className={`frame ${f.id === frameId ? "on" : ""} ${f.user ? "" : "lib"}`} onClick={() => void selectFrame(f.id)}>
          <span className="frame-name">{f.name}</span>
          <span className="frame-loc">
            {(fromFsPath(f.path) ?? f.path.split("/").slice(-2).join("/"))}:{f.line}
          </span>
        </button>
      ))}
    </>
  );
}

function Breakpoints() {
  const breakpoints = useBreakpoints((s) => s.breakpoints);
  const upsert = useBreakpoints((s) => s.upsert);
  const remove = useBreakpoints((s) => s.remove);
  const open = useFiles((s) => s.open);
  const breakRaised = useSettings((s) => s.breakRaised);
  const breakUncaught = useSettings((s) => s.breakUncaught);
  const set = useSettings((s) => s.set);
  const sorted = [...breakpoints].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return (
    <>
      <label className="bp-row check">
        <input type="checkbox" checked={breakUncaught} onChange={(e) => set("breakUncaught", e.target.checked)} />
        <span>Uncaught exceptions</span>
      </label>
      <label className="bp-row check">
        <input type="checkbox" checked={breakRaised} onChange={(e) => set("breakRaised", e.target.checked)} />
        <span>Raised exceptions</span>
      </label>
      {sorted.map((b) => (
        <div key={b.id} className="bp-row">
          <input type="checkbox" checked={b.enabled} aria-label="Enabled" onChange={(e) => upsert({ ...b, enabled: e.target.checked })} />
          <button type="button" className="bp-loc" onClick={() => open(b.file, b.line)}>
            <span>
              {b.file.split("/").pop()}
              <span className="ln">:{b.line}</span>
            </span>
            {(b.condition || b.hitCondition || b.logMessage) && (
              <small>{b.logMessage ? `log: ${b.logMessage}` : [b.condition, b.hitCondition && `hits ${b.hitCondition}`].filter(Boolean).join(" · ")}</small>
            )}
          </button>
          <button type="button" className="row-action" aria-label="Remove breakpoint" onClick={() => remove(b.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </>
  );
}

export function DebugPanel() {
  const exception = useSession((s) => s.exception);
  const status = useSession((s) => s.status);
  const count = useBreakpoints((s) => s.breakpoints.length);
  const stackSize = useSession((s) => s.stack.length);

  return (
    <section className="panel debug-panel">
      <header className="panel-head">
        <h2>Debug</h2>
        <span className="spacer" />
        {status === "idle" && (
          <button type="button" className="btn sm debug" onClick={() => start("debug")}>
            Start debugging
          </button>
        )}
      </header>
      <div className="panel-body">
        {exception && (
          <div className="exception-card" role="alert">
            <strong>{exception.type}</strong>
            <span>{exception.message || (exception.uncaught ? "Uncaught exception" : "Exception raised")}</span>
          </div>
        )}
        <Section title="Variables" id="variables">
          <Variables />
        </Section>
        <Section
          title="Watch"
          id="watch"
          actions={
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Add watch expression"
              title="Add watch expression"
              onClick={async () => {
                const expr = await askText({ title: "Watch expression", label: "Python expression", placeholder: "len(items)", confirmText: "Add" });
                if (expr?.trim()) {
                  useBreakpoints.getState().addWatch(expr.trim());
                  if (useSession.getState().status === "paused") void refreshWatches();
                }
              }}
            >
              <Plus size={16} />
            </button>
          }
        >
          <Watches />
        </Section>
        <Section title="Call stack" id="stack" count={stackSize}>
          <CallStack />
        </Section>
        <Section
          title="Breakpoints"
          id="breakpoints"
          count={count}
          actions={
            count > 0 && (
              <button type="button" className="icon-btn sm" aria-label="Remove all breakpoints" title="Remove all breakpoints" onClick={() => useBreakpoints.getState().setAll([])}>
                <Trash2 size={15} />
              </button>
            )
          }
        >
          <Breakpoints />
        </Section>
      </div>
    </section>
  );
}
