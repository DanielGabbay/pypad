import { strToU8, unzipSync, zipSync } from "fflate";
import { ChevronDown, ChevronRight, Download, Ellipsis, FileCode2, FilePlus2, FileText, FolderPlus, Image, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { editorApi } from "../editor/EditorPane";
import { useBreakpoints, useSession } from "../store/debug";
import { askConfirm, askText } from "../store/dialog";
import { normalizePath, useFiles, type FileEntry } from "../store/files";

interface Node {
  name: string;
  path: string;
  dir: boolean;
  children: Node[];
}

function buildTree(paths: string[], folders: string[]): Node[] {
  const root: Node = { name: "", path: "", dir: true, children: [] };
  const ensure = (path: string, dir: boolean) => {
    let node = root;
    const parts = path.split("/");
    parts.forEach((part, i) => {
      const sub = parts.slice(0, i + 1).join("/");
      let child = node.children.find((c) => c.name === part);
      if (!child) {
        child = { name: part, path: sub, dir: dir || i < parts.length - 1, children: [] };
        node.children.push(child);
      }
      node = child;
    });
  };
  folders.forEach((f) => ensure(f, true));
  paths.forEach((p) => ensure(p, false));
  const sort = (n: Node) => {
    n.children.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

function download(name: string, data: BlobPart, type = "application/octet-stream") {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const decoder = new TextDecoder("utf-8", { fatal: true });
function toEntry(bytes: Uint8Array): FileEntry {
  try {
    const text = decoder.decode(bytes);
    return text.includes("\u0000") ? { bytes } : { text };
  } catch {
    return { bytes };
  }
}

function iconFor(name: string) {
  if (name.endsWith(".py")) return <FileCode2 size={16} className="ic-py" />;
  if (/\.(png|jpe?g|gif|svg|webp)$/i.test(name)) return <Image size={16} />;
  return <FileText size={16} />;
}

export function FilesPanel() {
  const files = useFiles((s) => s.files);
  const folders = useFiles((s) => s.folders);
  const active = useFiles((s) => s.active);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<{ node: Node; x: number; y: number } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const tree = useMemo(() => buildTree(Object.keys(files), folders), [files, folders]);
  const notify = useSession((s) => s.notify);

  const newFile = async (dir = "") => {
    const name = await askText({ title: "New file", label: "File name", initial: dir ? `${dir}/` : "", placeholder: "script.py", confirmText: "Create" });
    if (!name) return;
    const path = normalizePath(name);
    if (!useFiles.getState().create(path, path.endsWith(".py") ? "" : "")) notify(`"${path}" already exists`);
    else setTimeout(() => editorApi.focus(), 50);
  };
  const newFolder = async (dir = "") => {
    const name = await askText({ title: "New folder", label: "Folder name", initial: dir ? `${dir}/` : "", confirmText: "Create" });
    if (name) useFiles.getState().createFolder(name);
  };
  const rename = async (node: Node) => {
    const to = await askText({ title: `Rename ${node.dir ? "folder" : "file"}`, label: "New path", initial: node.path, confirmText: "Rename" });
    if (!to || normalizePath(to) === node.path) return;
    const done = useFiles.getState().rename(node.path, to);
    if (!done) return notify("A file with that name already exists");
    useBreakpoints.getState().renameFile(node.path, done);
    editorApi.forgetState(node.path);
  };
  const remove = async (node: Node) => {
    const ok = await askConfirm({ title: `Delete ${node.name}?`, message: node.dir ? "The folder and everything inside it will be deleted." : "This cannot be undone.", confirmText: "Delete", danger: true });
    if (!ok) return;
    useFiles.getState().remove(node.path);
    const bps = useBreakpoints.getState();
    bps.setAll(bps.breakpoints.filter((b) => b.file !== node.path && !b.file.startsWith(node.path + "/")));
    editorApi.forgetState(node.path);
  };
  const exportOne = (node: Node) => {
    const f = files[node.path];
    if (f) download(node.name, (f.bytes ?? f.text ?? "") as BlobPart, f.bytes ? undefined : "text/plain");
  };
  const exportZip = () => {
    const data: Record<string, Uint8Array> = {};
    for (const [path, f] of Object.entries(files)) data[path] = f.bytes ?? strToU8(f.text ?? "");
    download("pypad-project.zip", zipSync(data, { level: 6 }) as BlobPart, "application/zip");
  };
  const importFiles = async (list: FileList | null) => {
    if (!list) return;
    const store = useFiles.getState();
    let count = 0;
    for (const file of Array.from(list)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (file.name.toLowerCase().endsWith(".zip")) {
        try {
          for (const [path, content] of Object.entries(unzipSync(bytes))) {
            if (path.endsWith("/") || path.startsWith("__MACOSX/")) continue;
            store.importFile(path, toEntry(content));
            count++;
          }
          continue;
        } catch {
          /* not a readable zip: import it as a plain file */
        }
      }
      store.importFile(file.name, toEntry(bytes));
      count++;
      if (list.length === 1) store.open(normalizePath(file.name));
    }
    notify(`Imported ${count} file${count === 1 ? "" : "s"}`);
  };

  const renderNode = (node: Node, depth: number): React.ReactNode => {
    const isCollapsed = collapsed[node.path];
    return (
      <div key={node.path}>
        <div
          className={`tree-row ${!node.dir && node.path === active ? "on" : ""}`}
          style={{ paddingLeft: 10 + depth * 14 }}
          onClick={() => (node.dir ? setCollapsed({ ...collapsed, [node.path]: !isCollapsed }) : useFiles.getState().open(node.path))}
          data-path={node.path}
        >
          {node.dir ? isCollapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} /> : iconFor(node.name)}
          <span className="tree-name">{node.name}</span>
          <button
            type="button"
            className="row-action"
            aria-label={`Actions for ${node.name}`}
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ node, x: r.right, y: r.bottom });
            }}
          >
            <Ellipsis size={16} />
          </button>
        </div>
        {node.dir && !isCollapsed && node.children.map((c) => renderNode(c, depth + 1))}
      </div>
    );
  };

  return (
    <section className="panel files-panel">
      <header className="panel-head">
        <h2>Files</h2>
        <span className="spacer" />
        <button type="button" className="icon-btn sm" title="New file" aria-label="New file" onClick={() => void newFile()}>
          <FilePlus2 size={17} />
        </button>
        <button type="button" className="icon-btn sm" title="New folder" aria-label="New folder" onClick={() => void newFolder()}>
          <FolderPlus size={17} />
        </button>
        <button type="button" className="icon-btn sm" title="Import files or a .zip" aria-label="Import files" onClick={() => picker.current?.click()}>
          <Upload size={17} />
        </button>
        <button type="button" className="icon-btn sm" title="Download project as .zip" aria-label="Export project" onClick={exportZip}>
          <Download size={17} />
        </button>
        <input ref={picker} type="file" multiple hidden onChange={(e) => (void importFiles(e.target.files), (e.target.value = ""))} />
      </header>
      <div className="panel-body tree">
        {tree.map((n) => renderNode(n, 0))}
        {!tree.length && <p className="empty-note">No files yet. Create one to get started.</p>}
      </div>
      {menu && (
        <>
          <div className="popover-backdrop" onPointerDown={() => setMenu(null)} />
          <div className="popover menu" style={{ top: Math.min(menu.y + 4, window.innerHeight - 220), left: Math.max(8, menu.x - 180) }} onClick={() => setMenu(null)}>
            {menu.node.dir && <button type="button" onClick={() => void newFile(menu.node.path)}>New file here</button>}
            {menu.node.dir && <button type="button" onClick={() => void newFolder(menu.node.path)}>New folder here</button>}
            <button type="button" onClick={() => void rename(menu.node)}>Rename…</button>
            {!menu.node.dir && <button type="button" onClick={() => exportOne(menu.node)}>Download</button>}
            <button type="button" className="danger-text" onClick={() => void remove(menu.node)}>Delete</button>
          </div>
        </>
      )}
    </section>
  );
}
