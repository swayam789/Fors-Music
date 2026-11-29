import { create } from "zustand";
import type { Track } from "../api/yt";

export type Repeat = "off" | "all" | "one";
export type ThemeId = "midnight" | "aurora" | "sunset" | "oled" | "paper" | "dynamic";
export interface QTrack extends Track { uid: string }
export type Route =
  | { name: "home" } | { name: "explore" } | { name: "search"; q: string }
  | { name: "browse"; id: string; params?: string } | { name: "library"; tab?: string }
  | { name: "downloads" } | { name: "settings" };

export interface Settings {
  theme: ThemeId;
  crossfade: number;       // seconds, 0 = off
  autoplay: boolean;
  notifications: boolean;
  speed: number;
  outputDevice: string;    // "" = system default
  volume: number;          // 0..1
  muted: boolean;
  miniOnMinimize: boolean;
  reduceMotion: boolean;
}

export interface DownloadState { state: "queued" | "downloading" | "done" | "error" | "removed"; percent: number; error?: string }
export interface Toast { id: number; text: string; kind?: "info" | "error" }
export interface Account { name: string; avatar?: string; handle?: string }

interface State {
  queue: QTrack[];
  original: QTrack[] | null;   // pre-shuffle order
  index: number;
  shuffle: boolean;
  repeat: Repeat;
  playing: boolean;
  buffering: boolean;
  position: number;
  duration: number;
  likeStatus: Record<string, string>;
  settings: Settings;
  route: Route;
  back: Route[];
  forward: Route[];
  panel: "queue" | "lyrics" | null;
  nowPlayingOpen: boolean;
  downloads: Record<string, DownloadState>;
  downloaded: Set<string>;
  loggedIn: boolean;
  account: Account | null;
  toasts: Toast[];
  toolsReady: boolean | null;
  toolsProgress: { tool: string; received: number; total: number } | null;
  autoplayCtx: { seed: string; fetching: boolean } | null;
}

const SETTINGS_KEY = "fors.settings";
const QUEUE_KEY = "fors.queue";

const defaultSettings: Settings = {
  theme: "midnight", crossfade: 0, autoplay: true, notifications: true, speed: 1,
  outputDevice: "", volume: 0.8, muted: false, miniOnMinimize: false, reduceMotion: false,
};

function loadJSON<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? { ...fallback, ...JSON.parse(v) } : fallback; } catch { return fallback; }
}

let uidCounter = 0;
export const withUid = (t: Track): QTrack => ({ ...t, uid: `${t.videoId}:${Date.now().toString(36)}:${uidCounter++}` });

const savedQueue = loadJSON<{ queue: QTrack[]; index: number; position: number; shuffle: boolean; repeat: Repeat }>(QUEUE_KEY, { queue: [], index: 0, position: 0, shuffle: false, repeat: "off" });

export const useStore = create<State>(() => ({
  queue: savedQueue.queue,
  original: null,
  index: Math.min(savedQueue.index, Math.max(0, savedQueue.queue.length - 1)),
  shuffle: savedQueue.shuffle,
  repeat: savedQueue.repeat,
  playing: false,
  buffering: false,
  position: savedQueue.position || 0,
  duration: savedQueue.queue[savedQueue.index]?.duration ?? 0,
  likeStatus: {},
  settings: loadJSON(SETTINGS_KEY, defaultSettings),
  route: { name: "home" },
  back: [],
  forward: [],
  panel: null,
  nowPlayingOpen: false,
  downloads: {},
  downloaded: new Set(),
  loggedIn: false,
  account: null,
  toasts: [],
  toolsReady: null,
  toolsProgress: null,
  autoplayCtx: null,
}));

const set = useStore.setState;
const get = useStore.getState;

// persistence (debounced)
let saveTimer: number | undefined;
useStore.subscribe((s, prev) => {
  if (s.settings !== prev.settings) localStorage.setItem(SETTINGS_KEY, JSON.stringify(s.settings));
  if (s.queue !== prev.queue || s.index !== prev.index || s.shuffle !== prev.shuffle || s.repeat !== prev.repeat || Math.abs(s.position - prev.position) > 5) {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      const st = get();
      const queue = st.queue.slice(0, 2000);
      localStorage.setItem(QUEUE_KEY, JSON.stringify({ queue, index: st.index, position: st.position, shuffle: st.shuffle, repeat: st.repeat }));
    }, 800);
  }
});

export const current = (): QTrack | undefined => get().queue[get().index];

export function setSettings(patch: Partial<Settings>) {
  set((s) => ({ settings: { ...s.settings, ...patch } }));
}

let toastId = 0;
export function toast(text: string, kind: Toast["kind"] = "info") {
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind }] }));
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === "error" ? 6000 : 3200);
}

// ------------------------------------------------------------------ navigation
export function navigate(route: Route) {
  set((s) => ({ back: [...s.back.slice(-50), s.route], forward: [], route, nowPlayingOpen: false }));
}
export function goBack() {
  const { back, route } = get();
  if (!back.length) return;
  set((s) => ({ route: back[back.length - 1], back: back.slice(0, -1), forward: [route, ...s.forward] }));
}
export function goForward() {
  const { forward, route } = get();
  if (!forward.length) return;
  set((s) => ({ route: forward[0], forward: forward.slice(1), back: [...s.back, route] }));
}

// ------------------------------------------------------------------ queue ops
function shuffled<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function playTracks(tracks: Track[], start = 0, opts: { shuffle?: boolean } = {}) {
  if (!tracks.length) return;
  let queue = tracks.map(withUid);
  let index = Math.max(0, Math.min(start, queue.length - 1));
  const shuffle = opts.shuffle ?? get().shuffle;
  let original: QTrack[] | null = null;
  if (shuffle) {
    original = queue;
    const first = opts.shuffle && start === 0 ? queue[Math.floor(Math.random() * queue.length)] : queue[index];
    queue = [first, ...shuffled(queue.filter((t) => t !== first))];
    index = 0;
  }
  set({ queue, index, original, shuffle, position: 0, autoplayCtx: { seed: queue[queue.length - 1].videoId, fetching: false } });
}

export function playNext(tracks: Track[]) {
  const q = tracks.map(withUid);
  set((s) => {
    if (!s.queue.length) return { queue: q, index: 0 };
    const queue = [...s.queue.slice(0, s.index + 1), ...q, ...s.queue.slice(s.index + 1)];
    return { queue, original: s.original ? [...s.original, ...q] : null };
  });
}

export function addToQueue(tracks: Track[]) {
  const q = tracks.map(withUid);
  set((s) => ({ queue: [...s.queue, ...q], original: s.original ? [...s.original, ...q] : null, index: s.queue.length ? s.index : 0 }));
}

export function removeFromQueue(uid: string) {
  set((s) => {
    const i = s.queue.findIndex((t) => t.uid === uid);
    if (i < 0 || i === s.index) return {};
    const queue = s.queue.filter((t) => t.uid !== uid);
    return { queue, index: i < s.index ? s.index - 1 : s.index, original: s.original?.filter((t) => t.uid !== uid) ?? null };
  });
}

export function moveInQueue(from: number, to: number) {
  set((s) => {
    if (from === to || from < 0 || to < 0 || from >= s.queue.length || to >= s.queue.length) return {};
    const queue = s.queue.slice();
    const [m] = queue.splice(from, 1);
    queue.splice(to, 0, m);
    let index = s.index;
    if (from === s.index) index = to;
    else if (from < s.index && to >= s.index) index--;
    else if (from > s.index && to <= s.index) index++;
    return { queue, index };
  });
}

export function clearUpcoming() {
  set((s) => ({ queue: s.queue.slice(0, s.index + 1), original: null }));
}

export function jumpTo(index: number) {
  set((s) => (index >= 0 && index < s.queue.length ? { index, position: 0 } : {}));
}

export function toggleShuffle() {
  set((s) => {
    if (!s.shuffle) {
      const cur = s.queue[s.index];
      const rest = s.queue.filter((_, i) => i !== s.index);
      return { shuffle: true, original: s.queue, queue: cur ? [cur, ...shuffled(rest)] : shuffled(rest), index: 0 };
    }
    const cur = s.queue[s.index];
    const orig = s.original ?? s.queue;
    // keep anything added while shuffled
    const extra = s.queue.filter((t) => !orig.includes(t));
    const queue = [...orig.filter((t) => s.queue.includes(t)), ...extra];
    return { shuffle: false, original: null, queue, index: Math.max(0, queue.indexOf(cur)) };
  });
}

export function cycleRepeat() {
  set((s) => ({ repeat: s.repeat === "off" ? "all" : s.repeat === "all" ? "one" : "off" }));
}

/** Index that playback would move to after the current track ends, or -1. */
export function peekNextIndex(auto: boolean): number {
  const { index, queue, repeat } = get();
  if (auto && repeat === "one") return index;
  if (index + 1 < queue.length) return index + 1;
  if (repeat === "all" && queue.length) return 0;
  return -1;
}
