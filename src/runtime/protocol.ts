// Shared message shapes between the UI thread, the Python worker and pypad_rt.

export interface ProjectFile {
  path: string; // relative to the project root, e.g. "pkg/mod.py"
  text?: string;
  bytes?: Uint8Array;
}

export interface BreakpointSpec {
  id: string;
  path: string; // absolute path inside the Pyodide FS
  line: number;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
  enabled: boolean;
}

export interface StackFrame {
  id: number;
  name: string;
  path: string;
  line: number;
  user: boolean;
}

export interface Variable {
  name: string;
  value: string;
  type: string;
  ref: number;
  evalName?: string;
  sid?: number;
  len?: number;
  group?: boolean;
}

export interface Scope {
  name: string;
  ref: number;
  expanded: boolean;
}

export interface Diagnostic {
  line: number;
  col: number;
  endLine?: number;
  endCol?: number;
  message: string;
  severity: "error" | "warning";
  code?: string;
}

export type PyEvent =
  | { event: "output"; chunks: [string, string][] }
  | { event: "stdin" }
  | { event: "started"; mode: "run" | "debug" }
  | { event: "finished"; status: string; exitCode: number; elapsed: number }
  | { event: "stopped"; reason: string; stack: StackFrame[]; exception?: { type: string; message: string; uncaught: boolean } }
  | { event: "continued" }
  | { event: "breakpoints"; breakpoints: { id: string; line: number; verified: boolean }[] }
  | { event: "response"; reqId: number; ok: boolean; body: unknown }
  | { event: "replDone"; more: boolean; status: string }
  | { event: "plot"; png: string; title: string };

export type ChannelInit =
  | { mode: "sab"; ctrl: SharedArrayBuffer; data: SharedArrayBuffer; interrupt: SharedArrayBuffer }
  | { mode: "sw"; session: string; scope: string }
  | { mode: "none" };

export type ToWorker =
  | { type: "init"; baseUrl: string; channel: ChannelInit; packages: string[] }
  | { type: "cmd"; msg: Record<string, unknown> }
  | { type: "run"; msg: Record<string, unknown>; files: ProjectFile[] }
  | { type: "sync"; files: ProjectFile[] }
  | { type: "install"; id: number; name: string }
  | { type: "packages"; id: number };

export type FromWorker =
  | { type: "ready"; version: string; python: string }
  | { type: "tools" }
  | { type: "py"; data: string }
  | { type: "ack" }
  | { type: "status"; text: string }
  | { type: "raw"; stream: "stdout" | "stderr"; text: string }
  | { type: "fs"; changed: ProjectFile[]; removed: string[] }
  | { type: "idle" }
  | { type: "done"; id: number; ok: boolean; result?: unknown; error?: string }
  | { type: "fatal"; error: string };

export const PROJECT_ROOT = "/project";
export const toFsPath = (rel: string) => `${PROJECT_ROOT}/${rel}`;
export const fromFsPath = (abs: string) =>
  abs.startsWith(PROJECT_ROOT + "/") ? abs.slice(PROJECT_ROOT.length + 1) : null;
