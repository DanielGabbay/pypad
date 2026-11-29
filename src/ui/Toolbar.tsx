import { ArrowDownToDot, ArrowUpFromDot, Bug, PanelLeft, Pause, Play, RedoDot, RotateCcw, Settings, Square, WandSparkles } from "lucide-react";
import { useState, type ReactNode } from "react";
import { continueRun, formatActive, pause, restart, start, stepInto, stepOut, stepOver, stop } from "../app/controller";
import { useSession } from "../store/debug";
import { SettingsPopover } from "./SettingsPopover";

function IconButton(props: { label: string; hint?: string; onClick(): void; disabled?: boolean; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      className={`icon-btn ${props.className ?? ""}`}
      title={props.hint ? `${props.label} (${props.hint})` : props.label}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

function StatusPill() {
  const status = useSession((s) => s.status);
  const python = useSession((s) => s.python);
  const runFile = useSession((s) => s.runFile);
  const mode = useSession((s) => s.mode);
  const waiting = useSession((s) => s.waitingInput);
  const frame = useSession((s) => s.stack[s.frameId]);
  const boot = useSession((s) => s.bootMessage);
  const toolsReady = useSession((s) => s.toolsReady);

  let text = "";
  let tone = "idle";
  if (status === "booting") [text, tone] = [boot, "busy"];
  else if (status === "failed") [text, tone] = ["Python failed to load", "error"];
  else if (status === "installing") [text, tone] = ["Installing package…", "busy"];
  else if (status === "stopping") [text, tone] = ["Stopping…", "busy"];
  else if (status === "paused") [text, tone] = [`Paused · ${frame ? `${frame.path.split("/").pop()}:${frame.line}` : ""}`, "paused"];
  else if (waiting) [text, tone] = ["Waiting for input", "paused"];
  else if (status === "running") [text, tone] = [mode === "repl" ? "Evaluating…" : `Running ${runFile ?? ""}`, "busy"];
  else [text, tone] = [toolsReady ? `Python ${python}` : `Python ${python} · loading tools…`, "idle"];

  return (
    <div className={`status-pill tone-${tone}`} role="status" data-testid="status" data-status={status}>
      <span className="status-dot" />
      <span className="status-text">{text}</span>
    </div>
  );
}

export function Toolbar() {
  const status = useSession((s) => s.status);
  const mode = useSession((s) => s.mode);
  const sidebarOpen = useSession((s) => s.sidebarOpen);
  const patch = useSession((s) => s.patch);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const idle = status === "idle";
  const active = status === "running" || status === "paused" || status === "stopping";
  const paused = status === "paused";
  const debugging = active && mode === "debug";

  return (
    <header className="toolbar">
      <IconButton label="Toggle sidebar" hint="⌘B" onClick={() => patch({ sidebarOpen: !sidebarOpen })} className={sidebarOpen ? "on" : ""}>
        <PanelLeft size={19} />
      </IconButton>
      <div className="brand" aria-label="PyPad">
        <span className="brand-mark" aria-hidden />
        <span className="brand-name">PyPad</span>
      </div>

      <div className="run-controls">
        {!active || mode === "repl" ? (
          <>
            <button type="button" className="btn run" disabled={!idle} onClick={() => start("run")} title="Run (⌘↵)" data-testid="run">
              <Play size={16} fill="currentColor" />
              <span>Run</span>
            </button>
            <button type="button" className="btn debug" disabled={!idle} onClick={() => start("debug")} title="Debug (⇧⌘↵)" data-testid="debug">
              <Bug size={16} />
              <span>Debug</span>
            </button>
          </>
        ) : (
          <div className="debug-bar" role="toolbar" aria-label="Run controls">
            {debugging &&
              (paused ? (
                <IconButton label="Continue" hint="F5 or ⌘\" onClick={continueRun} className="go">
                  <Play size={18} fill="currentColor" />
                </IconButton>
              ) : (
                <IconButton label="Pause" onClick={pause} disabled={status !== "running"}>
                  <Pause size={18} fill="currentColor" />
                </IconButton>
              ))}
            {debugging && (
              <>
                <IconButton label="Step over" hint="F10 or ⌘'" onClick={stepOver} disabled={!paused}>
                  <RedoDot size={19} />
                </IconButton>
                <IconButton label="Step into" hint="F11 or ⌘;" onClick={stepInto} disabled={!paused}>
                  <ArrowDownToDot size={19} />
                </IconButton>
                <IconButton label="Step out" hint="⇧F11 or ⇧⌘;" onClick={stepOut} disabled={!paused}>
                  <ArrowUpFromDot size={19} />
                </IconButton>
                <span className="sep" />
              </>
            )}
            <IconButton label="Restart" onClick={restart} disabled={status === "stopping"}>
              <RotateCcw size={18} />
            </IconButton>
            <IconButton label="Stop" hint="⌘." onClick={stop} className="stop" disabled={status === "stopping"}>
              <Square size={16} fill="currentColor" />
            </IconButton>
          </div>
        )}
      </div>

      <span className="spacer" />
      <StatusPill />
      <IconButton label="Format with Black" hint="⇧⌥F" onClick={() => void formatActive()}>
        <WandSparkles size={18} />
      </IconButton>
      <div className="popover-anchor">
        <IconButton label="Settings" onClick={() => setSettingsOpen((v) => !v)} className={settingsOpen ? "on" : ""}>
          <Settings size={18} />
        </IconButton>
        {settingsOpen && <SettingsPopover onClose={() => setSettingsOpen(false)} />}
      </div>
    </header>
  );
}
