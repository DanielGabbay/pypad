/// <reference lib="webworker" />
// Hosts Pyodide. Python runs synchronously here; the UI reaches it through
// postMessage while idle and through the blocking channel while it is busy.

import { createWorkerChannel, type WorkerChannel } from "./channel";
import { PROJECT_ROOT, type FromWorker, type ProjectFile, type ToWorker } from "./protocol";

const runtimeSources = import.meta.glob("../python/pypad_rt/*.py", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const post = (msg: FromWorker, transfer?: Transferable[]) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer ?? []);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let py: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let session: any;
let channel: WorkerChannel;
let baseUrl = "";
const known = new Map<string, string | number>();
const decoder = new TextDecoder("utf-8", { fatal: true });
const MAX_SYNC_BYTES = 8 << 20;

const fingerprint = (bytes: Uint8Array) => {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619);
  return `${bytes.length}:${h >>> 0}`;
};

async function init(msg: Extract<ToWorker, { type: "init" }>) {
  baseUrl = msg.baseUrl;
  channel = createWorkerChannel(msg.channel, () => post({ type: "ack" }));
  const { loadPyodide } = await import(/* @vite-ignore */ `${baseUrl}pyodide/pyodide.mjs`);
  py = await loadPyodide({
    indexURL: `${baseUrl}pyodide/`,
    stdout: (text: string) => post({ type: "raw", stream: "stdout", text: text + "\n" }),
    stderr: (text: string) => post({ type: "raw", stream: "stderr", text: text + "\n" }),
  });
  if (channel.interruptBuffer) py.setInterruptBuffer(channel.interruptBuffer);

  py.FS.mkdirTree("/lib/pypad/pypad_rt");
  py.FS.mkdirTree(PROJECT_ROOT);
  for (const [path, source] of Object.entries(runtimeSources)) {
    py.FS.writeFile(`/lib/pypad/pypad_rt/${path.split("/").pop()}`, source);
  }
  py.registerJsModule("pypad_host", {
    send: (data: string) => post({ type: "py", data }),
    wait: () => channel.wait(),
    poll: () => channel.poll(),
  });
  session = py.runPython(`
import sys
sys.path.append("/lib/pypad")
import pypad_host
from pypad_rt import Session, aio
aio.install()
_pypad_session = Session(pypad_host, "${PROJECT_ROOT}")
_pypad_session.install_stdio()
_pypad_session
`);
  post({ type: "ready", version: py.version, python: py.runPython("sys.version.split()[0]") });

  // Editor tooling loads in the background so an early Run is not queued behind it.
  void loadTools(msg.packages);
}

async function loadTools(userPackages: string[]) {
  try {
    const meta = await (await fetch(`${baseUrl}pyodide/pypad-packages.json`)).json();
    const wheels = meta.extras.map((e: { file: string }) => `${baseUrl}pyodide/${e.file}`);
    await py.loadPackage(["jedi", "packaging", ...wheels], { messageCallback() {}, errorCallback() {} });
    await chain; // never warm up in the middle of a queued command
    py.runPython(`
try:
    _pypad_session._language("complete", {"source": "import os\\nos.pa", "line": 2, "col": 5})
except BaseException:
    pass
`);
  } catch (err) {
    console.warn("editor tooling failed to load", err);
  }
  post({ type: "tools" });
  for (const name of userPackages) {
    try {
      await install(name, true);
    } catch (err) {
      post({ type: "status", text: `Could not restore package ${name}: ${String(err).split("\n").pop()}` });
    }
  }
}

function writeFiles(files: ProjectFile[]) {
  const incoming = new Set(files.map((f) => f.path));
  for (const path of [...known.keys()]) {
    if (!incoming.has(path)) {
      try {
        py.FS.unlink(`${PROJECT_ROOT}/${path}`);
      } catch {
        /* already gone */
      }
      known.delete(path);
    }
  }
  for (const file of files) {
    const sig = file.bytes ? fingerprint(file.bytes) : (file.text ?? "");
    if (known.get(file.path) === sig) continue;
    const abs = `${PROJECT_ROOT}/${file.path}`;
    const dir = abs.slice(0, abs.lastIndexOf("/"));
    py.FS.mkdirTree(dir);
    py.FS.writeFile(abs, file.bytes ?? file.text ?? "");
    known.set(file.path, sig);
  }
}

function collectChanges() {
  const changed: ProjectFile[] = [];
  const seen = new Set<string>();
  const walk = (dir: string, rel: string) => {
    for (const name of py.FS.readdir(dir) as string[]) {
      if (name === "." || name === ".." || name === "__pycache__") continue;
      const abs = `${dir}/${name}`;
      const path = rel ? `${rel}/${name}` : name;
      const stat = py.FS.stat(abs);
      if (py.FS.isDir(stat.mode)) {
        walk(abs, path);
        continue;
      }
      seen.add(path);
      if (stat.size > MAX_SYNC_BYTES) continue;
      const bytes = py.FS.readFile(abs) as Uint8Array;
      let text: string | undefined;
      try {
        text = decoder.decode(bytes);
        if (text.includes("\u0000")) text = undefined;
      } catch {
        text = undefined;
      }
      const sig = text === undefined ? fingerprint(bytes) : text;
      if (known.get(path) === sig) continue;
      known.set(path, sig);
      changed.push(text === undefined ? { path, bytes } : { path, text });
    }
  };
  walk(PROJECT_ROOT, "");
  const removed = [...known.keys()].filter((p) => !seen.has(p));
  for (const p of removed) known.delete(p);
  if (changed.length || removed.length) post({ type: "fs", changed, removed });
}

async function loadImports(entry: string) {
  // Only the files the program can actually import are scanned, so opening a
  // project with a plotting demo does not pull matplotlib into every run.
  let paths: string[] = [entry];
  try {
    const closure = JSON.parse(session.import_closure(entry)) as { files: string[]; missing: string[] };
    if (!closure.missing.length) return; // everything is already importable
    paths = closure.files;
  } catch {
    /* fall back to the entry file */
  }
  for (const path of paths) {
    try {
      const source = py.FS.readFile(path, { encoding: "utf8" }) as string;
      await py.loadPackagesFromImports(source, {
        messageCallback: (text: string) => {
          if (/^Loading /.test(text)) post({ type: "status", text });
        },
        errorCallback: (text: string) => post({ type: "status", text }),
      });
    } catch {
      /* syntax errors surface when the program runs */
    }
  }
}

async function run(msg: Extract<ToWorker, { type: "run" }>) {
  try {
    writeFiles(msg.files);
    await loadImports(String(msg.msg.path));
    // Messages sent while packages were downloading: honour Stop, keep the
    // latest breakpoint list, and only then hand control to Python.
    for (let raw = channel.poll(); raw; raw = channel.poll()) {
      const pending = JSON.parse(raw);
      if (pending.command === "terminate") {
        post({ type: "py", data: JSON.stringify({ event: "finished", status: "interrupted", exitCode: 1, elapsed: 0 }) });
        return;
      }
      if (pending.command === "setBreakpoints") msg.msg.breakpoints = pending.breakpoints;
      else if (pending.command === "pause") msg.msg.stopOnEntry = true;
      else if (pending.command === "configure") Object.assign(msg.msg, pending, { command: "run" });
    }
    channel.clearInterrupt();
    session.dispatch(JSON.stringify(msg.msg));
  } catch (err) {
    // KeyboardInterrupt delivered outside user code, or an internal failure.
    post({ type: "raw", stream: "stderr", text: `${String(err).split("\n").slice(-2).join("\n")}\n` });
    post({ type: "py", data: JSON.stringify({ event: "finished", status: "interrupted", exitCode: 1, elapsed: 0 }) });
  } finally {
    channel.clearInterrupt();
    try {
      collectChanges();
    } catch (err) {
      console.warn("file sync failed", err);
    }
    post({ type: "idle" });
  }
}

async function install(name: string, quiet = false) {
  await py.loadPackage("micropip", { messageCallback() {} });
  const micropip = py.pyimport("micropip");
  try {
    if (!quiet) post({ type: "status", text: `Installing ${name}…` });
    await micropip.install(name);
  } finally {
    micropip.destroy();
  }
}

function listPackages() {
  return JSON.parse(
    py.runPython(`
import json, importlib.metadata as _md
json.dumps(sorted(
    ({"name": d.metadata["Name"], "version": d.version} for d in _md.distributions() if d.metadata["Name"]),
    key=lambda p: p["name"].lower()))
`),
  );
}

let chain: Promise<void> = Promise.resolve();

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const msg = event.data;
  chain = chain.then(async () => {
    try {
      switch (msg.type) {
        case "init":
          await init(msg);
          break;
        case "run":
          await run(msg);
          break;
        case "sync":
          writeFiles(msg.files);
          break;
        case "cmd":
          try {
            channel.clearInterrupt();
            session.dispatch(JSON.stringify(msg.msg));
          } catch (err) {
            post({ type: "raw", stream: "stderr", text: `${String(err).split("\n").slice(-2).join("\n")}\n` });
            if (msg.msg.command === "repl")
              post({ type: "py", data: JSON.stringify({ event: "replDone", more: false, status: "interrupted" }) });
          } finally {
            if (msg.msg.command === "repl") {
              collectChanges();
              post({ type: "idle" });
            }
          }
          break;
        case "install":
          try {
            await install(msg.name);
            post({ type: "done", id: msg.id, ok: true });
          } catch (err) {
            post({ type: "done", id: msg.id, ok: false, error: String(err).split("\n").slice(-3).join("\n") });
          }
          break;
        case "packages":
          post({ type: "done", id: msg.id, ok: true, result: listPackages() });
          break;
      }
    } catch (err) {
      if (msg.type === "init") post({ type: "fatal", error: String(err) });
      else console.error(err);
    }
  });
};
