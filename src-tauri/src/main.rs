#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bilibili;

use bilibili::BilibiliState;
use std::fs;

#[tauri::command]
fn get_local_file_size(path: String) -> Option<u64> {
    fs::metadata(path).ok().map(|m| m.len())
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
