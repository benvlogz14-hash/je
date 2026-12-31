//! Socket Mode: one websocket to Slack that brings messages, reactions and /hq as they happen, from a computer with
//! no public address. Every envelope is acknowledged at once, events are handled once, a `disconnect` envelope opens
//! a fresh socket, trouble backs off up to a minute, and there is never more than one socket.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use hq_core::prelude::*;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::runtime::{self, Runtime};
use crate::store;
use crate::{api, commands, conn, sync};

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

type Socket = WebSocketStream<Box<dyn Stream>>;

/// Opens the websocket Slack handed out. Only Slack's own hosts over TLS (the stand-in in tests).
async fn open(address: &str) -> std::result::Result<Socket, &'static str> {
    let url = url::Url::parse(address).map_err(|_| "bad address")?;
    let host = url.host_str().ok_or("bad address")?.to_string();
    let standin = hq_connections::standin::active() || api::base() != "https://slack.com";
    let secure = url.scheme() == "wss";
    let ours = secure && (host == "slack.com" || host.ends_with(".slack.com"));
    if !(ours || (standin && url.scheme() == "ws" && host == "127.0.0.1")) {
        return Err("not a Slack address");
    }
    let port = url.port_or_known_default().ok_or("bad address")?;
    let tcp = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect((host.as_str(), port))).await.map_err(|_| "timed out")?.map_err(|_| "could not connect")?;
    let stream: Box<dyn Stream> = if secure {
        let roots = tokio_rustls::rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
        #[allow(deprecated)]
        let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
        let config = tokio_rustls::rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|_| "tls")?
            .with_root_certificates(roots)
            .with_no_client_auth();
        let name = tokio_rustls::rustls::pki_types::ServerName::try_from(host).map_err(|_| "bad address")?;
        let tls = tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, tcp).await.map_err(|_| "could not make a secure connection")?;
        Box::new(tls)
    } else {
        Box::new(tcp)
    };
    let limits = WebSocketConfig::default().max_message_size(Some(1024 * 1024)).max_frame_size(Some(1024 * 1024));
    let handshake = tokio_tungstenite::client_async_with_config(address, stream, Some(limits));
    let (socket, _) = tokio::time::timeout(Duration::from_secs(10), handshake).await.map_err(|_| "timed out")?.map_err(|_| "the websocket was refused")?;
    Ok(socket)
}

enum End {
    /// Slack asked for a fresh one, or the keys changed: go again at once.
    Again,
    /// Something broke: wait, then go again.
    Trouble { said_hello: bool },
    Stop,
}

/// Counts an open socket, however it ends.
struct Open(Arc<Runtime>);

impl Open {
    fn new(rt: Arc<Runtime>) -> Open {
        rt.sockets.fetch_add(1, Ordering::SeqCst);
        rt.opened.fetch_add(1, Ordering::SeqCst);
        Open(rt)
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        self.0.live.store(false, Ordering::SeqCst);
        self.0.sockets.fetch_sub(1, Ordering::SeqCst);
    }
}

/// `changed` is the caller's, from before the keys were read, so a disconnect made while the socket was still
/// opening is not missed.
async fn run_socket(state: &AppState, mut socket: Socket, events: &tokio::sync::mpsc::Sender<Value>, changed: &mut tokio::sync::watch::Receiver<u64>, app_key: &str) -> End {
    let rt = runtime::of(state);
    let _open = Open::new(rt.clone());
    let (ack_tx, mut ack_rx) = tokio::sync::mpsc::channel::<Value>(64);
    let mut ping = tokio::time::interval(Duration::from_secs(30));
    let mut heard = tokio::time::Instant::now();
    let mut said_hello = false;
    loop {
        tokio::select! {
            _ = hq_core::app::stopped(state) => {
                let _ = socket.close(None).await;
                return End::Stop;
            }
            _ = changed.changed() => {
                // Connected again with the same key, or only a channel changed: keep this socket.
                let same = matches!(crate::practice(state).await, Ok(false))
                    && matches!(conn::keys(state).await, Ok(Some(k)) if k.app == app_key);
                if same {
                    continue;
                }
                let _ = socket.close(None).await;
                return End::Again;
            }
            Some(ack) = ack_rx.recv() => {
                if socket.send(Message::text(ack.to_string())).await.is_err() {
                    return End::Trouble { said_hello };
                }
            }
            _ = ping.tick() => {
                // Nothing at all for 90 seconds (the computer slept, the network went): start over.
                if heard.elapsed() > Duration::from_secs(90) || socket.send(Message::Ping(Default::default())).await.is_err() {
                    return End::Trouble { said_hello };
                }
            }
            msg = socket.next() => {
                let Some(Ok(msg)) = msg else { return End::Trouble { said_hello } };
                heard = tokio::time::Instant::now();
                let Message::Text(t) = msg else { continue };
                let Ok(v) = serde_json::from_str::<Value>(t.as_str()) else { continue };
                let envelope = v["envelope_id"].as_str().map(str::to_string);
                match v["type"].as_str().unwrap_or("") {
                    "hello" => {
                        said_hello = true;
                        rt.live.store(true, Ordering::SeqCst);
                        let _ = conn::set_problem(state, None).await;
                        rt.kick.notify_one();
                        state.bus.publish("connections.changed", json!({ "id": "slack" }));
                    }
                    "disconnect" => {
                        let _ = socket.close(None).await;
                        if v["reason"] == "link_disabled" {
                            let _ = conn::set_problem(state, Some("Socket Mode is switched off in your Slack app. Turn it on under Socket Mode, then connect again.")).await;
                            return End::Trouble { said_hello: false };
                        }
                        return End::Again;
                    }
                    "slash_commands" => {
                        // The answer travels back with the acknowledgement, without holding up anything else.
                        let (state, tx, payload) = (state.clone(), ack_tx.clone(), v["payload"].clone());
                        let fresh = match &envelope { Some(e) => first_time(&state, e).await, None => false };
                        if let (Some(id), true) = (envelope, fresh) {
                            tokio::spawn(async move {
                                let answer = commands::slash(&state, &payload).await;
                                let _ = tx.send(json!({ "envelope_id": id, "payload": { "response_type": "ephemeral", "text": answer } })).await;
                            });
                        }
                    }
                    kind => {
                        if let Some(id) = envelope {
                            if socket.send(Message::text(json!({ "envelope_id": id }).to_string())).await.is_err() {
                                return End::Trouble { said_hello };
                            }
                        }
                        if kind == "events_api" {
                            // If handling falls far behind, the catch-up reads what is dropped here.
                            if events.try_send(v["payload"].clone()).is_err() {
                                rt.kick.notify_one();
                            }
                        }
                    }
                }
            }
        }
    }
}

async fn first_time(state: &AppState, id: &str) -> bool {
    let id: String = id.chars().take(100).collect();
    state.db.call(move |c| store::once(c, "sl_seen", &id)).await.unwrap_or(false)
}

/// One event, once.
pub async fn event(state: &AppState, payload: &Value) -> Result<()> {
    let Some(id) = payload["event_id"].as_str() else { return Ok(()) };
    if !first_time(state, id).await {
        return Ok(());
    }
    let ws = conn::workspace(state).await?;
    if payload["team_id"].as_str().is_some_and(|t| t != ws.team_id) {
        return Ok(());
    }
    let Some(keys) = conn::keys(state).await? else { return Ok(()) };
    let e = &payload["event"];
    match e["type"].as_str().unwrap_or("") {
        "message" => message(state, &keys.bot, e).await?,
        "app_mention" => commands::mention(state, e).await?,
        "reaction_added" | "reaction_removed" => reaction(state, e).await?,
        "channel_rename" | "group_rename" => {
            let (id, name) = (e["channel"]["id"].as_str().unwrap_or("").to_string(), e["channel"]["name"].as_str().unwrap_or("").chars().take(80).collect::<String>());
            if !name.is_empty() {
                state.db.call(move |c| Ok(c.execute("UPDATE sl_channels SET name = ?2 WHERE id = ?1", params![id, name]).map(|_| ())?)).await?;
                state.bus.publish("team.chat.changed", json!({ "room": "slack:" }));
            }
        }
        "channel_archive" | "group_archive" => {
            let id = e["channel"].as_str().unwrap_or("").to_string();
            let words = api::words("is_archived");
            state.db.call(move |c| Ok(c.execute("UPDATE sl_channels SET error = ?2 WHERE id = ?1", params![id, words]).map(|_| ())?)).await?;
        }
        _ => {}
    }
    Ok(())
}

async fn message(state: &AppState, token: &str, e: &Value) -> Result<()> {
    let channel = e["channel"].as_str().unwrap_or("").to_string();
    let ch = channel.clone();
    let picked = state.db.call(move |c| Ok(store::channel(c, &ch)?.filter(|x| !x.sample).is_some())).await?;
    if !picked {
        return Ok(());
    }
    match e["subtype"].as_str().unwrap_or("") {
        "message_deleted" => remove(state, &channel, e["deleted_ts"].as_str().unwrap_or("")).await?,
        "message_changed" => {
            let m = &e["message"];
            if m["subtype"] == "tombstone" {
                remove(state, &channel, m["ts"].as_str().unwrap_or("")).await?;
            } else if let Some(mut m) = store::incoming(m) {
                // Only a message we already hold changes; old ones being unfurled stay out.
                let (ch, ts) = (channel.clone(), m.ts.clone());
                let held: Option<String> = state.db.call(move |c| Ok(c.query_row("SELECT id FROM sl_messages WHERE channel = ?1 AND ts = ?2", params![ch, ts], |r| r.get(0)).optional()?)).await?;
                if let Some(id) = held {
                    sync::know(state, token, crate::text::mentioned(&m.text)).await?;
                    let ws = conn::workspace(state).await?;
                    let ch = channel.clone();
                    m.edited = m.edited || e["previous_message"]["text"] != e["message"]["text"];
                    state.db.tx(move |c| store::upsert(c, &ch, &m, &ws.bot_id).map(|_| ())).await?;
                    sync::ping(state, &channel, &id, false);
                }
            }
        }
        _ => {
            if let Some(m) = store::incoming(e) {
                sync::keep(state, token, &channel, vec![m], true).await?;
            }
        }
    }
    Ok(())
}

async fn remove(state: &AppState, channel: &str, ts: &str) -> Result<()> {
    let (ch, ts) = (channel.to_string(), ts.to_string());
    let id: Option<String> = state
        .db
        .tx(move |c| {
            let id = c.query_row("SELECT id FROM sl_messages WHERE channel = ?1 AND ts = ?2", params![ch, ts], |r| r.get(0)).optional()?;
            store::delete_ts(c, &ch, &ts)?;
            Ok(id)
        })
        .await?;
    if let Some(id) = id {
        sync::ping(state, channel, &id, false);
    }
    Ok(())
}

async fn reaction(state: &AppState, e: &Value) -> Result<()> {
    let channel = e["item"]["channel"].as_str().unwrap_or("").to_string();
    let ts = e["item"]["ts"].as_str().unwrap_or("").to_string();
    let name: String = e["reaction"].as_str().unwrap_or("").chars().take(60).collect();
    let user = e["user"].as_str().unwrap_or("").to_string();
    let add = e["type"] == "reaction_added";
    if name.is_empty() || !store::slack_id(&user) {
        return Ok(());
    }
    let ch = channel.clone();
    let id: Option<String> = state
        .db
        .tx(move |c| {
            let found: Option<(String, String)> = c
                .query_row("SELECT id, reactions_json FROM sl_messages WHERE channel = ?1 AND ts = ?2 AND deleted_at IS NULL", params![ch, ts], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let Some((id, json_text)) = found else { return Ok(None) };
            let mut map: serde_json::Map<String, Value> = serde_json::from_str(&json_text).unwrap_or_default();
            let mut users: Vec<String> = map.get(&name).and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
            users.retain(|u| u != &user);
            if add && users.len() < 200 {
                users.push(user);
            }
            if users.is_empty() {
                map.remove(&name);
            } else if map.len() < 40 || map.contains_key(&name) {
                map.insert(name, json!(users));
            }
            c.execute("UPDATE sl_messages SET reactions_json = ?2 WHERE id = ?1", params![id, Value::Object(map).to_string()])?;
            Ok(Some(id))
        })
        .await?;
    if let Some(id) = id {
        sync::ping(state, &channel, &id, false);
    }
    Ok(())
}

/// Keeps the one connection for as long as the app runs.
pub fn spawn(state: AppState) {
    let (events, mut inbox) = tokio::sync::mpsc::channel::<Value>(500);
    let worker = state.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = hq_core::app::stopped(&worker) => break,
                p = inbox.recv() => {
                    let Some(p) = p else { break };
                    if let Err(e) = event(&worker, &p).await {
                        tracing::warn!("a Slack event was not handled: {}", e.reason());
                    }
                }
            }
        }
    });
    tokio::spawn(async move {
        let rt = runtime::of(&state);
        let mut changed = rt.changed.subscribe();
        let mut backoff = 1;
        loop {
            changed.borrow_and_update();
            let keys = match crate::practice(&state).await {
                Ok(false) => conn::keys(&state).await.ok().flatten(),
                _ => None,
            };
            // Nothing to connect to: sleep until the keys change (and look once a minute for the sample switch).
            let mut wait = Duration::from_secs(60);
            if let Some(keys) = keys {
                wait = Duration::from_secs(backoff);
                match api::post(&state, &keys.app, "apps.connections.open", &json!({})).await {
                    Ok(v) => match open(v["url"].as_str().unwrap_or("")).await {
                        Ok(socket) => match run_socket(&state, socket, &events, &mut changed, &keys.app).await {
                            End::Stop => break,
                            End::Again => {
                                backoff = 1;
                                wait = Duration::from_millis(200);
                            }
                            End::Trouble { said_hello } => {
                                backoff = if said_hello { 1 } else { (backoff * 2).min(60) };
                                wait = Duration::from_secs(backoff);
                            }
                        },
                        Err(why) => {
                            tracing::warn!("could not open the Slack live connection: {why}");
                            backoff = (backoff * 2).min(60);
                        }
                    },
                    Err(api::Fail::Refused(code)) => {
                        // The key itself is refused: only a person can fix that.
                        let _ = conn::set_problem(&state, Some(&api::words(&code))).await;
                        wait = Duration::from_secs(900);
                    }
                    Err(api::Fail::Slow(secs)) => wait = Duration::from_secs(secs),
                    Err(_) => backoff = (backoff * 2).min(60),
                }
            }
            tokio::select! {
                _ = hq_core::app::stopped(&state) => break,
                _ = changed.changed() => backoff = 1,
                _ = tokio::time::sleep(wait) => {}
            }
        }
    });
}
