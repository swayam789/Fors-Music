# Fors Music

Fors Music is a fast, native-feeling desktop player for YouTube Music, built with **Tauri 2** (a Rust core with a WebView2 UI).
The installer is small and the app opens quickly. It has its own interface; it doesn't wrap music.youtube.com.

> An unofficial client, not affiliated with or endorsed by Google or YouTube.

## Features

- **Browse & search:** Home, Explore, search with suggestions and filters (songs, videos, albums, artists, playlists), plus album, artist and playlist pages with infinite scroll
- **Library:** liked songs, playlists, albums, artists, subscriptions and history. You can like songs, save albums and playlists, subscribe to artists, create and delete playlists, and add or remove tracks.
- **Playback:** a persistent queue you reorder by dragging (it survives restarts), play next, add to queue, shuffle, repeat (off/all/one), radio, autoplay, crossfade (0–12 s, equal-power) and near-gapless preloading. Also volume, playback speed (pitch preserved) and audio output device selection.
- **Lyrics:** synced, karaoke-style lyrics from LRCLIB, including word-level timing when it's available. Falls back to YouTube Music's own lyrics. You can click a line to seek to it, and there's a full-screen Now Playing view.
- **Offline:** download songs, albums or playlists in their original audio format (no re-encoding). They play offline, and you can choose the download folder.
- **Desktop integration:** media keys and the Windows media overlay (SMTC), a tray icon with controls, close-to-tray, track-change notifications, Discord Rich Presence, a mini player that stays on top, single-instance, and remembered window position.
- **Themes:** Midnight, Aurora, Sunset, OLED Black, Paper (light) and Dynamic, which takes its colors from the album art.

## Keyboard shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| Space | Play / pause | Ctrl + → / ← | Next / previous |
| → / ← | Seek ±5 s | ↑ / ↓ | Volume |
| M / S / R | Mute / shuffle / repeat | L / Q / F | Lyrics / queue / Now Playing |
| Ctrl + K | Search | Ctrl + Shift + M | Mini player |
| Ctrl + L | Like | Alt + ← / → | Back / forward |

## Build on Windows

Prerequisites: [Node 20+](https://nodejs.org), [Rust](https://rustup.rs) (MSVC toolchain), and the Visual Studio C++ Build Tools. WebView2 is already present on Windows 10/11.
```powershell
winget install Git.Git
winget install OpenJS.NodeJS.LTS
winget install Rustlang.Rustup
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```
```powershell
npm install
npm run tauri dev      # run in development
npm run tauri build    # installers in src-tauri\target\release\bundle\{nsis,msi}
```

Alternatively, push a `v*` tag (or run the workflow manually) and GitHub Actions builds the installers using `.github/workflows/build.yml`.

## First run

1. **Audio engine:** on first launch Fors Music downloads **yt-dlp** and **Deno** (about 45 MB) into `%APPDATA%\app.forsmusic.player\bin`. Since late 2025, yt-dlp needs a JavaScript runtime for YouTube. yt-dlp updates itself every couple of days, and you can also update it from *Settings → Audio engine*. If you already have both on your `PATH`, those copies are used instead.
2. **Sign in (optional):** click *Sign in* and log in to Google in the window that opens. Fors Music reads the music.youtube.com session cookies and stores them locally in `auth.json`. If Google refuses to sign in inside an embedded window, use *Paste cookies instead*: copy the `cookie` request header from your browser's dev tools while you're on music.youtube.com.
3. **Discord (optional):** create a free application at <https://discord.com/developers/applications>. Name it what you want shown, e.g. "YouTube Music", then paste its Application ID into *Settings → Desktop*.

## Architecture

```
src/                     React + TypeScript UI (Vite)
  api/yt.ts              InnerTube client + resilient parsers (walks renderers by name)
  api/lyrics.ts          LRCLIB / enhanced-LRC parser, YTM fallback
  player/engine.ts       dual <audio> engine: preload, crossfade, transport, OS integration
  player/store.ts        zustand store: queue, shuffle/repeat, settings, navigation
  components/, pages/    UI
src-tauri/src/
  api.rs                 signed InnerTube requests (SAPISIDHASH auth)
  auth.rs                Google sign-in window + cookie capture
  stream.rs              ytm:// protocol — Range-aware audio proxy / local file server
  tools.rs               yt-dlp + Deno install, auto-update, invocation
  downloads.rs           offline downloads + index
  desktop.rs             SMTC/media keys (souvlaki), Discord RPC, tray
```

How audio works: the `<audio>` element requests `ytm://stream/<videoId>`. The Rust handler serves a local download if there is one. Otherwise it resolves the stream with yt-dlp (cached until the URL expires) and proxies small byte ranges from Google's servers with the headers yt-dlp specifies, which avoids throttling. The next track is resolved ahead of time so transitions are instant.

Tests: `npm test` runs the parser and LRC tests; `cargo test` runs the Rust tests.

## Notes

- Playback depends on yt-dlp keeping up with changes on YouTube's side. If songs stop playing, run *Update now* in Settings first.
- To list output devices by name, Windows needs a one-time media permission. Nothing is recorded.
- Data is stored in `%APPDATA%\app.forsmusic.player`. Downloads go to `Music\Fors Music` by default.
