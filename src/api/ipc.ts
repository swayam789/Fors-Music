import { invoke, convertFileSrc } from "@tauri-apps/api/core";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function ytApi<T = any>(endpoint: string, body: object = {}, query?: string): Promise<T> {
  return invoke<T>("yt_api", { endpoint, body, query: query ?? null });
}

export const streamUrl = (videoId: string) => convertFileSrc(`stream/${videoId}`, "ytm");
export const localThumbUrl = (videoId: string) => convertFileSrc(`thumb/${videoId}`, "ytm");

export interface NativeSettings {
  closeToTray: boolean;
  discordEnabled: boolean;
  discordClientId: string;
  streamWithAccount: boolean;
  downloadDir: string | null;
  hl: string;
  gl: string;
}

export interface ToolsStatus {
  ytdlp: string | null;
  ytdlpVersion: string | null;
  deno: string | null;
  managed: boolean;
}

export interface DownloadEntry {
  id: string;
  title: string;
  artist: string;
  artistId?: string | null;
  album?: string | null;
  albumId?: string | null;
  duration?: number | null;
  thumbnail?: string | null;
  file: string;
  thumbFile?: string | null;
  size: number;
  added: number;
}

export interface TrackMeta {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  duration?: number;
  thumbnail?: string;
}

export const native = {
  getSettings: () => invoke<NativeSettings>("get_native_settings"),
  setSettings: (settings: NativeSettings) => invoke("set_native_settings", { settings }),
  authStatus: () => invoke<{ loggedIn: boolean }>("auth_status"),
  login: () => invoke("auth_login"),
  logout: () => invoke("auth_logout"),
  setCookies: (header: string) => invoke("auth_set_cookies", { header }),
  toolsStatus: () => invoke<ToolsStatus>("tools_status"),
  toolsInstall: () => invoke("tools_install"),
  toolsUpdate: () => invoke<string>("tools_update"),
  prefetch: (id: string) => invoke("prefetch_stream", { id }).catch(() => {}),
  streamError: (id: string) => invoke<string | null>("stream_error", { id }).catch(() => null),
  download: (tracks: TrackMeta[]) => invoke("download_tracks", { tracks }),
  downloads: () => invoke<DownloadEntry[]>("downloads_list"),
  deleteDownload: (id: string) => invoke("download_delete", { id }),
  downloadsDir: () => invoke<string>("downloads_dir"),
  lyrics: (title: string, artist: string, album?: string, duration?: number) =>
    invoke<any>("lyrics_lrclib", { title, artist, album: album ?? null, duration: duration ?? null }),
  nowPlaying: (np: {
    id: string; title: string; artist: string; album?: string; thumbnail?: string;
    duration: number; position: number; playing: boolean;
  }) => invoke("update_now_playing", { np }).catch(() => {}),
  toggleMini: (hideMain = false) => invoke<boolean>("toggle_mini_player", { hideMain }),
  showMain: () => invoke("show_main_window"),
  quit: () => invoke("quit_app"),
};
