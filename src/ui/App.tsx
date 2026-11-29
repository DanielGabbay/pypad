import { Bug, Files, Package, Search, Share, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { continueRun, start, stepInto, stepOut, stepOver, stop } from "../app/controller";
import { EditorPane } from "../editor/EditorPane";
import { useBreakpoints, useSession } from "../store/debug";
import { useDialog } from "../store/dialog";
import { resolvedTheme, useSettings } from "../store/settings";
import { BottomPanel } from "./BottomPanel";
import { DebugPanel } from "./DebugPanel";
import { FilesPanel } from "./FilesPanel";
import { KeyRow } from "./KeyRow";
import { PackagesPanel } from "./PackagesPanel";
import { SearchPanel } from "./SearchPanel";
import { Tabs } from "./Tabs";
import { Toolbar } from "./Toolbar";

function useDrag(onMove: (dx: number, dy: number) => void, onEnd?: () => void) {
  return useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const el = e.currentTarget as HTMLElement;
      el.setPointerCapture(e.pointerId);
      el.classList.add("dragging");
      const move = (ev: PointerEvent) => onMove(ev.clientX - startX, ev.clientY - startY);
      const up = () => {
        el.classList.remove("dragging");
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        onEnd?.();
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    },
    [onMove, onEnd],
  );
}

function Dialog() {
  const current = useDialog((s) => s.current);
  const close = useDialog((s) => s.close);
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!current) return;
    setValue(current.initial ?? "");
    setTimeout(() => {
      input.current?.focus();
      input.current?.select();
    }, 30);
  }, [current]);
  if (!current) return null;
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close(null)}>
      <form
        className="modal"
        role="dialog"
        aria-label={current.title}
        onSubmit={(e) => {
          e.preventDefault();
          close(current.input ? value : "ok");
        }}
        onKeyDown={(e) => e.key === "Escape" && close(null)}
      >
        <h2>{current.title}</h2>
        {current.message && <p>{current.message}</p>}
        {current.input && (
          <label>
            {current.label && <span>{current.label}</span>}
            <input ref={input} value={value} onChange={(e) => setValue(e.target.value)} placeholder={current.placeholder} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
          </label>
        )}
        <footer>
          <button type="button" className="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button type="submit" className={`btn ${current.danger ? "danger" : "primary"}`} autoFocus={!current.input}>
            {current.confirmText ?? "OK"}
          </button>
        </footer>
      </form>
    </div>
  );
}

function Toast() {
  const toast = useSession((s) => s.toast);
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    setShown(toast.text);
    const t = setTimeout(() => setShown(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);
  return shown ? (
    <div className="toast" role="status">
      {shown}
    </div>
  ) : null;
}

function InstallHint() {
  const dismissed = useSettings((s) => s.installHintDismissed);
  const set = useSettings((s) => s.set);
  const [eligible] = useState(() => {
    const ua = navigator.userAgent;
    const ios = /iPad|iPhone/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    return ios && !standalone;
  });
  if (!eligible || dismissed) return null;
  return (
    <div className="install-hint">
      <Share size={16} />
      <span>
        Install PyPad: tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. It then opens full screen and works offline.
      </span>
      <button type="button" className="icon-btn sm" aria-label="Dismiss" onClick={() => set("installHintDismissed", true)}>
        <X size={15} />
      </button>
    </div>
  );
}

const SIDE_TABS = [
  { id: "files", label: "Files", icon: Files },
  { id: "search", label: "Search", icon: Search },
  { id: "debug", label: "Debug", icon: Bug },
  { id: "packages", label: "Packages", icon: Package },
] as const;

export function App() {
  const theme = useSettings((s) => s.theme);
  const fontSize = useSettings((s) => s.fontSize);
  const keyRowOn = useSettings((s) => s.keyRow);
  const sidebarWidth = useSettings((s) => s.sidebarWidth);
  const panelHeight = useSettings((s) => s.panelHeight);
  const setSetting = useSettings((s) => s.set);
  const sideTab = useSession((s) => s.sideTab);
  const sidebarOpen = useSession((s) => s.sidebarOpen);
  const patch = useSession((s) => s.patch);
  const bpCount = useBreakpoints((s) => s.breakpoints.length);
  const paused = useSession((s) => s.status === "paused");
  const [collapsed, setCollapsed] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [editorFocused, setEditorFocused] = useState(false);
  const [, bumpTheme] = useState(0);
  const dragBase = useRef(0);
  const forceKeyRow = new URLSearchParams(location.search).has("keyrow"); // for demos and tests

  // Theme + font size.
  useEffect(() => {
    const apply = () => {
      const t = resolvedTheme(theme);
      document.documentElement.dataset.theme = t;
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "dark" ? "#12151b" : "#f3f4f7");
      bumpTheme((n) => n + 1);
    };
    apply();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
  useEffect(() => {
    document.documentElement.style.setProperty("--editor-font-size", `${fontSize}px`);
  }, [fontSize]);

  // Track the visual viewport so the layout stays above the on-screen keyboard.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      document.documentElement.style.setProperty("--app-height", `${vv.height}px`);
      setKeyboard(window.innerHeight - vv.height > 140);
      if (vv.offsetTop > 0) window.scrollTo(0, 0);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    const check = () => setEditorFocused(!!document.activeElement?.closest(".cm-editor"));
    const onFocusIn = () => {
      window.clearTimeout(timer);
      check();
    };
    // Hide the key row a beat after blur: removing it mid-tap would shift the
    // layout under the user's finger and swallow the tap.
    const onFocusOut = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(check, 280);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  // Global shortcuts (hardware keyboards).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const mod = e.metaKey || e.ctrlKey;
      const status = useSession.getState().status;
      const hit = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (mod && e.key === "Enter") return hit(() => start(e.shiftKey ? "debug" : "run"));
      if (mod && e.key === ".") return hit(stop);
      if (mod && e.key === "s") return hit(() => useSession.getState().notify("Changes are saved automatically"));
      if (mod && e.key.toLowerCase() === "b" && !e.shiftKey) return hit(() => patch({ sidebarOpen: !useSession.getState().sidebarOpen }));
      if (mod && e.key.toLowerCase() === "j") return hit(() => setCollapsed((c) => !c));
      if (e.key === "F5") return hit(() => (e.shiftKey ? stop() : status === "paused" ? continueRun() : start("debug")));
      if (status !== "paused") return;
      if (e.key === "F10" || (mod && e.key === "'")) return hit(stepOver);
      if (e.key === "F11" || (mod && (e.key === ";" || e.key === ":"))) return hit(e.shiftKey ? stepOut : stepInto);
      if (mod && e.key === "\\") return hit(continueRun);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [patch]);

  const dragSidebar = useDrag(
    useCallback((dx: number) => setSetting("sidebarWidth", Math.min(560, Math.max(220, dragBase.current + dx))), [setSetting]),
  );
  const dragPanel = useDrag(
    useCallback((_dx: number, dy: number) => setSetting("panelHeight", Math.min(window.innerHeight - 220, Math.max(110, dragBase.current - dy))), [setSetting]),
  );

  const showKeyRow = keyRowOn && editorFocused && (keyboard || forceKeyRow);

  return (
    <div className={`app ${paused ? "is-paused" : ""}`}>
      <Toolbar />
      <InstallHint />
      <div className="body">
        <nav className="activity" aria-label="Sidebar views">
          {SIDE_TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={sidebarOpen && sideTab === id ? "on" : ""}
              aria-label={label}
              title={label}
              onClick={() => patch(sidebarOpen && sideTab === id ? { sidebarOpen: false } : { sidebarOpen: true, sideTab: id })}
            >
              <Icon size={21} />
              {id === "debug" && bpCount > 0 && <span className="dot-badge">{bpCount}</span>}
            </button>
          ))}
        </nav>
        {sidebarOpen && (
          <>
            <div className="sidebar-scrim" onPointerDown={() => patch({ sidebarOpen: false })} />
            <aside className="sidebar" style={{ width: sidebarWidth }}>
              {sideTab === "files" && <FilesPanel />}
              {sideTab === "search" && <SearchPanel />}
              {sideTab === "debug" && <DebugPanel />}
              {sideTab === "packages" && <PackagesPanel />}
              <div
                className="resizer vertical"
                role="separator"
                aria-orientation="vertical"
                onPointerDown={(e) => {
                  dragBase.current = sidebarWidth;
                  dragSidebar(e);
                }}
              />
            </aside>
          </>
        )}
        <main className="main">
          <Tabs />
          <EditorPane />
          {!collapsed && (
            <div
              className="resizer horizontal"
              role="separator"
              aria-orientation="horizontal"
              onPointerDown={(e) => {
                dragBase.current = panelHeight;
                dragPanel(e);
              }}
            />
          )}
          <div className="bottom-wrap" style={collapsed ? undefined : { height: panelHeight }}>
            <BottomPanel collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
          </div>
        </main>
      </div>
      {showKeyRow && <KeyRow />}
      <Dialog />
      <Toast />
    </div>
  );
}
