use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

pub const BRIDGE_PORT: u16 = 47821;
const MAX_BODY_BYTES: usize = 8 * 1024;
const MAX_URL_LEN: usize = 2048;
const MAX_TITLE_LEN: usize = 240;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IncomingAddRequest {
    url: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    auto_play: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAddPayload {
    pub url: String,
    pub title: Option<String>,
    pub auto_play: bool,
}

fn is_safe_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_URL_LEN {
        return false;
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return false;
    }
    trimmed.starts_with("https://") || trimmed.starts_with("http://")
}

fn sanitize_title(raw: Option<String>) -> Option<String> {
    let text = raw?.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let cleaned: String = text
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TITLE_LEN)
        .collect();
    let trimmed = cleaned.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

async fn write_json_response(
    stream: &mut TcpStream,
    status: &str,
    body: &str,
) -> Result<(), std::io::Error> {
    let header = format!(
        "HTTP/1.1 {status}\r\n\
Content-Type: application/json; charset=utf-8\r\n\
Content-Length: {}\r\n\
Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
Access-Control-Allow-Headers: Content-Type\r\n\
Access-Control-Allow-Private-Network: true\r\n\
Cache-Control: no-store\r\n\
Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.flush().await
}

async fn handle_bridge_connection(
    stream: TcpStream,
    app: AppHandle,
) -> Result<(), std::io::Error> {
    let _ = stream.set_nodelay(true);
    let mut reader = BufReader::new(stream);

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await? == 0 {
        return Ok(());
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/");

    let mut content_length: usize = 0;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }

    if method == "OPTIONS" {
        let mut stream = reader.into_inner();
        let header = "HTTP/1.1 204 No Content\r\n\
Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
Access-Control-Allow-Headers: Content-Type\r\n\
Access-Control-Allow-Private-Network: true\r\n\
Access-Control-Max-Age: 86400\r\n\
Connection: close\r\n\r\n";
        stream.write_all(header.as_bytes()).await?;
        return stream.flush().await;
    }

    if method == "GET" && path == "/api/ping" {
        let mut stream = reader.into_inner();
        let body = format!(r#"{{"ok":true,"app":"purereel","port":{BRIDGE_PORT}}}"#);
        return write_json_response(&mut stream, "200 OK", &body).await;
    }

    if method == "POST" && path == "/api/add" {
        if content_length == 0 || content_length > MAX_BODY_BYTES {
            let mut stream = reader.into_inner();
            return write_json_response(
                &mut stream,
                "400 Bad Request",
                r#"{"ok":false,"error":"invalid body size"}"#,
            )
            .await;
        }
        let mut body_buf = vec![0u8; content_length];
        if reader.read_exact(&mut body_buf).await.is_err() {
            let mut stream = reader.into_inner();
            return write_json_response(
                &mut stream,
                "400 Bad Request",
                r#"{"ok":false,"error":"incomplete body"}"#,
            )
            .await;
        }

        let mut stream = reader.into_inner();
        let parsed: IncomingAddRequest = match serde_json::from_slice(&body_buf) {
            Ok(p) => p,
            Err(_) => {
                return write_json_response(
                    &mut stream,
                    "400 Bad Request",
                    r#"{"ok":false,"error":"invalid json"}"#,
                )
                .await;
            }
        };

        if !is_safe_http_url(&parsed.url) {
            return write_json_response(
                &mut stream,
                "400 Bad Request",
                r#"{"ok":false,"error":"only http/https urls are allowed"}"#,
            )
            .await;
        }

        let auto_play = parsed.auto_play.unwrap_or(false);
        let payload = ExternalAddPayload {
            url: parsed.url.trim().to_string(),
            title: sanitize_title(parsed.title),
            auto_play,
        };

        let _ = app.emit("purereel-external-add", payload);
        if auto_play {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }

        return write_json_response(&mut stream, "200 OK", r#"{"ok":true}"#).await;
    }

    let mut stream = reader.into_inner();
    write_json_response(
        &mut stream,
        "404 Not Found",
        r#"{"ok":false,"error":"not found"}"#,
    )
    .await
}

pub fn start_companion_bridge(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let addr = format!("127.0.0.1:{BRIDGE_PORT}");
        let Ok(listener) = TcpListener::bind(&addr).await else {
            return;
        };
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = handle_bridge_connection(stream, handle).await;
            });
        }
    });
}
