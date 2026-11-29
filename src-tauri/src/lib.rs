mod api;
mod auth;
mod desktop;
mod downloads;
mod state;
mod stream;
mod tools;

use serde_json::Value;
use state::{data_dir, load_json, save_json, AppState, NativeSettings};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// Every webview in the app shares one WebView2 user-data folder, so they must all be created
/// with identical browser arguments (WebView2 refuses mismatched environments). Keep in sync
/// with `additionalBrowserArgs` in tauri.conf.json.
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling,MediaSessionService --autoplay-policy=no-user-gesture-required";

fn settings_path(app: &AppHandle) -> std::path::PathBuf {
    data_dir(app).join("native-settings.json")
}

#[tauri::command]
async fn yt_api(app: AppHandle, endpoint: String, body: Value, query: Option<String>) -> Result<Value, String> {
    let st = app.state::<AppState>();
    let s = st.settings.lock().unwrap().clone();
    let cookie = state::cookie_header(&app);
    api::call(&st.http, cookie.as_deref(), &endpoint, body, query.as_deref(), &s.hl, &s.gl).await
}

/// Synced lyrics from LRCLIB (free, community-sourced). Returns null when nothing matches.
#[tauri::command]
async fn lyrics_lrclib(app: AppHandle, title: String, artist: String, album: Option<String>, duration: Option<f64>) -> Result<Value, String> {
    let http = app.state::<AppState>().http.clone();
    let ua = "ForsMusic/1.0 (desktop YouTube Music player)";
    let mut q: Vec<(&str, String)> = vec![("track_name", title.clone()), ("artist_name", artist.clone())];
    if let Some(a) = album.filter(|a| !a.is_empty()) {
        q.push(("album_name", a));
    }
    if let Some(d) = duration.filter(|d| *d > 0.0) {
        q.push(("duration", (d.round() as u64).to_string()));
    }
    let resp = http.get("https://lrclib.net/api/get").header("User-Agent", ua).query(&q).send().await.map_err(|e| e.to_string())?;
    if resp.status().is_success() {
        let v: Value = resp.json().await.map_err(|e| e.to_string())?;
        if v["syncedLyrics"].is_string() || v["plainLyrics"].is_string() {
            return Ok(v);
        }
    }
    // Fuzzy fallback: search and prefer a synced result with a close duration.
    let resp = http
        .get("https://lrclib.net/api/search")
        .header("User-Agent", ua)
        .query(&[("track_name", title), ("artist_name", artist)])
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let list: Vec<Value> = resp.json().await.unwrap_or_default();
    let target = duration.unwrap_or(0.0);
    let best = list
        .into_iter()
        .filter(|v| v["syncedLyrics"].is_string() || v["plainLyrics"].is_string())
        .min_by_key(|v| {
            let synced_penalty = if v["syncedLyrics"].is_string() { 0 } else { 1000 };
            let dd = (v["duration"].as_f64().unwrap_or(0.0) - target).abs() as i64;
            synced_penalty + if target > 0.0 { dd } else { 0 }
        });
    Ok(best.unwrap_or(Value::Null))
}

#[tauri::command]
fn get_native_settings(app: AppHandle) -> NativeSettings {
    state::settings(&app)
}

#[tauri::command]
fn set_native_settings(app: AppHandle, settings: NativeSettings) -> Result<(), String> {
    desktop::configure_discord(settings.discord_enabled, settings.discord_client_id.clone());
    save_json(&settings_path(&app), &settings)?;
    *app.state::<AppState>().settings.lock().unwrap() = settings;
    Ok(())
}

pub fn toggle_mini(app: &AppHandle) -> Result<bool, String> {
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.close();
        desktop::show_main(app);
        return Ok(false);
    }
    WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("index.html".into()))
        .title("Fors Music Mini Player")
        .initialization_script("window.__FORS_MINI__ = true;")
        .inner_size(380.0, 132.0)
        .min_inner_size(300.0, 120.0)
        .resizable(true)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .skip_taskbar(false)
        .disable_drag_drop_handler()
        .background_color(tauri::webview::Color(11, 11, 16, 255))
        .additional_browser_args(BROWSER_ARGS)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn toggle_mini_player(app: AppHandle, hide_main: Option<bool>) -> Result<bool, String> {
    let opened = toggle_mini(&app)?;
    if opened && hide_main.unwrap_or(false) {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.hide();
        }
    }
    Ok(opened)
}

#[tauri::command]
fn show_main_window(app: AppHandle) {
    desktop::show_main(&app);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http = reqwest::Client::builder()
        .gzip(true)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .pool_max_idle_per_host(8)
        .build()
        .expect("http client");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| desktop::show_main(app)))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_denylist(&["login"])
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState { http, settings: Mutex::new(NativeSettings::default()), auth: Mutex::new(None) })
        .register_asynchronous_uri_scheme_protocol("ytm", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(stream::handle(app, request).await);
            });
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let s: NativeSettings = load_json(&settings_path(&handle));
            desktop::configure_discord(s.discord_enabled, s.discord_client_id.clone());
            *app.state::<AppState>().settings.lock().unwrap() = s;
            auth::load(&handle);
            downloads::load(&handle);
            tools::auto_update(handle.clone());
            if let Err(e) = desktop::init_tray(&handle) {
                eprintln!("tray unavailable: {e}");
            }
            if let Some(main) = app.get_webview_window("main") {
                desktop::init_media_controls(&handle, &main);
                // The frontend shows the window after first paint; this is a safety net.
                let m = main.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    if !m.is_visible().unwrap_or(true) {
                        let _ = m.show();
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let app = window.app_handle();
                    if state::settings(app).close_to_tray && app.tray_by_id("main").is_some() {
                        api.prevent_close();
                        let _ = window.hide();
                    } else {
                        app.exit(0);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            yt_api,
            lyrics_lrclib,
            get_native_settings,
            set_native_settings,
            toggle_mini_player,
            show_main_window,
            quit_app,
            auth::auth_login,
            auth::auth_logout,
            auth::auth_status,
            auth::auth_set_cookies,
            tools::tools_status,
            tools::tools_install,
            tools::tools_update,
            stream::prefetch_stream,
            stream::stream_error,
            downloads::download_tracks,
            downloads::downloads_list,
            downloads::download_delete,
            downloads::downloads_dir,
            desktop::update_now_playing,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Fors Music");
}
