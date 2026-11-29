import { useMemo, useState } from "react";
import { useFiles } from "../store/files";

interface Hit {
  path: string;
  line: number;
  col: number;
  text: string;
}

export function SearchPanel() {
  const files = useFiles((s) => s.files);
  const open = useFiles((s) => s.open);
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);

  const hits = useMemo(() => {
    const out: Hit[] = [];
    if (query.length < 2) return out;
    const needle = matchCase ? query : query.toLowerCase();
    for (const [path, f] of Object.entries(files)) {
      if (f.text === undefined) continue;
      const lines = f.text.split("\n");
      for (let i = 0; i < lines.length && out.length < 400; i++) {
        const col = (matchCase ? lines[i] : lines[i].toLowerCase()).indexOf(needle);
        if (col >= 0) out.push({ path, line: i + 1, col, text: lines[i] });
      }
    }
    return out;
  }, [files, query, matchCase]);

  const groups = useMemo(() => {
    const map = new Map<string, Hit[]>();
    for (const h of hits) map.set(h.path, [...(map.get(h.path) ?? []), h]);
    return [...map.entries()];
  }, [hits]);

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>Search</h2>
      </header>
      <div className="panel-form">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search in all files" spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-label="Search in all files" />
        <label className="check">
          <input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} />
          <span>Match case</span>
        </label>
      </div>
      <div className="panel-body">
        {query.length >= 2 && !hits.length && <p className="empty-note">No results.</p>}
        {groups.map(([path, list]) => (
          <div key={path} className="search-group">
            <div className="search-file">
              {path} <span className="count">{list.length}</span>
            </div>
            {list.map((h) => (
              <button type="button" key={`${h.line}:${h.col}`} className="search-hit" onClick={() => open(h.path, h.line, h.col)}>
                <span className="ln">{h.line}</span>
                <span className="snippet">
                  {h.text.slice(Math.max(0, h.col - 24), h.col).trimStart()}
                  <mark>{h.text.slice(h.col, h.col + query.length)}</mark>
                  {h.text.slice(h.col + query.length, h.col + query.length + 60)}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
