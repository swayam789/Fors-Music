import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri, native, type ToolsStatus } from "./api/ipc";
import { accountInfo } from "./api/yt";
import { goBack, goForward, setSettings, toggleShuffle, cycleRepeat, useStore, type DownloadState } from "./player/store";
import { engine, initEngine, next, previous, runCommand } from "./player/engine";
import { useThemeEffect } from "./player/theme";
import { TitleBar, Sidebar } from "./components/Shell";
import { NowPlaying, PlayerBar, SidePanel } from "./components/Player";
import { ContextMenu, ModalHost } from "./components/ui";
import { BrowsePage, DownloadsPage, HomePage, LibraryPage, SearchPage } from "./pages/Pages";
import { SettingsPage } from "./pages/Settings";

const set = useStore.setState;
const get = useStore.getState;

async function refreshAuth() {
  try {
    const { loggedIn } = await native.authStatus();
    set({ loggedIn });
    set({ account: loggedIn ? await accountInfo().catch(() => null) : null });
  } catch { /* browser preview */ }
}

async function setupTools() {
  let st: ToolsStatus;
  try { st = await native.toolsStatus(); } catch { return; }
  if (st.ytdlp && st.deno) return set({ toolsReady: true });
  set({ toolsReady: false });
  try {
    await native.toolsInstall();
    set({ toolsReady: true, toolsProgress: null });
  } catch (e) {
    set({ toolsReady: false, toolsProgress: null });
    import("./player/store").then((m) => m.toast(`Audio engine setup failed: ${e}. Retry from Settings → Audio engine.`, "error"));
  }
}

async function refreshDownloads() {
  try {
    const list = await native.downloads();
    set({ downloaded: new Set(list.map((d) => d.id)) });
  } catch { /* ignore */ }
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement;
      const typing = tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.tagName === "SELECT" || tgt.isContentEditable;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && (k === "k" || k === "f")) { e.preventDefault(); window.dispatchEvent(new Event("fors:focus-search")); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && k === "m") { e.preventDefault(); native.toggleMini(true); return; }
      if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); goBack(); return; }
      if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); goForward(); return; }
      if (typing) return;
      if (e.key === "Escape") { set({ nowPlayingOpen: false }); return; }
      if (e.key === " ") { e.preventDefault(); engine.toggle(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === "ArrowRight") { e.preventDefault(); next(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === "ArrowLeft") { e.preventDefault(); previous(); return; }
      if ((e.ctrlKey || e.metaKey) && k === "l") { e.preventDefault(); runCommand("like"); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = get().settings;
      switch (e.key) {
        case "ArrowRight": engine.seek(engine.time + 5); break;
        case "ArrowLeft": engine.seek(engine.time - 5); break;
        case "ArrowUp": e.preventDefault(); setSettings({ volume: Math.min(1, s.volume + 0.05), muted: false }); break;
        case "ArrowDown": e.preventDefault(); setSettings({ volume: Math.max(0, s.volume - 0.05) }); break;
        default:
          if (k === "m") setSettings({ muted: !s.muted });
          else if (k === "s") toggleShuffle();
          else if (k === "r") cycleRepeat();
          else if (k === "l") set((st) => ({ panel: st.panel === "lyrics" ? null : "lyrics" }));
          else if (k === "q") set((st) => ({ panel: st.panel === "queue" ? null : "queue" }));
          else if (k === "f") set((st) => ({ nowPlayingOpen: !st.nowPlayingOpen && !!st.queue.length }));
      }
    };
    window.addEventListener("keydown", onKey);
    const onMouse = (e: MouseEvent) => { if (e.button === 3) goBack(); if (e.button === 4) goForward(); };
    window.addEventListener("mouseup", onMouse);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mouseup", onMouse); };
  }, []);
}

function Routes() {
  const route = useStore((s) => s.route);
  const key = JSON.stringify(route);
  switch (route.name) {
    case "home": return <HomePage key={key} />;
    case "explore": return <HomePage key={key} explore />;
    case "search": return <SearchPage key={key} q={route.q} />;
    case "browse": return <BrowsePage key={key} id={route.id} params={route.params} />;
    case "library": return <LibraryPage key={key} tab={route.tab} />;
    case "downloads": return <DownloadsPage key={key} />;
    case "settings": return <SettingsPage key={key} />;
  }
}

export default function App() {
  useThemeEffect();
  useKeyboard();
  const route = useStore((s) => s.route);

  useEffect(() => {
    initEngine();
    if (!isTauri) return;
    getCurrentWindow().show();
    refreshAuth();
    setupTools();
    refreshDownloads();
    const subs = [
      listen("auth:changed", () => refreshAuth()),
      listen<{ tool: string; received: number; total: number }>("tools:progress", (e) => set({ toolsProgress: e.payload })),
      listen<{ id: string } & DownloadState>("download:progress", (e) => {
        const { id, ...d } = e.payload;
        set((s) => ({ downloads: { ...s.downloads, [id]: d } }));
        if (d.state === "done" || d.state === "removed") refreshDownloads();
        if (d.state === "error") import("./player/store").then((m) => m.toast(`Download failed: ${d.error}`, "error"));
      }),
    ];
    return () => { subs.forEach((p) => p.then((f) => f())); };
  }, []);

  // scroll to top on navigation
  useEffect(() => { document.querySelector(".main")?.scrollTo({ top: 0 }); }, [route]);

  return (
    <div className="app">
      <TitleBar />
      <Sidebar />
      <main className="main"><Routes /></main>
      <SidePanel />
      <PlayerBar />
      <NowPlaying />
      <ContextMenu />
      <ModalHost />
      <Toasts />
    </div>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind ?? ""}`}>{t.text}</div>)}</div>;
}
