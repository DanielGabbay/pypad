import { forceRestartPython } from "../app/controller";
import { useSession } from "../store/debug";
import { askConfirm } from "../store/dialog";
import { useFiles } from "../store/files";
import { useSettings, type Settings, type ThemeChoice } from "../store/settings";

type ToggleKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

function Toggle({ k, label, hint }: { k: ToggleKey; label: string; hint?: string }) {
  const value = useSettings((s) => s[k]);
  const set = useSettings((s) => s.set);
  return (
    <label className="setting-row">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" className="switch" checked={value} onChange={(e) => set(k, e.target.checked)} />
    </label>
  );
}

export function SettingsPopover({ onClose }: { onClose(): void }) {
  const theme = useSettings((s) => s.theme);
  const fontSize = useSettings((s) => s.fontSize);
  const set = useSettings((s) => s.set);
  const python = useSession((s) => s.python);
  const channel = useSession((s) => s.channel);
  const offline = useSession((s) => s.offline);

  const channelText =
    channel === "sab" ? "Shared memory (fast)" : channel === "sw" ? "Service worker relay (compatibility)" : channel === "none" ? "Unavailable" : "…";

  return (
    <>
      <div className="popover-backdrop" onPointerDown={onClose} />
      <div className="popover settings" role="dialog" aria-label="Settings">
        <h3>Appearance</h3>
        <div className="setting-row">
          <span>Theme</span>
          <div className="segmented">
            {(["system", "light", "dark"] as ThemeChoice[]).map((t) => (
              <button key={t} type="button" className={theme === t ? "on" : ""} onClick={() => set("theme", t)}>
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <div className="setting-row">
          <span>Font size</span>
          <div className="stepper">
            <button type="button" onClick={() => set("fontSize", Math.max(11, fontSize - 1))} aria-label="Smaller">
              −
            </button>
            <output>{fontSize}</output>
            <button type="button" onClick={() => set("fontSize", Math.min(26, fontSize + 1))} aria-label="Larger">
              +
            </button>
          </div>
        </div>
        <Toggle k="wordWrap" label="Word wrap" />
        <Toggle k="keyRow" label="Coding key row" hint="Extra keys above the on-screen keyboard" />

        <h3>Editor</h3>
        <Toggle k="lint" label="Live error checking" />
        <Toggle k="inlineValues" label="Inline values while paused" />
        <Toggle k="clearOnRun" label="Clear console on run" />

        <h3>Debugger</h3>
        <Toggle k="justMyCode" label="Just my code" hint="Skip library frames when stepping" />
        <Toggle k="breakUncaught" label="Pause on uncaught exceptions" />
        <Toggle k="breakRaised" label="Pause on every raised exception" />

        <h3>Python</h3>
        <dl className="about">
          <dt>Version</dt>
          <dd>{python || "loading…"}</dd>
          <dt>Debug channel</dt>
          <dd>{channelText}</dd>
          <dt>Offline</dt>
          <dd>{offline === "ready" ? "Ready to use without internet" : offline === "caching" ? "Saving for offline use…" : "Needs internet"}</dd>
        </dl>
        <div className="setting-actions">
          <button type="button" className="btn" onClick={() => (forceRestartPython(), onClose())}>
            Restart Python
          </button>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              onClose();
              if (await askConfirm({ title: "Restore sample files?", message: "main.py, shapes.py and plot_demo.py will be replaced with the originals. Your other files stay untouched.", confirmText: "Restore" }))
                useFiles.getState().resetToSamples();
            }}
          >
            Restore samples
          </button>
        </div>
      </div>
    </>
  );
}
