import { useEffect, useRef, useState } from "react";
import { runToLine } from "../app/controller";
import { useBreakpoints, useSession, uid, type Breakpoint } from "../store/debug";

interface Props {
  tab: string;
  line: number;
  anchor: DOMRect;
  existing?: Breakpoint;
  onClose(): void;
}

export function BreakpointEditor({ tab, line, anchor, existing, onClose }: Props) {
  const [condition, setCondition] = useState(existing?.condition ?? "");
  const [hitCondition, setHitCondition] = useState(existing?.hitCondition ?? "");
  const [logMessage, setLogMessage] = useState(existing?.logMessage ?? "");
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const first = useRef<HTMLInputElement>(null);
  const paused = useSession((s) => s.status === "paused");

  useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = () => {
    useBreakpoints.getState().upsert({
      id: existing?.id ?? uid(),
      file: tab,
      line,
      enabled,
      condition: condition.trim() || undefined,
      hitCondition: hitCondition.trim() || undefined,
      logMessage: logMessage.trim() || undefined,
    });
    onClose();
  };

  const top = Math.min(anchor.bottom + 6, window.innerHeight - 330);
  const left = Math.min(Math.max(anchor.left, 8), window.innerWidth - 348);

  return (
    <>
      <div className="popover-backdrop" onPointerDown={onClose} />
      <form
        className="popover bp-editor"
        style={{ top, left }}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <header>
          <span className="bp-dot-sample" />
          <strong>Breakpoint</strong>
          <span className="muted">
            {tab.split("/").pop()}:{line}
          </span>
          <span className="spacer" />
          {paused && (
            <button type="button" className="btn sm" onClick={() => (runToLine(tab, line), onClose())}>
              Run to this line
            </button>
          )}
        </header>
        <label>
          <span>Condition</span>
          <input ref={first} value={condition} onChange={(e) => setCondition(e.target.value)} placeholder="e.g. i == 7 or len(items) > 3" spellCheck={false} autoCapitalize="off" autoCorrect="off" />
        </label>
        <label>
          <span>Hit count</span>
          <input value={hitCondition} onChange={(e) => setHitCondition(e.target.value)} placeholder="5   >= 3   % 2" spellCheck={false} autoCapitalize="off" autoCorrect="off" />
        </label>
        <label>
          <span>Log message</span>
          <input value={logMessage} onChange={(e) => setLogMessage(e.target.value)} placeholder="x is {x} (logs without pausing)" spellCheck={false} autoCapitalize="off" autoCorrect="off" />
        </label>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>Enabled</span>
        </label>
        <footer>
          {existing && (
            <button type="button" className="btn danger-text" onClick={() => (useBreakpoints.getState().remove(existing.id), onClose())}>
              Remove
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Save
          </button>
        </footer>
      </form>
    </>
  );
}
