import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App";
import { ToastStack } from "./components/Toast";
import { AppFailureBoundary } from "./features/diagnostics/AppFailureBoundary";
import { createPwaUpdatePrompt, waitForPwaUpdateSurface } from "./features/pwaUpdate";
import { PwaUpdateNotice } from "./features/PwaUpdateNotice";
import { applyDocumentTheme } from "./features/theme";
import { I18nProvider } from "./i18n";
import "./styles.css";

const initialTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
applyDocumentTheme(initialTheme);

function preventDropNavigation(event: DragEvent) {
  const transfer = event.dataTransfer;
  if (event.defaultPrevented || !transfer) return;
  if (!transfer.types.includes("Files")) {
    if (!transfer.types.includes("text/uri-list")) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input:read-write, textarea:read-write"))) return;
  }
  event.preventDefault();
  if (event.type === "dragover") transfer.dropEffect = "none";
}

// Bubble after the editor and workspace have had a chance to accept the drop.
window.addEventListener("dragover", preventDropNavigation);
window.addEventListener("drop", preventDropNavigation);

let updatePending = false;
let promptForUpdate: (() => void) | undefined;
const updateServiceWorker = registerSW({
  onNeedRefresh() {
    updatePending = true;
    promptForUpdate?.();
  }
});

function PwaUpdatePrompt() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const prompt = createPwaUpdatePrompt({
      waitForSurface: () => waitForPwaUpdateSurface(controller.signal),
      showUpdate: () => setAvailable(true)
    });
    const check = () => {
      if (controller.signal.aborted || !updatePending) return;
      updatePending = false;
      void prompt();
    };
    promptForUpdate = check;
    queueMicrotask(check);
    return () => {
      controller.abort();
      promptForUpdate = undefined;
    };
  }, []);
  return <PwaUpdateNotice available={available} onUpdate={() => updateServiceWorker(true)} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <ToastStack />
      <AppFailureBoundary><App /></AppFailureBoundary>
      <PwaUpdatePrompt />
    </I18nProvider>
  </StrictMode>
);
