// UI-side handle on the Python worker.

import { createMainChannel, type MainChannel } from "./channel";
import type { FromWorker, ProjectFile, PyEvent, ToWorker } from "./protocol";

export type Phase = "booting" | "idle" | "busy";

export interface RuntimeHandlers {
  onPhase(phase: Phase): void;
  onReady(info: { version: string; python: string; channel: MainChannel["mode"] }): void;
  onTools(): void;
  onEvent(ev: PyEvent): void;
  onRaw(stream: "stdout" | "stderr", text: string): void;
  onStatus(text: string): void;
  onFiles(changed: ProjectFile[], removed: string[]): void;
  onFatal(error: string): void;
  onKilled(): void;
}

interface Pending {
  resolve(value: unknown): void;
  reject(err: Error): void;
}

export class Runtime {
  phase: Phase = "booting";
  paused = false;
  channelMode: MainChannel["mode"] = "none";
  private worker!: Worker;
  private channel!: MainChannel;
  private reqId = 0;
  private pending = new Map<number, Pending>();
  private jobs = new Map<number, Pending>();
  private killTimer: number | undefined;

  constructor(
    private handlers: RuntimeHandlers,
    private opts: { forceFallback: boolean; swScope: string | null; packages: () => string[] },
  ) {}

  boot() {
    this.setPhase("booting");
    this.paused = false;
    this.channel = createMainChannel(this.opts);
    this.channelMode = this.channel.mode;
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "pypad-python" });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(e.data);
    this.worker.onerror = (e) => this.handlers.onFatal(e.message || "The Python worker failed to start.");
    const baseUrl = new URL("./", document.baseURI).href;
    this.send({ type: "init", baseUrl, channel: this.channel.init, packages: this.opts.packages() });
  }

  private send(msg: ToWorker) {
    this.worker.postMessage(msg);
  }

  private setPhase(phase: Phase) {
    this.phase = phase;
    this.handlers.onPhase(phase);
  }

  private onMessage(msg: FromWorker) {
    switch (msg.type) {
      case "ready":
        this.setPhase("idle");
        this.handlers.onReady({ version: msg.version, python: msg.python, channel: this.channel.mode });
        break;
      case "tools":
        this.handlers.onTools();
        break;
      case "ack":
        this.channel.ack();
        break;
      case "py": {
        const ev = JSON.parse(msg.data) as PyEvent;
        if (ev.event === "response") {
          const p = this.pending.get(ev.reqId);
          if (p) {
            this.pending.delete(ev.reqId);
            if (ev.ok) p.resolve(ev.body);
            else p.reject(new Error(String(ev.body)));
          }
          return;
        }
        if (ev.event === "stopped") this.paused = true;
        if (ev.event === "continued" || ev.event === "finished") this.paused = false;
        this.handlers.onEvent(ev);
        break;
      }
      case "raw":
        this.handlers.onRaw(msg.stream, msg.text);
        break;
      case "status":
        this.handlers.onStatus(msg.text);
        break;
      case "fs":
        this.handlers.onFiles(msg.changed, msg.removed);
        break;
      case "idle":
        window.clearTimeout(this.killTimer);
        this.channel.reset();
        this.paused = false;
        this.rejectPending("the program finished");
        this.setPhase("idle");
        break;
      case "done": {
        const job = this.jobs.get(msg.id);
        if (job) {
          this.jobs.delete(msg.id);
          if (msg.ok) job.resolve(msg.result);
          else job.reject(new Error(msg.error ?? "failed"));
        }
        break;
      }
      case "fatal":
        this.handlers.onFatal(msg.error);
        break;
    }
  }

  private rejectPending(reason: string) {
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
  }

  // -- idle commands ------------------------------------------------------
  run(msg: Record<string, unknown>, files: ProjectFile[]) {
    if (this.phase !== "idle") return false;
    this.channel.reset();
    this.setPhase("busy");
    this.send({ type: "run", msg: { command: "run", ...msg }, files });
    return true;
  }

  repl(source: string) {
    if (this.phase !== "idle") return false;
    this.channel.reset();
    this.setPhase("busy");
    this.send({ type: "cmd", msg: { command: "repl", source } });
    return true;
  }

  sync(files: ProjectFile[]) {
    if (this.phase === "idle") this.send({ type: "sync", files });
  }

  resetRepl() {
    if (this.phase === "idle") this.send({ type: "cmd", msg: { command: "resetRepl" } });
  }

  /** Request/response; works while idle (event loop) or paused (blocking channel). */
  request<T = unknown>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    const reqId = ++this.reqId;
    const msg = { command, reqId, ...args };
    return new Promise<T>((resolve, reject) => {
      if (this.phase === "idle") {
        this.pending.set(reqId, { resolve: resolve as (v: unknown) => void, reject });
        this.send({ type: "cmd", msg });
      } else if (this.phase === "busy" && this.paused) {
        this.pending.set(reqId, { resolve: resolve as (v: unknown) => void, reject });
        this.channel.post(msg);
      } else {
        reject(new Error("Python is busy"));
      }
    });
  }

  private job<T>(build: (id: number) => ToWorker): Promise<T> {
    const id = ++this.reqId;
    return new Promise<T>((resolve, reject) => {
      this.jobs.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.send(build(id));
    });
  }

  install(name: string) {
    return this.job<void>((id) => ({ type: "install", id, name }));
  }

  listPackages() {
    return this.job<{ name: string; version: string }[]>((id) => ({ type: "packages", id }));
  }

  // -- while busy ---------------------------------------------------------
  /** Fire-and-forget command to the running/paused program. */
  post(command: string, args: Record<string, unknown> = {}) {
    if (this.phase === "busy") this.channel.post({ command, ...args });
  }

  stop() {
    if (this.phase !== "busy") return;
    this.channel.post({ command: "terminate" });
    const soft = this.channel.interrupt();
    window.clearTimeout(this.killTimer);
    this.killTimer = window.setTimeout(() => this.kill(), soft ? 1500 : 900);
  }

  /** Last resort: throw the worker away and boot a fresh interpreter. */
  kill() {
    window.clearTimeout(this.killTimer);
    this.worker.terminate();
    this.channel.close();
    this.rejectPending("Python was restarted");
    for (const j of this.jobs.values()) j.reject(new Error("Python was restarted"));
    this.jobs.clear();
    this.handlers.onKilled();
    this.boot();
  }
}
