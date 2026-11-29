import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { defineConfig, type Plugin } from "vite";

// Emits the list of files the service worker caches for offline use and
// stamps the worker with a content hash so each deploy gets a fresh cache.
function offlineManifest(): Plugin {
  return {
    name: "pypad-offline-manifest",
    apply: "build",
    closeBundle() {
      const dist = join(import.meta.dirname, "dist");
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const full = join(dir, name);
          if (statSync(full).isDirectory()) walk(full);
          else files.push(relative(dist, full).split("\\").join("/"));
        }
      };
      walk(dist);
      const list = files.filter((f) => !["sw.js", "precache.json"].includes(f) && !f.endsWith(".map"));
      const hash = createHash("sha256");
      for (const f of list.sort()) hash.update(f).update(readFileSync(join(dist, f)));
      const version = hash.digest("hex").slice(0, 12);
      writeFileSync(join(dist, "precache.json"), JSON.stringify({ version, files: list }));
      const sw = join(dist, "sw.js");
      writeFileSync(sw, readFileSync(sw, "utf8").replace("__BUILD__", version));
    },
  };
}

const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  base: "./",
  plugins: [react(), offlineManifest()],
  worker: { format: "es" },
  server: { headers: isolation },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
  test: { include: ["tests/unit/**/*.test.ts"], environment: "node" },
} as never);
