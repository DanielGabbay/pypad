import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { bootRuntime } from "./app/controller";
import { setupServiceWorker } from "./app/sw";
import { useFiles } from "./store/files";
import { App } from "./ui/App";
import "./ui/styles.css";

async function main() {
  const sw = await setupServiceWorker();
  if (sw === "reloading") return;
  await useFiles.getState().load();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  bootRuntime(sw);
  document.getElementById("splash")?.remove();
}

void main();
