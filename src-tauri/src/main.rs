#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bilibili;
mod bridge;

use bilibili::BilibiliState;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "m4v", "flv", "ts", "m2ts", "mts", "ogv", "ogg", "avi",
];
const MAX_SCAN_DEPTH: usize = 6;
const MAX_SCAN_FILES: usize = 1000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScannedFolderFile {
    path: String,
    file_name: String,
    relative_dir: String,
    size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScannedFolder {
    root_path: String,
    root_name: String,
    files: Vec<ScannedFolderFile>,
    truncated: bool,
}

fn is_supported_video_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| VIDEO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn scan_dir_recursive(
    root: &Path,
    current: &Path,
    depth: usize,
    out: &mut Vec<ScannedFolderFile>,
    truncated: &mut bool,
) {
    if depth > MAX_SCAN_DEPTH || out.len() >= MAX_SCAN_FILES {
        if out.len() >= MAX_SCAN_FILES {
            *truncated = true;
        }
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_SCAN_FILES {
            *truncated = true;
            return;
        }
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            // Skip hidden/system folders like .git, $RECYCLE.BIN, System Volume Information
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.')
                || name.eq_ignore_ascii_case("$RECYCLE.BIN")
                || name.eq_ignore_ascii_case("System Volume Information")
            {
                continue;
            }
            scan_dir_recursive(root, &path, depth + 1, out, truncated);
        } else if file_type.is_file() && is_supported_video_file(&path) {
            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let file_name = entry.file_name().to_string_lossy().to_string();
            let rel_dir = path
                .parent()
                .and_then(|p| p.strip_prefix(root).ok())
                .map(|r| r.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            out.push(ScannedFolderFile {
                path: path.to_string_lossy().to_string(),
                file_name,
                relative_dir: rel_dir,
                size_bytes,
            });
        }
    }
}

#[tauri::command]
fn get_local_file_size(path: String) -> Option<u64> {
    fs::metadata(path).ok().map(|m| m.len())
}

#[tauri::command]
fn is_local_directory(path: String) -> bool {
    Path::new(&path).is_dir()
}

#[tauri::command]
async fn scan_local_folder(path: String) -> Result<ScannedFolder, String> {
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&path);
        if !root.is_dir() {
            return Err("所选路径不是有效文件夹".to_string());
        }
        let root_name = root
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| path.clone());
        let mut files: Vec<ScannedFolderFile> = Vec::new();
        let mut truncated = false;
        scan_dir_recursive(root, root, 0, &mut files, &mut truncated);
        Ok(ScannedFolder {
            root_path: root.to_string_lossy().to_string(),
            root_name,
            files,
            truncated,
        })
    })
    .await
    .map_err(|e| format!("扫描文件夹失败: {e}"))?
}

#[tauri::command]
fn read_local_subtitle_bytes(path: String) -> Result<Vec<u8>, String> {
    let lower = path.to_lowercase();
    if !(lower.ends_with(".srt")
        || lower.ends_with(".vtt")
        || lower.ends_with(".ass")
        || lower.ends_with(".ssa"))
    {
        return Err("仅支持读取 SRT / VTT / ASS / SSA 字幕文件".to_string());
    }
    let meta = fs::metadata(&path).map_err(|e| format!("无法访问字幕文件: {e}"))?;
    if meta.len() > 16 * 1024 * 1024 {
        return Err("字幕文件过大（超过 16MB）".to_string());
    }
    fs::read(&path).map_err(|e| format!("读取字幕文件失败: {e}"))
}

fn app_data_dir() -> PathBuf {
    bilibili::app_executable_dir().join("data")
}

fn app_data_file() -> PathBuf {
    app_data_dir().join("purereel_data.json")
}

#[tauri::command]
fn get_data_dir() -> Result<String, String> {
    let dir = app_data_dir();
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("无法创建 data 文件夹: {e}"))?;
    }
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn load_app_data() -> Result<Option<String>, String> {
    let file = app_data_file();
    if !file.is_file() {
        return Ok(None);
    }
    let text = fs::read_to_string(&file).map_err(|e| format!("读取本地数据失败: {e}"))?;
    if text.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(text))
}

fn app_covers_dir() -> PathBuf {
    app_data_dir().join("covers")
}

fn fnv1a_hash64(data: &[u8], seed: u64) -> u64 {
    let mut hash = seed;
    for &b in data {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn cover_stem_for_key(key: &str) -> String {
    let bytes = key.as_bytes();
    let h1 = fnv1a_hash64(bytes, 0xcbf29ce484222325);
    let h2 = fnv1a_hash64(bytes, 0x84222325cbf29ce4);
    format!("{h1:016x}{h2:016x}")
}

fn is_safe_cover_filename(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
        && (name.ends_with(".webp") || name.ends_with(".jpg"))
}

const MAX_SAVED_COVER_BYTES: usize = 2 * 1024 * 1024;

#[tauri::command]
fn save_cover_file(cover_key: String, bytes: Vec<u8>) -> Result<String, String> {
    if bytes.is_empty() || bytes.len() > MAX_SAVED_COVER_BYTES {
        return Err("封面文件大小超出限制".to_string());
    }
    let ext = if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "webp"
    } else if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        "jpg"
    } else {
        return Err("不支持的封面图片格式".to_string());
    };

    let dir = app_covers_dir();
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("无法创建 data/covers 文件夹: {e}"))?;
    }

    let stem = cover_stem_for_key(&cover_key);
    let file_name = format!("{stem}.{ext}");
    let target = dir.join(&file_name);
    let tmp = dir.join(format!("{stem}.{ext}.tmp"));

    // Remove stale opposite-extension file if upgrading jpg -> webp
    let other_ext = if ext == "webp" { "jpg" } else { "webp" };
    let other = dir.join(format!("{stem}.{other_ext}"));
    if other.exists() {
        let _ = fs::remove_file(&other);
    }

    fs::write(&tmp, &bytes).map_err(|e| format!("写入封面文件失败: {e}"))?;
    if target.exists() {
        let _ = fs::remove_file(&target);
    }
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("保存封面文件失败: {e}")
    })?;
    Ok(file_name)
}

#[tauri::command]
fn resolve_cover_path(file_name: String) -> Option<String> {
    if !is_safe_cover_filename(&file_name) {
        return None;
    }
    let target = app_covers_dir().join(&file_name);
    if target.is_file() {
        Some(target.to_string_lossy().to_string())
    } else {
        None
    }
}

#[tauri::command]
fn delete_cover_file(file_name: String) -> Result<(), String> {
    if !is_safe_cover_filename(&file_name) {
        return Ok(());
    }
    let target = app_covers_dir().join(&file_name);
    if target.is_file() {
        let _ = fs::remove_file(&target);
    }
    Ok(())
}

fn app_heatmaps_dir() -> PathBuf {
    app_data_dir().join("heatmaps")
}

#[tauri::command]
fn load_audio_heatmap(cache_key: String) -> Option<Vec<u8>> {
    if cache_key.trim().is_empty() {
        return None;
    }
    let stem = cover_stem_for_key(&cache_key);
    let target = app_heatmaps_dir().join(format!("{stem}.json"));
    let text = fs::read_to_string(target).ok()?;
    let parsed: Vec<u8> = serde_json::from_str(&text).ok()?;
    if parsed.len() < 8 || parsed.len() > 256 {
        return None;
    }
    Some(parsed)
}

#[tauri::command]
fn save_audio_heatmap(cache_key: String, bins: Vec<u8>) -> Result<(), String> {
    if cache_key.trim().is_empty() || bins.len() < 8 || bins.len() > 256 {
        return Ok(());
    }
    let dir = app_heatmaps_dir();
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("无法创建 data/heatmaps 文件夹: {e}"))?;
    }
    let stem = cover_stem_for_key(&cache_key);
    let target = dir.join(format!("{stem}.json"));
    let tmp = dir.join(format!("{stem}.json.tmp"));
    let clamped: Vec<u8> = bins.into_iter().map(|v| v.min(100)).collect();
    let json = serde_json::to_string(&clamped).map_err(|e| format!("序列化热力条失败: {e}"))?;
    fs::write(&tmp, json.as_bytes()).map_err(|e| format!("写入热力条缓存失败: {e}"))?;
    if target.exists() {
        let _ = fs::remove_file(&target);
    }
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("保存热力条缓存失败: {e}")
    })
}

static SAVE_DATA_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[tauri::command]
async fn save_app_data(content: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let _guard = SAVE_DATA_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = app_data_dir();
        if !dir.exists() {
            fs::create_dir_all(&dir).map_err(|e| format!("无法创建 data 文件夹: {e}"))?;
        }
        let file = app_data_file();
        let tmp = dir.join("purereel_data.json.tmp");
        fs::write(&tmp, content.as_bytes()).map_err(|e| format!("写入本地数据失败: {e}"))?;
        if file.exists() {
            // On Windows rename fails if destination exists on some filesystems unless removed first
            let _ = fs::remove_file(&file);
        }
        fs::rename(&tmp, &file).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("保存本地数据失败: {e}")
        })
    })
    .await
    .map_err(|e| format!("保存本地数据任务失败: {e}"))?
}

fn main() {
    tauri::Builder::default()
        .manage(BilibiliState::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            bridge::start_companion_bridge(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_local_file_size,
            is_local_directory,
            scan_local_folder,
            read_local_subtitle_bytes,
            get_data_dir,
            load_app_data,
            save_app_data,
            save_cover_file,
            resolve_cover_path,
            delete_cover_file,
            load_audio_heatmap,
            save_audio_heatmap,
            bilibili::get_bilibili_tool_status,
            bilibili::open_local_folder,
            bilibili::download_yt_dlp,
            bilibili::parse_bilibili_video,
            bilibili::fetch_cover_bytes,
            bilibili::register_local_stream_url,
            bilibili::analyze_audio_heatmap,
            bilibili::start_bilibili_download,
            bilibili::extract_audio
        ])
        .run(tauri::generate_context!())
        .expect("error while running PureReel desktop application");
}
