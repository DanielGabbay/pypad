import { get as idbGet, set as idbSet } from "idb-keyval";
import { create } from "zustand";
import { SAMPLE_FILES } from "./samples";

export interface FileEntry {
  text?: string;
  bytes?: Uint8Array;
}

/** A tab is a project-relative path, or an absolute path for read-only library sources. */
export const isLibraryTab = (tab: string) => tab.startsWith("/");

interface Persisted {
  files: Record<string, FileEntry>;
  folders: string[];
  tabs: string[];
  active: string | null;
}

export interface FilesState extends Persisted {
  loaded: boolean;
  library: Record<string, string>;
  /** Bumped when file text is replaced from outside the editor. */
  externalRev: Record<string, number>;
  reveal: { tab: string; line: number; col?: number; seq: number } | null;
  load(): Promise<void>;
  open(tab: string, line?: number, col?: number): void;
  openLibrary(path: string, text: string, line?: number): void;
  close(tab: string): void;
  setText(path: string, text: string): void;
  replaceText(path: string, text: string): void;
  create(path: string, text?: string): string | null;
  createFolder(path: string): void;
  rename(from: string, to: string): string | null;
  remove(path: string): void;
  importFile(path: string, entry: FileEntry): void;
  applyFsChanges(changed: { path: string; text?: string; bytes?: Uint8Array }[], removed: string[]): void;
  resetToSamples(): void;
}

const KEY = "pypad-workspace-v1";
let saveTimer: number | undefined;

export const normalizePath = (p: string) =>
  p
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .join("/");

export const useFiles = create<FilesState>()((set, get) => {
  const persist = () => {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      const { files, folders, tabs, active } = get();
      idbSet(KEY, { files, folders, tabs, active } satisfies Persisted).catch((e) => console.warn("save failed", e));
    }, 350);
  };
  const bump = (state: FilesState, path: string) => ({
    ...state.externalRev,
    [path]: (state.externalRev[path] ?? 0) + 1,
  });
  const samples = (): Persisted => ({
    files: Object.fromEntries(Object.entries(SAMPLE_FILES).map(([p, text]) => [p, { text }])),
    folders: [],
    tabs: ["main.py"],
    active: "main.py",
  });

  return {
    loaded: false,
    files: {},
    folders: [],
    tabs: [],
    active: null,
    library: {},
    externalRev: {},
    reveal: null,

    async load() {
      let saved: Persisted | undefined;
      try {
        saved = await idbGet<Persisted>(KEY);
      } catch (e) {
        console.warn("could not read saved workspace", e);
      }
      const data = saved && Object.keys(saved.files ?? {}).length ? saved : samples();
      const tabs = data.tabs.filter((t) => data.files[t]);
      set({ ...data, tabs, active: data.active && data.files[data.active] ? data.active : (tabs[0] ?? null), loaded: true });
    },

    open(tab, line, col) {
      const s = get();
      if (!isLibraryTab(tab) && !s.files[tab]) return;
      set({
        tabs: s.tabs.includes(tab) ? s.tabs : [...s.tabs, tab],
        active: tab,
        reveal: line ? { tab, line, col, seq: (s.reveal?.seq ?? 0) + 1 } : s.reveal,
      });
      persist();
    },

    openLibrary(path, text, line) {
      set((s) => ({ library: { ...s.library, [path]: text } }));
      get().open(path, line);
    },

    close(tab) {
      const s = get();
      const idx = s.tabs.indexOf(tab);
      if (idx < 0) return;
      const tabs = s.tabs.filter((t) => t !== tab);
      const active = s.active === tab ? (tabs[Math.min(idx, tabs.length - 1)] ?? null) : s.active;
      set({ tabs, active });
      persist();
    },

    setText(path, text) {
      const s = get();
      if (!s.files[path] || s.files[path].text === text) return;
      set({ files: { ...s.files, [path]: { text } } });
      persist();
    },

    replaceText(path, text) {
      const s = get();
      if (!s.files[path]) return;
      set({ files: { ...s.files, [path]: { text } }, externalRev: bump(s, path) });
      persist();
    },

    create(path, text = "") {
      path = normalizePath(path);
      const s = get();
      if (!path || s.files[path]) return null;
      set({ files: { ...s.files, [path]: { text } } });
      get().open(path);
      return path;
    },

    createFolder(path) {
      path = normalizePath(path);
      const s = get();
      if (!path || s.folders.includes(path)) return;
      set({ folders: [...s.folders, path] });
      persist();
    },

    rename(from, to) {
      to = normalizePath(to);
      const s = get();
      if (!to || to === from) return null;
      const isFolder = !s.files[from];
      const map = (p: string) => (p === from ? to : isFolder && p.startsWith(from + "/") ? to + p.slice(from.length) : p);
      if (Object.keys(s.files).some((p) => map(p) !== p && s.files[map(p)])) return null;
      const files: Record<string, FileEntry> = {};
      for (const [p, entry] of Object.entries(s.files)) files[map(p)] = entry;
      set({
        files,
        folders: s.folders.map(map),
        tabs: s.tabs.map(map),
        active: s.active ? map(s.active) : null,
      });
      persist();
      return to;
    },

    remove(path) {
      const s = get();
      const hit = (p: string) => p === path || p.startsWith(path + "/");
      const files = Object.fromEntries(Object.entries(s.files).filter(([p]) => !hit(p)));
      const tabs = s.tabs.filter((t) => !hit(t));
      set({
        files,
        folders: s.folders.filter((f) => !hit(f)),
        tabs,
        active: s.active && hit(s.active) ? (tabs[tabs.length - 1] ?? null) : s.active,
      });
      persist();
    },

    importFile(path, entry) {
      path = normalizePath(path);
      if (!path) return;
      const s = get();
      set({ files: { ...s.files, [path]: entry }, externalRev: bump(s, path) });
      persist();
    },

    applyFsChanges(changed, removed) {
      const s = get();
      const files = { ...s.files };
      const externalRev = { ...s.externalRev };
      for (const f of changed) {
        files[f.path] = f.bytes ? { bytes: f.bytes } : { text: f.text ?? "" };
        externalRev[f.path] = (externalRev[f.path] ?? 0) + 1;
      }
      for (const p of removed) delete files[p];
      const tabs = s.tabs.filter((t) => isLibraryTab(t) || files[t]);
      set({ files, externalRev, tabs, active: s.active && (isLibraryTab(s.active) || files[s.active]) ? s.active : (tabs[0] ?? null) });
      persist();
    },

    resetToSamples() {
      const s = get();
      const data = samples();
      const externalRev = { ...s.externalRev };
      for (const p of Object.keys(data.files)) externalRev[p] = (externalRev[p] ?? 0) + 1;
      set({ files: { ...s.files, ...data.files }, externalRev, tabs: [...new Set([...s.tabs, "main.py"])], active: "main.py" });
      persist();
    },
  };
});
