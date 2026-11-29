// Audio engine: two <audio> elements so the next track can be preloaded (near-gapless) or
// crossfaded with equal-power curves. Owns transport commands and desktop integrations.

import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { isTauri, native, streamUrl } from "../api/ipc";
import { artistNames, watchQueue, rate as rateApi } from "../api/yt";
import { current, peekNextIndex, toast, useStore, withUid, type QTrack } from "./store";

const get = useStore.getState;
const set = useStore.setState;

class Engine {
  els: [HTMLAudioElement, HTMLAudioElement];
  active = 0;
  loadedUid: string | null = null;
  preloadedUid: string | null = null; // on the inactive element
  fading = false;
  fadeGain = [1, 1];
  retried = new Set<string>();
  private lastPos = 0;

  constructor() {
    this.els = [this.make(), this.make()];
  }

  private make() {
    const el = new Audio();
    el.preload = "auto";
    el.crossOrigin = null;
    (el as any).preservesPitch = true;
    el.addEventListener("timeupdate", () => el === this.el && this.onTime());
    el.addEventListener("ended", () => el === this.el && this.onEnded());
    el.addEventListener("playing", () => el === this.el && set({ playing: true, buffering: false }));
    el.addEventListener("pause", () => el === this.el && !this.fading && set({ playing: false }));
    el.addEventListener("waiting", () => el === this.el && set({ buffering: true }));
    el.addEventListener("canplay", () => el === this.el && set({ buffering: false }));
    el.addEventListener("durationchange", () => el === this.el && isFinite(el.duration) && set({ duration: el.duration }));
    el.addEventListener("error", () => el === this.el && this.onError());
    return el;
  }

  get el() { return this.els[this.active]; }
  get other() { return this.els[1 - this.active]; }
  get time() { return this.el.currentTime || 0; }

  applyVolume() {
    const { volume, muted } = get().settings;
    const base = muted ? 0 : volume * volume; // perceptual curve
    this.els.forEach((e, i) => (e.volume = Math.max(0, Math.min(1, base * this.fadeGain[i]))));
  }
  applyRate() {
    const r = get().settings.speed;
    this.els.forEach((e) => { e.playbackRate = r; e.defaultPlaybackRate = r; });
  }
  async applySink() {
    const id = get().settings.outputDevice || "";
    for (const e of this.els) {
      try { if ((e as any).setSinkId) await (e as any).setSinkId(id); } catch (err) { console.warn("setSinkId", err); }
    }
  }

  load(track: QTrack, autoplay: boolean, startAt = 0) {
    this.cancelFade();
    this.loadedUid = track.uid;
    if (this.preloadedUid === track.uid) {
      this.el.pause();
      this.active = 1 - this.active;
    } else {
      this.el.src = streamUrl(track.videoId);
    }
    this.preloadedUid = null;
    this.other.pause();
    this.other.removeAttribute("src");
    this.fadeGain = [1, 1];
    this.applyVolume();
    this.applyRate();
    if (startAt > 0) {
      const el = this.el;
      const seek = () => { el.currentTime = startAt; el.removeEventListener("loadedmetadata", seek); };
      el.addEventListener("loadedmetadata", seek);
    } else if (this.el.currentTime > 0) this.el.currentTime = 0;
    set({ position: startAt, duration: track.duration ?? 0, buffering: autoplay });
    if (autoplay) this.el.play().catch(() => set({ playing: false, buffering: false }));
    else set({ playing: false });
  }

  play() {
    const t = current();
    if (!t) return;
    if (this.loadedUid !== t.uid) return this.load(t, true, get().position);
    this.el.play().catch(() => {});
  }
  pause() { this.el.pause(); if (this.fading) this.finishFade(); }
  toggle() { this.el.paused ? this.play() : this.pause(); }
  seek(t: number) {
    const d = isFinite(this.el.duration) ? this.el.duration : get().duration;
    this.el.currentTime = Math.max(0, Math.min(t, d ? d - 0.25 : t));
    set({ position: this.el.currentTime });
    pushNowPlaying();
  }

  private onTime() {
    const el = this.el;
    const t = el.currentTime;
    if (Math.abs(t - this.lastPos) >= 0.25) { this.lastPos = t; set({ position: t }); }
    const d = el.duration;
    if (!isFinite(d) || d <= 0) return;
    const remaining = d - t;
    const ni = peekNextIndex(true);
    const next = ni >= 0 ? get().queue[ni] : undefined;
    if (!next || next.uid === this.loadedUid) return;
    // warm stream URL resolution well ahead of time
    if (t > 1.5) prefetchUpcoming();
    const cf = get().settings.crossfade;
    if (cf > 0 && !this.fading && remaining <= cf && d > cf * 2.5 && !el.paused) this.startFade(next, cf);
    else if (remaining <= 20 && this.preloadedUid !== next.uid && !this.fading) {
      this.preloadedUid = next.uid;
      this.other.src = streamUrl(next.videoId);
      this.other.load();
    }
  }

  private fadeRaf = 0;
  private fadeFrom = -1;
  private startFade(next: QTrack, seconds: number) {
    const from = this.active;
    const to = 1 - from;
    if (this.preloadedUid !== next.uid) this.els[to].src = streamUrl(next.videoId);
    this.preloadedUid = null;
    this.fading = true;
    this.fadeFrom = from;
    this.fadeGain[to] = 0;
    this.applyVolume();
    this.applyRate();
    this.els[to].currentTime = 0;
    this.els[to].play().catch(() => {});
    this.active = to;
    this.loadedUid = next.uid;
    advanceTo(peekNextIndex(true), true);
    const start = performance.now();
    const ms = seconds * 1000;
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      this.fadeGain[to] = Math.sin((p * Math.PI) / 2);
      this.fadeGain[from] = Math.cos((p * Math.PI) / 2);
      this.applyVolume();
      if (p < 1 && this.fading) this.fadeRaf = requestAnimationFrame(step);
      else this.finishFade();
    };
    this.fadeRaf = requestAnimationFrame(step);
  }
  private finishFade() {
    cancelAnimationFrame(this.fadeRaf);
    if (this.fadeFrom >= 0) {
      const old = this.els[this.fadeFrom];
      old.pause();
      old.removeAttribute("src");
      old.load();
    }
    this.fadeFrom = -1;
    this.fading = false;
    this.fadeGain = [1, 1];
    this.applyVolume();
  }
  private cancelFade() { if (this.fading) this.finishFade(); }

  private onEnded() {
    if (get().repeat === "one") { this.el.currentTime = 0; this.el.play(); return; }
    next(true);
  }

  private onError() {
    const t = current();
    if (!t) return;
    const code = this.el.error?.code;
    if (!this.retried.has(t.uid)) {
      this.retried.add(t.uid);
      const pos = this.el.currentTime || get().position;
      setTimeout(() => { this.el.src = streamUrl(t.videoId) + `?retry=${Date.now()}`; this.el.currentTime = pos; this.el.play().catch(() => {}); }, 400);
      return;
    }
    set({ playing: false, buffering: false });
    native.streamError(t.videoId).then((reason) => {
      if (current()?.uid !== t.uid) return;
      toast(`Couldn't play "${t.title}" — ${reason ?? `playback error${code ? ` ${code}` : ""}`} Skipping…`, "error");
      setTimeout(() => current()?.uid === t.uid && next(true), 2500);
    });
  }
}

export const engine = new Engine();

// ------------------------------------------------------------------ prefetching
// Finding a song's audio stream takes a few seconds, so we do it before it's needed.
const prefetched = new Set<string>();
function prefetchId(id: string) {
  if (prefetched.has(id) || get().downloaded.has(id)) return;
  prefetched.add(id);
  native.prefetch(id);
}
export function prefetchUpcoming() {
  const { queue, index } = get();
  for (const t of queue.slice(index + 1, index + 3)) if (!t.local) prefetchId(t.videoId);
}
let hoverTimer: number | undefined;
let hoverBusy = false;
/** Start resolving a song the user is pointing at, so a click plays almost instantly. */
export function prefetchOnHover(id: string | null) {
  clearTimeout(hoverTimer);
  if (!id || prefetched.has(id) || hoverBusy) return;
  hoverTimer = window.setTimeout(() => {
    if (prefetched.has(id) || get().downloaded.has(id)) return;
    prefetched.add(id);
    hoverBusy = true;
    native.prefetch(id).finally(() => (hoverBusy = false));
  }, 350);
}

// ------------------------------------------------------------------ transport
/** Commit a new index. `silent` = engine already switched audio (crossfade/preload). */
function advanceTo(i: number, silent: boolean) {
  if (i < 0) return;
  const t = get().queue[i];
  if (silent && t) engine.loadedUid = t.uid;
  set({ index: i, position: 0 });
}

export async function next(auto = false) {
  let i = peekNextIndex(false);
  if (i < 0 && get().settings.autoplay) {
    await extendAutoplay(true);
    i = peekNextIndex(false);
  }
  if (i < 0) {
    if (auto) { engine.pause(); set({ playing: false, position: 0 }); engine.seek(0); }
    return;
  }
  const t = get().queue[i];
  if (auto && engine.preloadedUid === t.uid) {
    engine.load(t, true);
    advanceTo(i, true);
  } else advanceTo(i, false);
}

export function previous() {
  if (engine.time > 3) return engine.seek(0);
  const { index, queue, repeat } = get();
  if (index > 0) advanceTo(index - 1, false);
  else if (repeat === "all" && queue.length) advanceTo(queue.length - 1, false);
  else engine.seek(0);
}

/** Autoplay: append radio recommendations seeded from the last track in the queue. */
export async function extendAutoplay(force = false) {
  const st = get();
  if (!st.settings.autoplay || !st.queue.length || st.autoplayCtx?.fetching) return;
  if (!force && st.queue.length - st.index > 3) return;
  const seed = st.queue[st.queue.length - 1];
  if (seed.local) return;
  set({ autoplayCtx: { seed: seed.videoId, fetching: true } });
  try {
    const w = await watchQueue({ videoId: seed.videoId, radio: true });
    const have = new Set(get().queue.map((t) => t.videoId));
    const add = w.tracks.filter((t) => !have.has(t.videoId)).slice(0, 25).map(withUid);
    if (add.length) set((s) => ({ queue: [...s.queue, ...add], original: s.original ? [...s.original, ...add] : null }));
  } catch (e) {
    console.warn("autoplay", e);
  } finally {
    set((s) => ({ autoplayCtx: s.autoplayCtx ? { ...s.autoplayCtx, fetching: false } : null }));
  }
}

export async function startRadio(track: { videoId: string } & Partial<QTrack>) {
  try {
    const w = await watchQueue({ videoId: track.videoId, radio: true });
    const tracks = w.tracks.length ? w.tracks : [track as any];
    if (tracks[0].videoId !== track.videoId && track.title) tracks.unshift(track as any);
    set({ shuffle: false, original: null, queue: tracks.map(withUid), index: 0, position: 0 });
  } catch (e) {
    toast(`Couldn't start radio: ${e}`, "error");
  }
}

export async function playPlaylistId(playlistId: string, shuffle = false) {
  try {
    const w = await watchQueue({ playlistId, params: shuffle ? "wAEB8gECKAE%3D" : undefined });
    if (!w.tracks.length) throw new Error("empty");
    set({ shuffle: false, original: null, queue: w.tracks.map(withUid), index: 0, position: 0 });
  } catch (e) {
    toast(`Couldn't play: ${e}`, "error");
  }
}

export async function setLike(videoId: string, status: "LIKE" | "DISLIKE" | "INDIFFERENT") {
  if (!get().loggedIn) return toast("Sign in to like songs", "error");
  const prev = get().likeStatus[videoId];
  set((s) => ({ likeStatus: { ...s.likeStatus, [videoId]: status } }));
  try { await rateApi(videoId, status); }
  catch (e) { set((s) => ({ likeStatus: { ...s.likeStatus, [videoId]: prev ?? "INDIFFERENT" } })); toast(`Couldn't update like: ${e}`, "error"); }
}

// ------------------------------------------------------------------ desktop integration
let npTimer: number | undefined;
export function pushNowPlaying() {
  clearTimeout(npTimer);
  npTimer = window.setTimeout(() => {
    const t = current();
    const s = get();
    native.nowPlaying({
      id: t?.videoId ?? "", title: t?.title ?? "", artist: t ? artistNames(t) : "", album: t?.album?.name,
      thumbnail: t?.thumbnail?.startsWith("http") ? t.thumbnail : undefined,
      duration: s.duration || t?.duration || 0, position: engine.time, playing: s.playing,
    });
  }, 150);
}

async function notifyTrack(t: QTrack) {
  if (!get().settings.notifications || !isTauri) return;
  try {
    if (await getCurrentWindow().isFocused()) return;
    let ok = await isPermissionGranted();
    if (!ok) ok = (await requestPermission()) === "granted";
    if (ok) sendNotification({ title: t.title, body: `${artistNames(t)}${t.album ? ` — ${t.album.name}` : ""}` });
  } catch { /* ignore */ }
}

function miniState() {
  const s = get();
  const t = current();
  return {
    track: t ? { videoId: t.videoId, title: t.title, artist: artistNames(t), thumbnail: t.thumbnail, local: t.local } : null,
    playing: s.playing, position: engine.time, duration: s.duration, theme: s.settings.theme,
    like: t ? s.likeStatus[t.videoId] ?? t.likeStatus : undefined, repeat: s.repeat, shuffle: s.shuffle,
  };
}

export function runCommand(cmd: string, value?: number | null) {
  switch (cmd) {
    case "play": return engine.play();
    case "pause": return engine.pause();
    case "toggle": return engine.toggle();
    case "next": return next();
    case "previous": return previous();
    case "seek": return value != null && engine.seek(value);
    case "seekBy": return value != null && engine.seek(engine.time + value);
    case "volume": return value != null && useStore.setState((s) => ({ settings: { ...s.settings, volume: Math.sqrt(Math.max(0, Math.min(1, value))) } }));
    case "like": { const t = current(); if (t) setLike(t.videoId, (get().likeStatus[t.videoId] ?? t.likeStatus) === "LIKE" ? "INDIFFERENT" : "LIKE"); return; }
  }
}

/** Wire the engine to the store and the OS. Call once from the main window. */
let engineInit = false;
export function initEngine() {
  if (engineInit) return;
  engineInit = true;
  engine.applyVolume();
  engine.applyRate();
  engine.applySink();

  useStore.subscribe((s, p) => {
    const t = s.queue[s.index];
    const pt = p.queue[p.index];
    if (t?.uid !== pt?.uid || (t && engine.loadedUid !== t.uid && s.index !== p.index)) {
      if (t && engine.loadedUid !== t.uid) engine.load(t, true);
      if (t) {
        notifyTrack(t);
        if (s.likeStatus[t.videoId] == null && t.likeStatus) set((st) => ({ likeStatus: { ...st.likeStatus, [t.videoId]: t.likeStatus! } }));
        extendAutoplay();
        setTimeout(prefetchUpcoming, 1500);
      }
      if (!t) { engine.pause(); engine.el.removeAttribute("src"); engine.loadedUid = null; }
      pushNowPlaying();
    }
    if (s.queue !== p.queue && t && s.queue.length - s.index <= 2) extendAutoplay();
    if (s.playing !== p.playing) pushNowPlaying();
    const a = s.settings, b = p.settings;
    if (a.volume !== b.volume || a.muted !== b.muted) engine.applyVolume();
    if (a.speed !== b.speed) engine.applyRate();
    if (a.outputDevice !== b.outputDevice) engine.applySink();
  });

  if (!isTauri) return;
  listen<{ cmd: string; value?: number | null }>("player:command", (e) => runCommand(e.payload.cmd, e.payload.value));
  listen("mini:hello", () => emit("player:state", miniState()));
  let last = 0;
  useStore.subscribe((s, p) => {
    const now = Date.now();
    const important = s.index !== p.index || s.playing !== p.playing || s.settings.theme !== p.settings.theme || s.likeStatus !== p.likeStatus || s.queue !== p.queue;
    if (important || now - last > 900) { last = now; emit("player:state", miniState()); }
  });
  // Minimize → mini player (optional)
  const win = getCurrentWindow();
  win.onResized(async () => {
    if (get().settings.miniOnMinimize && (await win.isMinimized()) && current()) native.toggleMini(true);
  });
}
