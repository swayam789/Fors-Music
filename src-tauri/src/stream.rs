//! `ytm://` protocol: serves audio to the webview's <audio> elements.
//!   stream/<videoId>  → local download if present, else proxied googlevideo bytes (Range-aware)
//!   thumb/<videoId>   → locally cached cover art for downloads
//! Proxying lets us send the exact headers yt-dlp says the stream needs and keep each upstream
//! request small enough to avoid YouTube's throttling of large ranges.

use crate::{downloads, tools};
use percent_encoding::percent_decode_str;
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

const FIRST_CHUNK: u64 = 512 * 1024;
const CHUNK: u64 = 2 * 1024 * 1024;
const FILE_CHUNK: u64 = 4 * 1024 * 1024;

#[derive(Clone)]
pub struct StreamInfo {
    url: String,
    headers: Vec<(String, String)>,
    size: Option<u64>,
    mime: String,
    expires: u64,
}

type Locks = Mutex<HashMap<String, Arc<tokio::sync::Mutex<Option<StreamInfo>>>>>;
fn locks() -> &'static Locks {
    static L: OnceLock<Locks> = OnceLock::new();
    L.get_or_init(Default::default)
}

fn failures() -> &'static Mutex<HashMap<String, String>> {
    static F: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    F.get_or_init(Default::default)
}

/// Why the last attempt to load this song failed (shown to the user), resolving if needed.
#[tauri::command]
pub async fn stream_error(app: AppHandle, id: String) -> Option<String> {
    if let Some(e) = failures().lock().unwrap().get(&id).cloned() {
        return Some(e);
    }
    if !valid_id(&id) || downloads::local_file(&app, &id).is_some() {
        return None;
    }
    resolve(&app, &id, true).await.err()
}

fn slot(id: &str) -> Arc<tokio::sync::Mutex<Option<StreamInfo>>> {
    locks().lock().unwrap().entry(id.to_string()).or_default().clone()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "m4a" | "mp4" => "audio/mp4",
        "webm" => "audio/webm",
        "opus" | "ogg" => "audio/ogg",
        "mp3" => "audio/mpeg",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    }
}

fn query_param(url: &str, key: &str) -> Option<String> {
    url::Url::parse(url)
        .ok()?
        .query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
}

/// Turns yt-dlp's error output into something a listener can act on.
fn friendly_error(raw: &str) -> String {
    let l = raw.to_lowercase();
    let msg = if l.contains("confirm your age") || l.contains("age-restricted") || l.contains("inappropriate for some users") {
        "This song is age-restricted. Sign in and turn on “Use my account for audio streams” in Settings."
    } else if l.contains("not a bot") || l.contains("http error 429") || l.contains("too many requests") {
        "YouTube is temporarily limiting requests. Wait a minute, or sign in and turn on “Use my account for audio streams”."
    } else if l.contains("country") || l.contains("region") || l.contains("geo") {
        "This song isn't available in your region."
    } else if l.contains("premium") || l.contains("members-only") || l.contains("join this channel") {
        "This song needs YouTube Music Premium or a channel membership."
    } else if l.contains("private video") || l.contains("video unavailable") || l.contains("has been removed") || l.contains("terminated") {
        "This song is unavailable on YouTube."
    } else if l.contains("requested format is not available") || l.contains("challenge") || l.contains("signature") {
        "YouTube changed something. Fors Music will update its audio engine — try again shortly (or Settings → Audio engine → Update now)."
    } else {
        return raw.chars().take(300).collect();
    };
    msg.to_string()
}

async fn ytdlp_json(app: &AppHandle, id: &str, extractor_args: &str) -> Result<Value, String> {
    let out = tools::ytdlp(app)?
        .args(["-J", "--no-playlist", "--no-check-formats", "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio"])
        .args(["--extractor-args", extractor_args])
        .arg(format!("https://music.youtube.com/watch?v={id}"))
        .output()
        .await
        .map_err(|e| format!("yt-dlp failed to start: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let line = err.lines().filter(|l| l.contains("ERROR")).last().unwrap_or(err.trim()).to_string();
        return Err(line);
    }
    serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())
}

async fn run_ytdlp(app: &AppHandle, id: &str) -> Result<StreamInfo, String> {
    // First try yt-dlp's default clients (skipping work we don't need); if YouTube refuses,
    // retry once with a different set of clients, which often succeeds for problem songs.
    let v = match ytdlp_json(app, id, "youtube:skip=hls,translated_subs").await {
        Ok(v) => v,
        Err(first) => {
            let l = first.to_lowercase();
            let hopeless = l.contains("private video") || l.contains("has been removed") || l.contains("not installed");
            if hopeless {
                return Err(friendly_error(&first));
            }
            ytdlp_json(app, id, "youtube:skip=hls,translated_subs;player_client=tv,web_safari,mweb")
                .await
                .map_err(|_| friendly_error(&first))?
        }
    };
    // With a single selected format yt-dlp merges it into the top level; fall back to requested_formats.
    let fmt = if v.get("url").is_some() { &v } else { &v["requested_formats"][0] };
    let url = fmt["url"].as_str().ok_or("no stream url")?.to_string();
    let headers = fmt["http_headers"]
        .as_object()
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default();
    let size = fmt["filesize"]
        .as_u64()
        .or_else(|| query_param(&url, "clen").and_then(|c| c.parse().ok()));
    let ext = fmt["ext"].as_str().unwrap_or("m4a");
    let expires = query_param(&url, "expire")
        .and_then(|e| e.parse().ok())
        .unwrap_or(crate::api::now_secs() + 3 * 3600);
    Ok(StreamInfo { url, headers, size, mime: mime_for_ext(ext).to_string(), expires })
}

pub async fn resolve(app: &AppHandle, id: &str, force: bool) -> Result<StreamInfo, String> {
    let s = slot(id);
    let mut guard = s.lock().await;
    if !force {
        if let Some(info) = guard.as_ref() {
            if info.expires > crate::api::now_secs() + 120 {
                return Ok(info.clone());
            }
        }
    }
    match run_ytdlp(app, id).await {
        Ok(info) => {
            *guard = Some(info.clone());
            failures().lock().unwrap().remove(id);
            Ok(info)
        }
        Err(e) => {
            failures().lock().unwrap().insert(id.to_string(), e.clone());
            Err(e)
        }
    }
}

/// Warm the cache for the next track so transitions/crossfades start instantly.
#[tauri::command]
pub async fn prefetch_stream(app: AppHandle, id: String) -> Result<(), String> {
    if !valid_id(&id) || downloads::local_file(&app, &id).is_some() {
        return Ok(());
    }
    resolve(&app, &id, false).await.map(|_| ())
}

fn parse_range(req: &Request<Vec<u8>>) -> (u64, Option<u64>) {
    req.headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("bytes="))
        .and_then(|v| {
            let (a, b) = v.split_once('-')?;
            Some((a.trim().parse().unwrap_or(0), b.trim().parse().ok()))
        })
        .unwrap_or((0, None))
}

fn text(status: StatusCode, msg: impl Into<String>) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Cow::Owned(msg.into().into_bytes()))
        .unwrap()
}

fn partial(bytes: Vec<u8>, start: u64, total: u64, mime: &str) -> Response<Cow<'static, [u8]>> {
    let end = start + bytes.len() as u64 - 1;
    Response::builder()
        .status(StatusCode::PARTIAL_CONTENT)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"))
        .header(header::CONTENT_LENGTH, bytes.len().to_string())
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Cow::Owned(bytes))
        .unwrap()
}

async fn serve_file(path: &std::path::Path, start: u64, end: Option<u64>, mime: &str) -> Response<Cow<'static, [u8]>> {
    let Ok(mut f) = tokio::fs::File::open(path).await else {
        return text(StatusCode::NOT_FOUND, "missing file");
    };
    let total = f.metadata().await.map(|m| m.len()).unwrap_or(0);
    if total == 0 || start >= total {
        return text(StatusCode::RANGE_NOT_SATISFIABLE, "range");
    }
    let last = end.unwrap_or(u64::MAX).min(start + FILE_CHUNK - 1).min(total - 1);
    let mut buf = vec![0u8; (last - start + 1) as usize];
    if f.seek(std::io::SeekFrom::Start(start)).await.is_err() || f.read_exact(&mut buf).await.is_err() {
        return text(StatusCode::INTERNAL_SERVER_ERROR, "read failed");
    }
    partial(buf, start, total, mime)
}

async fn fetch_range(app: &AppHandle, info: &StreamInfo, start: u64, end: u64) -> Result<(u16, Option<u64>, Vec<u8>), String> {
    let http = app.state::<crate::state::AppState>().http.clone();
    let mut req = http.get(&info.url);
    for (k, v) in &info.headers {
        req = req.header(k.as_str(), v.as_str());
    }
    let resp = req
        .header("Range", format!("bytes={start}-{end}"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let total = resp
        .headers()
        .get(header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit('/').next())
        .and_then(|v| v.parse().ok());
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
    Ok((status, total, bytes))
}

async fn serve_remote(app: &AppHandle, id: &str, start: u64, end: Option<u64>) -> Response<Cow<'static, [u8]>> {
    let mut info = match resolve(app, id, false).await {
        Ok(i) => i,
        Err(e) => return text(StatusCode::BAD_GATEWAY, e),
    };
    for attempt in 0..2 {
        let chunk = if start == 0 { FIRST_CHUNK } else { CHUNK };
        let mut last = end.unwrap_or(u64::MAX).min(start + chunk - 1);
        if let Some(size) = info.size {
            if start >= size {
                return text(StatusCode::RANGE_NOT_SATISFIABLE, "range");
            }
            last = last.min(size - 1);
        }
        match fetch_range(app, &info, start, last).await {
            Ok((206, total, bytes)) if !bytes.is_empty() => {
                let total = total.or(info.size).unwrap_or(start + bytes.len() as u64);
                return partial(bytes, start, total, &info.mime);
            }
            Ok((200, _, bytes)) if !bytes.is_empty() => {
                // Server ignored Range: slice locally.
                let total = bytes.len() as u64;
                if start >= total {
                    return text(StatusCode::RANGE_NOT_SATISFIABLE, "range");
                }
                let stop = (last + 1).min(total) as usize;
                return partial(bytes[start as usize..stop].to_vec(), start, total, &info.mime);
            }
            Ok((status, _, _)) if attempt == 0 && (status == 403 || status == 410 || status == 404) => {
                match resolve(app, id, true).await {
                    Ok(i) => info = i,
                    Err(e) => return text(StatusCode::BAD_GATEWAY, e),
                }
            }
            Ok((status, _, _)) => return text(StatusCode::BAD_GATEWAY, format!("upstream {status}")),
            Err(e) if attempt == 0 => {
                let _ = e;
                continue;
            }
            Err(e) => return text(StatusCode::BAD_GATEWAY, e),
        }
    }
    text(StatusCode::BAD_GATEWAY, "stream unavailable")
}

pub async fn handle(app: AppHandle, req: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let raw = req.uri().path().trim_start_matches('/');
    let path = percent_decode_str(raw).decode_utf8_lossy().to_string();
    let (kind, id) = path.split_once('/').unwrap_or(("stream", path.as_str()));
    let id = id.trim_matches('/');
    if !valid_id(id) {
        return text(StatusCode::BAD_REQUEST, "bad id");
    }
    let (start, end) = parse_range(&req);
    match kind {
        "thumb" => match downloads::local_thumb(&app, id) {
            Some(p) => match tokio::fs::read(&p).await {
                Ok(bytes) => {
                    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("jpg");
                    Response::builder()
                        .header(header::CONTENT_TYPE, mime_for_ext(ext))
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .body(Cow::Owned(bytes))
                        .unwrap()
                }
                Err(_) => text(StatusCode::NOT_FOUND, "no thumb"),
            },
            None => text(StatusCode::NOT_FOUND, "no thumb"),
        },
        _ => {
            if let Some(p) = downloads::local_file(&app, id) {
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("m4a").to_string();
                serve_file(&p, start, end, mime_for_ext(&ext)).await
            } else {
                serve_remote(&app, id, start, end).await
            }
        }
    }
}
