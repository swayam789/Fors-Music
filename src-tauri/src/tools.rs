//! Manages the external helpers used for audio: yt-dlp (stream extraction / downloads) and
//! Deno (the JS runtime yt-dlp needs for YouTube's player challenges since 2025.11).
//! Both are fetched into the app data dir on first run and yt-dlp self-updates.

use crate::state::data_dir;
use futures_util::StreamExt;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

#[cfg(windows)]
const YTDLP_FILE: &str = "yt-dlp.exe";
#[cfg(not(windows))]
const YTDLP_FILE: &str = "yt-dlp";
#[cfg(windows)]
const DENO_FILE: &str = "deno.exe";
#[cfg(not(windows))]
const DENO_FILE: &str = "deno";

/// On Windows we use the *unpackaged* (onedir) build: the single-file .exe re-extracts its whole
/// Python runtime to %TEMP% on every launch (and antivirus rescans it), which added seconds
/// before each song. The onedir build starts almost instantly; we update it ourselves.
#[cfg(windows)]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_win.zip";
#[cfg(target_os = "macos")]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
#[cfg(all(unix, not(target_os = "macos")))]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";
const YTDLP_ONEDIR: bool = cfg!(windows);

#[cfg(windows)]
const DENO_URL: &str = "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip";
#[cfg(target_os = "macos")]
const DENO_URL: &str = "https://github.com/denoland/deno/releases/latest/download/deno-aarch64-apple-darwin.zip";
#[cfg(all(unix, not(target_os = "macos")))]
const DENO_URL: &str = "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-gnu.zip";

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn bin_dir(app: &AppHandle) -> PathBuf {
    let d = data_dir(app).join("bin");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Finds `name` in `dir` or one level below it (zip layouts vary).
fn find_in(dir: &Path, name: &str) -> Option<PathBuf> {
    let direct = dir.join(name);
    if direct.is_file() {
        return Some(direct);
    }
    std::fs::read_dir(dir).ok()?.filter_map(|e| e.ok()).map(|e| e.path().join(name)).find(|p| p.is_file())
}

fn managed_onedir(app: &AppHandle) -> Option<PathBuf> {
    find_in(&bin_dir(app).join("yt-dlp"), YTDLP_FILE)
}

pub fn find_ytdlp(app: &AppHandle) -> Option<PathBuf> {
    if YTDLP_ONEDIR {
        if let Some(p) = managed_onedir(app) {
            return Some(p);
        }
    }
    let single = bin_dir(app).join(YTDLP_FILE);
    if single.is_file() {
        return Some(single);
    }
    which::which("yt-dlp").ok()
}

pub fn find_deno(app: &AppHandle) -> Option<PathBuf> {
    let local = bin_dir(app).join(DENO_FILE);
    if local.exists() {
        return Some(local);
    }
    which::which("deno").ok()
}

/// A tokio Command with no console window on Windows.
pub fn hidden_command(program: &Path) -> tokio::process::Command {
    #[allow(unused_mut)]
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    #[cfg(not(windows))]
    let _ = CREATE_NO_WINDOW;
    cmd.kill_on_drop(true);
    cmd
}

/// yt-dlp preconfigured with our JS runtime, optional account cookies, and no user config.
pub fn ytdlp(app: &AppHandle) -> Result<tokio::process::Command, String> {
    let bin = find_ytdlp(app).ok_or("yt-dlp is not installed yet. Open Settings → Audio engine.")?;
    let mut cmd = hidden_command(&bin);
    cmd.arg("--ignore-config").arg("--no-progress").arg("--no-color");
    if let Some(deno) = find_deno(app) {
        cmd.arg("--js-runtimes").arg(format!("deno:{}", deno.display()));
    } else if which::which("node").is_ok() {
        cmd.arg("--js-runtimes").arg("node");
    }
    if crate::state::settings(app).stream_with_account {
        let cookies = crate::auth::cookies_txt_path(app);
        if cookies.exists() {
            cmd.arg("--cookies").arg(cookies);
        }
    }
    Ok(cmd)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsStatus {
    ytdlp: Option<String>,
    ytdlp_version: Option<String>,
    deno: Option<String>,
    managed: bool,
}

#[tauri::command]
pub async fn tools_status(app: AppHandle) -> ToolsStatus {
    let ytdlp = find_ytdlp(&app);
    let mut version = None;
    if let Some(bin) = &ytdlp {
        if let Ok(out) = hidden_command(bin).arg("--version").output().await {
            if out.status.success() {
                version = Some(String::from_utf8_lossy(&out.stdout).trim().to_string());
            }
        }
    }
    ToolsStatus {
        managed: ytdlp.as_ref().map(|p| p.starts_with(bin_dir(&app))).unwrap_or(false),
        ytdlp: ytdlp.map(|p| p.display().to_string()),
        ytdlp_version: version,
        deno: find_deno(&app).map(|p| p.display().to_string()),
    }
}

#[derive(Clone, Serialize)]
struct Progress<'a> {
    tool: &'a str,
    received: u64,
    total: u64,
}

async fn download(app: &AppHandle, tool: &str, url: &str, dest: &Path) -> Result<(), String> {
    let http = app.state::<crate::state::AppState>().http.clone();
    let resp = http
        .get(url)
        .header("User-Agent", "ForsMusic")
        .send()
        .await
        .map_err(|e| format!("{tool}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("{tool}: HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let tmp = dest.with_extension("part");
    let mut file = tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?;
    let mut received = 0u64;
    let mut last_emit = 0u64;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("{tool}: {e}"))?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        if received - last_emit > 256 * 1024 || received == total {
            last_emit = received;
            let _ = app.emit("tools:progress", Progress { tool, received, total });
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    tokio::fs::rename(&tmp, dest).await.map_err(|e| e.to_string())
}

#[cfg(unix)]
fn make_executable(p: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o755));
}
#[cfg(not(unix))]
fn make_executable(_: &Path) {}

fn extract_all(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let f = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = entry.enclosed_name() else { continue };
        let out = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut file = std::fs::File::create(&out).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut file).map_err(|e| e.to_string())?;
        make_executable(&out);
    }
    Ok(())
}

/// Downloads yt-dlp into the managed location (replacing any previous managed copy).
async fn install_ytdlp(app: &AppHandle) -> Result<(), String> {
    let dir = bin_dir(app);
    if !YTDLP_ONEDIR {
        let dest = dir.join(YTDLP_FILE);
        download(app, "yt-dlp", YTDLP_URL, &dest).await?;
        make_executable(&dest);
        return Ok(());
    }
    let zip_path = dir.join("yt-dlp.zip");
    download(app, "yt-dlp", YTDLP_URL, &zip_path).await?;
    let fresh = dir.join("yt-dlp.new");
    let target = dir.join("yt-dlp");
    let (zp, fr, tg, single) = (zip_path.clone(), fresh.clone(), target.clone(), dir.join(YTDLP_FILE));
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let _ = std::fs::remove_dir_all(&fr);
        extract_all(&zp, &fr)?;
        find_in(&fr, YTDLP_FILE).ok_or("yt-dlp.exe missing from download")?;
        if tg.exists() {
            let old = tg.with_extension("old");
            let _ = std::fs::remove_dir_all(&old);
            // May fail if a yt-dlp process is running right now; try again next update.
            std::fs::rename(&tg, &old).map_err(|e| format!("couldn't replace yt-dlp (in use?): {e}"))?;
            let _ = std::fs::remove_dir_all(&old);
        }
        std::fs::rename(&fr, &tg).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&zp);
        let _ = std::fs::remove_file(single); // retire the slow single-file build
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn latest_ytdlp_version(app: &AppHandle) -> Option<String> {
    let http = app.state::<crate::state::AppState>().http.clone();
    let resp = http.get("https://github.com/yt-dlp/yt-dlp/releases/latest").header("User-Agent", "ForsMusic").send().await.ok()?;
    resp.url().path_segments()?.last().map(|s| s.to_string())
}

async fn installed_version(bin: &Path) -> Option<String> {
    let out = hidden_command(bin).arg("--version").output().await.ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[tauri::command]
pub async fn tools_install(app: AppHandle) -> Result<(), String> {
    let dir = bin_dir(&app);
    let need_ytdlp = find_ytdlp(&app).is_none() || (YTDLP_ONEDIR && managed_onedir(&app).is_none() && dir.join(YTDLP_FILE).is_file());
    if need_ytdlp {
        install_ytdlp(&app).await?;
    }
    if find_deno(&app).is_none() {
        let zip_path = dir.join("deno.zip");
        download(&app, "deno", DENO_URL, &zip_path).await?;
        let dir2 = dir.clone();
        let zp = zip_path.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let f = std::fs::File::open(&zp).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
            let mut entry = archive.by_name(DENO_FILE).map_err(|e| e.to_string())?;
            let out_path = dir2.join(DENO_FILE);
            let mut out = std::fs::File::create(&out_path).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            make_executable(&out_path);
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
        let _ = std::fs::remove_file(zip_path);
    }
    let _ = std::fs::write(dir.join("last-update"), crate::api::now_secs().to_string());
    Ok(())
}

/// Keeps the managed yt-dlp current (YouTube changes often; stale yt-dlp = broken playback).
#[tauri::command]
pub async fn tools_update(app: AppHandle) -> Result<String, String> {
    let dir = bin_dir(&app);
    let managed = find_ytdlp(&app).filter(|p| p.starts_with(&dir));
    let Some(bin) = managed else {
        return Err("yt-dlp is not managed by Fors Music (using the copy on your PATH).".into());
    };
    let _ = std::fs::write(dir.join("last-update"), crate::api::now_secs().to_string());
    if !YTDLP_ONEDIR {
        let out = hidden_command(&bin).arg("-U").output().await.map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&out.stdout).to_string() + &String::from_utf8_lossy(&out.stderr);
        return Ok(text.lines().last().unwrap_or("").to_string());
    }
    let current = installed_version(&bin).await.unwrap_or_default();
    let latest = latest_ytdlp_version(&app).await.ok_or("Couldn't reach GitHub to check for updates")?;
    let migrating = managed_onedir(&app).is_none();
    if current == latest && !migrating {
        return Ok(format!("yt-dlp is up to date ({current})"));
    }
    install_ytdlp(&app).await?;
    Ok(format!("Updated yt-dlp to {latest}"))
}

/// Called at startup: update yt-dlp if the last check was more than a day ago, and move
/// older installs to the fast-starting build.
pub fn auto_update(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let marker = bin_dir(&app).join("last-update");
        let last: u64 = std::fs::read_to_string(&marker)
            .ok()
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        let migrating = YTDLP_ONEDIR && managed_onedir(&app).is_none() && bin_dir(&app).join(YTDLP_FILE).is_file();
        if migrating || crate::api::now_secs().saturating_sub(last) > 86_400 {
            let _ = tools_update(app).await;
        }
    });
}
