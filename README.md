<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo-light.svg" alt="PyPad" width="420">
  </picture>
</p>

<p align="center">
  <strong>Write, run and debug Python on your iPad.</strong><br>
  Real CPython in the browser, a full breakpoint debugger, and no server. Works offline.
</p>

<p align="center">
  <a href="https://danielgabbay.github.io/pypad/"><strong>Open PyPad →</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/DanielGabbay/pypad/actions/workflows/deploy.yml"><img src="https://github.com/DanielGabbay/pypad/actions/workflows/deploy.yml/badge.svg" alt="Test and deploy" align="center"></a>
</p>

<p align="center">
  <img src="docs/debugging-dark.png" alt="Paused at a breakpoint with variables, call stack and inline values" width="720">
</p>

PyPad is an installable web app for iPad. CPython (via [Pyodide](https://pyodide.org), compiled to
WebAssembly) runs inside the browser, so there is no server and no account, and once installed it
keeps working without a connection. Open the link in Safari, tap **Share**, then **Add to Home Screen**.

## Features

**Debugger**
- Breakpoints: plain, conditional, hit-count (`5`, `>= 3`, `% 2`) and logpoints (`x is {x}`)
- Continue, step over, step into, step out, run to line, pause a running program, restart, stop
- Pause on uncaught exceptions (post-mortem, with the failing frame's variables) or on every raised exception
- Call stack with frame switching; "Just my code" on by default, turn it off to step into library sources
- Variables tree with lazy expansion and paging, changed-value highlighting, and in-place editing
- Watch expressions, a debug console that evaluates in the selected frame, value tooltips, inline values

**Editor and tooling**
- CodeMirror 6 with Python highlighting, folding, search, multi-file tabs
- Completion, hover documentation and go-to-definition (jedi); live diagnostics (pyflakes); formatting (Black)
- Console with ANSI colours, `input()` support, clickable tracebacks and an interactive `>>>` prompt
- matplotlib figures in a Plots tab; `asyncio.run()` works and is debuggable
- Packages: scientific packages built for Pyodide (numpy, pandas, matplotlib, ...) load automatically on
  import; pure-Python packages install from PyPI

**iPad**
- Tap the gutter for a breakpoint, long-press for its condition; coding key row above the on-screen keyboard
- Hardware keyboard shortcuts (below), landscape/portrait/Split View layouts, light and dark themes
- Add to Home Screen for a full-screen app that works without a connection

| Action | Shortcut |
| --- | --- |
| Run / Debug | `Cmd+Enter` / `Shift+Cmd+Enter` |
| Stop | `Cmd+.` |
| Continue | `F5` or `Cmd+\` |
| Step over / into / out | `F10` or `Cmd+'` / `F11` or `Cmd+;` / `Shift+F11` or `Shift+Cmd+;` |
| Toggle breakpoint | `F9` |
| Go to definition | `F12` or `Cmd+click` |
| Format | `Shift+Alt+F` |
| Toggle sidebar / panel | `Cmd+B` / `Cmd+J` |

<p align="center">
  <img src="docs/exception-light-portrait.png" alt="Post-mortem view of an uncaught ZeroDivisionError, portrait and light theme" width="360">
</p>

## How it works

```
UI thread (React, CodeMirror)            Web Worker (Pyodide)
  src/app/controller.ts  ── postMessage ──▶  src/runtime/worker.ts
  src/runtime/runtime.ts ◀─ events (JSON) ─  src/python/pypad_rt/session.py
            │                                        │
            └──── blocking channel (channel.ts) ─────┘
```

Python runs synchronously in a worker. A debugger has to stop *in the middle of* that synchronous
code and wait for the user, which a worker cannot do by returning to its event loop. PyPad blocks the
worker instead:

- **Shared memory (default).** The worker sleeps in `Atomics.wait` on a `SharedArrayBuffer` until the UI
  writes a command. The same buffer family carries the interrupt flag that stops runaway programs.
- **Service-worker relay (fallback).** Without `SharedArrayBuffer`, the worker long-polls the service
  worker with synchronous XHR. Append `?nosab` to the URL to force this mode.

`SharedArrayBuffer` needs cross-origin isolation headers that GitHub Pages cannot send, so
`public/sw.js` adds them (one automatic reload on first visit). The same service worker caches the
app, Pyodide and downloaded packages for offline use.

The debugger itself is plain Python in `src/python/pypad_rt/` (`sys.settrace` based, DAP-like JSON
protocol) and is tested against regular CPython as well as inside Pyodide.

## Development

```bash
npm install
npm run dev            # http://localhost:5173
npm run build          # type-check + production build in dist/
npm run preview        # serve dist/ on http://localhost:4173

npm run test:py        # debugger core against CPython (needs pytest)
npm run test:unit      # Vitest
npm run test:e2e       # Playwright against the production build
```

`npm run dev` and `npm run build` first run `scripts/prepare-pyodide.mjs`, which copies the Pyodide
runtime into `public/pyodide/` and downloads the wheels served from the app's own origin.

## Deployment

`.github/workflows/deploy.yml` tests and publishes `dist/` to GitHub Pages on every push to `main`.
In the repository settings, set **Pages → Source** to **GitHub Actions**. The build uses relative
URLs, so it works under any path.

To install on an iPad, open the site in Safari, tap **Share**, then **Add to Home Screen**.

## Limitations

- Packages with native code only work if Pyodide ships a build of them.
- No threads, subprocesses or raw sockets (browser sandbox). `asyncio` runs on a blocking loop.
- Automated tests run in Chromium; Safari on iPadOS 16.4 or later is the intended target.
