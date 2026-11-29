// The blocking channel lets the UI talk to a worker that is stuck inside
// synchronous Python (paused at a breakpoint, waiting for input(), or running).
//
// Preferred transport: SharedArrayBuffer + Atomics.wait.
// Fallback transport:  synchronous XHR long-polling through the service worker.

import type { ChannelInit } from "./protocol";

const DATA_BYTES = 4 << 20;
const STATE = 0;
const LENGTH = 1;

export interface MainChannel {
  readonly init: ChannelInit;
  readonly mode: ChannelInit["mode"];
  post(msg: object): void;
  /** Worker consumed the message that was in flight (SAB mode only). */
  ack(): void;
  reset(): void;
  interrupt(): boolean;
  close(): void;
}

class SabMainChannel implements MainChannel {
  readonly mode = "sab" as const;
  readonly init: ChannelInit;
  private ctrl: Int32Array;
  private data: Uint8Array;
  private irq: Uint8Array;
  private queue: Uint8Array[] = [];
  private inFlight = false;
  private encoder = new TextEncoder();

  constructor() {
    const ctrl = new SharedArrayBuffer(8);
    const data = new SharedArrayBuffer(DATA_BYTES);
    const interrupt = new SharedArrayBuffer(4);
    this.ctrl = new Int32Array(ctrl);
    this.data = new Uint8Array(data);
    this.irq = new Uint8Array(interrupt);
    this.init = { mode: "sab", ctrl, data, interrupt };
  }

  post(msg: object) {
    const bytes = this.encoder.encode(JSON.stringify(msg));
    if (bytes.length > DATA_BYTES) throw new Error("message too large for the debugger channel");
    this.queue.push(bytes);
    this.pump();
  }

  ack() {
    this.inFlight = false;
    this.pump();
  }

  private pump() {
    if (this.inFlight) return;
    const next = this.queue.shift();
    if (!next) return;
    this.inFlight = true;
    this.data.set(next);
    Atomics.store(this.ctrl, LENGTH, next.length);
    Atomics.store(this.ctrl, STATE, 1);
    Atomics.notify(this.ctrl, STATE);
  }

  reset() {
    this.queue = [];
    this.inFlight = false;
    Atomics.store(this.ctrl, STATE, 0);
    this.irq[0] = 0;
  }

  interrupt() {
    this.irq[0] = 2; // SIGINT
    return true;
  }

  close() {}
}

class SwMainChannel implements MainChannel {
  readonly mode = "sw" as const;
  readonly init: ChannelInit;
  private session = crypto.randomUUID();

  constructor(scope: string) {
    this.init = { mode: "sw", session: this.session, scope };
  }
  private tell(type: string, extra: object = {}) {
    navigator.serviceWorker.controller?.postMessage({ type, session: this.session, ...extra });
  }
  post(msg: object) {
    this.tell("chan-post", { msg: JSON.stringify(msg) });
  }
  ack() {}
  reset() {
    this.tell("chan-reset");
  }
  interrupt() {
    return false;
  }
  close() {
    this.tell("chan-close");
  }
}

class NullMainChannel implements MainChannel {
  readonly mode = "none" as const;
  readonly init: ChannelInit = { mode: "none" };
  post() {}
  ack() {}
  reset() {}
  interrupt() {
    return false;
  }
  close() {}
}

export function createMainChannel(opts: { forceFallback?: boolean; swScope?: string | null }): MainChannel {
  const canShare = typeof SharedArrayBuffer !== "undefined" && globalThis.crossOriginIsolated;
  if (canShare && !opts.forceFallback) return new SabMainChannel();
  if (opts.swScope && navigator.serviceWorker?.controller) return new SwMainChannel(opts.swScope);
  return new NullMainChannel();
}

// ---- worker side -----------------------------------------------------------

export interface WorkerChannel {
  /** Block until the UI sends a message. */
  wait(): string;
  /** Non-blocking check; returns null when nothing is pending. */
  poll(): string | null;
  interruptBuffer: Uint8Array | null;
  clearInterrupt(): void;
}

export function createWorkerChannel(init: ChannelInit, ack: () => void): WorkerChannel {
  if (init.mode === "sab") {
    const ctrl = new Int32Array(init.ctrl);
    const data = new Uint8Array(init.data);
    const irq = new Uint8Array(init.interrupt);
    const decoder = new TextDecoder();
    const take = () => {
      const text = decoder.decode(data.slice(0, Atomics.load(ctrl, LENGTH)));
      Atomics.store(ctrl, STATE, 0);
      ack();
      return text;
    };
    return {
      wait() {
        Atomics.wait(ctrl, STATE, 0);
        return take();
      },
      poll: () => (Atomics.load(ctrl, STATE) === 1 ? take() : null),
      interruptBuffer: irq,
      clearInterrupt: () => {
        irq[0] = 0;
      },
    };
  }
  if (init.mode === "sw") {
    const base = `${init.scope}__chan__/`;
    const query = `?s=${encodeURIComponent(init.session)}`;
    const get = (kind: "wait" | "poll") => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", `${base}${kind}${query}&t=${Date.now()}`, false);
      xhr.send();
      return xhr.status === 200 ? xhr.responseText : null;
    };
    let lastPoll = 0;
    return {
      wait() {
        for (;;) {
          const msg = get("wait");
          if (msg !== null) return msg;
        }
      },
      poll() {
        const now = Date.now();
        if (now - lastPoll < 120) return null;
        lastPoll = now;
        return get("poll");
      },
      interruptBuffer: null,
      clearInterrupt() {},
    };
  }
  return {
    wait() {
      throw new Error(
        "Interactive input and debugging are unavailable: this browser session has neither " +
          "SharedArrayBuffer nor an active service worker. Reload the page and try again.",
      );
    },
    poll: () => null,
    interruptBuffer: null,
    clearInterrupt() {},
  };
}
