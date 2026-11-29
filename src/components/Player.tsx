import { useEffect, useMemo, useRef, useState } from "react";
import {
  Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Repeat1, Heart, Volume2, Volume1, VolumeX, ListMusic, MicVocal,
  PictureInPicture2, Gauge, Download, CheckCircle2, X, GripVertical, ChevronDown, Trash2, Infinity as InfinityIcon, Speaker,
} from "lucide-react";
import { artistNames, fmtTime, sizedThumb, type Track } from "../api/yt";
import { native } from "../api/ipc";
import { getLyrics, type Lyrics } from "../api/lyrics";
import {
  clearUpcoming, cycleRepeat, jumpTo, moveInQueue, removeFromQueue, setSettings, toggleShuffle, useStore, current,
} from "../player/store";
import { engine, next, previous, setLike } from "../player/engine";
import { download, trackMenu } from "../player/actions";
import { ArtistLinks } from "./media";
import { Img, openMenu, Slider } from "./ui";

// ------------------------------------------------------------------ player bar
export function PlayerBar() {
  const t = useStore((s) => s.queue[s.index]);
  const playing = useStore((s) => s.playing);
  const buffering = useStore((s) => s.buffering);
  const position = useStore((s) => s.position);
  const duration = useStore((s) => s.duration);
  const shuffle = useStore((s) => s.shuffle);
  const repeat = useStore((s) => s.repeat);
  const panel = useStore((s) => s.panel);
  const settings = useStore((s) => s.settings);
  const like = useStore((s) => (t ? s.likeStatus[t.videoId] ?? t.likeStatus : undefined));
  const downloaded = useStore((s) => (t ? s.downloaded.has(t.videoId) : false));
  const dl = useStore((s) => (t ? s.downloads[t.videoId] : undefined));
  const [scrub, setScrub] = useState<number | null>(null);
  const dur = duration || t?.duration || 0;

  const speedMenu = (e: React.MouseEvent) => openMenu(e, [0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => ({
    label: `${v === 1 ? "Normal" : v + "×"}${settings.speed === v ? "  ✓" : ""}`, onClick: () => setSettings({ speed: v }),
  })));

  const outputMenu = async (e: React.MouseEvent) => {
    const pos = { clientX: e.clientX, clientY: e.clientY };
    let devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audiooutput");
    const named = devs.filter((d) => d.label && d.deviceId !== "default");
    openMenu(pos, [
      { label: `System default${!settings.outputDevice ? "  ✓" : ""}`, onClick: () => setSettings({ outputDevice: "" }) },
      ...named.map((d) => ({ label: `${d.label}${settings.outputDevice === d.deviceId ? "  ✓" : ""}`, onClick: () => setSettings({ outputDevice: d.deviceId }) })),
      ...(named.length ? [] : [{ sep: true, label: "" }, { label: "Show output devices…", onClick: async () => {
        try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach((x) => x.stop()); outputMenu(e); } catch { /* denied */ }
      } }]),
    ]);
  };

  const VolIcon = settings.muted || settings.volume === 0 ? VolumeX : settings.volume < 0.5 ? Volume1 : Volume2;

  return (
    <footer className="player">
      <div className="np">
        {t ? (
          <>
            <Img src={sizedThumb(t.thumbnail, 120)} onClick={() => useStore.setState((s) => ({ nowPlayingOpen: !s.nowPlayingOpen }))} />
            <div className="info">
              <div className="tt" title={t.title}>{t.title}{t.explicit && <span className="badge-e">E</span>}</div>
              <div className="ta"><ArtistLinks artists={t.artists} /></div>
            </div>
            <button className={`iconbtn sm${like === "LIKE" ? " on" : ""}`} title="Like (Ctrl+L)" onClick={() => setLike(t.videoId, like === "LIKE" ? "INDIFFERENT" : "LIKE")}>
              <Heart size={17} fill={like === "LIKE" ? "currentColor" : "none"} />
            </button>
            {!t.local && (
              <button className={`iconbtn sm${downloaded ? " on" : ""}`} title={downloaded ? "Downloaded" : dl?.state === "downloading" ? `Downloading ${Math.round(dl.percent)}%` : "Download"} onClick={() => !downloaded && download([t])}>
                {downloaded ? <CheckCircle2 size={17} /> : dl?.state === "downloading" || dl?.state === "queued" ? <div className="loading-ring" style={{ width: 14, height: 14 }} /> : <Download size={17} />}
              </button>
            )}
          </>
        ) : <div className="dim">Nothing playing</div>}
      </div>

      <div className="transport">
        <div className="btns">
          <button className={`iconbtn sm${shuffle ? " on" : ""}`} title="Shuffle (S)" onClick={toggleShuffle}><Shuffle size={17} /></button>
          <button className="iconbtn" title="Previous (Ctrl+←)" onClick={previous} disabled={!t}><SkipBack size={20} fill="currentColor" /></button>
          <button className="playbtn" title="Play/Pause (Space)" onClick={() => engine.toggle()} disabled={!t}>
            {buffering && playing ? <div className="loading-ring" /> : playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" style={{ marginLeft: 2 }} />}
          </button>
          <button className="iconbtn" title="Next (Ctrl+→)" onClick={() => next()} disabled={!t}><SkipForward size={20} fill="currentColor" /></button>
          <button className={`iconbtn sm${repeat !== "off" ? " on" : ""}`} title={`Repeat: ${repeat} (R)`} onClick={cycleRepeat}>
            {repeat === "one" ? <Repeat1 size={17} /> : <Repeat size={17} />}
          </button>
        </div>
        <div className="seek">
          <span>{fmtTime(scrub ?? position)}</span>
          <Slider value={position} max={dur} time onChange={setScrub} onCommit={(v) => { setScrub(null); engine.seek(v); }} ariaLabel="Seek" />
          <span>{fmtTime(dur)}</span>
        </div>
      </div>

      <div className="extras">
        <button className={`iconbtn sm${settings.autoplay ? " on" : ""}`} title={`Autoplay ${settings.autoplay ? "on" : "off"}`} onClick={() => setSettings({ autoplay: !settings.autoplay })}><InfinityIcon size={17} /></button>
        <button className={`iconbtn sm${settings.speed !== 1 ? " on" : ""}`} title={`Speed ${settings.speed}×`} onClick={speedMenu}><Gauge size={17} /></button>
        <button className={`iconbtn sm${settings.outputDevice ? " on" : ""}`} title="Audio output" onClick={outputMenu}><Speaker size={17} /></button>
        <button className={`iconbtn sm${panel === "lyrics" ? " on" : ""}`} title="Lyrics (L)" onClick={() => useStore.setState((s) => ({ panel: s.panel === "lyrics" ? null : "lyrics" }))}><MicVocal size={17} /></button>
        <button className={`iconbtn sm${panel === "queue" ? " on" : ""}`} title="Queue (Q)" onClick={() => useStore.setState((s) => ({ panel: s.panel === "queue" ? null : "queue" }))}><ListMusic size={17} /></button>
        <button className="iconbtn sm" title="Mini player (Ctrl+Shift+M)" onClick={() => native.toggleMini(true)}><PictureInPicture2 size={17} /></button>
        <button className="iconbtn sm" title="Mute (M)" onClick={() => setSettings({ muted: !settings.muted })}><VolIcon size={17} /></button>
        <div className="vol"><Slider value={settings.muted ? 0 : settings.volume} max={1} onChange={(v) => setSettings({ volume: v, muted: false })} onCommit={(v) => setSettings({ volume: v, muted: false })} ariaLabel="Volume" /></div>
      </div>
    </footer>
  );
}

// ------------------------------------------------------------------ queue
function QueueRow({ t, i, cur, onDragStart, onDrop, dropState }: {
  t: Track & { uid: string }; i: number; cur: boolean; onDragStart: (i: number) => void; onDrop: (i: number, after: boolean) => void; dropState?: "above" | "below";
}) {
  const [over, setOver] = useState<"above" | "below" | null>(null);
  return (
    <div
      className={`qrow${cur ? " cur" : ""}${over ? ` drop-${over}` : ""}${dropState ? "" : ""}`}
      draggable={!cur}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(i)); onDragStart(i); }}
      onDragOver={(e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setOver(e.clientY < r.top + r.height / 2 ? "above" : "below"); }}
      onDragLeave={() => setOver(null)}
      onDrop={(e) => { e.preventDefault(); onDrop(i, over === "below"); setOver(null); }}
      onDoubleClick={() => jumpTo(i)}
      onContextMenu={(e) => trackMenu(e, t)}
    >
      <span className="grip">{!cur && <GripVertical size={14} />}</span>
      <Img src={sizedThumb(t.thumbnail, 88)} />
      <div style={{ minWidth: 0 }} onClick={() => jumpTo(i)}>
        <div className="tt">{t.title}</div>
        <div className="ta">{artistNames(t)}</div>
      </div>
      {!cur ? <button className="iconbtn sm x" title="Remove" onClick={() => removeFromQueue(t.uid)}><X size={15} /></button> : <span className="dur">{fmtTime(t.duration)}</span>}
    </div>
  );
}

function QueueView() {
  const queue = useStore((s) => s.queue);
  const index = useStore((s) => s.index);
  const autoplay = useStore((s) => s.settings.autoplay);
  const fetching = useStore((s) => s.autoplayCtx?.fetching);
  const dragFrom = useRef<number | null>(null);
  const curRef = useRef<HTMLDivElement>(null);
  useEffect(() => { curRef.current?.scrollIntoView({ block: "nearest" }); }, [index]);
  const drop = (to: number, after: boolean) => {
    const from = dragFrom.current;
    if (from == null) return;
    let target = after ? to + 1 : to;
    if (from < target) target--;
    moveInQueue(from, Math.max(0, Math.min(queue.length - 1, target)));
    dragFrom.current = null;
  };
  if (!queue.length) return <div className="empty"><ListMusic size={40} /><div>Your queue is empty.<br />Play something to get started.</div></div>;
  const upcoming = queue.slice(index + 1);
  return (
    <>
      <div className="qlabel">Now playing</div>
      <div ref={curRef}><QueueRow t={queue[index]} i={index} cur onDragStart={() => {}} onDrop={drop} /></div>
      <div className="qlabel">
        <span>Up next · {upcoming.length}</span>
        {upcoming.length > 0 && <button className="iconbtn sm" title="Clear upcoming" onClick={clearUpcoming}><Trash2 size={14} /></button>}
      </div>
      {upcoming.map((t, k) => <QueueRow key={t.uid} t={t} i={index + 1 + k} cur={false} onDragStart={(i) => (dragFrom.current = i)} onDrop={drop} />)}
      {autoplay && <div className="dim" style={{ padding: "12px 10px", fontSize: 12 }}>{fetching ? "Finding more music…" : "Autoplay is on — similar songs will follow."}</div>}
      {index > 0 && (
        <>
          <div className="qlabel">History</div>
          {queue.slice(0, index).map((t, i) => <div key={t.uid} style={{ opacity: 0.55 }}><QueueRow t={t} i={i} cur={false} onDragStart={(x) => (dragFrom.current = x)} onDrop={drop} /></div>)}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ lyrics
function useLyrics(t?: Track) {
  const [state, setState] = useState<{ id?: string; lyrics: Lyrics | null; loading: boolean }>({ lyrics: null, loading: false });
  useEffect(() => {
    if (!t) return setState({ lyrics: null, loading: false });
    let alive = true;
    setState({ id: t.videoId, lyrics: null, loading: true });
    getLyrics(t).then((l) => alive && setState({ id: t.videoId, lyrics: l, loading: false }));
    return () => { alive = false; };
  }, [t?.videoId]);
  return state;
}

export function LyricsView({ big = false, scrollRoot }: { big?: boolean; scrollRoot?: React.RefObject<HTMLElement | null> }) {
  const t = useStore((s) => s.queue[s.index]);
  const { lyrics, loading } = useLyrics(t);
  const containerRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const [userScrolled, setUserScrolled] = useState(0);
  const lines = lyrics?.lines ?? [];

  // rAF loop for smooth karaoke fill without re-rendering every frame
  useEffect(() => {
    if (!lyrics?.synced || !lines.length) return;
    let raf = 0;
    let lastIdx = -2;
    const loop = () => {
      const time = engine.time + 0.15;
      let idx = -1;
      for (let i = 0; i < lines.length; i++) { if (lines[i].time <= time) idx = i; else break; }
      if (idx !== lastIdx) { lastIdx = idx; setActive(idx); }
      const el = containerRef.current?.querySelector<HTMLElement>(".lyric.active");
      if (el && idx >= 0) {
        const L = lines[idx];
        const p = Math.max(0, Math.min(1, (time - L.time) / Math.max(0.5, Math.min(L.end - L.time, 12))));
        const fill = el.querySelector<HTMLElement>(".fill");
        if (fill) fill.style.setProperty("--p", `${(p * 100).toFixed(1)}%`);
        if (L.words) el.querySelectorAll<HTMLElement>(".w").forEach((w, k) => w.classList.toggle("sung", L.words![k].time <= time));
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [lyrics, lines]);

  useEffect(() => {
    if (active < 0 || Date.now() - userScrolled < 3000) return;
    const el = containerRef.current?.querySelector<HTMLElement>(".lyric.active");
    const root = scrollRoot?.current ?? containerRef.current?.parentElement;
    if (el && root) {
      const top = el.offsetTop - root.clientHeight * (big ? 0.38 : 0.3);
      root.scrollTo({ top, behavior: useStore.getState().settings.reduceMotion ? "auto" : "smooth" });
    }
  }, [active, big, scrollRoot, userScrolled]);

  useEffect(() => {
    const root = scrollRoot?.current ?? containerRef.current?.parentElement;
    if (!root) return;
    const onWheel = () => setUserScrolled(Date.now());
    root.addEventListener("wheel", onWheel, { passive: true });
    return () => root.removeEventListener("wheel", onWheel);
  }, [scrollRoot]);

  if (!t) return <div className="empty"><MicVocal size={40} /><div>Play a song to see lyrics.</div></div>;
  if (loading) return <div style={{ padding: 22 }}>{[80, 60, 72, 50, 66].map((w, i) => <div key={i} className="skeleton" style={{ height: 22, width: `${w}%`, margin: "0 0 18px" }} />)}</div>;
  if (!lyrics) return <div className="empty"><MicVocal size={40} /><div>No lyrics found for this song.</div></div>;
  if (!lyrics.synced) return <><div className="lyrics-plain" style={big ? { fontSize: 22, textAlign: "left" } : undefined}>{lyrics.plain}</div><div className="lyrics-src">Source: {lyrics.source}</div></>;

  return (
    <div className={`lyrics${big ? " big" : ""}`} ref={containerRef}>
      {lines.map((l, i) => {
        const cls = i === active ? "active" : i < active ? "past" : "";
        const gap = !l.text;
        return (
          <p key={i} className={`lyric ${cls}${gap ? " gap" : ""}`} onClick={() => engine.seek(l.time)}>
            {gap ? "♪ ♪ ♪" : l.words ? l.words.map((w, k) => <span key={k} className="w">{w.text}</span>) : <span className="fill">{l.text}</span>}
          </p>
        );
      })}
      <div className="lyrics-src" style={{ padding: 0 }}>Synced lyrics: {lyrics.source}</div>
    </div>
  );
}

export function SidePanel() {
  const panel = useStore((s) => s.panel);
  if (!panel) return null;
  const setPanel = (p: "queue" | "lyrics" | null) => useStore.setState({ panel: p });
  return (
    <aside className="panel">
      <div className="panel-head">
        <div className="tabs">
          <button className={panel === "queue" ? "on" : ""} onClick={() => setPanel("queue")}>Queue</button>
          <button className={panel === "lyrics" ? "on" : ""} onClick={() => setPanel("lyrics")}>Lyrics</button>
        </div>
        <button className="iconbtn sm" onClick={() => setPanel(null)}><X size={16} /></button>
      </div>
      <div className="panel-body">{panel === "queue" ? <QueueView /> : <LyricsView />}</div>
    </aside>
  );
}

// ------------------------------------------------------------------ now playing (expanded)
export function NowPlaying() {
  const open = useStore((s) => s.nowPlayingOpen);
  const t = useStore((s) => s.queue[s.index]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const big = useMemo(() => sizedThumb(t?.thumbnail, 1000), [t?.thumbnail]);
  if (!open || !t) return null;
  return (
    <div className="nowplaying" onContextMenu={(e) => trackMenu(e, t)}>
      <div className="backdrop" style={{ backgroundImage: big ? `url("${big}")` : undefined }} />
      <div className="np-art">
        <Img src={big} />
        <div>
          <div className="tt">{t.title}</div>
          <div className="ta"><ArtistLinks artists={t.artists} />{t.album ? ` · ${t.album.name}` : ""}</div>
        </div>
      </div>
      <div className="np-lyrics" ref={scrollRef}><LyricsView big scrollRoot={scrollRef} /></div>
      <button className="iconbtn" style={{ position: "absolute", top: 14, right: 18 }} title="Close (Esc)" onClick={() => useStore.setState({ nowPlayingOpen: false })}><ChevronDown size={22} /></button>
    </div>
  );
}

export const currentTrack = current;
