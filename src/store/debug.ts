import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Diagnostic, Scope, StackFrame, Variable } from "../runtime/protocol";

export type Status = "booting" | "idle" | "running" | "paused" | "stopping" | "installing" | "failed";

export interface Breakpoint {
  id: string;
  file: string; // tab path
  line: number;
  enabled: boolean;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
}

export interface Watch {
  id: string;
  expr: string;
  result?: Variable;
  error?: string;
}

export interface Children {
  items: Variable[];
  total: number | null;
  loading: boolean;
}

export interface Plot {
  id: number;
  src: string;
  title: string;
}

export interface SessionState {
  status: Status;
  bootMessage: string;
  python: string;
  channel: "sab" | "sw" | "none" | "";
  toolsReady: boolean;
  offline: "" | "caching" | "ready";
  mode: "run" | "debug" | "repl" | null;
  runFile: string | null;
  waitingInput: boolean;
  replMore: boolean;

  stack: StackFrame[];
  frameId: number;
  stopSeq: number;
  stopReason: string;
  exception: { type: string; message: string; uncaught: boolean } | null;
  scopes: Scope[];
  children: Record<number, Children>;
  expanded: Record<string, boolean>;
  prevValues: Record<string, string>;
  currValues: Record<string, string>;

  plots: Plot[];
  unseenPlots: number;
  problems: Record<string, Diagnostic[]>;
  bottomTab: "console" | "plots" | "problems";
  sideTab: "files" | "search" | "debug" | "packages";
  sidebarOpen: boolean;
  toast: { text: string; seq: number } | null;

  patch(p: Partial<SessionState>): void;
  notify(text: string): void;
}

export const useSession = create<SessionState>()((set, get) => ({
  status: "booting",
  bootMessage: "Loading Python…",
  python: "",
  channel: "",
  toolsReady: false,
  offline: "",
  mode: null,
  runFile: null,
  waitingInput: false,
  replMore: false,
  stack: [],
  frameId: 0,
  stopSeq: 0,
  stopReason: "",
  exception: null,
  scopes: [],
  children: {},
  expanded: {},
  prevValues: {},
  currValues: {},
  plots: [],
  unseenPlots: 0,
  problems: {},
  bottomTab: "console",
  sideTab: "files",
  sidebarOpen: typeof window === "undefined" ? true : window.innerWidth >= 900,
  toast: null,
  patch: (p) => set(p),
  notify: (text) => set({ toast: { text, seq: (get().toast?.seq ?? 0) + 1 } }),
}));

interface BreakpointState {
  breakpoints: Breakpoint[];
  watches: Watch[];
  toggle(file: string, line: number): void;
  upsert(bp: Breakpoint): void;
  remove(id: string): void;
  setAll(list: Breakpoint[]): void;
  setLines(file: string, lines: Record<string, number>): void;
  renameFile(from: string, to: string): void;
  addWatch(expr: string): void;
  removeWatch(id: string): void;
  setWatchResult(id: string, result?: Variable, error?: string): void;
}

const uid = () => Math.random().toString(36).slice(2, 10);

export const useBreakpoints = create<BreakpointState>()(
  persist(
    (set, get) => ({
      breakpoints: [],
      watches: [],
      toggle(file, line) {
        const existing = get().breakpoints.find((b) => b.file === file && b.line === line);
        set({
          breakpoints: existing
            ? get().breakpoints.filter((b) => b !== existing)
            : [...get().breakpoints, { id: uid(), file, line, enabled: true }],
        });
      },
      upsert(bp) {
        const list = get().breakpoints;
        set({ breakpoints: list.some((b) => b.id === bp.id) ? list.map((b) => (b.id === bp.id ? bp : b)) : [...list, bp] });
      },
      remove: (id) => set({ breakpoints: get().breakpoints.filter((b) => b.id !== id) }),
      setAll: (list) => set({ breakpoints: list }),
      setLines(file, lines) {
        let changed = false;
        const seen = new Set<number>();
        const next: Breakpoint[] = [];
        for (const b of get().breakpoints) {
          if (b.file !== file) {
            next.push(b);
            continue;
          }
          const line = lines[b.id];
          if (line === undefined || seen.has(line)) {
            changed = true; // line deleted, or two breakpoints merged onto one line
            continue;
          }
          seen.add(line);
          if (line !== b.line) changed = true;
          next.push(line !== b.line ? { ...b, line } : b);
        }
        if (changed) set({ breakpoints: next });
      },
      renameFile(from, to) {
        set({
          breakpoints: get().breakpoints.map((b) =>
            b.file === from ? { ...b, file: to } : b.file.startsWith(from + "/") ? { ...b, file: to + b.file.slice(from.length) } : b,
          ),
        });
      },
      addWatch: (expr) => set({ watches: [...get().watches, { id: uid(), expr }] }),
      removeWatch: (id) => set({ watches: get().watches.filter((w) => w.id !== id) }),
      setWatchResult: (id, result, error) =>
        set({ watches: get().watches.map((w) => (w.id === id ? { ...w, result, error } : w)) }),
    }),
    {
      name: "pypad-breakpoints",
      version: 1,
      partialize: (s) => ({ breakpoints: s.breakpoints, watches: s.watches.map(({ id, expr }) => ({ id, expr })) }),
    },
  ),
);

export { uid };
