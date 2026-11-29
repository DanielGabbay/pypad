import { create } from "zustand";

export interface DialogRequest {
  title: string;
  message?: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmText?: string;
  danger?: boolean;
  input: boolean;
  resolve(value: string | null): void;
}

export const useDialog = create<{ current: DialogRequest | null; close(value: string | null): void }>()((set, get) => ({
  current: null,
  close(value) {
    get().current?.resolve(value);
    set({ current: null });
  },
}));

export function askText(opts: Omit<DialogRequest, "resolve" | "input">): Promise<string | null> {
  return new Promise((resolve) => useDialog.setState({ current: { ...opts, input: true, resolve } }));
}

export function askConfirm(opts: Omit<DialogRequest, "resolve" | "input">): Promise<boolean> {
  return new Promise((resolve) =>
    useDialog.setState({ current: { ...opts, input: false, resolve: (v) => resolve(v !== null) } }),
  );
}
