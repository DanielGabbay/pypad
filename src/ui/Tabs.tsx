import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { isLibraryTab, useFiles } from "../store/files";

export function Tabs() {
  const tabs = useFiles((s) => s.tabs);
  const active = useFiles((s) => s.active);
  const open = useFiles((s) => s.open);
  const close = useFiles((s) => s.close);
  const strip = useRef<HTMLDivElement>(null);

  useEffect(() => {
    strip.current?.querySelector(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  if (!tabs.length) return <div className="tabs empty" />;
  return (
    <div className="tabs" ref={strip} role="tablist">
      {tabs.map((tab) => (
        <div key={tab} role="tab" aria-selected={tab === active} className={`tab ${tab === active ? "on" : ""} ${isLibraryTab(tab) ? "lib" : ""}`} onClick={() => open(tab)} title={tab}>
          <span className="tab-name">{tab.split("/").pop()}</span>
          {isLibraryTab(tab) && <span className="tab-badge">read-only</span>}
          <button
            type="button"
            className="tab-close"
            aria-label={`Close ${tab}`}
            onClick={(e) => {
              e.stopPropagation();
              close(tab);
            }}
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
