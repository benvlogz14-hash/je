//! A very small Chrome DevTools Protocol client over a hand-written WebSocket (no extra crates, so the Windows build
//! needs nothing new). It only talks to a browser Campaign HQ started itself on this computer (127.0.0.1), through
//! the browser's own address that it writes into `DevToolsActivePort` in its profile folder.
//!
//! Only what the sign-in connector needs: open a tab, go to an address, run one read-only script that copies the
//! tables on the page, set where downloads go, close.

use std::collections::VecDeque;
use std::path::Path;
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

pub struct Cdp {
    stream: TcpStream,
    next: u64,
    /// Events that arrived while waiting for an answer.
    pub events: VecDeque<Value>,
}

pub type CdpResult<T> = std::result::Result<T, String>;

/// (port, browser path) from `DevToolsActivePort`, once the browser wrote it.
pub fn active_port(profile: &Path) -> Option<(u16, String)> {
    let text = std::fs::read_to_string(profile.join("DevToolsActivePort")).ok()?;
    let mut lines = text.lines();
    let port = lines.next()?.trim().parse().ok()?;
    let path = lines.next()?.trim().to_string();
    path.starts_with("/devtools/").then_some((port, path))
}

impl Cdp {
    pub async fn connect(port: u16, path: &str) -> CdpResult<Cdp> {
        let mut stream = tokio::time::timeout(Duration::from_secs(15), TcpStream::connect(("127.0.0.1", port)))
            .await
            .map_err(|_| "the browser did not answer".to_string())?
            .map_err(|e| format!("could not reach the browser: {e}"))?;
        let key: [u8; 16] = rand::random();
        let key = base64::engine::general_purpose::STANDARD.encode(key);
        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(req.as_bytes()).await.map_err(|e| e.to_string())?;
        let mut head = Vec::new();
        let mut b = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            let n = tokio::time::timeout(Duration::from_secs(15), stream.read(&mut b)).await.map_err(|_| "the browser did not answer".to_string())?.map_err(|e| e.to_string())?;
            if n == 0 || head.len() > 8192 {
                return Err("the browser closed the connection".into());
            }
            head.push(b[0]);
        }
        let head = String::from_utf8_lossy(&head);
        if !head.starts_with("HTTP/1.1 101") {
            return Err(format!("the browser refused the connection: {}", head.lines().next().unwrap_or("")));
        }
        Ok(Cdp { stream, next: 0, events: VecDeque::new() })
    }

    async fn send_text(&mut self, text: &str) -> CdpResult<()> {
        let data = text.as_bytes();
        let mut frame = vec![0x81u8];
        let len = data.len();
        if len < 126 {
            frame.push(0x80 | len as u8);
        } else if len < 65536 {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(len as u64).to_be_bytes());
        }
        let mask: [u8; 4] = rand::random();
        frame.extend_from_slice(&mask);
        frame.extend(data.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        self.stream.write_all(&frame).await.map_err(|e| e.to_string())
    }

    async fn send_frame(&mut self, opcode: u8, data: &[u8]) -> CdpResult<()> {
        let mut frame = vec![0x80 | opcode, 0x80 | data.len().min(125) as u8];
        let mask: [u8; 4] = rand::random();
        frame.extend_from_slice(&mask);
        frame.extend(data.iter().take(125).enumerate().map(|(i, b)| b ^ mask[i % 4]));
        self.stream.write_all(&frame).await.map_err(|e| e.to_string())
    }

    /// The next whole text message.
    async fn read_message(&mut self) -> CdpResult<String> {
        let mut msg: Vec<u8> = Vec::new();
        loop {
            let mut h = [0u8; 2];
            self.stream.read_exact(&mut h).await.map_err(|_| "the browser closed".to_string())?;
            let fin = h[0] & 0x80 != 0;
            let op = h[0] & 0x0f;
            let masked = h[1] & 0x80 != 0;
            let mut len = (h[1] & 0x7f) as u64;
            if len == 126 {
                let mut x = [0u8; 2];
                self.stream.read_exact(&mut x).await.map_err(|e| e.to_string())?;
                len = u16::from_be_bytes(x) as u64;
            } else if len == 127 {
                let mut x = [0u8; 8];
                self.stream.read_exact(&mut x).await.map_err(|e| e.to_string())?;
                len = u64::from_be_bytes(x);
            }
            if len > 64 * 1024 * 1024 {
                return Err("the browser sent too much".into());
            }
            let mut mask = [0u8; 4];
            if masked {
                self.stream.read_exact(&mut mask).await.map_err(|e| e.to_string())?;
            }
            let mut data = vec![0u8; len as usize];
            self.stream.read_exact(&mut data).await.map_err(|e| e.to_string())?;
            if masked {
                for (i, b) in data.iter_mut().enumerate() {
                    *b ^= mask[i % 4];
                }
            }
            match op {
                0x8 => return Err("the browser closed".into()),
                0x9 => {
                    self.send_frame(0xA, &data).await?;
                    continue;
                }
                0xA => continue,
                _ => msg.extend_from_slice(&data),
            }
            if fin {
                return Ok(String::from_utf8_lossy(&msg).to_string());
            }
        }
    }

    /// Sends one command (to a tab when `session` is given) and waits up to `secs` for its answer.
    pub async fn call(&mut self, method: &str, params: Value, session: Option<&str>, secs: u64) -> CdpResult<Value> {
        self.next += 1;
        let id = self.next;
        let mut m = json!({ "id": id, "method": method, "params": params });
        if let Some(s) = session {
            m["sessionId"] = json!(s);
        }
        self.send_text(&m.to_string()).await?;
        let wait = async {
            loop {
                let text = self.read_message().await?;
                let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                if v["id"].as_u64() == Some(id) {
                    if let Some(e) = v.get("error") {
                        return Err(e["message"].as_str().unwrap_or("the browser refused").to_string());
                    }
                    return Ok(v["result"].clone());
                }
                if v.get("method").is_some() && self.events.len() < 500 {
                    self.events.push_back(v);
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(secs), wait).await.map_err(|_| format!("the browser took too long ({method})"))?
    }

    /// The first ordinary tab (opens one if there is none) and a session attached to it.
    pub async fn page_session(&mut self) -> CdpResult<(String, String)> {
        let t = self.call("Target.getTargets", json!({}), None, 10).await?;
        let page = t["targetInfos"]
            .as_array()
            .and_then(|a| a.iter().find(|x| x["type"] == "page" && !x["url"].as_str().unwrap_or("").starts_with("devtools://")).cloned());
        let target = match page {
            Some(p) => p["targetId"].as_str().unwrap_or("").to_string(),
            None => {
                let c = self.call("Target.createTarget", json!({ "url": "about:blank" }), None, 10).await?;
                c["targetId"].as_str().unwrap_or("").to_string()
            }
        };
        let a = self.call("Target.attachToTarget", json!({ "targetId": target, "flatten": true }), None, 10).await?;
        let session = a["sessionId"].as_str().ok_or("the browser did not open the tab")?.to_string();
        Ok((target, session))
    }

    pub async fn navigate(&mut self, session: &str, url: &str) -> CdpResult<()> {
        let r = self.call("Page.navigate", json!({ "url": url }), Some(session), 30).await?;
        if let Some(e) = r["errorText"].as_str().filter(|e| !e.is_empty()) {
            return Err(format!("the page did not open ({e})"));
        }
        Ok(())
    }

    /// Runs a script in the tab and returns its value (the script must return plain data).
    pub async fn eval(&mut self, session: &str, expr: &str) -> CdpResult<Value> {
        let r = self
            .call("Runtime.evaluate", json!({ "expression": expr, "returnByValue": true, "awaitPromise": true }), Some(session), 30)
            .await?;
        if let Some(e) = r.get("exceptionDetails") {
            return Err(format!("the page's script failed: {}", e["text"].as_str().unwrap_or("")));
        }
        Ok(r["result"]["value"].clone())
    }
}

/// The read-only script that copies the page's tables: HTML tables and ARIA grids (which many web apps draw with
/// div elements). It only reads text; it never clicks, types or submits.
pub const CAPTURE_JS: &str = r#"(() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const out = [];
  const seen = new Set();
  const push = (headers, rows, label) => {
    if (!headers.length || headers.every((h) => !h)) return;
    rows = rows.filter((r) => r.some((c) => c));
    out.push({ headers: headers.slice(0, 60), rows: rows.slice(0, 5000).map((r) => r.slice(0, 60)), label: clean(label).slice(0, 120) });
  };
  for (const t of document.querySelectorAll('table')) {
    if (seen.has(t)) continue; seen.add(t);
    const trs = Array.from(t.rows || []);
    if (!trs.length) continue;
    let head = t.tHead && t.tHead.rows.length ? t.tHead.rows[t.tHead.rows.length - 1] : null;
    if (!head) head = trs.find((r) => r.querySelector('th')) || trs[0];
    const headers = Array.from(head.cells).map((c) => clean(c.innerText));
    const rows = trs.filter((r) => r !== head && !(t.tHead && t.tHead.contains(r))).map((r) => Array.from(r.cells).map((c) => clean(c.innerText)));
    const cap = t.caption ? t.caption.innerText : (t.getAttribute('aria-label') || '');
    push(headers, rows, cap);
  }
  for (const g of document.querySelectorAll('[role="grid"],[role="table"],[role="treegrid"]')) {
    if (g.tagName === 'TABLE' || seen.has(g)) continue; seen.add(g);
    const rows = Array.from(g.querySelectorAll('[role="row"]'));
    if (!rows.length) continue;
    const headRow = rows.find((r) => r.querySelector('[role="columnheader"]')) || rows[0];
    const headers = Array.from(headRow.querySelectorAll('[role="columnheader"],[role="cell"],[role="gridcell"]')).map((c) => clean(c.innerText));
    const body = rows.filter((r) => r !== headRow).map((r) => Array.from(r.querySelectorAll('[role="cell"],[role="gridcell"],[role="rowheader"]')).map((c) => clean(c.innerText)));
    push(headers, body, g.getAttribute('aria-label') || '');
  }
  return {
    url: location.href, title: clean(document.title), ready: document.readyState,
    hasPassword: !!document.querySelector('input[type="password"]'),
    tables: out.slice(0, 20),
  };
})()"#;
