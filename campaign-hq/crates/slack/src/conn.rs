//! The two keys, checking them, and the card on Settings, Connections.

use hq_core::async_trait::async_trait;
use hq_connections::keyed;
use hq_core::auth::User;
use hq_core::connectors::{mask, ConnStatus, Connector, ConnectorInfo, KeyMask, Level};
use hq_core::prelude::*;

use crate::{api, runtime, store};

pub const BOT_KEY: &str = "slack.bot_token";
pub const APP_KEY: &str = "slack.app_token";
const WORKSPACE: &str = "slack.workspace";
const PROBLEM: &str = "slack.problem";

/// Exactly the permissions this module uses.
pub const SCOPES: &[&str] = &[
    "app_mentions:read",
    "channels:history",
    "channels:join",
    "channels:read",
    "chat:write",
    "chat:write.customize",
    "commands",
    "files:read",
    "groups:history",
    "groups:read",
    "reactions:read",
    "reactions:write",
    "users:read",
    "users:read.email",
];

const EVENTS: &[&str] = &[
    "app_mention",
    "channel_archive",
    "channel_rename",
    "group_archive",
    "group_rename",
    "message.channels",
    "message.groups",
    "reaction_added",
    "reaction_removed",
];

pub fn manifest() -> Value {
    json!({
        "display_information": { "name": "Campaign HQ", "description": "Our Slack channels inside Campaign HQ, and quick answers with /hq" },
        "features": {
            "bot_user": { "display_name": "Campaign HQ", "always_online": false },
            "slash_commands": [{ "command": "/hq", "description": "Today, money raised, call time and tasks", "usage_hint": "today | raised | calls | task <words> | help", "should_escape": false }]
        },
        "oauth_config": { "scopes": { "bot": SCOPES } },
        "settings": {
            "event_subscriptions": { "bot_events": EVENTS },
            "interactivity": { "is_enabled": true },
            "org_deploy_enabled": false,
            "socket_mode_enabled": true,
            "token_rotation_enabled": false
        }
    })
}

/// The page on Slack that makes the app with everything filled in.
pub fn manifest_url() -> String {
    format!("https://api.slack.com/apps?new_app=1&manifest_json={}", urlencoding::encode(&manifest().to_string()))
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Workspace {
    pub team_id: String,
    pub team: String,
    pub bot_user_id: String,
    pub bot_id: String,
}

pub struct Keys {
    pub bot: String,
    pub app: String,
}

pub async fn keys(state: &AppState) -> Result<Option<Keys>> {
    let (Some(bot), Some(app)) = (state.secrets.get(BOT_KEY).await?, state.secrets.get(APP_KEY).await?) else { return Ok(None) };
    Ok(Some(Keys { bot, app }))
}

pub async fn workspace(state: &AppState) -> Result<Workspace> {
    state.settings.get_or(WORKSPACE, Workspace::default()).await
}

/// The last thing that went wrong with the connection, in plain words.
pub async fn problem(state: &AppState) -> Result<Option<String>> {
    Ok(state.settings.get::<String>(PROBLEM).await?.filter(|s| !s.is_empty()))
}

/// Records (or clears) what is wrong; tells the screens only when it changed.
pub async fn set_problem(state: &AppState, what: Option<&str>) -> Result<()> {
    if problem(state).await?.as_deref() == what {
        return Ok(());
    }
    match what {
        Some(w) => state.settings.set(PROBLEM, w, None).await?,
        None => state.settings.delete(PROBLEM).await?,
    }
    state.bus.publish("connections.changed", json!({ "id": "slack" }));
    Ok(())
}

fn tidy(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Checks both keys with Slack and saves them. Nothing is posted.
pub async fn connect(state: &AppState, user: &User, bot: &str, app: &str) -> Result<Workspace> {
    if crate::practice(state).await? {
        return Err(invalid("You are looking at the sample campaign, so nothing is sent to Slack. Turn the sample data off (Settings, Data) to connect your own Slack."));
    }
    let (mut bot, mut app) = (tidy(bot), tidy(app));
    // An empty box keeps what is saved.
    if bot.is_empty() {
        bot = state.secrets.get(BOT_KEY).await?.unwrap_or_default();
    }
    if app.is_empty() {
        app = state.secrets.get(APP_KEY).await?.unwrap_or_default();
    }
    if bot.is_empty() || app.is_empty() {
        return Err(invalid("Paste both keys: the Bot token and the app token."));
    }
    if bot.starts_with("xapp-") && app.starts_with("xoxb-") {
        return Err(invalid("The two keys are in each other's boxes. Swap them."));
    }
    if !bot.starts_with("xoxb-") {
        return Err(invalid("The first box needs the Bot token. It starts with xoxb- and is on the Install App page of your Slack app."));
    }
    if !app.starts_with("xapp-") {
        return Err(invalid("The second box needs the app token. It starts with xapp- and is made under Basic Information, App-Level Tokens."));
    }
    if bot.len() > 300 || app.len() > 300 || !bot.is_ascii() || !app.is_ascii() {
        return Err(invalid("That does not look like a Slack key. Please copy it again."));
    }
    let first = |f: api::Fail| invalid(format!("Bot token: {}", f.words()));
    let (who, scopes) = api::call_with_scopes(state, &bot, "auth.test", api::Body::Json(&json!({}))).await.map_err(first)?;
    if let Some(have) = scopes {
        let have: Vec<&str> = have.split(',').map(str::trim).collect();
        let missing: Vec<&str> = SCOPES.iter().copied().filter(|s| !have.contains(s)).collect();
        if !missing.is_empty() {
            return Err(invalid(format!(
                "The Bot token is missing permissions ({}). Make the app with the button above, or add them in Slack under OAuth & Permissions and press Reinstall.",
                missing.join(", ")
            )));
        }
    }
    let ws = Workspace {
        team_id: who["team_id"].as_str().unwrap_or("").to_string(),
        team: who["team"].as_str().unwrap_or("your workspace").chars().take(80).collect(),
        bot_user_id: who["user_id"].as_str().unwrap_or("").to_string(),
        bot_id: who["bot_id"].as_str().unwrap_or("").to_string(),
    };
    if ws.bot_id.is_empty() || ws.team_id.is_empty() {
        return Err(invalid("That is not a Bot token. Copy the one called Bot User OAuth Token."));
    }
    api::call(state, &app, "apps.connections.open", api::Body::Json(&json!({}))).await.map_err(|f| {
        invalid(match f {
            api::Fail::Refused(c) if c == "missing_scope" => "App token: it needs the permission connections:write. Make a new one and add that permission.".into(),
            f => format!("App token: {}", f.words()),
        })
    })?;
    let before = workspace(state).await?;
    if !before.team_id.is_empty() && before.team_id != ws.team_id {
        // A different workspace: nothing from the old one stays.
        state
            .db
            .tx(|c| {
                for ch in store::channels(c, false)? {
                    store::drop_channel(c, &ch.id)?;
                }
                c.execute_batch("DELETE FROM sl_users WHERE id NOT LIKE 'U5AMP1E%'; DELETE FROM sl_seen; DELETE FROM sl_posted;")?;
                Ok(())
            })
            .await?;
        state.settings.delete(crate::posts::KEY).await?;
    }
    state.secrets.set(BOT_KEY, &bot).await?;
    state.secrets.set(APP_KEY, &app).await?;
    state.settings.set(WORKSPACE, &ws, Some(&user.id)).await?;
    set_problem(state, None).await?;
    runtime::of(state).restart();
    hq_core::audit::log(state, Some(user), "slack.connected", &format!("{} connected Slack ({})", user.first_name(), ws.team), None, json!({})).await?;
    state.bus.publish("connections.changed", json!({ "id": "slack" }));
    Ok(ws)
}

/// Forgets both keys. The picked channels stay, hidden, so connecting again brings them back.
pub async fn disconnect(state: &AppState, user: &User) -> Result<()> {
    state.secrets.delete(BOT_KEY).await?;
    state.secrets.delete(APP_KEY).await?;
    set_problem(state, None).await?;
    runtime::of(state).restart();
    hq_core::audit::log(state, Some(user), "slack.disconnected", &format!("{} disconnected Slack", user.first_name()), None, json!({})).await?;
    state.bus.publish("connections.changed", json!({ "id": "slack" }));
    state.bus.publish("team.chat.changed", json!({ "room": "slack:" }));
    Ok(())
}

/// The Slack card: the app when it is connected, else the alerts-only web address if that is what is set.
pub struct SlackCard;

#[async_trait]
impl Connector for SlackCard {
    fn info(&self) -> ConnectorInfo {
        let mut i = keyed::def("slack").expect("slack").info.clone();
        i.about = "Your Slack channels inside Team chat, /hq answers in Slack, and alerts.";
        i.page = Some("/settings/connections/slack");
        i
    }

    fn can_check(&self) -> bool {
        false
    }

    async fn status(&self, state: &AppState, user: Option<&User>) -> Result<ConnStatus> {
        if let Some(k) = keys(state).await? {
            let ws = workspace(state).await?;
            let mut s = ConnStatus::new(Level::Connected, format!("Connected to {}", ws.team));
            s.masks = vec![
                KeyMask { label: "Bot token".into(), mask: mask(&k.bot) },
                KeyMask { label: "App token".into(), mask: mask(&k.app) },
            ];
            if let Some(p) = problem(state).await? {
                s.level = Level::Attention;
                s.summary = "Slack needs a look".into();
                s.last_error = Some(p);
            }
            return Ok(s);
        }
        keyed::Keyed(keyed::def("slack").expect("slack")).status(state, user).await
    }
}
