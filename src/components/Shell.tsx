import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft, ArrowRight, Compass, Download, Heart, History, Home, Library, ListMusic, Minus, Search, Settings, Square, X, Copy, Disc3, Mic2, LogIn,
} from "lucide-react";
import * as yt from "../api/yt";
import { isTauri, native } from "../api/ipc";
import { goBack, goForward, navigate, useStore, type Route } from "../player/store";
import { Img } from "./ui";

export function TitleBar() {
  const back = useStore((s) => s.back.length);
  const fwd = useStore((s) => s.forward.length);
  const account = useStore((s) => s.account);
  const loggedIn = useStore((s) => s.loggedIn);
  const [maximized, setMaximized] = useState(false);
  const win = isTauri ? getCurrentWindow() : null;
  useEffect(() => {
    if (!win) return;
    win.isMaximized().then(setMaximized);
    const un = win.onResized(() => win.isMaximized().then(setMaximized));
    return () => { un.then((f) => f()); };
  }, []);
  return (
    <header className="titlebar" data-tauri-drag-region onDoubleClick={(e) => e.target === e.currentTarget && win?.toggleMaximize()}>
      <div className="brand" data-tauri-drag-region><img src="/logo.svg" alt="" />Fors Music</div>
      <div className="navbtns">
        <button className="iconbtn sm" disabled={!back} onClick={goBack} title="Back (Alt+←)"><ArrowLeft size={17} /></button>
        <button className="iconbtn sm" disabled={!fwd} onClick={goForward} title="Forward (Alt+→)"><ArrowRight size={17} /></button>
      </div>
      <SearchBox />
      <div data-tauri-drag-region style={{ width: 24 }} />
      {loggedIn ? (
        <button title={account?.name ?? "Account"} onClick={() => navigate({ name: "settings" })}>
          {account?.avatar ? <img className="avatar" src={account.avatar} alt="" referrerPolicy="no-referrer" /> : <div className="avatar">{account?.name?.[0] ?? "?"}</div>}
        </button>
      ) : (
        <button className="btn" style={{ height: 30 }} onClick={() => native.login()}><LogIn size={15} /> Sign in</button>
      )}
      <div className="winctl">
        <button onClick={() => win?.minimize()} title="Minimize"><Minus size={16} /></button>
        <button onClick={() => win?.toggleMaximize()} title={maximized ? "Restore" : "Maximize"}>{maximized ? <Copy size={13} style={{ transform: "scaleX(-1)" }} /> : <Square size={13} />}</button>
        <button className="close" onClick={() => win?.close()} title="Close"><X size={17} /></button>
      </div>
    </header>
  );
}

function SearchBox() {
  const route = useStore((s) => s.route);
  const [q, setQ] = useState(route.name === "search" ? route.q : "");
  const [sugs, setSugs] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(-1);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = () => { ref.current?.focus(); ref.current?.select(); };
    window.addEventListener("fors:focus-search", focus);
    return () => window.removeEventListener("fors:focus-search", focus);
  }, []);
  useEffect(() => {
    if (!open || !q.trim()) { setSugs([]); return; }
    const t = setTimeout(() => yt.suggestions(q).then(setSugs).catch(() => setSugs([])), 160);
    return () => clearTimeout(t);
  }, [q, open]);
  const go = (text: string) => {
    if (!text.trim()) return;
    setQ(text); setOpen(false); setSel(-1); ref.current?.blur();
    navigate({ name: "search", q: text.trim() });
  };
  return (
    <div className="search">
      <Search size={16} className="sicon" />
      <input
        ref={ref} value={q} placeholder="Search songs, albums, artists, playlists" spellCheck={false}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setSel(-1); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === "Enter") go(sel >= 0 ? sugs[sel] : q);
          else if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(sugs.length - 1, s + 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(-1, s - 1)); }
          else if (e.key === "Escape") { setOpen(false); ref.current?.blur(); }
        }}
      />
      {open && sugs.length > 0 && (
        <div className="suggest">
          {sugs.map((s, i) => <button key={s} className={i === sel ? "sel" : ""} onMouseDown={(e) => { e.preventDefault(); go(s); }}><Search size={14} />{s}</button>)}
        </div>
      )}
    </div>
  );
}

function NavItem({ route, icon, label }: { route: Route; icon: React.ReactNode; label: string }) {
  const cur = useStore((s) => s.route);
  const active = cur.name === route.name && (route.name !== "library" || (cur as any).tab === (route as any).tab) && (route.name !== "browse" || (cur as any).id === (route as any).id);
  return <button className={`nav-item${active ? " active" : ""}`} onClick={() => navigate(route)}>{icon}{label}</button>;
}

export function Sidebar() {
  const loggedIn = useStore((s) => s.loggedIn);
  const toolsReady = useStore((s) => s.toolsReady);
  const prog = useStore((s) => s.toolsProgress);
  const route = useStore((s) => s.route);
  const [playlists, setPlaylists] = useState<yt.Item[]>([]);
  useEffect(() => {
    if (!loggedIn) return setPlaylists([]);
    const load = () => yt.myPlaylists().then(setPlaylists).catch(() => {});
    load();
    window.addEventListener("fors:playlists-changed", load);
    return () => window.removeEventListener("fors:playlists-changed", load);
  }, [loggedIn]);
  return (
    <nav className="sidebar">
      <div className="nav-group">
        <NavItem route={{ name: "home" }} icon={<Home size={19} />} label="Home" />
        <NavItem route={{ name: "explore" }} icon={<Compass size={19} />} label="Explore" />
        <button className={`nav-item${route.name === "search" ? " active" : ""}`} onClick={() => window.dispatchEvent(new Event("fors:focus-search"))}><Search size={19} />Search</button>
      </div>
      <div className="side-scroll">
        <div className="nav-label">Your library</div>
        <div className="nav-group">
          <NavItem route={{ name: "browse", id: "VLLM" }} icon={<Heart size={19} />} label="Liked songs" />
          <NavItem route={{ name: "library", tab: "playlists" }} icon={<ListMusic size={19} />} label="Playlists" />
          <NavItem route={{ name: "library", tab: "albums" }} icon={<Disc3 size={19} />} label="Albums" />
          <NavItem route={{ name: "library", tab: "artists" }} icon={<Mic2 size={19} />} label="Artists" />
          <NavItem route={{ name: "library", tab: "history" }} icon={<History size={19} />} label="History" />
          <NavItem route={{ name: "downloads" }} icon={<Download size={19} />} label="Downloads" />
        </div>
        {loggedIn && playlists.length > 0 && (
          <>
            <div className="nav-label">Playlists</div>
            <div className="nav-group">
              {playlists.map((p) => (
                <NavItem key={p.browseId} route={{ name: "browse", id: p.browseId! }} icon={<Img src={yt.sizedThumb(p.thumbnail, 60)} className="thumb" />} label={p.title} />
              ))}
            </div>
          </>
        )}
        {!loggedIn && (
          <div className="setup-card">
            <b style={{ color: "var(--text)" }}>Sign in</b> to see your playlists, likes and personalized mixes.
            <button className="btn" style={{ marginTop: 10, width: "100%", justifyContent: "center" }} onClick={() => native.login()}><Library size={15} /> Sign in</button>
          </div>
        )}
      </div>
      {toolsReady === false && (
        <div className="setup-card">
          <b style={{ color: "var(--text)" }}>Setting up audio engine…</b>
          <div style={{ marginTop: 4 }}>{prog ? `Downloading ${prog.tool}${prog.total ? ` · ${Math.round((prog.received / prog.total) * 100)}%` : ""}` : "Preparing"}</div>
          <div className="progress"><div style={{ width: prog?.total ? `${(prog.received / prog.total) * 100}%` : "10%" }} /></div>
        </div>
      )}
      <div className="nav-group" style={{ padding: "6px 0 10px", borderTop: "1px solid var(--border)" }}>
        <NavItem route={{ name: "settings" }} icon={<Settings size={19} />} label="Settings" />
      </div>
    </nav>
  );
}
