//! Google account sign-in: an isolated webview window to accounts.google.com, then we read
//! the music.youtube.com cookies (including HttpOnly ones) from the webview's cookie store.

use crate::state::{data_dir, save_json, AppState, AuthData, StoredCookie};
use crate::BROWSER_ARGS;
use serde::Serialize;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const LOGIN_URL: &str = "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&passive=true&continue=https%3A%2F%2Fmusic.youtube.com%2F";
/// Google refuses sign-in for UAs that look like embedded webviews; present as regular Edge.
const LOGIN_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0";

fn auth_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("auth.json")
}

pub fn cookies_txt_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("cookies.txt")
}

pub fn load(app: &AppHandle) {
    let path = auth_path(app);
    if path.exists() {
        let data: AuthData = crate::state::load_json(&path);
        if !data.cookies.is_empty() {
            *app.state::<AppState>().auth.lock().unwrap() = Some(data);
        }
    }
}

/// Netscape cookie file for yt-dlp (`--cookies`).
fn write_cookies_txt(app: &AppHandle, data: &AuthData) {
    let mut out = String::from("# Netscape HTTP Cookie File\n");
    for c in &data.cookies {
        let domain = if c.domain.is_empty() { ".youtube.com".to_string() } else { c.domain.clone() };
        let include_sub = if domain.starts_with('.') { "TRUE" } else { "FALSE" };
        let path = if c.path.is_empty() { "/" } else { &c.path };
        let expires = if c.expires > 0 { c.expires } else { crate::api::now_secs() as i64 + 31_536_000 };
        out.push_str(&format!(
            "{domain}\t{include_sub}\t{path}\t{}\t{expires}\t{}\t{}\n",
            if c.secure { "TRUE" } else { "FALSE" },
            c.name,
            c.value
        ));
    }
    let _ = std::fs::write(cookies_txt_path(app), out);
}

fn store(app: &AppHandle, data: AuthData) -> Result<(), String> {
    save_json(&auth_path(app), &data)?;
    write_cookies_txt(app, &data);
    *app.state::<AppState>().auth.lock().unwrap() = Some(data);
    let _ = app.emit("auth:changed", true);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    logged_in: bool,
}

#[tauri::command]
pub fn auth_status(app: AppHandle) -> AuthStatus {
    AuthStatus { logged_in: crate::state::cookie_header(&app).is_some() }
}

#[tauri::command]
pub fn auth_logout(app: AppHandle) -> Result<(), String> {
    let _ = std::fs::remove_file(auth_path(&app));
    let _ = std::fs::remove_file(cookies_txt_path(&app));
    *app.state::<AppState>().auth.lock().unwrap() = None;
    let _ = app.emit("auth:changed", false);
    Ok(())
}

/// Fallback: user pastes the `Cookie` request header copied from their browser's dev tools.
#[tauri::command]
pub fn auth_set_cookies(app: AppHandle, header: String) -> Result<(), String> {
    let header = header.trim().trim_start_matches("Cookie:").trim().to_string();
    if crate::api::cookie_value(&header, "SAPISID").is_none()
        && crate::api::cookie_value(&header, "__Secure-3PAPISID").is_none()
    {
        return Err("That cookie doesn't contain SAPISID. Copy the full Cookie header from a request to music.youtube.com while signed in.".into());
    }
    let cookies = header
        .split(';')
        .filter_map(|p| {
            let (k, v) = p.trim().split_once('=')?;
            Some(StoredCookie {
                name: k.to_string(),
                value: v.to_string(),
                domain: ".youtube.com".into(),
                path: "/".into(),
                secure: true,
                expires: 0,
            })
        })
        .collect();
    store(&app, AuthData { cookies })
}

#[tauri::command]
pub async fn auth_login(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("login") {
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "login", WebviewUrl::External(LOGIN_URL.parse().unwrap()))
        .title("Sign in to YouTube Music")
        .inner_size(500.0, 720.0)
        .center()
        .user_agent(LOGIN_UA)
        .additional_browser_args(BROWSER_ARGS)
        .build()
        .map_err(|e| e.to_string())?;

    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let target: tauri::Url = "https://music.youtube.com/".parse().unwrap();
        for _ in 0..900 {
            tokio::time::sleep(Duration::from_millis(1000)).await;
            let Some(w) = app2.get_webview_window("login") else { break };
            let on_music = w
                .url()
                .map(|u| u.host_str() == Some("music.youtube.com"))
                .unwrap_or(false);
            if !on_music {
                continue;
            }
            // cookies_for_url must not run on the main thread on Windows; we're on a worker.
            let Ok(cookies) = w.cookies_for_url(target.clone()) else { continue };
            let has_auth = cookies
                .iter()
                .any(|c| c.name() == "SAPISID" || c.name() == "__Secure-3PAPISID");
            if !has_auth {
                continue;
            }
            let data = AuthData {
                cookies: cookies
                    .iter()
                    .map(|c| StoredCookie {
                        name: c.name().to_string(),
                        value: c.value().to_string(),
                        domain: c.domain().map(|d| {
                            if d.starts_with('.') { d.to_string() } else { format!(".{d}") }
                        }).unwrap_or_else(|| ".youtube.com".into()),
                        path: c.path().unwrap_or("/").to_string(),
                        secure: c.secure().unwrap_or(true),
                        expires: c
                            .expires_datetime()
                            .map(|t| t.unix_timestamp())
                            .unwrap_or(0),
                    })
                    .collect(),
            };
            let _ = store(&app2, data);
            let _ = w.close();
            break;
        }
    });
    Ok(())
}
