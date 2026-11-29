import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { installPackage, listPackages } from "../app/controller";
import { useSession } from "../store/debug";
import { useSettings } from "../store/settings";

export function PackagesPanel() {
  const status = useSession((s) => s.status);
  const userPackages = useSettings((s) => s.userPackages);
  const set = useSettings((s) => s.set);
  const [name, setName] = useState("");
  const [installed, setInstalled] = useState<{ name: string; version: string }[]>([]);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (status === "idle") listPackages().then(setInstalled).catch(() => {});
  }, [status]);

  const shown = installed.filter((p) => p.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>Packages</h2>
      </header>
      <form
        className="panel-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await installPackage(name)) setName("");
        }}
      >
        <div className="row">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Package name, e.g. requests" spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-label="Package name" />
          <button type="submit" className="btn primary" disabled={status !== "idle" || !name.trim()}>
            {status === "installing" ? "Installing…" : "Install"}
          </button>
        </div>
        <p className="hint">
          Installs from PyPI. Pure-Python packages work, plus scientific packages built for the browser such as numpy, pandas and matplotlib, which also install automatically when you import them.
        </p>
      </form>
      <div className="panel-body">
        {userPackages.length > 0 && (
          <>
            <h4 className="list-title">Installed by you</h4>
            <div className="chips">
              {userPackages.map((p) => (
                <span key={p} className="chip">
                  {p}
                  <button type="button" aria-label={`Forget ${p}`} title="Stop reinstalling at startup" onClick={() => set("userPackages", userPackages.filter((x) => x !== p))}>
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          </>
        )}
        <h4 className="list-title">
          Available now <span className="count">{installed.length}</span>
        </h4>
        {installed.length > 8 && <input className="filter" type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter packages" />}
        <ul className="pkg-list">
          {shown.map((p) => (
            <li key={p.name}>
              <span>{p.name}</span>
              <span className="muted">{p.version}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
