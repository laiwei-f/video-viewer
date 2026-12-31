#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bilibili;

use bilibili::BilibiliState;
use serde::Serialize;
use std::fs;
use std::path::Path;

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

fn main() {
    tauri::Builder::default()
        .manage(BilibiliState::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_local_file_size,
            is_local_directory,
            scan_local_folder,
            read_local_subtitle_bytes,
            bilibili::get_bilibili_tool_status,
            bilibili::open_local_folder,
            bilibili::download_yt_dlp,
            bilibili::parse_bilibili_video,
            bilibili::start_bilibili_download,
            bilibili::extract_audio
        ])
        .run(tauri::generate_context!())
        .expect("error while running PureReel desktop application");
}
