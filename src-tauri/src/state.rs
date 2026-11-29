//! Shared app state + small JSON persistence helpers.

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NativeSettings {
    pub close_to_tray: bool,
    pub discord_enabled: bool,
    pub discord_client_id: String,
    pub stream_with_account: bool,
    pub download_dir: Option<String>,
    pub hl: String,
    pub gl: String,
}

impl Default for NativeSettings {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            discord_enabled: false,
            discord_client_id: String::new(),
            stream_with_account: false,
            download_dir: None,
            hl: "en".into(),
            gl: "US".into(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct StoredCookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub expires: i64,
}

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct AuthData {
    pub cookies: Vec<StoredCookie>,
}

impl AuthData {
    pub fn header(&self) -> String {
        self.cookies
            .iter()
            .map(|c| format!("{}={}", c.name, c.value))
            .collect::<Vec<_>>()
            .join("; ")
    }
}

pub struct AppState {
    pub http: reqwest::Client,
    pub settings: Mutex<NativeSettings>,
    pub auth: Mutex<Option<AuthData>>,
}

pub fn data_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("fors-music"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn load_json<T: DeserializeOwned + Default>(path: &Path) -> T {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

pub fn settings(app: &AppHandle) -> NativeSettings {
    app.state::<AppState>().settings.lock().unwrap().clone()
}

pub fn cookie_header(app: &AppHandle) -> Option<String> {
    app.state::<AppState>()
        .auth
        .lock()
        .unwrap()
        .as_ref()
        .map(|a| a.header())
        .filter(|h| !h.is_empty())
}
