// Lyrics: synced (LRC, optionally word-timed "enhanced LRC") from LRCLIB at runtime,
// falling back to YouTube Music's own (unsynced) lyrics tab.

import { native } from "./ipc";
import { Track, artistNames, ytLyrics, watchQueue } from "./yt";

export interface LyricWord { time: number; text: string }
export interface LyricLine { time: number; end: number; text: string; words?: LyricWord[] }
export interface Lyrics { synced: boolean; lines: LyricLine[]; plain?: string; source: string }

const TS = /\[(\d{1,2}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
const WORD = /<(\d{1,2}):(\d{1,2}(?:[.:]\d{1,3})?)>/g;
const toSec = (m: string, s: string) => Number(m) * 60 + Number(s.replace(":", "."));

export function parseLrc(lrc: string, duration?: number): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(TS)];
    if (!stamps.length) continue;
    const body = raw.replace(TS, "").trim();
    let words: LyricWord[] | undefined;
    if (WORD.test(body)) {
      WORD.lastIndex = 0;
      words = [];
      const parts = body.split(WORD); // [pre, m, s, text, m, s, text...]
      for (let i = 1; i + 2 < parts.length; i += 3) {
        const text = parts[i + 2];
        if (text) words.push({ time: toSec(parts[i], parts[i + 1]), text });
      }
    }
    const text = body.replace(WORD, "").replace(/\s+/g, " ").trim();
    for (const st of stamps) lines.push({ time: toSec(st[1], st[2]), end: 0, text, words });
  }
  lines.sort((a, b) => a.time - b.time);
  for (let i = 0; i < lines.length; i++) {
    lines[i].end = i + 1 < lines.length ? lines[i + 1].time : Math.max(lines[i].time + 5, duration ?? 0);
  }
  return lines;
}

const cache = new Map<string, Lyrics | null>();

/** Strip "(Official Video)", "[Remastered]", "- Topic" etc. to improve matching. */
const clean = (s: string) => s.replace(/\s*[([](official|lyric|audio|video|visualizer|remaster|hd|4k|mv)[^)\]]*[)\]]/gi, "").replace(/\s+-\s+Topic$/i, "").trim();

export async function getLyrics(track: Track): Promise<Lyrics | null> {
  if (cache.has(track.videoId)) return cache.get(track.videoId)!;
  let result: Lyrics | null = null;
  try {
    const artist = track.artists[0]?.name ?? artistNames(track);
    const r = await native.lyrics(clean(track.title), clean(artist), track.album?.name, track.duration);
    if (r?.syncedLyrics) {
      result = { synced: true, lines: parseLrc(r.syncedLyrics, track.duration), source: "LRCLIB" };
    } else if (r?.plainLyrics) {
      result = { synced: false, lines: [], plain: r.plainLyrics, source: "LRCLIB" };
    }
    if (r?.instrumental && !result) result = { synced: false, lines: [], plain: "♪ Instrumental ♪", source: "LRCLIB" };
  } catch { /* offline or not found */ }
  if (!result && !track.local) {
    try {
      const w = await watchQueue({ videoId: track.videoId });
      if (w.lyricsId) {
        const y = await ytLyrics(w.lyricsId);
        if (y?.text) result = { synced: false, lines: [], plain: y.text, source: y.source ?? "YouTube Music" };
      }
    } catch { /* ignore */ }
  }
  cache.set(track.videoId, result);
  return result;
}
