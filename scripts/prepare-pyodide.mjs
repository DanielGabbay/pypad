// Copies the Pyodide core into public/pyodide and downloads the wheels that
// PyPad serves from its own origin (so they work offline from first launch).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "pyodide");
const dest = join(root, "public", "pyodide");
mkdirSync(dest, { recursive: true });

const version = JSON.parse(readFileSync(join(src, "package.json"), "utf8")).version;
const cdn = `https://cdn.jsdelivr.net/pyodide/v${version}/full/`;

for (const f of ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip"]) {
  copyFileSync(join(src, f), join(dest, f));
}

function download(url, file) {
  const target = join(dest, file);
  if (existsSync(target)) return;
  console.log("fetch", url);
  execFileSync("curl", ["-fsSL", "--retry", "4", "-o", target, url], { stdio: "inherit" });
}

// Packages from the Pyodide distribution that are hosted locally.
const LOCAL = ["micropip", "packaging", "jedi", "parso"];
const lock = JSON.parse(readFileSync(join(src, "pyodide-lock.json"), "utf8"));
for (const [name, pkg] of Object.entries(lock.packages)) {
  if (LOCAL.includes(name)) download(cdn + pkg.file_name, pkg.file_name);
  else pkg.file_name = cdn + pkg.file_name; // everything else is fetched from the CDN on demand
}
writeFileSync(join(dest, "pyodide-lock.json"), JSON.stringify(lock));

// Pure-Python tools from PyPI (linting and formatting).
const PYPI = ["pyflakes", "black", "click", "mypy-extensions", "pathspec", "platformdirs", "pytokens"];
const extras = [];
for (const name of PYPI) {
  const meta = JSON.parse(
    execFileSync("curl", ["-fsSL", "--retry", "4", `https://pypi.org/pypi/${name}/json`], {
      maxBuffer: 64 << 20,
    }).toString(),
  );
  const wheel = meta.urls.find((u) => u.packagetype === "bdist_wheel" && u.filename.endsWith("-none-any.whl"));
  if (!wheel) throw new Error(`no pure-Python wheel for ${name}`);
  download(wheel.url, wheel.filename);
  extras.push({ name, file: wheel.filename });
}
writeFileSync(join(dest, "pypad-packages.json"), JSON.stringify({ version, local: LOCAL, extras }, null, 1));
console.log(`Pyodide ${version} prepared in public/pyodide`);
