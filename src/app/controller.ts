// Glue between the stores, the console and the Python runtime.

import { fromFsPath, toFsPath, type BreakpointSpec, type Diagnostic, type ProjectFile, type PyEvent, type Scope, type Variable } from "../runtime/protocol";
import { Runtime } from "../runtime/runtime";
import { useBreakpoints, useSession } from "../store/debug";
import { isLibraryTab, useFiles } from "../store/files";
import { useSettings } from "../store/settings";
import { consoleModel } from "./console";
import { requestOfflineCache, type SwInfo } from "./sw";

let runtime: Runtime;
let filesDirty = true;
let pendingRestart: "run" | "debug" | null = null;
let replBuffer: string[] = [];

const session = () => useSession.getState();
const patch = (p: Parameters<ReturnType<typeof session>["patch"]>[0]) => useSession.getState().patch(p);

const tabToFs = (tab: string) => (isLibraryTab(tab) ? tab : toFsPath(tab));

function projectFiles(): ProjectFile[] {
  return Object.entries(useFiles.getState().files).map(([path, f]) =>
    f.bytes ? { path, bytes: f.bytes } : { path, text: f.text ?? "" },
  );
}

function breakpointSpecs(): BreakpointSpec[] {
  return useBreakpoints.getState().breakpoints.map((b) => ({
    id: b.id,
    path: tabToFs(b.file),
    line: b.line,
    enabled: b.enabled,
    condition: b.condition,
    hitCondition: b.hitCondition,
    logMessage: b.logMessage,
  }));
}

function debugOptions() {
  const s = useSettings.getState();
  return { justMyCode: s.justMyCode, breakRaised: s.breakRaised, breakUncaught: s.breakUncaught };
}

function clearDebugState() {
  patch({ stack: [], scopes: [], children: {}, exception: null, stopReason: "", waitingInput: false });
}

// ---- boot ------------------------------------------------------------------
export function bootRuntime(sw: SwInfo) {
  runtime = new Runtime(
    {
      onPhase(phase) {
        if (phase === "booting") patch({ status: "booting", bootMessage: "Loading Python…", toolsReady: false });
        else if (phase === "idle") {
          patch({ status: "idle", mode: null });
          clearDebugState();
          if (pendingRestart) {
            const mode = pendingRestart;
            pendingRestart = null;
            start(mode);
          }
        }
      },
      onReady(info) {
        patch({ python: info.python, channel: info.channel });
        filesDirty = true;
      },
      onTools() {
        patch({ toolsReady: true });
        if (sw.scope) {
          patch({ offline: "caching" });
          requestOfflineCache((p) => {
            if (p.complete) patch({ offline: "ready" });
            else if (p.error) patch({ offline: "" });
          });
        }
      },
      onEvent: handleEvent,
      onRaw: (stream, text) => consoleModel.write(stream, text),
      onStatus: (text) => consoleModel.line("system", text),
      onFiles(changed, removed) {
        useFiles.getState().applyFsChanges(changed, removed);
      },
      onFatal(error) {
        patch({ status: "failed", bootMessage: error });
        consoleModel.line("error", `Python failed to start: ${error}`);
      },
      onKilled() {
        consoleModel.line("system", "■ Python was force-stopped and is restarting…");
        clearDebugState();
        patch({ mode: null });
      },
    },
    { forceFallback: sw.forceFallback, swScope: sw.scope, packages: () => useSettings.getState().userPackages },
  );
  runtime.boot();

  useFiles.subscribe((s, prev) => {
    if (s.files !== prev.files) filesDirty = true;
  });
  useBreakpoints.subscribe((s, prev) => {
    if (s.breakpoints !== prev.breakpoints && session().mode === "debug") {
      runtime.post("setBreakpoints", { breakpoints: breakpointSpecs() });
    }
  });
  useSettings.subscribe((s, prev) => {
    if (
      session().mode === "debug" &&
      (s.justMyCode !== prev.justMyCode || s.breakRaised !== prev.breakRaised || s.breakUncaught !== prev.breakUncaught)
    ) {
      runtime.post("configure", debugOptions());
    }
  });
}

// ---- events ----------------------------------------------------------------
function formatElapsed(seconds: number) {
  if (seconds < 1) return `${Math.max(1, Math.round(seconds * 1000))} ms`;
  if (seconds < 60) return `${seconds.toFixed(2)} s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function handleEvent(ev: PyEvent) {
  switch (ev.event) {
    case "output":
      for (const [stream, text] of ev.chunks) consoleModel.write(stream === "stderr" ? "stderr" : "stdout", text);
      break;
    case "stdin":
      patch({ waitingInput: true, bottomTab: "console" });
      break;
    case "started":
      patch({ status: "running" });
      break;
    case "continued":
      patch({ status: "running", stack: [], exception: null, stopReason: "" });
      break;
    case "stopped": {
      const s = session();
      // With "just my code" on, land on the user's frame even when an exception
      // surfaced inside a library; otherwise show exactly where execution is.
      const first = useSettings.getState().justMyCode ? ev.stack.findIndex((f) => f.user) : 0;
      patch({
        status: "paused",
        stack: ev.stack,
        exception: ev.exception ?? null,
        stopReason: ev.reason,
        stopSeq: s.stopSeq + 1,
        prevValues: s.currValues,
        currValues: {},
        children: {},
        scopes: [],
        sideTab: "debug",
        sidebarOpen: s.sidebarOpen || window.innerWidth >= 900,
      });
      if (ev.exception) {
        consoleModel.line("error", `${ev.exception.uncaught ? "Uncaught exception" : "Exception raised"}: ${ev.exception.type}: ${ev.exception.message}`);
      }
      void selectFrame(first >= 0 ? first : 0);
      break;
    }
    case "breakpoints": {
      const store = useBreakpoints.getState();
      const moved = new Map(ev.breakpoints.map((b) => [b.id, b.line]));
      if (store.breakpoints.some((b) => moved.has(b.id) && moved.get(b.id) !== b.line)) {
        const seen = new Set<string>();
        store.setAll(
          store.breakpoints
            .map((b) => (moved.has(b.id) ? { ...b, line: moved.get(b.id)! } : b))
            .filter((b) => {
              const key = `${b.file}:${b.line}`;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            }),
        );
      }
      break;
    }
    case "plot": {
      const s = session();
      patch({
        plots: [...s.plots, { id: Date.now() + s.plots.length, src: `data:image/png;base64,${ev.png}`, title: ev.title }],
        unseenPlots: s.bottomTab === "plots" || s.status !== "paused" ? 0 : s.unseenPlots + 1,
        bottomTab: s.status === "paused" ? s.bottomTab : "plots",
      });
      break;
    }
    case "finished": {
      const t = formatElapsed(ev.elapsed);
      if (ev.status === "ok") consoleModel.line("system", `✓ Finished in ${t}`);
      else if (ev.status === "exit") consoleModel.line("system", `Process exited with code ${ev.exitCode} (${t})`);
      else if (ev.status === "error") consoleModel.line("system", `✗ Stopped by an error after ${t}`);
      else consoleModel.line("system", "■ Stopped");
      break;
    }
    case "replDone":
      if (!ev.more) replBuffer = [];
      patch({ replMore: ev.more });
      break;
  }
}

// ---- run control -----------------------------------------------------------
function pickRunFile(): string | null {
  const files = useFiles.getState();
  const s = session();
  if (files.active && !isLibraryTab(files.active) && files.active.endsWith(".py")) return files.active;
  if (s.runFile && files.files[s.runFile]) return s.runFile;
  if (files.files["main.py"]) return "main.py";
  return Object.keys(files.files).find((p) => p.endsWith(".py")) ?? null;
}

export function start(mode: "run" | "debug") {
  const s = session();
  if (s.status !== "idle") return;
  const file = pickRunFile();
  if (!file) {
    s.notify("Open a Python file to run.");
    return;
  }
  if (useSettings.getState().clearOnRun) {
    consoleModel.clear();
    patch({ plots: [], unseenPlots: 0 });
  }
  consoleModel.line("system", `${mode === "debug" ? "Debugging" : "Running"} ${file}`);
  replBuffer = [];
  const ok = runtime.run({ mode, path: toFsPath(file), breakpoints: breakpointSpecs(), ...debugOptions() }, projectFiles());
  if (ok) {
    filesDirty = false;
    patch({ status: "running", mode, runFile: file, bottomTab: "console", replMore: false });
  }
}

export function stop() {
  const s = session();
  if (s.status === "running" || s.status === "paused") {
    patch({ status: "stopping", waitingInput: false });
    runtime.stop();
  }
}

export function restart() {
  const mode = session().mode;
  if (mode !== "run" && mode !== "debug") return;
  pendingRestart = mode;
  stop();
}

export function forceRestartPython() {
  pendingRestart = null;
  runtime.kill();
}

const resume = (command: string, args: Record<string, unknown> = {}) => {
  if (session().status === "paused") runtime.post(command, args);
};
export const continueRun = () => resume("continue");
export const stepOver = () => resume("next");
export const stepInto = () => resume("stepIn");
export const stepOut = () => resume("stepOut");
export const runToLine = (tab: string, line: number) => resume("runTo", { path: tabToFs(tab), line });
export const pause = () => {
  if (session().status === "running" && session().mode === "debug") runtime.post("pause");
};

// ---- paused inspection -----------------------------------------------------
export async function selectFrame(frameId: number, reveal = true) {
  const s = session();
  const frame = s.stack[frameId];
  if (!frame) return;
  const seq = s.stopSeq;
  patch({ frameId, scopes: [], children: {} });
  if (reveal) {
    const rel = fromFsPath(frame.path);
    const files = useFiles.getState();
    if (rel && files.files[rel]) files.open(rel, frame.line);
    else if (files.library[frame.path] !== undefined) files.open(frame.path, frame.line);
    else {
      runtime
        .request<{ text: string }>("source", { path: frame.path })
        .then((r) => useFiles.getState().openLibrary(frame.path, r.text, frame.line))
        .catch(() => {});
    }
  }
  try {
    const scopes = await runtime.request<Scope[]>("scopes", { frameId });
    if (session().stopSeq !== seq || session().frameId !== frameId) return;
    const expanded = { ...session().expanded };
    for (const sc of scopes) if (expanded[sc.name] === undefined) expanded[sc.name] = sc.expanded;
    patch({ scopes, expanded });
    for (const sc of scopes) if (expanded[sc.name]) void loadChildren(sc.ref, sc.name);
    void refreshWatches();
  } catch {
    /* resumed before the answer arrived */
  }
}

export async function loadChildren(ref: number, key: string, start = 0) {
  const s = session();
  const existing = s.children[ref];
  if (existing?.loading) return;
  if (existing && start === 0) return;
  patch({ children: { ...s.children, [ref]: { items: existing?.items ?? [], total: existing?.total ?? null, loading: true } } });
  try {
    const page = await runtime.request<{ items: Variable[]; total: number | null }>("variables", { ref, start, count: 100 });
    const now = session();
    const items = start > 0 ? [...(now.children[ref]?.items ?? []), ...page.items] : page.items;
    const currValues = { ...now.currValues };
    for (const item of page.items) currValues[`${key}/${item.name}`] = item.value;
    patch({ children: { ...now.children, [ref]: { items, total: page.total, loading: false } }, currValues });
  } catch {
    const now = session();
    const rest = { ...now.children };
    delete rest[ref];
    patch({ children: rest });
  }
}

export function toggleExpanded(key: string, ref: number) {
  const s = session();
  const open = !s.expanded[key];
  patch({ expanded: { ...s.expanded, [key]: open } });
  if (open && ref) void loadChildren(ref, key);
}

export async function refreshWatches() {
  const { watches, setWatchResult } = useBreakpoints.getState();
  const frameId = session().frameId;
  for (const w of watches) {
    try {
      const r = await runtime.request<{ result: Variable }>("evaluate", { expr: w.expr, frameId, context: "watch" });
      setWatchResult(w.id, r.result);
    } catch (err) {
      if (session().status !== "paused") return;
      setWatchResult(w.id, undefined, (err as Error).message);
    }
  }
}

export async function setVariable(variable: Variable, valueExpr: string) {
  if (!variable.sid) return;
  try {
    await runtime.request("setVariable", { sid: variable.sid, value: valueExpr, frameId: session().frameId, name: variable.name });
    await selectFrame(session().frameId, false);
  } catch (err) {
    session().notify((err as Error).message);
  }
}

export function evaluate(expr: string, context: "hover" | "watch" | "repl" = "hover") {
  return runtime.request<{ result: Variable | null }>("evaluate", { expr, frameId: session().frameId, context });
}

// ---- console input ---------------------------------------------------------
export type InputMode = "stdin" | "debug" | "repl" | "busy";

export function inputMode(): InputMode {
  const s = session();
  if (s.waitingInput) return "stdin";
  if (s.status === "paused") return "debug";
  if (s.status === "idle") return "repl";
  return "busy";
}

export async function submitInput(text: string) {
  const mode = inputMode();
  if (mode === "stdin") {
    consoleModel.echoInput(text);
    patch({ waitingInput: false });
    runtime.post("stdin", { text });
  } else if (mode === "debug") {
    if (!text.trim()) return;
    consoleModel.line("prompt", `› ${text}`);
    try {
      const r = await evaluate(text, "repl");
      if (r.result) consoleModel.line("result", r.result.value);
      await selectFrame(session().frameId, false);
    } catch (err) {
      consoleModel.line("error", (err as Error).message);
    }
  } else if (mode === "repl") {
    if (!text.trim() && replBuffer.length === 0) return;
    consoleModel.line("prompt", `${replBuffer.length ? "..." : ">>>"} ${text}`);
    replBuffer.push(text);
    if (filesDirty) {
      runtime.sync(projectFiles());
      filesDirty = false;
    }
    if (runtime.repl(replBuffer.join("\n"))) patch({ status: "running", mode: "repl" });
  }
}

export function sendEof() {
  if (inputMode() === "stdin") {
    patch({ waitingInput: false });
    runtime.post("stdin", { text: null });
  }
}

export function resetRepl() {
  replBuffer = [];
  runtime.resetRepl();
  patch({ replMore: false });
  consoleModel.clear();
}

// ---- language services -----------------------------------------------------
function canQuery() {
  return runtime && ((runtime.phase === "idle" && session().toolsReady) || (runtime.phase === "busy" && runtime.paused));
}

function syncIfIdle() {
  if (filesDirty && runtime.phase === "idle") {
    runtime.sync(projectFiles());
    filesDirty = false;
  }
}

export async function languageRequest<T>(command: "complete" | "hover" | "definition" | "signature", tab: string, source: string, line: number, col: number): Promise<T | null> {
  if (!canQuery()) return null;
  syncIfIdle();
  try {
    return await runtime.request<T>(command, { source, line, col, path: tabToFs(tab) });
  } catch {
    return null;
  }
}

export async function lint(tab: string, source: string): Promise<Diagnostic[] | null> {
  if (!runtime || runtime.phase !== "idle" || !session().toolsReady) return null;
  try {
    const r = await runtime.request<{ diagnostics: Diagnostic[] }>("lint", { source, path: tabToFs(tab) });
    patch({ problems: { ...session().problems, [tab]: r.diagnostics } });
    return r.diagnostics;
  } catch {
    return null;
  }
}

export async function formatActive() {
  const files = useFiles.getState();
  const tab = files.active;
  if (!tab || isLibraryTab(tab) || !tab.endsWith(".py")) return;
  if (runtime.phase !== "idle" || !session().toolsReady) {
    session().notify("Formatting is available when Python is idle.");
    return;
  }
  try {
    const r = await runtime.request<{ text: string }>("format", { source: files.files[tab]?.text ?? "" });
    if (r.text !== files.files[tab]?.text) files.replaceText(tab, r.text);
    session().notify("Formatted with Black");
  } catch (err) {
    session().notify(`Could not format: ${(err as Error).message.split("\n")[0]}`);
  }
}

export async function goToDefinition(tab: string, source: string, line: number, col: number) {
  const r = await languageRequest<{ path: string; line: number; col: number }>("definition", tab, source, line, col);
  if (!r) return false;
  const rel = fromFsPath(r.path);
  const files = useFiles.getState();
  if (rel && files.files[rel]) files.open(rel, r.line, r.col);
  else if (r.path === tabToFs(tab)) files.open(tab, r.line, r.col);
  else return false;
  return true;
}

// ---- packages --------------------------------------------------------------
export async function installPackage(name: string) {
  name = name.trim();
  if (!name || session().status !== "idle") return false;
  patch({ status: "installing", bottomTab: "console" });
  try {
    await runtime.install(name);
    const settings = useSettings.getState();
    if (!settings.userPackages.includes(name)) settings.set("userPackages", [...settings.userPackages, name]);
    consoleModel.line("system", `✓ Installed ${name}`);
    return true;
  } catch (err) {
    consoleModel.line("error", `Could not install ${name}: ${(err as Error).message}`);
    return false;
  } finally {
    if (session().status === "installing") patch({ status: "idle" });
  }
}

export const listPackages = () => (runtime?.phase === "idle" ? runtime.listPackages() : Promise.resolve([]));
