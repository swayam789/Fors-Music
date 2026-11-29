import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/app.css";

declare global { interface Window { __FORS_MINI__?: boolean } }

// Block the webview's default context menu / reload shortcuts so it feels like a native app.
window.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (t.tagName !== "INPUT" && t.tagName !== "TEXTAREA") e.preventDefault();
});
window.addEventListener("keydown", (e) => {
  if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && (e.key === "r" || e.key === "p" || e.key === "u"))) e.preventDefault();
});

const root = ReactDOM.createRoot(document.getElementById("root")!);

async function boot() {
  if (window.__FORS_MINI__) {
    const { MiniPlayer } = await import("./components/Mini");
    root.render(<MiniPlayer />);
  } else {
    const { default: App } = await import("./App");
    root.render(<React.StrictMode><App /></React.StrictMode>);
  }
}
boot();
