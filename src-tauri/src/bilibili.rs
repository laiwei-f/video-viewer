use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::hash_map::RandomState;
use std::collections::{HashMap, VecDeque};
use std::env;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader as TokioBufReader};
use tokio::net::{TcpListener, TcpStream};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const BILI_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BILI_REFERER: &str = "https://www.bilibili.com/";

static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
struct ProxyTarget {
    url: String,
    fallback_mime: String,
}

#[derive(Default)]
struct ProxyInner {
    port: Option<u16>,
    targets: HashMap<String, ProxyTarget>,
    target_order: VecDeque<String>,
    mpds: HashMap<String, String>,
    mpd_audio_urls: HashMap<String, String>,
    mpd_order: VecDeque<String>,
    local_files: HashMap<String, PathBuf>,
    local_paths_rev: HashMap<String, String>,
    local_order: VecDeque<String>,
}

#[derive(Clone)]
pub struct BilibiliState {
    proxy: Arc<Mutex<ProxyInner>>,
    http: reqwest::Client,
}

impl Default for BilibiliState {
    fn default() -> Self {
        let http = reqwest::Client::builder()
            .user_agent(BILI_USER_AGENT)
            .tcp_nodelay(true)
            .pool_max_idle_per_host(8)
            .connect_timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            proxy: Arc::new(Mutex::new(ProxyInner::default())),
            http,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalToolStatus {
    pub yt_dlp_path: Option<String>,
    pub yt_dlp_version: Option<String>,
    pub ffmpeg_path: Option<String>,
    pub cookies_file_path: Option<String>,
    pub app_dir: String,
    pub default_download_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliQualityOption {
    pub format_id: String,
    pub label: String,
    pub ext: String,
    pub height: Option<u32>,
    pub has_audio: bool,
    pub requires_ffmpeg: bool,
    pub file_size: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliVideoInfo {
    pub input_url: String,
    pub id: String,
    pub title: String,
    pub uploader: Option<String>,
    pub duration: Option<f64>,
    pub cover_url: Option<String>,
    pub raw_cover_url: Option<String>,
    pub stream_url: Option<String>,
    pub stream_label: Option<String>,
    pub formats: Vec<BilibiliQualityOption>,
    pub has_ffmpeg: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliDownloadProgress {
    pub task_id: String,
    pub status: String, // "starting" | "downloading" | "merging" | "done" | "error"
    pub percent: f32,
    pub speed: Option<String>,
    pub eta: Option<String>,
    pub file_path: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDownloadProgress {
    pub status: String, // "starting" | "downloading" | "done" | "error"
    pub percent: f32,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub file_path: Option<String>,
    pub message: Option<String>,
}

fn new_token() -> String {
    let mut hasher = RandomState::new().build_hasher();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    hasher.write_u128(nanos);
    hasher.write_u64(TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed));
    format!("{:016x}{:08x}", hasher.finish(), TOKEN_COUNTER.load(Ordering::Relaxed))
}

fn configure_hidden_command(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

pub(crate) fn app_executable_dir() -> PathBuf {
    env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .or_else(|| env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."))
}

fn default_download_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(profile) = env::var("USERPROFILE") {
            let candidate = PathBuf::from(profile).join("Downloads").join("PureReel");
            return candidate;
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(home) = env::var("HOME") {
            return PathBuf::from(home).join("Downloads").join("PureReel");
        }
    }
    app_executable_dir().join("downloads")
}

fn candidate_tool_names(base: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        vec![format!("{base}.exe"), base.to_string()]
    }
    #[cfg(not(windows))]
    {
        vec![base.to_string()]
    }
}

fn is_matching_tool_filename(file_name: &str, base: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    let base_l = base.to_ascii_lowercase();
    #[cfg(windows)]
    {
        if lower == format!("{base_l}.exe") || lower == base_l {
            return true;
        }
        // Accept GitHub release variants like yt-dlp_x86.exe, yt-dlp_win.exe, yt-dlp_arm64.exe
        if base_l == "yt-dlp"
            && lower.starts_with("yt-dlp")
            && lower.ends_with(".exe")
            && !lower.contains("update")
        {
            return true;
        }
        false
    }
    #[cfg(not(windows))]
    {
        lower == base_l
    }
}

fn find_tool_in_dir(dir: &Path, base: &str) -> Option<PathBuf> {
    if !dir.is_dir() {
        return None;
    }
    for name in candidate_tool_names(base) {
        let p = dir.join(&name);
        if p.is_file() {
            return Some(p);
        }
    }
    if base.eq_ignore_ascii_case("yt-dlp") {
        let entries = fs::read_dir(dir).ok()?;
        let mut matches: Vec<PathBuf> = entries
            .flatten()
            .filter_map(|e| {
                let path = e.path();
                if !path.is_file() {
                    return None;
                }
                let fname = path.file_name()?.to_str()?;
                if is_matching_tool_filename(fname, base) {
                    Some(path)
                } else {
                    None
                }
            })
            .collect();
        matches.sort();
        if let Some(first) = matches.into_iter().next() {
            return Some(first);
        }
    }
    None
}

fn find_in_path(base: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    let names = candidate_tool_names(base);
    for dir in env::split_paths(&path_var) {
        for name in &names {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn locate_tool_with_hint(base: &str, custom: Option<&str>, extra_dir: Option<&Path>) -> Option<PathBuf> {
    if let Some(c) = custom {
        let trimmed = c.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    let exe_dir = app_executable_dir();
    let mut dirs: Vec<PathBuf> = vec![
        exe_dir.clone(),
        exe_dir.join("tools"),
        exe_dir.join("bin"),
        exe_dir.join(base),
    ];
    if let Some(d) = extra_dir {
        dirs.push(d.to_path_buf());
    }
    if let Ok(cwd) = env::current_dir() {
        if cwd != exe_dir {
            dirs.push(cwd.clone());
            dirs.push(cwd.join("tools"));
            dirs.push(cwd.join("bin"));
        }
    }

    for dir in &dirs {
        if let Some(found) = find_tool_in_dir(dir, base) {
            return Some(found);
        }
    }

    if let Some(found) = find_in_path(base) {
        return Some(found);
    }

    #[cfg(windows)]
    {
        let mut win_dirs: Vec<PathBuf> = Vec::new();
        if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
            win_dirs.push(PathBuf::from(&local_app_data).join("Microsoft").join("WinGet").join("Links"));
            win_dirs.push(PathBuf::from(&local_app_data).join("yt-dlp"));
        }
        if let Ok(profile) = env::var("USERPROFILE") {
            win_dirs.push(PathBuf::from(&profile).join("scoop").join("shims"));
            if base.eq_ignore_ascii_case("yt-dlp") {
                win_dirs.push(PathBuf::from(&profile).join("Downloads"));
            }
        }
        for dir in &win_dirs {
            if let Some(found) = find_tool_in_dir(dir, base) {
                return Some(found);
            }
        }
    }

    None
}

fn locate_tool(base: &str, custom: Option<&str>) -> Option<PathBuf> {
    locate_tool_with_hint(base, custom, None)
}

fn probe_yt_dlp_version(yt_dlp: &Path) -> Option<String> {
    let mut cmd = Command::new(yt_dlp);
    cmd.arg("--version")
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    configure_hidden_command(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if ver.is_empty() {
        None
    } else {
        Some(ver)
    }
}

fn is_allowed_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    let allowed = [
        "bilibili.com",
        "bilivideo.com",
        "bilivideo.cn",
        "bilivideo.net",
        "hdslb.com",
        "akamaized.net",
        "acgvideo.com",
        "biliapi.net",
        "biliapi.com",
        "szbdyd.com",
        "mountaintoys.cn",
        "bilicdn1.com",
        "bilicdn2.com",
    ];
    allowed
        .iter()
        .any(|suffix| h == *suffix || h.ends_with(&format!(".{suffix}")))
}

fn extract_host(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = rest.split('/').next()?.split('?').next()?.split('#').next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let host = if authority.starts_with('[') {
        return None;
    } else {
        authority.split(':').next()?
    };
    Some(host.to_ascii_lowercase())
}

fn is_allowed_media_url(url: &str) -> bool {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return false;
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    matches!(extract_host(url), Some(host) if is_allowed_host(&host))
}

fn normalize_bilibili_input(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入 B 站视频链接或 BV / av 号".to_string());
    }
    if trimmed.starts_with('-') || trimmed.chars().any(|c| c.is_control()) {
        return Err("输入格式不合法".to_string());
    }

    // Pure BV ID (e.g. BV1xx411c7mD)
    if (trimmed.starts_with("BV") || trimmed.starts_with("bv"))
        && trimmed.len() >= 10
        && trimmed.len() <= 16
        && trimmed.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return Ok(format!("https://www.bilibili.com/video/{trimmed}"));
    }

    // Pure av ID (e.g. av170001)
    if (trimmed.starts_with("av") || trimmed.starts_with("AV"))
        && trimmed.len() >= 3
        && trimmed[2..].chars().all(|c| c.is_ascii_digit())
    {
        return Ok(format!("https://www.bilibili.com/video/{trimmed}"));
    }

    // Extract URL if user pasted share text containing a bilibili / b23 link
    let candidate = trimmed
        .split_whitespace()
        .find(|part| part.starts_with("https://") || part.starts_with("http://"))
        .unwrap_or(trimmed);

    if !(candidate.starts_with("https://") || candidate.starts_with("http://")) {
        return Err("请粘贴有效的 B 站视频链接（bilibili.com / b23.tv）或 BV 号".to_string());
    }

    let host = extract_host(candidate).ok_or_else(|| "链接格式不正确".to_string())?;
    let valid_host = host == "bilibili.com"
        || host == "www.bilibili.com"
        || host == "m.bilibili.com"
        || host == "b23.tv";
    if !valid_host {
        return Err("目前仅支持 B 站公开视频链接（bilibili.com / b23.tv）".to_string());
    }

    Ok(candidate.to_string())
}

async fn ensure_proxy_port(state: &BilibiliState) -> Result<u16, String> {
    if let Some(port) = state.proxy.lock().map_err(|_| "proxy lock error")?.port {
        return Ok(port);
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("无法启动本地代理端口: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取本地端口失败: {e}"))?
        .port();

    {
        let mut inner = state.proxy.lock().map_err(|_| "proxy lock error")?;
        if let Some(existing) = inner.port {
            return Ok(existing);
        }
        inner.port = Some(port);
    }

    let shared_proxy = state.proxy.clone();
    let shared_http = state.http.clone();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let proxy = shared_proxy.clone();
            let http = shared_http.clone();
            tokio::spawn(async move {
                let _ = handle_proxy_connection(stream, proxy, http).await;
            });
        }
    });

    Ok(port)
}

fn register_proxy_target(state: &BilibiliState, port: u16, url: String, fallback_mime: &str) -> String {
    let token = new_token();
    if let Ok(mut inner) = state.proxy.lock() {
        // Evict only oldest entries instead of clearing the entire map (keeps active playback alive)
        while inner.targets.len() >= 180 {
            if let Some(oldest) = inner.target_order.pop_front() {
                inner.targets.remove(&oldest);
            } else {
                break;
            }
        }
        inner.target_order.push_back(token.clone());
        inner.targets.insert(
            token.clone(),
            ProxyTarget {
                url,
                fallback_mime: fallback_mime.to_string(),
            },
        );
    }
    format!("http://127.0.0.1:{port}/stream/{token}")
}

fn register_proxy_mpd(
    state: &BilibiliState,
    port: u16,
    mpd_xml: String,
    audio_proxy_url: Option<String>,
) -> String {
    let token = new_token();
    if let Ok(mut inner) = state.proxy.lock() {
        while inner.mpds.len() >= 48 {
            if let Some(oldest) = inner.mpd_order.pop_front() {
                inner.mpds.remove(&oldest);
                inner.mpd_audio_urls.remove(&oldest);
            } else {
                break;
            }
        }
        inner.mpd_order.push_back(token.clone());
        inner.mpds.insert(token.clone(), mpd_xml);
        if let Some(au) = audio_proxy_url {
            inner.mpd_audio_urls.insert(token.clone(), au);
        }
    }
    format!("http://127.0.0.1:{port}/mpd/{token}.mpd")
}

fn guess_video_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("mov") => "video/quicktime",
        Some("ts") | Some("m2ts") | Some("mts") => "video/mp2t",
        Some("flv") => "video/x-flv",
        Some("ogv") | Some("ogg") => "video/ogg",
        Some("avi") => "video/x-msvideo",
        _ => "application/octet-stream",
    }
}

fn parse_byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let spec = header.trim().strip_prefix("bytes=")?.trim();
    // Single byte range only (ignore multi-range lists)
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    let start_s = start_s.trim();
    let end_s = end_s.trim();
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let len = suffix.min(total);
        return Some((total - len, total - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end: u64 = if end_s.is_empty() {
        total - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

const LOCAL_STREAM_CHUNK_BYTES: usize = 128 * 1024;

async fn serve_local_file(
    stream: &mut TcpStream,
    file_path: &Path,
    method: &str,
    range_header: Option<&str>,
) -> Result<(), std::io::Error> {
    let mut file = match tokio::fs::File::open(file_path).await {
        Ok(f) => f,
        Err(_) => {
            return write_simple_response(stream, "404 Not Found", "text/plain", b"file not found")
                .await;
        }
    };
    let meta = match file.metadata().await {
        Ok(m) if m.is_file() => m,
        _ => {
            return write_simple_response(stream, "404 Not Found", "text/plain", b"file not found")
                .await;
        }
    };
    let total = meta.len();
    let mime = guess_video_mime(file_path);

    let (status, start, end) = if let Some(raw_range) = range_header {
        match parse_byte_range(raw_range, total) {
            Some((s, e)) => ("206 Partial Content", s, e),
            None => {
                let header = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
                );
                stream.write_all(header.as_bytes()).await?;
                return stream.flush().await;
            }
        }
    } else if total == 0 {
        ("200 OK", 0, 0)
    } else {
        ("200 OK", 0, total - 1)
    };

    let content_length = if total == 0 { 0 } else { end - start + 1 };
    let mut header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {content_length}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\nCache-Control: no-store\r\nConnection: close\r\n"
    );
    if status == "206 Partial Content" {
        header.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n"));
    }
    header.push_str("\r\n");

    stream.write_all(header.as_bytes()).await?;
    if method == "HEAD" || content_length == 0 {
        return stream.flush().await;
    }

    if start > 0 {
        file.seek(SeekFrom::Start(start)).await?;
    }
    let mut remaining = content_length;
    let mut buf = vec![0u8; LOCAL_STREAM_CHUNK_BYTES.min(remaining.max(1) as usize)];
    while remaining > 0 {
        let to_read = (buf.len() as u64).min(remaining) as usize;
        let n = file.read(&mut buf[..to_read]).await?;
        if n == 0 {
            break;
        }
        if stream.write_all(&buf[..n]).await.is_err() {
            break;
        }
        remaining -= n as u64;
    }
    let _ = stream.flush().await;
    Ok(())
}

#[tauri::command]
pub async fn register_local_stream_url(
    state: State<'_, BilibiliState>,
    path: String,
) -> Result<String, String> {
    let pb = PathBuf::from(&path);
    if !pb.is_file() {
        return Err("本地视频文件不存在或无法访问".to_string());
    }
    let port = ensure_proxy_port(&state).await?;
    let ext = pb
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or_else(|| "mp4".to_string());

    let mut inner = state.proxy.lock().map_err(|_| "proxy lock error")?;
    let norm = path.replace('\\', "/").to_lowercase();
    if let Some(existing_token) = inner.local_paths_rev.get(&norm) {
        if inner.local_files.contains_key(existing_token) {
            return Ok(format!("http://127.0.0.1:{port}/local/{existing_token}.{ext}"));
        }
    }

    let token = new_token();
    while inner.local_files.len() >= 120 {
        if let Some(oldest) = inner.local_order.pop_front() {
            if let Some(old_path) = inner.local_files.remove(&oldest) {
                let old_norm = old_path.to_string_lossy().replace('\\', "/").to_lowercase();
                inner.local_paths_rev.remove(&old_norm);
            }
        } else {
            break;
        }
    }
    inner.local_order.push_back(token.clone());
    inner.local_paths_rev.insert(norm, token.clone());
    inner.local_files.insert(token.clone(), pb);
    Ok(format!("http://127.0.0.1:{port}/local/{token}.{ext}"))
}

async fn write_simple_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) -> Result<(), std::io::Error> {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await
}

async fn handle_proxy_connection(
    stream: TcpStream,
    proxy: Arc<Mutex<ProxyInner>>,
    http: reqwest::Client,
) -> Result<(), std::io::Error> {
    let _ = stream.set_nodelay(true);
    let mut reader = TokioBufReader::new(stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await? == 0 {
        return Ok(());
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let path = parts.next().unwrap_or("/").to_string();

    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_header = Some(v.trim().to_string());
            }
        }
    }

    let mut stream = reader.into_inner();

    if method == "OPTIONS" {
        let header = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nConnection: close\r\n\r\n";
        stream.write_all(header.as_bytes()).await?;
        return Ok(());
    }

    if let Some(rest) = path.strip_prefix("/mpd/") {
        let token = rest
            .split('?')
            .next()
            .unwrap_or("")
            .strip_suffix(".mpd")
            .unwrap_or("");
        let xml = proxy
            .lock()
            .ok()
            .and_then(|inner| inner.mpds.get(token).cloned());
        if let Some(body) = xml {
            let payload = if method == "HEAD" { &[][..] } else { body.as_bytes() };
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/dash+xml; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                body.len()
            );
            stream.write_all(header.as_bytes()).await?;
            if !payload.is_empty() {
                stream.write_all(payload).await?;
            }
            stream.flush().await?;
        } else {
            write_simple_response(&mut stream, "404 Not Found", "text/plain", b"not found").await?;
        }
        return Ok(());
    }

    if let Some(rest) = path.strip_prefix("/local/") {
        let bare = rest.split('?').next().unwrap_or("");
        let token = bare.split('.').next().unwrap_or("");
        let file_path = proxy
            .lock()
            .ok()
            .and_then(|inner| inner.local_files.get(token).cloned());
        if let Some(fp) = file_path {
            let _ = serve_local_file(&mut stream, &fp, &method, range_header.as_deref()).await;
        } else {
            write_simple_response(&mut stream, "404 Not Found", "text/plain", b"not found").await?;
        }
        return Ok(());
    }

    let token = path
        .strip_prefix("/stream/")
        .and_then(|s| s.split('?').next())
        .unwrap_or("");
    let target = proxy
        .lock()
        .ok()
        .and_then(|inner| inner.targets.get(token).cloned());

    let Some(target) = target else {
        write_simple_response(&mut stream, "404 Not Found", "text/plain", b"not found").await?;
        return Ok(());
    };

    if !is_allowed_media_url(&target.url) {
        write_simple_response(&mut stream, "403 Forbidden", "text/plain", b"forbidden").await?;
        return Ok(());
    }

    let mut req = http
        .get(&target.url)
        .header("Referer", BILI_REFERER)
        .header("User-Agent", BILI_USER_AGENT);
    if let Some(ref range) = range_header {
        req = req.header("Range", range);
    }

    let mut resp = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            write_simple_response(&mut stream, "502 Bad Gateway", "text/plain", b"upstream error")
                .await?;
            return Ok(());
        }
    };

    let status_code = resp.status();
    let status_text = format!(
        "{} {}",
        status_code.as_u16(),
        status_code.canonical_reason().unwrap_or("OK")
    );
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or(&target.fallback_mime)
        .to_string();
    let content_length = resp
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_range = resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let mut head = format!(
        "HTTP/1.1 {status_text}\r\nContent-Type: {content_type}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\nConnection: close\r\n"
    );
    if let Some(len) = content_length {
        head.push_str(&format!("Content-Length: {len}\r\n"));
    }
    if let Some(cr) = content_range {
        head.push_str(&format!("Content-Range: {cr}\r\n"));
    }
    head.push_str("\r\n");

    stream.write_all(head.as_bytes()).await?;
    if method == "HEAD" {
        stream.flush().await?;
        return Ok(());
    }

    while let Ok(Some(chunk)) = resp.chunk().await {
        if stream.write_all(&chunk).await.is_err() {
            break;
        }
    }
    let _ = stream.flush().await;
    Ok(())
}

fn parse_progress_line(line: &str) -> Option<(f32, Option<String>, Option<String>)> {
    if !line.contains("[download]") {
        return None;
    }
    let pct_idx = line.find('%')?;
    let before = line[..pct_idx].trim_end();
    let num_str = before.split_whitespace().last()?;
    let pct: f32 = num_str.parse().ok()?;

    let speed = line.find(" at ").and_then(|i| {
        let rest = &line[i + 4..];
        rest.split_whitespace().next().map(|s| s.to_string())
    });
    let eta = line.find(" ETA ").and_then(|i| {
        let rest = &line[i + 5..];
        rest.split_whitespace().next().map(|s| s.to_string())
    });
    Some((pct.clamp(0.0, 100.0), speed, eta))
}

#[tauri::command]
pub async fn get_bilibili_tool_status(
    custom_yt_dlp: Option<String>,
    custom_ffmpeg: Option<String>,
    cookies_file: Option<String>,
) -> ExternalToolStatus {
    tokio::task::spawn_blocking(move || {
        let ff = locate_tool_with_hint("ffmpeg", custom_ffmpeg.as_deref(), None);
        let ff_dir = ff.as_deref().and_then(|p| p.parent());
        let yt = locate_tool_with_hint("yt-dlp", custom_yt_dlp.as_deref(), ff_dir);
        let ff = ff.or_else(|| {
            let yt_dir = yt.as_deref().and_then(|p| p.parent());
            locate_tool_with_hint("ffmpeg", custom_ffmpeg.as_deref(), yt_dir)
        });
        let yt_ver = yt.as_deref().and_then(probe_yt_dlp_version);
        let detected_cookies = resolve_cookies_file(cookies_file.as_deref());

        ExternalToolStatus {
            yt_dlp_path: yt.map(|p| p.to_string_lossy().to_string()),
            yt_dlp_version: yt_ver,
            ffmpeg_path: ff.map(|p| p.to_string_lossy().to_string()),
            cookies_file_path: detected_cookies.map(|p| p.to_string_lossy().to_string()),
            app_dir: app_executable_dir().to_string_lossy().to_string(),
            default_download_dir: default_download_dir().to_string_lossy().to_string(),
        }
    })
    .await
    .unwrap_or_else(|_| ExternalToolStatus {
        yt_dlp_path: None,
        yt_dlp_version: None,
        ffmpeg_path: None,
        cookies_file_path: None,
        app_dir: app_executable_dir().to_string_lossy().to_string(),
        default_download_dir: default_download_dir().to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn open_local_folder(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        fs::create_dir_all(&target).map_err(|e| format!("无法创建目录: {e}"))?;
    }
    if !target.is_dir() {
        return Err("目标不是有效文件夹".to_string());
    }

    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("explorer");
        c.arg(&target);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg(&target);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(&target);
        c
    };

    configure_hidden_command(&mut cmd);
    cmd.spawn().map_err(|e| format!("无法打开文件夹: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn download_yt_dlp(
    app: AppHandle,
    state: State<'_, BilibiliState>,
) -> Result<String, String> {
    #[cfg(all(windows, target_arch = "aarch64"))]
    let download_url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_arm64.exe";
    #[cfg(all(windows, not(target_arch = "aarch64")))]
    let download_url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
    #[cfg(not(windows))]
    let download_url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp";

    #[cfg(windows)]
    let target_name = "yt-dlp.exe";
    #[cfg(not(windows))]
    let target_name = "yt-dlp";

    let exe_dir = app_executable_dir();
    if !exe_dir.exists() {
        fs::create_dir_all(&exe_dir).map_err(|e| format!("无法访问软件目录: {e}"))?;
    }
    let target_path = exe_dir.join(target_name);
    let tmp_path = exe_dir.join(format!("{target_name}.downloading"));

    let _ = app.emit(
        "yt-dlp-download-progress",
        ToolDownloadProgress {
            status: "starting".to_string(),
            percent: 0.0,
            downloaded_bytes: 0,
            total_bytes: None,
            file_path: None,
            message: Some("正在连接 GitHub 官方发布源…".to_string()),
        },
    );

    let emit_err = |msg: String| {
        let _ = fs::remove_file(&tmp_path);
        let _ = app.emit(
            "yt-dlp-download-progress",
            ToolDownloadProgress {
                status: "error".to_string(),
                percent: 0.0,
                downloaded_bytes: 0,
                total_bytes: None,
                file_path: None,
                message: Some(msg.clone()),
            },
        );
        Err(msg)
    };

    let mut file = match fs::File::create(&tmp_path) {
        Ok(f) => f,
        Err(e) => {
            return emit_err(format!("软件目录不可写入（请将 EXE 放到桌面或非系统盘文件夹后重试）: {e}"));
        }
    };

    let mut resp = match state
        .http
        .get(download_url)
        .header("User-Agent", "PureReel/1.0")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return emit_err(format!("无法连接 GitHub 下载 yt-dlp（如网络受限可手动下载后选择路径）: {e}"));
        }
    };

    if !resp.status().is_success() {
        return emit_err(format!(
            "下载失败（HTTP {}），请检查网络或改用手动下载",
            resp.status().as_u16()
        ));
    }

    let total_bytes = resp.content_length();
    let mut downloaded: u64 = 0;
    let mut last_emit_bytes: u64 = 0;
    let mut header_bytes: Vec<u8> = Vec::with_capacity(2);

    while let Some(chunk) = match resp.chunk().await {
        Ok(c) => c,
        Err(e) => return emit_err(format!("下载中断，请重试: {e}")),
    } {
        if header_bytes.len() < 2 {
            let need = 2 - header_bytes.len();
            let take = chunk.len().min(need);
            header_bytes.extend_from_slice(&chunk[..take]);
        }
        if let Err(e) = file.write_all(&chunk) {
            return emit_err(format!("写入文件失败: {e}"));
        }
        downloaded += chunk.len() as u64;
        if downloaded - last_emit_bytes >= 200 * 1024 || total_bytes == Some(downloaded) {
            last_emit_bytes = downloaded;
            let pct = total_bytes
                .filter(|t| *t > 0)
                .map(|t| ((downloaded as f64 / t as f64) * 100.0).clamp(0.0, 99.0) as f32)
                .unwrap_or(0.0);
            let _ = app.emit(
                "yt-dlp-download-progress",
                ToolDownloadProgress {
                    status: "downloading".to_string(),
                    percent: pct,
                    downloaded_bytes: downloaded,
                    total_bytes,
                    file_path: None,
                    message: None,
                },
            );
        }
    }

    if let Err(e) = file.flush() {
        return emit_err(format!("保存文件失败: {e}"));
    }
    drop(file);

    if downloaded < 1024 * 1024 {
        return emit_err("下载的文件不完整，请检查网络后重试".to_string());
    }
    #[cfg(windows)]
    {
        if header_bytes.len() < 2 || header_bytes[0] != 0x4D || header_bytes[1] != 0x5A {
            return emit_err("下载内容不是有效的 Windows 可执行文件".to_string());
        }
    }

    if target_path.exists() {
        let _ = fs::remove_file(&target_path);
    }
    if let Err(e) = fs::rename(&tmp_path, &target_path) {
        return emit_err(format!("保存 yt-dlp 失败: {e}"));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(&target_path) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = fs::set_permissions(&target_path, perms);
        }
    }

    let final_path = target_path.to_string_lossy().to_string();
    let _ = app.emit(
        "yt-dlp-download-progress",
        ToolDownloadProgress {
            status: "done".to_string(),
            percent: 100.0,
            downloaded_bytes: downloaded,
            total_bytes: Some(downloaded),
            file_path: Some(final_path.clone()),
            message: Some("yt-dlp 下载完成".to_string()),
        },
    );

    Ok(final_path)
}

fn extract_bvid_or_aid(id: &str, url: &str) -> Option<(bool, String)> {
    // Try id first (strip optional _pN multi-part suffix)
    let id_base = id.split("_p").next().unwrap_or(id).trim();
    if (id_base.starts_with("BV") || id_base.starts_with("bv"))
        && id_base.len() >= 10
        && id_base.len() <= 16
        && id_base.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return Some((true, id_base.to_string()));
    }
    if (id_base.starts_with("av") || id_base.starts_with("AV"))
        && id_base.len() >= 3
        && id_base[2..].chars().all(|c| c.is_ascii_digit())
    {
        return Some((false, id_base[2..].to_string()));
    }
    // Fallback: parse BV / av segment from URL
    for seg in url.split(['/', '?', '&', '#']) {
        if (seg.starts_with("BV") || seg.starts_with("bv"))
            && seg.len() >= 10
            && seg.len() <= 16
            && seg.chars().all(|c| c.is_ascii_alphanumeric())
        {
            return Some((true, seg.to_string()));
        }
        if (seg.starts_with("av") || seg.starts_with("AV"))
            && seg.len() >= 3
            && seg[2..].chars().all(|c| c.is_ascii_digit())
        {
            return Some((false, seg[2..].to_string()));
        }
    }
    None
}

fn extract_part_number(id: &str, url: &str) -> usize {
    if let Some((_, p_str)) = id.rsplit_once("_p") {
        if let Ok(p) = p_str.parse::<usize>() {
            if p >= 1 {
                return p;
            }
        }
    }
    if let Some(query) = url.split('?').nth(1) {
        let query = query.split('#').next().unwrap_or(query);
        for kv in query.split('&') {
            if let Some(val) = kv.strip_prefix("p=") {
                if let Ok(p) = val.parse::<usize>() {
                    if p >= 1 {
                        return p;
                    }
                }
            }
        }
    }
    1
}

async fn fetch_bilibili_muxed_mp4(
    http: &reqwest::Client,
    id: &str,
    url: &str,
) -> Option<(u32, String, String)> {
    let (is_bvid, vid) = extract_bvid_or_aid(id, url)?;
    let part = extract_part_number(id, url);

    let view_url = if is_bvid {
        format!("https://api.bilibili.com/x/web-interface/view?bvid={vid}")
    } else {
        format!("https://api.bilibili.com/x/web-interface/view?aid={vid}")
    };
    let view_resp = http
        .get(&view_url)
        .header("Referer", BILI_REFERER)
        .header("User-Agent", BILI_USER_AGENT)
        .send()
        .await
        .ok()?;
    let view_text = view_resp.text().await.ok()?;
    let view_json: Value = serde_json::from_str(&view_text).ok()?;
    let data = view_json.get("data")?;

    let cid = data
        .get("pages")
        .and_then(|v| v.as_array())
        .and_then(|pages| pages.get(part.saturating_sub(1)))
        .and_then(|p| p.get("cid"))
        .or_else(|| data.get("cid"))
        .and_then(|v| v.as_u64())?;

    let play_url = if is_bvid {
        format!(
            "https://api.bilibili.com/x/player/playurl?bvid={vid}&cid={cid}&qn=80&fnval=1&platform=html5&high_quality=1&try_look=1"
        )
    } else {
        format!(
            "https://api.bilibili.com/x/player/playurl?avid={vid}&cid={cid}&qn=80&fnval=1&platform=html5&high_quality=1&try_look=1"
        )
    };
    let play_resp = http
        .get(&play_url)
        .header("Referer", BILI_REFERER)
        .header("Origin", "https://www.bilibili.com")
        .header("User-Agent", BILI_USER_AGENT)
        .send()
        .await
        .ok()?;
    let play_text = play_resp.text().await.ok()?;
    let play_json: Value = serde_json::from_str(&play_text).ok()?;
    let p_data = play_json.get("data")?;
    let stream = p_data
        .get("durl")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|item| item.get("url"))
        .and_then(|v| v.as_str())?;

    if !is_allowed_media_url(stream) {
        return None;
    }

    let qn = p_data.get("quality").and_then(|v| v.as_u64()).unwrap_or(64);
    let (h, label) = match qn {
        116 | 112 | 80 => (1080u32, "1080P".to_string()),
        64 => (720u32, "720P".to_string()),
        32 => (480u32, "480P".to_string()),
        16 => (360u32, "360P".to_string()),
        _ => (0u32, "直链 MP4".to_string()),
    };

    Some((h, stream.to_string(), label))
}

fn xml_escape_attr(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Pure-Rust RFC 1321 MD5 hex digest (used strictly for Bilibili WBI `w_rid` query signing).
fn md5_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20,
        5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];

    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, w) in chunk.chunks_exact(4).enumerate() {
            m[i] = u32::from_le_bytes([w[0], w[1], w[2], w[3]]);
        }
        let mut a = a0;
        let mut b = b0;
        let mut c = c0;
        let mut d = d0;
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = String::with_capacity(32);
    for word in [a0, b0, c0, d0] {
        for byte in word.to_le_bytes() {
            out.push_str(&format!("{byte:02x}"));
        }
    }
    out
}

fn wbi_mixin_key(img_key: &str, sub_key: &str) -> String {
    const TAB: [usize; 64] = [
        46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42,
        19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51,
        30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
    ];
    let raw: Vec<char> = img_key.chars().chain(sub_key.chars()).collect();
    TAB.iter()
        .filter_map(|&idx| raw.get(idx).copied())
        .take(32)
        .collect()
}

fn extract_wbi_stem(url: &str) -> Option<String> {
    let fname = url.rsplit('/').next()?;
    let stem = fname.split('.').next()?;
    if stem.is_empty() {
        None
    } else {
        Some(stem.to_string())
    }
}

fn sign_wbi_query(mut params: Vec<(&'static str, String)>, mixin_key: &str) -> String {
    let wts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    params.push(("wts", wts.to_string()));
    params.sort_by(|a, b| a.0.cmp(b.0));

    let query = params
        .iter()
        .map(|(k, v)| {
            let clean: String = v
                .chars()
                .filter(|c| !matches!(c, '!' | '\'' | '(' | ')' | '*'))
                .collect();
            format!("{k}={clean}")
        })
        .collect::<Vec<_>>()
        .join("&");

    let w_rid = md5_hex(format!("{query}{mixin_key}").as_bytes());
    format!("{query}&w_rid={w_rid}")
}

async fn fetch_bili_guest_cookies(http: &reqwest::Client) -> Option<String> {
    let resp = http
        .get("https://api.bilibili.com/x/frontend/finger/spi")
        .header("Referer", BILI_REFERER)
        .header("User-Agent", BILI_USER_AGENT)
        .send()
        .await
        .ok()?;
    let text = resp.text().await.ok()?;
    let json: Value = serde_json::from_str(&text).ok()?;
    let data = json.get("data")?;
    let b3 = data.get("b_3").and_then(|v| v.as_str()).unwrap_or("");
    let b4 = data.get("b_4").and_then(|v| v.as_str()).unwrap_or("");
    if b3.is_empty() && b4.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    if !b3.is_empty() {
        parts.push(format!("buvid3={b3}"));
    }
    if !b4.is_empty() {
        parts.push(format!("buvid4={b4}"));
    }
    let b_nut = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if b_nut > 0 {
        parts.push(format!("b_nut={b_nut}"));
    }
    Some(parts.join("; "))
}

const MAX_COOKIES_FILE_BYTES: u64 = 4 * 1024 * 1024;

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn validate_cookie_browser(raw: Option<&str>) -> Option<&'static str> {
    match raw?.trim().to_ascii_lowercase().as_str() {
        "firefox" => Some("firefox"),
        "edge" => Some("edge"),
        "chrome" => Some("chrome"),
        _ => None,
    }
}

fn resolve_cookies_file(custom: Option<&str>) -> Option<PathBuf> {
    if let Some(raw) = custom {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let exe_dir = app_executable_dir();
    let in_data = exe_dir.join("data").join("cookies.txt");
    if in_data.is_file() {
        return Some(in_data);
    }
    let next_to_exe = exe_dir.join("cookies.txt");
    if next_to_exe.is_file() {
        return Some(next_to_exe);
    }
    None
}

fn parse_netscape_bili_cookies(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_COOKIES_FILE_BYTES {
        return None;
    }
    let content = fs::read_to_string(path).ok()?;
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let clean = if let Some(rest) = line.strip_prefix("#HttpOnly_") {
            rest
        } else if line.starts_with('#') {
            continue;
        } else {
            line
        };
        let cols: Vec<&str> = clean.split('\t').collect();
        if cols.len() < 7 {
            continue;
        }
        let domain = cols[0].trim().to_ascii_lowercase();
        let is_bili = domain == "bilibili.com" || domain.ends_with(".bilibili.com");
        if !is_bili {
            continue;
        }
        let name = cols[5].trim();
        let value = cols[6].trim();
        if name.is_empty() || name.contains(';') || value.contains(';') || name.contains('=') {
            continue;
        }
        if let Some(&idx) = seen.get(name) {
            pairs[idx].1 = value.to_string();
        } else {
            seen.insert(name.to_string(), pairs.len());
            pairs.push((name.to_string(), value.to_string()));
        }
    }
    if pairs.is_empty() {
        return None;
    }
    Some(
        pairs
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; "),
    )
}

fn merge_cookie_header(auth_cookie: Option<&str>, guest_cookie: Option<&str>) -> Option<String> {
    let auth = auth_cookie.map(|s| s.trim()).filter(|s| !s.is_empty());
    let guest = guest_cookie.map(|s| s.trim()).filter(|s| !s.is_empty());
    match (auth, guest) {
        (None, None) => None,
        (Some(a), None) => Some(a.to_string()),
        (None, Some(g)) => Some(g.to_string()),
        (Some(a), Some(g)) => {
            let existing_keys: Vec<String> = a
                .split(';')
                .filter_map(|p| p.split('=').next().map(|k| k.trim().to_ascii_lowercase()))
                .collect();
            let mut combined = a.to_string();
            for pair in g.split(';') {
                let p = pair.trim();
                if let Some(k) = p.split('=').next() {
                    let kl = k.trim().to_ascii_lowercase();
                    if !kl.is_empty() && !existing_keys.contains(&kl) {
                        combined.push_str("; ");
                        combined.push_str(p);
                    }
                }
            }
            Some(combined)
        }
    }
}

fn apply_yt_dlp_cookie_args(
    cmd: &mut Command,
    cookies_browser: Option<&'static str>,
    cookies_file: Option<&Path>,
) {
    if let Some(path) = cookies_file {
        cmd.arg("--cookies").arg(path);
    } else if let Some(browser) = cookies_browser {
        cmd.arg("--cookies-from-browser").arg(browser);
    }
}

fn cookie_error_hint(cookies_browser: Option<&str>, stderr: &str) -> &'static str {
    if cookies_browser.is_some() {
        let lower = stderr.to_ascii_lowercase();
        if lower.contains("cookie")
            || lower.contains("dpapi")
            || lower.contains("decrypt")
            || lower.contains("permission")
            || lower.contains("database")
            || lower.contains("locked")
            || lower.contains("app-bound")
            || lower.contains("key")
        {
            return "（读取浏览器登录态失败：新版 Chrome/Edge 可能锁定或加密了 Cookie，建议改用 Firefox 或导出的 cookies.txt）";
        }
    }
    ""
}

async fn fetch_bili_wbi_mixin(http: &reqwest::Client, cookie: Option<&str>) -> Option<String> {
    let mut req = http
        .get("https://api.bilibili.com/x/web-interface/nav")
        .header("Referer", BILI_REFERER)
        .header("Origin", "https://www.bilibili.com")
        .header("User-Agent", BILI_USER_AGENT);
    if let Some(c) = cookie {
        req = req.header("Cookie", c);
    }
    let resp = req.send().await.ok()?;
    let text = resp.text().await.ok()?;
    let json: Value = serde_json::from_str(&text).ok()?;
    let wbi = json.get("data")?.get("wbi_img")?;
    let img = extract_wbi_stem(wbi.get("img_url")?.as_str()?)?;
    let sub = extract_wbi_stem(wbi.get("sub_url")?.as_str()?)?;
    Some(wbi_mixin_key(&img, &sub))
}

fn dash_max_height(json: &Value) -> u64 {
    json.get("data")
        .and_then(|d| d.get("dash"))
        .and_then(|dash| dash.get("video"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("height").and_then(|h| h.as_u64()))
                .max()
                .unwrap_or(0)
        })
        .unwrap_or(0)
}

fn dash_quality_score(json: &Value) -> (u64, bool, u64) {
    let arr = match json
        .get("data")
        .and_then(|d| d.get("dash"))
        .and_then(|dash| dash.get("video"))
        .and_then(|v| v.as_array())
    {
        Some(a) => a,
        None => return (0, false, 0),
    };
    let max_h = arr
        .iter()
        .filter_map(|item| item.get("height").and_then(|h| h.as_u64()))
        .max()
        .unwrap_or(0);
    if max_h == 0 {
        return (0, false, 0);
    }
    let mut has_h264_max = false;
    let mut max_bw = 0u64;
    for item in arr {
        let h = item.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
        if h != max_h {
            continue;
        }
        let codecid = item.get("codecid").and_then(|v| v.as_u64()).unwrap_or(0);
        let codecs = item.get("codecs").and_then(|v| v.as_str()).unwrap_or("");
        if codecid == 7 || codecs.starts_with("avc") {
            has_h264_max = true;
        }
        let bw = item.get("bandwidth").and_then(|v| v.as_u64()).unwrap_or(0);
        if bw > max_bw {
            max_bw = bw;
        }
    }
    (max_h, has_h264_max, max_bw)
}

async fn request_bili_playurl(
    http: &reqwest::Client,
    url: &str,
    referer: &str,
    cookie: Option<&str>,
) -> Option<Value> {
    let mut req = http
        .get(url)
        .header("Referer", referer)
        .header("Origin", "https://www.bilibili.com")
        .header("User-Agent", BILI_USER_AGENT);
    if let Some(c) = cookie {
        req = req.header("Cookie", c);
    }
    let resp = req.send().await.ok()?;
    let text = resp.text().await.ok()?;
    let json: Value = serde_json::from_str(&text).ok()?;
    if json.get("code").and_then(|c| c.as_i64()) != Some(0) {
        return None;
    }
    if dash_max_height(&json) == 0 {
        return None;
    }
    Some(json)
}

async fn fetch_bilibili_dash_mpd(
    state: &BilibiliState,
    port: u16,
    id: &str,
    url: &str,
    fallback_dur: Option<f64>,
    auth_cookie: Option<&str>,
) -> Option<(String, String)> {
    let (is_bvid, vid) = extract_bvid_or_aid(id, url)?;
    let part = extract_part_number(id, url);

    let has_auth = auth_cookie
        .map(|c| c.contains("SESSDATA="))
        .unwrap_or(false);
    let guest_cookie = fetch_bili_guest_cookies(&state.http).await;
    let merged_cookie = merge_cookie_header(auth_cookie, guest_cookie.as_deref());
    let page_ref = if is_bvid {
        format!("https://www.bilibili.com/video/{vid}/")
    } else {
        format!("https://www.bilibili.com/video/av{vid}/")
    };

    let view_url = if is_bvid {
        format!("https://api.bilibili.com/x/web-interface/view?bvid={vid}")
    } else {
        format!("https://api.bilibili.com/x/web-interface/view?aid={vid}")
    };
    let mut view_req = state
        .http
        .get(&view_url)
        .header("Referer", &page_ref)
        .header("Origin", "https://www.bilibili.com")
        .header("User-Agent", BILI_USER_AGENT);
    if let Some(ref c) = merged_cookie {
        view_req = view_req.header("Cookie", c);
    }
    let view_resp = view_req.send().await.ok()?;
    let view_text = view_resp.text().await.ok()?;
    let view_json: Value = serde_json::from_str(&view_text).ok()?;
    let data = view_json.get("data")?;

    let cid = data
        .get("pages")
        .and_then(|v| v.as_array())
        .and_then(|pages| pages.get(part.saturating_sub(1)))
        .and_then(|p| p.get("cid"))
        .or_else(|| data.get("cid"))
        .and_then(|v| v.as_u64())?;

    // 1) Try WBI-signed playurl with fnval=4048 + fourk=1.
    //    Authenticated cookies omit try_look=1 so Bilibili returns the account's exact max tier (4K/1080P60/1080P+).
    let mut best_json: Option<Value> = None;
    let consider = |best: &mut Option<Value>, candidate: Value| {
        let cand_score = dash_quality_score(&candidate);
        let best_score = best.as_ref().map(dash_quality_score).unwrap_or((0, false, 0));
        if cand_score > best_score {
            *best = Some(candidate);
        }
    };
    if let Some(mixin) = fetch_bili_wbi_mixin(&state.http, merged_cookie.as_deref()).await {
        for qn in ["127", "120", "80"] {
            let mut params = vec![
                (if is_bvid { "bvid" } else { "avid" }, vid.clone()),
                ("cid", cid.to_string()),
                ("fnval", "4048".to_string()),
                ("fnver", "0".to_string()),
                ("fourk", "1".to_string()),
                ("qn", qn.to_string()),
            ];
            if !has_auth {
                params.push(("try_look", "1".to_string()));
            }
            let signed = sign_wbi_query(std::mem::take(&mut params), &mixin);
            let wbi_url = format!("https://api.bilibili.com/x/player/wbi/playurl?{signed}");
            if let Some(j) =
                request_bili_playurl(&state.http, &wbi_url, &page_ref, merged_cookie.as_deref()).await
            {
                consider(&mut best_json, j);
            }
            let (bh, has_avc, _) = best_json.as_ref().map(dash_quality_score).unwrap_or((0, false, 0));
            if bh >= if has_auth { 2160 } else { 1080 } && has_avc {
                break;
            }
        }
    }

    // 2) Fallback / compare with legacy playurl whenever best is below target tier or lacks H.264
    let (bh, has_avc, _) = best_json.as_ref().map(dash_quality_score).unwrap_or((0, false, 0));
    if bh < if has_auth { 2160 } else { 1080 } || !has_avc {
        let look_suffix = if has_auth { "" } else { "&try_look=1" };
        for qn in ["127", "120", "80"] {
            let legacy_url = if is_bvid {
                format!(
                    "https://api.bilibili.com/x/player/playurl?bvid={vid}&cid={cid}&qn={qn}&fnval=4048&fnver=0&fourk=1{look_suffix}"
                )
            } else {
                format!(
                    "https://api.bilibili.com/x/player/playurl?avid={vid}&cid={cid}&qn={qn}&fnval=4048&fnver=0&fourk=1{look_suffix}"
                )
            };
            if let Some(j) =
                request_bili_playurl(&state.http, &legacy_url, &page_ref, merged_cookie.as_deref()).await
            {
                consider(&mut best_json, j);
            }
            let (cur_h, cur_avc, _) = best_json.as_ref().map(dash_quality_score).unwrap_or((0, false, 0));
            if cur_h >= if has_auth { 2160 } else { 1080 } && cur_avc {
                break;
            }
        }
    }

    let play_json = best_json?;
    let p_data = play_json.get("data")?;
    let dash = p_data.get("dash")?;

    let dur_sec = p_data
        .get("timelength")
        .and_then(|v| v.as_f64())
        .map(|ms| ms / 1000.0)
        .or_else(|| dash.get("duration").and_then(|v| v.as_f64()))
        .or(fallback_dur)
        .filter(|d| d.is_finite() && *d > 0.0)?;

    let raw_videos = dash.get("video").and_then(|v| v.as_array())?;
    let raw_audios = dash.get("audio").and_then(|v| v.as_array())?;

    struct DashRep {
        id: String,
        mime: String,
        codecs: String,
        bandwidth: u64,
        width: u64,
        height: u64,
        init_range: String,
        index_range: String,
        proxy_url: String,
        is_h264: bool,
    }

    let parse_rep = |item: &Value, fallback_mime: &str| -> Option<(String, String, String, u64, u64, u64, String, String, String, bool)> {
        let stream_url = item
            .get("baseUrl")
            .or_else(|| item.get("base_url"))
            .and_then(|v| v.as_str())?;
        if !is_allowed_media_url(stream_url) {
            return None;
        }
        let seg = item.get("SegmentBase").or_else(|| item.get("segment_base"))?;
        let init_range = seg
            .get("Initialization")
            .or_else(|| seg.get("initialization"))
            .and_then(|v| v.as_str())?
            .to_string();
        let index_range = seg
            .get("indexRange")
            .or_else(|| seg.get("index_range"))
            .and_then(|v| v.as_str())?
            .to_string();
        let codecs = item.get("codecs").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let mime = item
            .get("mimeType")
            .or_else(|| item.get("mime_type"))
            .and_then(|v| v.as_str())
            .unwrap_or(fallback_mime)
            .to_string();
        let bw = item.get("bandwidth").and_then(|v| v.as_u64()).unwrap_or(0);
        let w = item.get("width").and_then(|v| v.as_u64()).unwrap_or(0);
        let h = item.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
        let rid = item.get("id").and_then(|v| v.as_u64()).unwrap_or(0).to_string();
        let codecid = item.get("codecid").and_then(|v| v.as_u64()).unwrap_or(0);
        let is_h264 = codecid == 7 || codecs.starts_with("avc");
        Some((rid, mime, codecs, bw, w, h, init_range, index_range, stream_url.to_string(), is_h264))
    };

    // Sort by height DESC, prefer H.264 within the SAME height (never drop 720P/1080P HEVC/AV1!), then bitrate DESC
    let mut all_videos: Vec<_> = raw_videos
        .iter()
        .filter_map(|v| parse_rep(v, "video/mp4"))
        .collect();
    if all_videos.is_empty() {
        return None;
    }
    all_videos.sort_by(|a, b| {
        b.5.cmp(&a.5)
            .then_with(|| b.9.cmp(&a.9))
            .then_with(|| b.3.cmp(&a.3))
    });

    let mut chosen_videos: Vec<DashRep> = Vec::new();
    let mut seen_heights: Vec<u64> = Vec::new();
    for (rid, mime, codecs, bw, w, h, init_r, idx_r, raw_u, is_h264) in all_videos {
        if h > 0 && seen_heights.contains(&h) {
            continue;
        }
        seen_heights.push(h);
        let proxy_u = register_proxy_target(state, port, raw_u, &mime);
        chosen_videos.push(DashRep {
            id: format!("v-{rid}-{h}"),
            mime,
            codecs,
            bandwidth: bw.max(100_000),
            width: w,
            height: h,
            init_range: init_r,
            index_range: idx_r,
            proxy_url: proxy_u,
            is_h264,
        });
        if chosen_videos.len() >= 6 {
            break;
        }
    }
    if chosen_videos.is_empty() {
        return None;
    }

    let mut all_audios: Vec<_> = raw_audios
        .iter()
        .filter_map(|a| parse_rep(a, "audio/mp4"))
        .collect();
    if all_audios.is_empty() {
        return None;
    }
    // Prefer standard AAC (mp4a) highest bitrate for universal WebView2 decoding
    all_audios.sort_by(|a, b| {
        let a_aac = a.2.starts_with("mp4a");
        let b_aac = b.2.starts_with("mp4a");
        b_aac.cmp(&a_aac).then_with(|| b.3.cmp(&a.3))
    });
    let (a_rid, a_mime, a_codecs, a_bw, _, _, a_init, a_idx, a_raw_u, _) = all_audios.remove(0);
    let a_proxy_u = register_proxy_target(state, port, a_raw_u, &a_mime);

    let max_h = chosen_videos.iter().map(|v| v.height).max().unwrap_or(0);
    let mut video_xml = String::new();
    for v in &chosen_videos {
        let _ = v.is_h264;
        video_xml.push_str(&format!(
            r#"<Representation id="{}" mimeType="{}" codecs="{}" bandwidth="{}" width="{}" height="{}"><BaseURL>{}</BaseURL><SegmentBase indexRange="{}"><Initialization range="{}"/></SegmentBase></Representation>"#,
            xml_escape_attr(&v.id),
            xml_escape_attr(&v.mime),
            xml_escape_attr(&v.codecs),
            v.bandwidth,
            v.width,
            v.height,
            xml_escape_attr(&v.proxy_url),
            xml_escape_attr(&v.index_range),
            xml_escape_attr(&v.init_range),
        ));
    }

    let mpd_xml = format!(
        r#"<?xml version="1.0" encoding="utf-8"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT{dur_sec:.3}S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"><Period><AdaptationSet contentType="video" segmentAlignment="true" startWithSAP="1">{video_xml}</AdaptationSet><AdaptationSet contentType="audio" segmentAlignment="true" startWithSAP="1"><Representation id="a-{}" mimeType="{}" codecs="{}" bandwidth="{}"><BaseURL>{}</BaseURL><SegmentBase indexRange="{}"><Initialization range="{}"/></SegmentBase></Representation></AdaptationSet></Period></MPD>"#,
        xml_escape_attr(&a_rid),
        xml_escape_attr(&a_mime),
        xml_escape_attr(&a_codecs),
        a_bw.max(64_000),
        xml_escape_attr(&a_proxy_u),
        xml_escape_attr(&a_idx),
        xml_escape_attr(&a_init),
    );

    let mpd_url = register_proxy_mpd(state, port, mpd_xml, Some(a_proxy_u));
    let top_rid: u64 = chosen_videos
        .iter()
        .max_by_key(|v| (v.height, v.bandwidth))
        .and_then(|v| v.id.split('-').nth(1)?.parse::<u64>().ok())
        .unwrap_or(0);
    let label = if max_h >= 4320 || top_rid == 127 {
        "8K DASH".to_string()
    } else if max_h >= 2160 || top_rid == 120 {
        "4K DASH".to_string()
    } else if top_rid == 116 {
        "1080P60 DASH".to_string()
    } else if top_rid == 112 {
        "1080P 高码率 DASH".to_string()
    } else if max_h > 0 {
        format!("{max_h}P DASH 高清")
    } else {
        "DASH 高清".to_string()
    };

    Some((mpd_url, label))
}

#[tauri::command]
pub async fn parse_bilibili_video(
    state: State<'_, BilibiliState>,
    input: String,
    custom_yt_dlp: Option<String>,
    custom_ffmpeg: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
) -> Result<BilibiliVideoInfo, String> {
    let normalized = normalize_bilibili_input(&input)?;
    let ff = locate_tool_with_hint("ffmpeg", custom_ffmpeg.as_deref(), None);
    let ff_dir = ff.as_deref().and_then(|p| p.parent());
    let yt_dlp = locate_tool_with_hint("yt-dlp", custom_yt_dlp.as_deref(), ff_dir)
        .ok_or_else(|| "未检测到 yt-dlp，请先将 yt-dlp.exe 放在软件同目录或手动选择路径".to_string())?;
    let has_ffmpeg = ff.is_some()
        || locate_tool_with_hint("ffmpeg", custom_ffmpeg.as_deref(), yt_dlp.parent()).is_some();

    let browser_opt = validate_cookie_browser(cookies_browser.as_deref());
    let file_opt = if browser_opt.is_some() {
        resolve_cookies_file(cookies_file.as_deref()).filter(|_| {
            cookies_file
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
        })
    } else {
        resolve_cookies_file(cookies_file.as_deref())
    };

    let url_clone = normalized.clone();
    let yt_clone = yt_dlp.clone();
    let file_clone = file_opt.clone();
    let (raw_json, extracted_auth_cookie) =
        tokio::task::spawn_blocking(move || -> Result<(String, Option<String>), String> {
            let mut cmd = Command::new(&yt_clone);
            cmd.env("PYTHONUTF8", "1")
                .env("PYTHONIOENCODING", "utf-8")
                .args(["-J", "--no-playlist", "--no-warnings"]);

            let mut tmp_guard: Option<TempFileGuard> = None;
            let mut auth_cookie = file_clone.as_deref().and_then(parse_netscape_bili_cookies);

            if let Some(ref fpath) = file_clone {
                cmd.arg("--cookies").arg(fpath);
            } else if let Some(browser) = browser_opt {
                cmd.arg("--cookies-from-browser").arg(browser);
                // Export to an ephemeral temp file only long enough to read .bilibili.com cookies into memory
                let seq = TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed);
                let tmp_path = env::temp_dir()
                    .join(format!("purereel_ck_{}_{}.txt", std::process::id(), seq));
                cmd.arg("--cookies").arg(&tmp_path);
                tmp_guard = Some(TempFileGuard(tmp_path));
            }

            cmd.arg("--")
                .arg(&url_clone)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            configure_hidden_command(&mut cmd);
            let output = cmd
                .output()
                .map_err(|e| format!("启动 yt-dlp 失败: {e}"))?;
            if let Some(ref guard) = tmp_guard {
                if auth_cookie.is_none() && guard.0.is_file() {
                    auth_cookie = parse_netscape_bili_cookies(&guard.0);
                }
            }
            drop(tmp_guard);
            if !output.status.success() {
                let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
                let hint = cookie_error_hint(browser_opt, &err);
                return Err(if err.is_empty() {
                    format!("解析失败，请确认该视频为公开可访问内容{hint}")
                } else {
                    format!("解析失败：{err}{hint}")
                });
            }
            Ok((String::from_utf8_lossy(&output.stdout).to_string(), auth_cookie))
        })
        .await
        .map_err(|e| format!("解析任务异常: {e}"))??;

    let json: Value =
        serde_json::from_str(&raw_json).map_err(|e| format!("解析返回数据异常: {e}"))?;

    let id = json
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("bilibili")
        .to_string();
    let title = json
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("未命名 B 站视频")
        .to_string();
    let uploader = json
        .get("uploader")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let duration = json.get("duration").and_then(|v| v.as_f64());
    let raw_cover = json
        .get("thumbnail")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut formats_out: Vec<BilibiliQualityOption> = Vec::new();
    let mut best_muxed: Option<(u32, String, String)> = None; // (height, url, label)

    if let Some(arr) = json.get("formats").and_then(|v| v.as_array()) {
        let mut seen_heights_video: Vec<u32> = Vec::new();
        for f in arr {
            let fmt_id = match f.get("format_id").and_then(|v| v.as_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            let ext = f
                .get("ext")
                .and_then(|v| v.as_str())
                .unwrap_or("mp4")
                .to_string();
            let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
            let acodec = f.get("acodec").and_then(|v| v.as_str()).unwrap_or("none");
            let has_video = vcodec != "none";
            let has_audio = acodec != "none";
            if !has_video {
                continue;
            }
            let height = f
                .get("height")
                .and_then(|v| v.as_u64())
                .map(|h| h as u32);
            let file_size = f
                .get("filesize")
                .or_else(|| f.get("filesize_approx"))
                .and_then(|v| v.as_u64());
            let f_url = f.get("url").and_then(|v| v.as_str());

            if has_audio {
                let h_val = height.unwrap_or(0);
                let label = if h_val > 0 {
                    format!("{h_val}P · 直链 MP4（秒播）")
                } else {
                    format!("默认清晰度 · {ext}")
                };
                if let Some(u) = f_url {
                    if is_allowed_media_url(u) {
                        let prefer = best_muxed
                            .as_ref()
                            .map(|(bh, _, _)| {
                                h_val > *bh || (h_val == *bh && ext.eq_ignore_ascii_case("mp4"))
                            })
                            .unwrap_or(true);
                        if prefer {
                            best_muxed = Some((
                                h_val,
                                u.to_string(),
                                if h_val > 0 {
                                    format!("{h_val}P")
                                } else {
                                    "默认画质".to_string()
                                },
                            ));
                        }
                    }
                }
                formats_out.push(BilibiliQualityOption {
                    format_id: fmt_id,
                    label,
                    ext,
                    height,
                    has_audio: true,
                    requires_ffmpeg: false,
                    file_size,
                });
            } else if let Some(h) = height {
                if !seen_heights_video.contains(&h) && h >= 480 {
                    seen_heights_video.push(h);
                    formats_out.push(BilibiliQualityOption {
                        format_id: format!("{fmt_id}+bestaudio/best"),
                        label: format!("{h}P 高清（音视频合并）"),
                        ext: "mp4".to_string(),
                        height: Some(h),
                        has_audio: false,
                        requires_ffmpeg: true,
                        file_size,
                    });
                }
            }
        }
    }

    // Sort highest quality first; keep muxed streams clearly labelled
    formats_out.sort_by(|a, b| {
        let ha = a.height.unwrap_or(0);
        let hb = b.height.unwrap_or(0);
        hb.cmp(&ha).then_with(|| b.has_audio.cmp(&a.has_audio))
    });

    // Always put a friendly smart preset at the top
    let smart_label = if has_ffmpeg {
        "最佳画质（自动合并 MP4）".to_string()
    } else {
        "最佳直链 MP4（免 ffmpeg）".to_string()
    };
    let smart_format = if has_ffmpeg {
        "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best".to_string()
    } else {
        "b[ext=mp4]/b".to_string()
    };
    formats_out.insert(
        0,
        BilibiliQualityOption {
            format_id: smart_format,
            label: smart_label,
            ext: "mp4".to_string(),
            height: formats_out.iter().filter_map(|f| f.height).max(),
            has_audio: !has_ffmpeg,
            requires_ffmpeg: false,
            file_size: None,
        },
    );

    // Append direct audio-only extraction presets (keeps B站 audio original or converted cleanly)
    formats_out.push(BilibiliQualityOption {
        format_id: "audio:m4a".to_string(),
        label: "仅音频 · M4A（原音轨）".to_string(),
        ext: "m4a".to_string(),
        height: None,
        has_audio: true,
        requires_ffmpeg: true,
        file_size: None,
    });
    formats_out.push(BilibiliQualityOption {
        format_id: "audio:mp3".to_string(),
        label: "仅音频 · MP3".to_string(),
        ext: "mp3".to_string(),
        height: None,
        has_audio: true,
        requires_ffmpeg: true,
        file_size: None,
    });
    formats_out.push(BilibiliQualityOption {
        format_id: "audio:flac".to_string(),
        label: "仅音频 · FLAC 无损封装".to_string(),
        ext: "flac".to_string(),
        height: None,
        has_audio: true,
        requires_ffmpeg: true,
        file_size: None,
    });

    let port = ensure_proxy_port(&state).await?;

    // Priority 1: Local MPEG-DASH MPD stream (up to 1080P H.264 + native high-quality AAC, zero disk copy, instant seek)
    let page_url = json
        .get("webpage_url")
        .and_then(|v| v.as_str())
        .unwrap_or(&normalized);

    let (stream_url, stream_label) = match fetch_bilibili_dash_mpd(
        &state,
        port,
        &id,
        page_url,
        duration,
        extracted_auth_cookie.as_deref(),
    )
    .await
    {
        Some((mpd_url, label)) => (Some(mpd_url), Some(label)),
        None => {
            // Priority 2: Direct muxed stream reported by yt-dlp
            if best_muxed.is_none() {
                let top_v = json.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
                let top_a = json.get("acodec").and_then(|v| v.as_str()).unwrap_or("none");
                if top_v != "none" && top_a != "none" {
                    if let Some(u) = json.get("url").and_then(|v| v.as_str()) {
                        if is_allowed_media_url(u) {
                            let h = json.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                            let label = if h > 0 {
                                format!("{h}P")
                            } else {
                                "直链 MP4".to_string()
                            };
                            best_muxed = Some((h, u.to_string(), label));
                        }
                    }
                }
            }
            // Priority 3: HTML5 playurl muxed MP4 fallback
            if best_muxed.is_none() {
                best_muxed = fetch_bilibili_muxed_mp4(&state.http, &id, page_url).await;
            }
            match best_muxed {
                Some((_, u, label)) => (
                    Some(register_proxy_target(&state, port, u, "video/mp4")),
                    Some(label),
                ),
                None => (None, None),
            }
        }
    };

    let raw_cover_url = raw_cover
        .clone()
        .filter(|u| is_allowed_media_url(u))
        .map(|u| {
            if let Some(rest) = u.strip_prefix("http://") {
                format!("https://{rest}")
            } else {
                u
            }
        });
    let cover_url = raw_cover
        .filter(|u| is_allowed_media_url(u))
        .map(|u| register_proxy_target(&state, port, u, "image/jpeg"));

    Ok(BilibiliVideoInfo {
        input_url: normalized,
        id,
        title,
        uploader,
        duration,
        cover_url,
        raw_cover_url,
        stream_url,
        stream_label,
        formats: formats_out,
        has_ffmpeg,
    })
}

const MAX_COVER_DOWNLOAD_BYTES: usize = 8 * 1024 * 1024;

#[tauri::command]
pub async fn fetch_cover_bytes(
    state: tauri::State<'_, BilibiliState>,
    url: String,
) -> Result<Vec<u8>, String> {
    let trimmed = url.trim();
    if !is_allowed_media_url(trimmed) {
        return Err("不支持的封面图片地址".to_string());
    }
    let target = if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_string()
    };
    let resp = state
        .http
        .get(&target)
        .header("Referer", BILI_REFERER)
        .timeout(std::time::Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("下载封面失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("下载封面失败: HTTP {}", resp.status()));
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_COVER_DOWNLOAD_BYTES as u64 {
            return Err("封面图片体积过大".to_string());
        }
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取封面内容失败: {e}"))?;
    if bytes.is_empty() || bytes.len() > MAX_COVER_DOWNLOAD_BYTES {
        return Err("封面图片数据无效".to_string());
    }
    Ok(bytes.to_vec())
}

#[tauri::command]
pub fn start_bilibili_download(
    app: AppHandle,
    task_id: String,
    input: String,
    format_id: Option<String>,
    output_dir: Option<String>,
    custom_yt_dlp: Option<String>,
    custom_ffmpeg: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
) -> Result<(), String> {
    let normalized = normalize_bilibili_input(&input)?;
    let ffmpeg_initial = locate_tool_with_hint("ffmpeg", custom_ffmpeg.as_deref(), None);
    let ff_dir = ffmpeg_initial.as_deref().and_then(|p| p.parent());
    let yt_dlp = locate_tool_with_hint("yt-dlp", custom_yt_dlp.as_deref(), ff_dir)
        .ok_or_else(|| "未检测到 yt-dlp，请先配置外置工具路径".to_string())?;
    let ffmpeg = ffmpeg_initial
        .or_else(|| locate_tool_with_hint("ffmpeg", custom_ffmpeg.as_deref(), yt_dlp.parent()));
    let browser_opt = validate_cookie_browser(cookies_browser.as_deref());
    let file_opt = if browser_opt.is_some() {
        resolve_cookies_file(cookies_file.as_deref()).filter(|_| {
            cookies_file
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
        })
    } else {
        resolve_cookies_file(cookies_file.as_deref())
    };

    let out_dir = match output_dir {
        Some(ref s) if !s.trim().is_empty() => PathBuf::from(s.trim()),
        _ => default_download_dir(),
    };
    fs::create_dir_all(&out_dir).map_err(|e| format!("无法创建下载目录: {e}"))?;

    let chosen_fmt = match format_id {
        Some(ref s) if !s.trim().is_empty() && !s.trim().starts_with('-') => s.trim().to_string(),
        _ if ffmpeg.is_some() => {
            "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best".to_string()
        }
        _ => "b[ext=mp4]/b".to_string(),
    };

    let emit_progress = |payload: BilibiliDownloadProgress| {
        let _ = app.emit("bilibili-download-progress", payload);
    };

    emit_progress(BilibiliDownloadProgress {
        task_id: task_id.clone(),
        status: "starting".to_string(),
        percent: 0.0,
        speed: None,
        eta: None,
        file_path: None,
        message: Some("正在启动下载任务…".to_string()),
    });

    std::thread::spawn(move || {
        let mut cmd = Command::new(&yt_dlp);
        cmd.env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .arg("--no-playlist")
            .arg("--no-warnings")
            .arg("--no-quiet")
            .arg("--newline")
            .arg("--progress")
            .arg("--no-simulate")
            .arg("--print")
            .arg("after_move:__PR_FILE__:%(filepath)s");
        apply_yt_dlp_cookie_args(&mut cmd, browser_opt, file_opt.as_deref());
        let audio_only_fmt: Option<&str> = match chosen_fmt.as_str() {
            "audio:m4a" => Some("m4a"),
            "audio:mp3" => Some("mp3"),
            "audio:flac" => Some("flac"),
            _ => None,
        };

        if let Some(a_fmt) = audio_only_fmt {
            cmd.arg("-f")
                .arg("bestaudio/best")
                .arg("-x")
                .arg("--audio-format")
                .arg(a_fmt)
                .arg("--audio-quality")
                .arg("0");
        } else {
            cmd.arg("-f").arg(&chosen_fmt);
        }

        cmd.arg("-o")
            .arg(out_dir.join("%(title).100s [%(id)s].%(ext)s"));

        if let Some(ref ff_path) = ffmpeg {
            if let Some(parent) = ff_path.parent() {
                cmd.arg("--ffmpeg-location").arg(parent);
            }
            if audio_only_fmt.is_none() {
                cmd.arg("--merge-output-format").arg("mp4");
            }
        }

        cmd.arg("--").arg(&normalized);
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        configure_hidden_command(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app.emit(
                    "bilibili-download-progress",
                    BilibiliDownloadProgress {
                        task_id,
                        status: "error".to_string(),
                        percent: 0.0,
                        speed: None,
                        eta: None,
                        file_path: None,
                        message: Some(format!("启动 yt-dlp 失败: {e}")),
                    },
                );
                return;
            }
        };

        let mut final_file: Option<String> = None;
        let mut last_err_line: Option<String> = None;

        // Read stderr on a helper thread to avoid pipe deadlock
        let stderr_handle = child.stderr.take().map(|err_pipe| {
            std::thread::spawn(move || {
                let mut last: Option<String> = None;
                for line in BufReader::new(err_pipe).lines().flatten() {
                    let t = line.trim().to_string();
                    if !t.is_empty() {
                        last = Some(t);
                    }
                }
                last
            })
        });

        if let Some(stdout) = child.stdout.take() {
            for line in BufReader::new(stdout).lines().flatten() {
                if let Some(path) = line.strip_prefix("__PR_FILE__:") {
                    final_file = Some(path.trim().to_string());
                } else if line.contains("[Merger]") {
                    let _ = app.emit(
                        "bilibili-download-progress",
                        BilibiliDownloadProgress {
                            task_id: task_id.clone(),
                            status: "merging".to_string(),
                            percent: 99.0,
                            speed: None,
                            eta: None,
                            file_path: None,
                            message: Some("正在合并音视频轨…".to_string()),
                        },
                    );
                } else if let Some((pct, speed, eta)) = parse_progress_line(&line) {
                    let _ = app.emit(
                        "bilibili-download-progress",
                        BilibiliDownloadProgress {
                            task_id: task_id.clone(),
                            status: "downloading".to_string(),
                            percent: pct,
                            speed,
                            eta,
                            file_path: None,
                            message: None,
                        },
                    );
                }
            }
        }

        if let Some(h) = stderr_handle {
            last_err_line = h.join().ok().flatten();
        }

        match child.wait() {
            Ok(status) if status.success() => {
                let _ = app.emit(
                    "bilibili-download-progress",
                    BilibiliDownloadProgress {
                        task_id,
                        status: "done".to_string(),
                        percent: 100.0,
                        speed: None,
                        eta: None,
                        file_path: final_file,
                        message: Some("下载完成".to_string()),
                    },
                );
            }
            _ => {
                let msg = last_err_line.unwrap_or_else(|| "下载失败，请检查链接或网络".to_string());
                let _ = app.emit(
                    "bilibili-download-progress",
                    BilibiliDownloadProgress {
                        task_id,
                        status: "error".to_string(),
                        percent: 0.0,
                        speed: None,
                        eta: None,
                        file_path: None,
                        message: Some(msg),
                    },
                );
            }
        }
    });

    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioExtractProgress {
    pub task_id: String,
    pub status: String, // "starting" | "extracting" | "done" | "error"
    pub percent: f32,
    pub output_path: Option<String>,
    pub message: Option<String>,
}

fn sanitize_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "extracted_audio".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn parse_ffmpeg_time_seconds(line: &str) -> Option<f64> {
    let idx = line.find("out_time_ms=")?;
    let rest = line[idx + 12..].trim();
    let micro: f64 = rest.parse().ok()?;
    if micro.is_finite() && micro >= 0.0 {
        Some(micro / 1_000_000.0)
    } else {
        None
    }
}

fn unique_output_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    for i in 2..999 {
        let candidate = dir.join(format!("{stem}_{i}.{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}_{}.{ext}", new_token()))
}

#[tauri::command]
pub fn extract_audio(
    app: AppHandle,
    task_id: String,
    input_path: String,
    output_format: String, // "copy" | "m4a" | "mp3" | "flac" | "wav"
    output_dir: Option<String>,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    total_duration: Option<f64>,
    custom_ffmpeg: Option<String>,
) -> Result<(), String> {
    let src = PathBuf::from(input_path.trim());
    if !src.is_file() {
        return Err("找不到原视频文件，请确认文件未被移动或删除".to_string());
    }

    let ffmpeg = locate_tool("ffmpeg", custom_ffmpeg.as_deref())
        .ok_or_else(|| "未检测到 ffmpeg.exe，请先将其放在软件同目录或手动选择路径".to_string())?;

    let fmt = output_format.trim().to_ascii_lowercase();
    let (ext, codec_args): (&str, Vec<&str>) = match fmt.as_str() {
        "copy" => ("m4a", vec!["-c:a", "copy"]),
        "m4a" => ("m4a", vec!["-c:a", "aac", "-b:a", "256k"]),
        "mp3" => ("mp3", vec!["-c:a", "libmp3lame", "-b:a", "320k"]),
        "flac" => ("flac", vec!["-c:a", "flac"]),
        "wav" => ("wav", vec!["-c:a", "pcm_s16le"]),
        _ => return Err("不支持的输出音频格式".to_string()),
    };

    let out_dir = match output_dir {
        Some(ref s) if !s.trim().is_empty() => PathBuf::from(s.trim()),
        _ => src
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(default_download_dir),
    };
    fs::create_dir_all(&out_dir).map_err(|e| format!("无法创建输出目录: {e}"))?;

    let valid_start = start_sec.filter(|v| v.is_finite() && *v >= 0.0);
    let valid_end = end_sec.filter(|v| v.is_finite() && *v > 0.0);
    if let (Some(s), Some(e)) = (valid_start, valid_end) {
        if e <= s + 0.1 {
            return Err("结束时间必须大于开始时间".to_string());
        }
    }

    let base_stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .map(sanitize_stem)
        .unwrap_or_else(|| "extracted_audio".to_string());
    let suffix = match (valid_start, valid_end) {
        (Some(s), Some(e)) => format!("_{}-{}", s.floor() as u64, e.floor() as u64),
        _ => "_audio".to_string(),
    };
    let target_path = unique_output_path(&out_dir, &format!("{base_stem}{suffix}"), ext);

    let expected_dur = match (valid_start, valid_end) {
        (Some(s), Some(e)) => Some((e - s).max(0.5)),
        (None, Some(e)) => Some(e.max(0.5)),
        (Some(s), None) => total_duration.map(|d| (d - s).max(0.5)),
        (None, None) => total_duration.filter(|d| d.is_finite() && *d > 0.0),
    };

    let _ = app.emit(
        "audio-extract-progress",
        AudioExtractProgress {
            task_id: task_id.clone(),
            status: "starting".to_string(),
            percent: 0.0,
            output_path: None,
            message: Some("正在调用 ffmpeg 提取音频…".to_string()),
        },
    );

    std::thread::spawn(move || {
        let mut cmd = Command::new(&ffmpeg);
        cmd.arg("-y").arg("-hide_banner").arg("-nostats").arg("-progress").arg("pipe:1");

        if let Some(s) = valid_start {
            cmd.arg("-ss").arg(format!("{s:.3}"));
        }
        cmd.arg("-i").arg(&src);
        if let Some(e) = valid_end {
            let clip_len = match valid_start {
                Some(s) => (e - s).max(0.1),
                None => e,
            };
            cmd.arg("-t").arg(format!("{clip_len:.3}"));
        }
        cmd.arg("-vn");
        for a in codec_args {
            cmd.arg(a);
        }
        cmd.arg(&target_path);
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        configure_hidden_command(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app.emit(
                    "audio-extract-progress",
                    AudioExtractProgress {
                        task_id,
                        status: "error".to_string(),
                        percent: 0.0,
                        output_path: None,
                        message: Some(format!("启动 ffmpeg 失败: {e}")),
                    },
                );
                return;
            }
        };

        let stderr_handle = child.stderr.take().map(|err_pipe| {
            std::thread::spawn(move || {
                let mut lines: Vec<String> = Vec::new();
                for line in BufReader::new(err_pipe).lines().flatten() {
                    let t = line.trim().to_string();
                    if !t.is_empty() {
                        lines.push(t);
                        if lines.len() > 6 {
                            lines.remove(0);
                        }
                    }
                }
                lines.join(" ")
            })
        });

        if let Some(stdout) = child.stdout.take() {
            for line in BufReader::new(stdout).lines().flatten() {
                if let Some(sec) = parse_ffmpeg_time_seconds(&line) {
                    let pct = expected_dur
                        .map(|d| ((sec / d) * 100.0).clamp(0.0, 99.0) as f32)
                        .unwrap_or(50.0);
                    let _ = app.emit(
                        "audio-extract-progress",
                        AudioExtractProgress {
                            task_id: task_id.clone(),
                            status: "extracting".to_string(),
                            percent: pct,
                            output_path: None,
                            message: None,
                        },
                    );
                }
            }
        }

        let err_tail = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();

        match child.wait() {
            Ok(status) if status.success() => {
                let _ = app.emit(
                    "audio-extract-progress",
                    AudioExtractProgress {
                        task_id,
                        status: "done".to_string(),
                        percent: 100.0,
                        output_path: Some(target_path.to_string_lossy().to_string()),
                        message: Some("音频提取完成".to_string()),
                    },
                );
            }
            _ => {
                let _ = fs::remove_file(&target_path);
                let hint = if fmt == "copy" {
                    "原音轨编码可能不兼容 M4A 容器，请改用 FLAC（无损）或 MP3 重试。"
                } else {
                    "提取失败，请检查原文件是否包含音轨。"
                };
                let msg = if err_tail.is_empty() {
                    hint.to_string()
                } else {
                    format!("{hint}（{err_tail}）")
                };
                let _ = app.emit(
                    "audio-extract-progress",
                    AudioExtractProgress {
                        task_id,
                        status: "error".to_string(),
                        percent: 0.0,
                        output_path: None,
                        message: Some(msg),
                    },
                );
            }
        }
    });

    Ok(())
}

static HEATMAP_GEN: AtomicU64 = AtomicU64::new(0);

fn resolve_mpd_audio_proxy_url(state: &BilibiliState, target: &str) -> Option<String> {
    if !target.starts_with("http://127.0.0.1:") {
        return None;
    }
    let idx = target.find("/mpd/")?;
    let rest = &target[idx + 5..];
    let token = rest
        .split('?')
        .next()
        .unwrap_or("")
        .strip_suffix(".mpd")
        .unwrap_or("");
    if token.is_empty() {
        return None;
    }
    state
        .proxy
        .lock()
        .ok()
        .and_then(|inner| inner.mpd_audio_urls.get(token).cloned())
}

fn build_heatmap_bins(frames: &[f32], bin_count: usize) -> Vec<u8> {
    if frames.is_empty() || bin_count == 0 {
        return Vec::new();
    }
    let n = frames.len();
    let mut raw = vec![0.0_f32; bin_count];
    for i in 0..bin_count {
        let start = (i * n) / bin_count;
        let mut end = ((i + 1) * n) / bin_count;
        if end <= start {
            end = (start + 1).min(n);
        }
        let mut sum_sq = 0.0_f32;
        let mut peak = 0.0_f32;
        let mut cnt = 0usize;
        for &v in &frames[start..end] {
            sum_sq += v * v;
            if v > peak {
                peak = v;
            }
            cnt += 1;
        }
        let rms = if cnt > 0 {
            (sum_sq / cnt as f32).sqrt()
        } else {
            0.0
        };
        raw[i] = rms * 0.65 + peak * 0.35;
    }

    // Gentle 3-tap smoothing so transitions read as a natural heatmap band
    let mut smooth = vec![0.0_f32; bin_count];
    for i in 0..bin_count {
        let prev = raw[i.saturating_sub(1)];
        let curr = raw[i];
        let next = raw[(i + 1).min(bin_count - 1)];
        smooth[i] = prev * 0.2 + curr * 0.6 + next * 0.2;
    }

    let mut sorted = smooth.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p5_idx = ((sorted.len() as f32) * 0.05) as usize;
    let p97_idx = (((sorted.len() as f32) * 0.97) as usize).min(sorted.len() - 1);
    let low = sorted[p5_idx];
    let mut high = sorted[p97_idx];
    if high - low < 1e-4 {
        let min_v = sorted[0];
        let max_v = sorted[sorted.len() - 1];
        if max_v - min_v < 1e-5 {
            return Vec::new();
        }
        high = max_v;
        let span = (high - min_v).max(1e-5);
        return smooth
            .into_iter()
            .map(|v| (((v - min_v) / span).clamp(0.0, 1.0).powf(0.85) * 100.0).round() as u8)
            .collect();
    }

    let span = high - low;
    smooth
        .into_iter()
        .map(|v| {
            let norm = ((v - low) / span).clamp(0.0, 1.0).powf(0.85);
            (norm * 100.0).round() as u8
        })
        .collect()
}

#[tauri::command]
pub async fn analyze_audio_heatmap(
    state: State<'_, BilibiliState>,
    target: String,
    bins: Option<u32>,
    custom_ffmpeg: Option<String>,
) -> Result<Vec<u8>, String> {
    let trimmed = target.trim().to_string();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    // Prefer Bilibili DASH audio-only proxy stream instead of fetching the MPD/video track
    let effective_target =
        resolve_mpd_audio_proxy_url(&state, &trimmed).unwrap_or(trimmed);
    let is_remote_http = (effective_target.starts_with("http://")
        || effective_target.starts_with("https://"))
        && !effective_target.starts_with("http://127.0.0.1:");

    let bin_count = bins.unwrap_or(140).clamp(60, 200) as usize;
    let ffmpeg = locate_tool("ffmpeg", custom_ffmpeg.as_deref())
        .ok_or_else(|| "未检测到 ffmpeg".to_string())?;

    let my_gen = HEATMAP_GEN.fetch_add(1, Ordering::SeqCst) + 1;

    tokio::task::spawn_blocking(move || {
        if HEATMAP_GEN.load(Ordering::Relaxed) != my_gen {
            return Ok(Vec::new());
        }

        let mut cmd = Command::new(&ffmpeg);
        cmd.arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-nostdin");
        if is_remote_http {
            cmd.arg("-rw_timeout")
                .arg("15000000")
                .arg("-user_agent")
                .arg(BILI_USER_AGENT);
        }
        cmd.arg("-i")
            .arg(&effective_target)
            .arg("-vn")
            .arg("-sn")
            .arg("-dn")
            .arg("-ac")
            .arg("1")
            .arg("-ar")
            .arg("4000")
            .arg("-f")
            .arg("s16le")
            .arg("-");
        cmd.stdout(Stdio::piped()).stderr(Stdio::null());
        configure_hidden_command(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return Err(format!("启动音频分析失败: {e}")),
        };

        let Some(mut stdout) = child.stdout.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(Vec::new());
        };

        // 0.25s base RMS window at 4kHz mono (1000 samples); dynamically merge pairs above 4096 frames
        let mut frame_samples: u64 = 1000;
        let mut frames: Vec<f32> = Vec::with_capacity(512);
        let mut acc_sq: f64 = 0.0;
        let mut acc_count: u64 = 0;
        let mut total_samples: u64 = 0;
        let max_samples: u64 = 6 * 3600 * 4000; // cap at 6 hours

        let mut buf = vec![0u8; 16 * 1024];
        let mut carry: Option<u8> = None;
        let mut aborted = false;

        loop {
            if HEATMAP_GEN.load(Ordering::Relaxed) != my_gen {
                aborted = true;
                break;
            }
            let n = match stdout.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(_) => break,
            };

            let mut idx = 0usize;
            if let Some(prev_b) = carry.take() {
                if n > 0 {
                    let s = i16::from_le_bytes([prev_b, buf[0]]) as f64 / 32768.0;
                    acc_sq += s * s;
                    acc_count += 1;
                    total_samples += 1;
                    idx = 1;
                }
            }

            while idx + 1 < n {
                let s = i16::from_le_bytes([buf[idx], buf[idx + 1]]) as f64 / 32768.0;
                acc_sq += s * s;
                acc_count += 1;
                total_samples += 1;
                idx += 2;

                if acc_count >= frame_samples {
                    let rms = (acc_sq / acc_count as f64).sqrt() as f32;
                    frames.push(rms);
                    acc_sq = 0.0;
                    acc_count = 0;
                    if frames.len() >= 4096 {
                        let mut merged = Vec::with_capacity(frames.len() / 2 + 1);
                        let mut j = 0;
                        while j + 1 < frames.len() {
                            let a = frames[j];
                            let b = frames[j + 1];
                            merged.push(((a * a + b * b) * 0.5).sqrt());
                            j += 2;
                        }
                        if j < frames.len() {
                            merged.push(frames[j]);
                        }
                        frames = merged;
                        frame_samples *= 2;
                    }
                }

                if total_samples >= max_samples {
                    break;
                }
            }

            if idx < n {
                carry = Some(buf[idx]);
            }
            if total_samples >= max_samples {
                break;
            }
        }

        if aborted || total_samples >= max_samples {
            let _ = child.kill();
        }
        let _ = child.wait();

        if aborted || HEATMAP_GEN.load(Ordering::Relaxed) != my_gen {
            return Ok(Vec::new());
        }
        if acc_count > 0 {
            frames.push((acc_sq / acc_count as f64).sqrt() as f32);
        }
        if frames.len() < 4 {
            return Ok(Vec::new());
        }
        Ok(build_heatmap_bins(&frames, bin_count))
    })
    .await
    .map_err(|e| format!("音频分析任务异常: {e}"))?
}
