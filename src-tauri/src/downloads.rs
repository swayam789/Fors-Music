//! Offline downloads: yt-dlp fetches the best native audio stream (no re-encode, no ffmpeg),
//! we cache the cover and keep an index the frontend can list and play from.

use crate::state::{data_dir, load_json, save_json};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Semaphore;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackMeta {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub artist_id: Option<String>,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(default)]
    pub album_id: Option<String>,
    #[serde(default)]
    pub duration: Option<f64>,
    #[serde(default)]
    pub thumbnail: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    #[serde(flatten)]
    pub meta: TrackMeta,
    pub file: String,
    pub thumb_file: Option<String>,
    pub size: u64,
    pub added: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct Index {
    entries: Vec<Entry>,
}

fn index() -> &'static Mutex<HashMap<String, Entry>> {
    static I: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    I.get_or_init(Default::default)
}

fn sem() -> &'static Semaphore {
    static S: OnceLock<Semaphore> = OnceLock::new();
    S.get_or_init(|| Semaphore::new(2))
}

fn index_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("downloads.json")
}

pub fn load(app: &AppHandle) {
    let idx: Index = load_json(&index_path(app));
    let mut map = index().lock().unwrap();
    for e in idx.entries {
        if std::path::Path::new(&e.file).exists() {
            map.insert(e.meta.id.clone(), e);
        }
    }
}

fn persist(app: &AppHandle) {
    let mut entries: Vec<Entry> = index().lock().unwrap().values().cloned().collect();
    entries.sort_by(|a, b| b.added.cmp(&a.added));
    let _ = save_json(&index_path(app), &Index { entries });
}

pub fn download_dir(app: &AppHandle) -> PathBuf {
    let dir = crate::state::settings(app)
        .download_dir
        .map(PathBuf::from)
        .or_else(|| app.path().audio_dir().ok().map(|d| d.join("Fors Music")))
        .unwrap_or_else(|| data_dir(app).join("downloads"));
    let _ = std::fs::create_dir_all(dir.join(".covers"));
    dir
}

pub fn local_file(_app: &AppHandle, id: &str) -> Option<PathBuf> {
    index().lock().unwrap().get(id).map(|e| PathBuf::from(&e.file)).filter(|p| p.exists())
}

pub fn local_thumb(_app: &AppHandle, id: &str) -> Option<PathBuf> {
    index()
        .lock()
        .unwrap()
        .get(id)
        .and_then(|e| e.thumb_file.clone())
        .map(PathBuf::from)
        .filter(|p| p.exists())
}

fn sanitize(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.').to_string();
    trimmed.chars().take(120).collect()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent {
    id: String,
    state: &'static str,
    percent: f64,
    error: Option<String>,
}

fn emit(app: &AppHandle, id: &str, state: &'static str, percent: f64, error: Option<String>) {
    let _ = app.emit("download:progress", ProgressEvent { id: id.to_string(), state, percent, error });
}

async fn do_download(app: &AppHandle, meta: &TrackMeta) -> Result<Entry, String> {
    let dir = download_dir(app);
    let stem = sanitize(&format!("{} - {} [{}]", meta.artist, meta.title, meta.id));
    let template = dir.join(format!("{stem}.%(ext)s"));
    let mut child = crate::tools::ytdlp(app)?
        .args(["--no-playlist", "--newline", "--progress", "--no-part", "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio"])
        .args(["--progress-template", "download:FORS %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s"])
        .arg("-o")
        .arg(&template)
        .arg(format!("https://music.youtube.com/watch?v={}", meta.id))
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;

    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let app2 = app.clone();
    let id2 = meta.id.clone();
    let reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(rest) = line.trim().strip_prefix("FORS ") {
                let nums: Vec<f64> = rest.split_whitespace().map(|n| n.parse().unwrap_or(0.0)).collect();
                let done = nums.first().copied().unwrap_or(0.0);
                let total = nums.get(1).copied().filter(|t| *t > 0.0).or(nums.get(2).copied()).unwrap_or(0.0);
                if total > 0.0 {
                    emit(&app2, &id2, "downloading", (done / total * 100.0).min(100.0), None);
                }
            }
        }
    });
    let err_reader = tokio::spawn(async move {
        let mut buf = String::new();
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.contains("ERROR") {
                buf = line;
            }
        }
        buf
    });
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = reader.await;
    let err_line = err_reader.await.unwrap_or_default();
    if !status.success() {
        return Err(if err_line.is_empty() { "download failed".into() } else { err_line });
    }

    let marker = format!("[{}].", meta.id);
    let file = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.file_name().and_then(|n| n.to_str()).map(|n| n.contains(&marker)).unwrap_or(false))
        .ok_or("downloaded file not found")?;
    let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);

    let mut thumb_file = None;
    if let Some(url) = &meta.thumbnail {
        let http = app.state::<crate::state::AppState>().http.clone();
        if let Ok(resp) = http.get(url).send().await {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    let p = dir.join(".covers").join(format!("{}.jpg", meta.id));
                    if std::fs::write(&p, &bytes).is_ok() {
                        thumb_file = Some(p.display().to_string());
                    }
                }
            }
        }
    }
    Ok(Entry {
        meta: meta.clone(),
        file: file.display().to_string(),
        thumb_file,
        size,
        added: crate::api::now_secs(),
    })
}

#[tauri::command]
pub async fn download_tracks(app: AppHandle, tracks: Vec<TrackMeta>) -> Result<(), String> {
    for meta in tracks {
        if local_file(&app, &meta.id).is_some() {
            emit(&app, &meta.id, "done", 100.0, None);
            continue;
        }
        emit(&app, &meta.id, "queued", 0.0, None);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _permit = sem().acquire().await;
            emit(&app, &meta.id, "downloading", 0.0, None);
            match do_download(&app, &meta).await {
                Ok(entry) => {
                    index().lock().unwrap().insert(meta.id.clone(), entry);
                    persist(&app);
                    emit(&app, &meta.id, "done", 100.0, None);
                }
                Err(e) => emit(&app, &meta.id, "error", 0.0, Some(e)),
            }
        });
    }
    Ok(())
}

#[tauri::command]
pub fn downloads_list() -> Vec<Entry> {
    let mut v: Vec<Entry> = index().lock().unwrap().values().cloned().collect();
    v.sort_by(|a, b| b.added.cmp(&a.added));
    v
}

#[tauri::command]
pub fn download_delete(app: AppHandle, id: String) -> Result<(), String> {
    if let Some(e) = index().lock().unwrap().remove(&id) {
        let _ = std::fs::remove_file(&e.file);
        if let Some(t) = e.thumb_file {
            let _ = std::fs::remove_file(t);
        }
    }
    persist(&app);
    emit(&app, &id, "removed", 0.0, None);
    Ok(())
}

#[tauri::command]
pub fn downloads_dir(app: AppHandle) -> String {
    download_dir(&app).display().to_string()
}
