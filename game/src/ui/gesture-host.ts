import { uiRoot } from "./dom";

export function endWhenDetached(host: Element, end: () => void): () => void {
  if (!host.isConnected) return endNextTask(end);
  const root = uiRoot();
  if (!root.contains(host)) throw new Error("A gesture host must live under the ui root");
  const observer = new MutationObserver(() => {
    if (host.isConnected) return;
    observer.disconnect();
    end();
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}

function endNextTask(end: () => void): () => void {
  let armed = true;
  queueMicrotask(() => {
    if (armed) end();
  });
  return () => {
    armed = false;
  };
}
