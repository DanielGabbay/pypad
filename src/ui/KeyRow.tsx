import { indentLess, indentMore, redo, undo, cursorCharLeft, cursorCharRight } from "@codemirror/commands";
import { ArrowLeft, ArrowRight, IndentDecrease, IndentIncrease, KeyboardOff, Redo2, Undo2 } from "lucide-react";
import type { ReactNode } from "react";
import { editorApi } from "../editor/EditorPane";

const KEYS = [":", "(", ")", "[", "]", "{", "}", "=", "_", '"', "'", "#", ".", ",", "<", ">", "+", "-", "*", "/"];
const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'" };

function Key({ label, onPress, children, wide }: { label: string; onPress(): void; children: ReactNode; wide?: boolean }) {
  return (
    <button
      type="button"
      className={`key ${wide ? "wide" : ""}`}
      aria-label={label}
      // Keep focus (and the on-screen keyboard) on the editor.
      onPointerDown={(e) => {
        e.preventDefault();
        onPress();
      }}
    >
      {children}
    </button>
  );
}

export function KeyRow() {
  const insert = (ch: string) => {
    const view = editorApi.view;
    if (!view) return;
    const close = PAIRS[ch];
    const sel = view.state.selection.main;
    if (close && sel.empty) {
      view.dispatch({ changes: { from: sel.from, insert: ch + close }, selection: { anchor: sel.from + 1 }, userEvent: "input.type" });
    } else editorApi.insert(ch);
  };
  return (
    <div className="key-row" role="toolbar" aria-label="Coding keys">
      <Key label="Indent" onPress={() => editorApi.run(indentMore)} wide>
        <IndentIncrease size={18} />
      </Key>
      <Key label="Outdent" onPress={() => editorApi.run(indentLess)} wide>
        <IndentDecrease size={18} />
      </Key>
      <Key label="Cursor left" onPress={() => editorApi.run(cursorCharLeft)}>
        <ArrowLeft size={18} />
      </Key>
      <Key label="Cursor right" onPress={() => editorApi.run(cursorCharRight)}>
        <ArrowRight size={18} />
      </Key>
      <span className="key-sep" />
      {KEYS.map((k) => (
        <Key key={k} label={k} onPress={() => insert(k)}>
          {k}
        </Key>
      ))}
      <span className="key-sep" />
      <Key label="Undo" onPress={() => editorApi.run(undo)}>
        <Undo2 size={18} />
      </Key>
      <Key label="Redo" onPress={() => editorApi.run(redo)}>
        <Redo2 size={18} />
      </Key>
      <Key label="Hide keyboard" onPress={() => editorApi.view?.contentDOM.blur()} wide>
        <KeyboardOff size={18} />
      </Key>
    </div>
  );
}
