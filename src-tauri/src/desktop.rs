//! Desktop integrations: system media controls (SMTC on Windows / MPRIS on Linux / Now Playing
//! on macOS, which is also what makes hardware media keys work), Discord Rich Presence, tray.

use serde::Deserialize;
use serde_json::json;
use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig, SeekDirection};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct NowPlaying {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub thumbnail: Option<String>,
    pub duration: f64,
    pub position: f64,
    pub playing: bool,
}

pub fn send_command(app: &AppHandle, cmd: &str, value: Option<f64>) {
    let _ = app.emit_to("main", "player:command", json!({ "cmd": cmd, "value": value }));
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// ---------------------------------------------------------------- media controls

struct Controls(MediaControls);
// SAFETY: the WinRT SMTC objects souvlaki wraps are agile (callable from any thread) and the
// D-Bus/macOS backends are already thread-safe; all access is serialized through the Mutex.
unsafe impl Send for Controls {}

fn controls() -> &'static Mutex<Option<Controls>> {
    static C: OnceLock<Mutex<Option<Controls>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(None))
}

pub fn init_media_controls(app: &AppHandle, window: &WebviewWindow) {
    #[cfg(windows)]
    let hwnd = window.hwnd().ok().map(|h| h.0 as *mut std::ffi::c_void);
    #[cfg(not(windows))]
    let hwnd = {
        let _ = window;
        None
    };
    let config = PlatformConfig { dbus_name: "fors_music", display_name: "Fors Music", hwnd };
    let mut mc = match MediaControls::new(config) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("media controls unavailable: {e:?}");
            return;
        }
    };
    let app2 = app.clone();
    let attached = mc.attach(move |ev: MediaControlEvent| match ev {
        MediaControlEvent::Play => send_command(&app2, "play", None),
        MediaControlEvent::Pause => send_command(&app2, "pause", None),
        MediaControlEvent::Toggle => send_command(&app2, "toggle", None),
        MediaControlEvent::Next => send_command(&app2, "next", None),
        MediaControlEvent::Previous => send_command(&app2, "previous", None),
        MediaControlEvent::Stop => send_command(&app2, "pause", None),
        MediaControlEvent::SetPosition(MediaPosition(d)) => send_command(&app2, "seek", Some(d.as_secs_f64())),
        MediaControlEvent::Seek(SeekDirection::Forward) => send_command(&app2, "seekBy", Some(10.0)),
        MediaControlEvent::Seek(SeekDirection::Backward) => send_command(&app2, "seekBy", Some(-10.0)),
        MediaControlEvent::SeekBy(dir, d) => {
            let s = d.as_secs_f64();
            send_command(&app2, "seekBy", Some(if matches!(dir, SeekDirection::Forward) { s } else { -s }))
        }
        MediaControlEvent::SetVolume(v) => send_command(&app2, "volume", Some(v)),
        MediaControlEvent::Raise => show_main(&app2),
        _ => {}
    });
    if let Err(e) = attached {
        eprintln!("media controls attach failed: {e:?}");
        return;
    }
    *controls().lock().unwrap() = Some(Controls(mc));
}

fn update_media_controls(np: &NowPlaying) {
    let mut guard = controls().lock().unwrap();
    let Some(Controls(mc)) = guard.as_mut() else { return };
    let _ = mc.set_metadata(MediaMetadata {
        title: Some(&np.title),
        artist: Some(&np.artist),
        album: np.album.as_deref(),
        cover_url: np.thumbnail.as_deref(),
        duration: (np.duration > 0.0).then(|| Duration::from_secs_f64(np.duration)),
    });
    let progress = Some(MediaPosition(Duration::from_secs_f64(np.position.max(0.0))));
    let _ = mc.set_playback(if np.id.is_empty() {
        MediaPlayback::Stopped
    } else if np.playing {
        MediaPlayback::Playing { progress }
    } else {
        MediaPlayback::Paused { progress }
    });
}

// ---------------------------------------------------------------- discord

enum DiscordMsg {
    Configure { enabled: bool, client_id: String },
    Update(NowPlaying),
}

fn discord_tx() -> &'static Sender<DiscordMsg> {
    static TX: OnceLock<Sender<DiscordMsg>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = channel::<DiscordMsg>();
        std::thread::spawn(move || {
            use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
            let mut enabled = false;
            let mut client_id = String::new();
            let mut client: Option<DiscordIpcClient> = None;
            let mut last: Option<NowPlaying> = None;
            while let Ok(msg) = rx.recv() {
                match msg {
                    DiscordMsg::Configure { enabled: e, client_id: id } => {
                        if !e || id != client_id {
                            if let Some(mut c) = client.take() {
                                let _ = c.clear_activity();
                                let _ = c.close();
                            }
                        }
                        enabled = e;
                        client_id = id;
                    }
                    DiscordMsg::Update(np) => last = Some(np),
                }
                if !enabled || client_id.trim().is_empty() {
                    continue;
                }
                let Some(np) = last.clone() else { continue };
                if client.is_none() {
                    let mut c = DiscordIpcClient::new(client_id.trim());
                    if c.connect().is_ok() {
                        client = Some(c);
                    } else {
                        continue; // Discord not running; retry on next update
                    }
                }
                let c = client.as_mut().unwrap();
                let result = if np.id.is_empty() || !np.playing {
                    c.clear_activity()
                } else {
                    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
                    let start = now - np.position as i64;
                    let state = format!("by {}", np.artist);
                    let url = format!("https://music.youtube.com/watch?v={}", np.id);
                    let mut assets = activity::Assets::new();
                    if let Some(t) = np.thumbnail.as_deref() {
                        assets = assets.large_image(t);
                    }
                    if let Some(a) = np.album.as_deref() {
                        assets = assets.large_text(a);
                    }
                    let mut ts = activity::Timestamps::new().start(start);
                    if np.duration > 0.0 {
                        ts = ts.end(start + np.duration as i64);
                    }
                    let act = activity::Activity::new()
                        .activity_type(activity::ActivityType::Listening)
                        .details(&np.title)
                        .state(&state)
                        .assets(assets)
                        .timestamps(ts)
                        .buttons(vec![activity::Button::new("Open in YouTube Music", &url)]);
                    c.set_activity(act)
                };
                if result.is_err() {
                    let _ = client.take().map(|mut c| c.close());
                }
            }
        });
        tx
    })
}

pub fn configure_discord(enabled: bool, client_id: String) {
    let _ = discord_tx().send(DiscordMsg::Configure { enabled, client_id });
}

// ---------------------------------------------------------------- tray

pub fn init_tray(app: &AppHandle) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "Play / Pause", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "Next", true, None::<&str>)?;
    let prev = MenuItem::with_id(app, "previous", "Previous", true, None::<&str>)?;
    let mini = MenuItem::with_id(app, "mini", "Mini player", true, None::<&str>)?;
    let show = MenuItem::with_id(app, "show", "Show Fors Music", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&toggle, &next, &prev, &sep1, &mini, &show, &sep2, &quit])?;
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Fors Music")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "toggle" | "next" | "previous" => send_command(app, e.id.as_ref(), None),
            "mini" => {
                let _ = crate::toggle_mini(app);
            }
            "show" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[tauri::command]
pub fn update_now_playing(app: AppHandle, np: NowPlaying) {
    update_media_controls(&np);
    let _ = discord_tx().send(DiscordMsg::Update(np.clone()));
    if let Some(tray) = app.tray_by_id("main") {
        let tip = if np.id.is_empty() {
            "Fors Music".to_string()
        } else {
            let t = format!("{} — {}", np.title, np.artist);
            t.chars().take(120).collect()
        };
        let _ = tray.set_tooltip(Some(tip));
    }
}
