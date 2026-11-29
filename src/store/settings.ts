import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ThemeChoice = "system" | "light" | "dark";

export interface Settings {
  theme: ThemeChoice;
  fontSize: number;
  wordWrap: boolean;
  keyRow: boolean;
  lint: boolean;
  clearOnRun: boolean;
  justMyCode: boolean;
  breakRaised: boolean;
  breakUncaught: boolean;
  inlineValues: boolean;
  userPackages: string[];
  sidebarWidth: number;
  panelHeight: number;
  installHintDismissed: boolean;
  set<K extends keyof Settings>(key: K, value: Settings[K]): void;
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      theme: "system",
      fontSize: 15,
      wordWrap: false,
      keyRow: true,
      lint: true,
      clearOnRun: true,
      justMyCode: true,
      breakRaised: false,
      breakUncaught: true,
      inlineValues: true,
      userPackages: [],
      sidebarWidth: 300,
      panelHeight: 260,
      installHintDismissed: false,
      set: (key, value) => set({ [key]: value } as Partial<Settings>),
    }),
    { name: "pypad-settings", version: 1 },
  ),
);

export function resolvedTheme(choice: ThemeChoice): "light" | "dark" {
  if (choice !== "system") return choice;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
