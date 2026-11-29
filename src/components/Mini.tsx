import { useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Heart, Maximize2, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { fmtTime, sizedThumb } from "../api/yt";
import { native } from "../api/ipc";
import { Img, Slider } from "./ui";

interface MiniState {
  track: { videoId: string; title: string; artist: string; thumbnail?: string } | null;
  playing: boolean; position: number; duration: number; theme: string; like?: string;
}

const send = (cmd: string, value?: number) => emit("player:command", { cmd, value: value ?? null });

/** The always-on-top mini player window. All state comes from the main window over events. */
export function MiniPlayer() {
  const [s, setS] = useState<MiniState | null>(null);
  const [pos, setPos] = useState(0);
  useEffect(() => {
    const un = listen<MiniState>("player:state", (e) => { setS(e.payload); setPos(e.payload.position); document.documentElement.dataset.theme = e.payload.theme; });
    emit("mini:hello");
    return () => { un.then((f) => f()); };
  }, []);
  // interpolate progress between state pushes
  useEffect(() => {
    if (!s?.playing) return;
    const id = setInterval(() => setPos((p) => Math.min(s.duration || p + 1, p + 0.25)), 250);
    return () => clearInterval(id);
  }, [s?.playing, s?.duration]);
  const t = s?.track;
  const art = sizedThumb(t?.thumbnail, 300);
  return (
    <div className="mini" data-tauri-drag-region>
      <div className="bg" style={{ backgroundImage: art ? `url("${art}")` : undefined }} />
      <Img src={art} className="art" />
      <div className="body" data-tauri-drag-region>
        <div className="top" data-tauri-drag-region>
          <div className="info" data-tauri-drag-region>
            <div className="tt" data-tauri-drag-region>{t?.title ?? "Nothing playing"}</div>
            <div className="ta" data-tauri-drag-region>{t?.artist ?? "Fors Music"}</div>
          </div>
          <button className="iconbtn sm" title="Open Fors Music" onClick={() => native.toggleMini()}><Maximize2 size={14} /></button>
          <button className="iconbtn sm" title="Close" onClick={() => getCurrentWindow().close()}><X size={15} /></button>
        </div>
        <div className="ctrls">
          <button className={`iconbtn sm${s?.like === "LIKE" ? " on" : ""}`} onClick={() => send("like")} title="Like"><Heart size={15} fill={s?.like === "LIKE" ? "currentColor" : "none"} /></button>
          <button className="iconbtn sm" onClick={() => send("previous")}><SkipBack size={17} fill="currentColor" /></button>
          <button className="playbtn" onClick={() => send("toggle")}>{s?.playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" style={{ marginLeft: 2 }} />}</button>
          <button className="iconbtn sm" onClick={() => send("next")}><SkipForward size={17} fill="currentColor" /></button>
          <span style={{ width: 28 }} />
        </div>
        <div className="seek">
          <span>{fmtTime(pos)}</span>
          <Slider value={pos} max={s?.duration || 0} time onCommit={(v) => { setPos(v); send("seek", v); }} />
          <span>{fmtTime(s?.duration)}</span>
        </div>
      </div>
    </div>
  );
}
