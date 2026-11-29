//! Thin InnerTube (YouTube Music web client) transport.
//! All parsing happens in the frontend; this module only signs and sends requests.

use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const ORIGIN: &str = "https://music.youtube.com";
pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}

/// Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// WEB_REMIX client version in the form `1.YYYYMMDD.01.00`, the same scheme ytmusicapi uses.
pub fn client_version() -> String {
    let days = (now_secs() as i64 - 2 * 86_400) / 86_400;
    let (y, m, d) = civil_from_days(days);
    format!("1.{y:04}{m:02}{d:02}.01.00")
}

pub fn cookie_value<'a>(cookie_header: &'a str, name: &str) -> Option<&'a str> {
    cookie_header.split(';').find_map(|part| {
        let (k, v) = part.trim().split_once('=')?;
        (k == name).then_some(v)
    })
}

pub fn sapisid_hash(cookie_header: &str) -> Option<String> {
    let sapisid = cookie_value(cookie_header, "SAPISID")
        .or_else(|| cookie_value(cookie_header, "__Secure-3PAPISID"))?;
    let ts = now_secs();
    let mut h = Sha1::new();
    h.update(format!("{ts} {sapisid} {ORIGIN}"));
    Some(format!("SAPISIDHASH {ts}_{}", hex::encode(h.finalize())))
}

pub async fn call(
    client: &reqwest::Client,
    cookie: Option<&str>,
    endpoint: &str,
    mut body: Value,
    query: Option<&str>,
    hl: &str,
    gl: &str,
) -> Result<Value, String> {
    let version = client_version();
    if !body.is_object() {
        body = json!({});
    }
    body["context"] = json!({
        "client": { "clientName": "WEB_REMIX", "clientVersion": version, "hl": hl, "gl": gl },
        "user": {}
    });
    let mut url = format!("{ORIGIN}/youtubei/v1/{endpoint}?prettyPrint=false");
    if let Some(q) = query.filter(|q| !q.is_empty()) {
        url.push('&');
        url.push_str(q);
    }
    let mut req = client
        .post(&url)
        .header("Content-Type", "application/json")
        .header("Origin", ORIGIN)
        .header("X-Origin", ORIGIN)
        .header("Referer", format!("{ORIGIN}/"))
        .header("User-Agent", USER_AGENT)
        .header("X-Goog-AuthUser", "0")
        .header("X-Youtube-Client-Name", "67")
        .header("X-Youtube-Client-Version", &version)
        .json(&body);
    if let Some(c) = cookie.filter(|c| !c.is_empty()) {
        req = req.header("Cookie", c);
        if let Some(auth) = sapisid_hash(c) {
            req = req.header("Authorization", auth);
        }
    }
    let resp = req.send().await.map_err(|e| format!("network: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("network: {e}"))?;
    if !status.is_success() {
        let snippet: String = text.chars().take(300).collect();
        return Err(format!("HTTP {}: {}", status.as_u16(), snippet));
    }
    serde_json::from_str(&text).map_err(|e| format!("bad json: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn civil() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_419), (2025, 11, 27));
    }
    #[test]
    fn cookie_parse() {
        let c = "A=1; SAPISID=abc/def; B=2";
        assert_eq!(cookie_value(c, "SAPISID"), Some("abc/def"));
        assert!(sapisid_hash(c).unwrap().starts_with("SAPISIDHASH "));
    }
}
