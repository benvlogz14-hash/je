//! Outside services: base addresses (overridable for tests) and a guard for addresses people type.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use crate::error::{invalid, Result};

/// The base address for an outside service, or `HQ_URL_<NAME>` when set (tests point it at a stand-in).
/// Names in use: `META_GRAPH`, `IG_GRAPH`, `ACTBLUE_API`, `GOOGLE_OAUTH`, `GOOGLE_API`, `ANTHROPIC_API`.
pub fn endpoint(name: &str, default: &str) -> String {
    let v = std::env::var(format!("HQ_URL_{name}"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| default.to_string());
    v.trim().trim_end_matches('/').to_string()
}

/// True for addresses on this computer, a private or shared network, link-local, multicast or reserved ranges.
pub fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => private_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return private_v4(v4);
            }
            let s = v6.segments();
            // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address inside: check that one.
            if s[0] == 0x64 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
                let v4 =
                    Ipv4Addr::new((s[6] >> 8) as u8, s[6] as u8, (s[7] >> 8) as u8, s[7] as u8);
                return private_v4(v4);
            }
            if s[0] == 0x2002 {
                let v4 =
                    Ipv4Addr::new((s[1] >> 8) as u8, s[1] as u8, (s[2] >> 8) as u8, s[2] as u8);
                return private_v4(v4);
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local
                || (s[0] & 0xffc0) == 0xfe80 // link-local
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
                || v6 == Ipv6Addr::new(0, 0, 0, 0, 0, 0xffff, 0, 0)
                || (s[0] == 0 && s[1] == 0 && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0)
            // ipv4-compatible
        }
    }
}

fn private_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || o[0] == 0
        || (o[0] == 100 && (64..128).contains(&o[1])) // shared address space
        || (o[0] == 192 && o[1] == 0 && o[2] == 0) // IETF protocol assignments
        || (o[0] == 198 && (18..20).contains(&o[1])) // benchmarking
        || o[0] >= 240
}

/// Refuses addresses on this computer or a private network, before fetching any address a person typed.
/// Names are looked up and every address they point to is checked.
pub async fn check_public_url(u: &str) -> Result<url::Url> {
    let refuse = || invalid("That address points inside a private network, so we cannot fetch it.");
    let parsed = url::Url::parse(u.trim())
        .map_err(|_| invalid("Please paste a full web address, starting with https://."))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(invalid(
            "Only web addresses starting with https:// or http:// can be used.",
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(invalid(
            "Please remove the user name and password from the address.",
        ));
    }
    let host = match parsed.host() {
        Some(h) => h,
        None => {
            return Err(invalid(
                "Please paste a full web address, starting with https://.",
            ))
        }
    };
    match host {
        url::Host::Ipv4(ip) => {
            if private_v4(ip) {
                return Err(refuse());
            }
        }
        url::Host::Ipv6(ip) => {
            if is_private_ip(IpAddr::V6(ip)) {
                return Err(refuse());
            }
        }
        url::Host::Domain(name) => {
            let lower = name.to_ascii_lowercase();
            if lower == "localhost"
                || lower.ends_with(".localhost")
                || lower.ends_with(".local")
                || lower.ends_with(".internal")
                || !lower.contains('.')
            {
                return Err(refuse());
            }
            let port = parsed.port_or_known_default().unwrap_or(443);
            let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((lower.as_str(), port))
                .await
                .map_err(|_| invalid("We could not find that web address. Please check it."))?
                .collect();
            if addrs.is_empty() {
                return Err(invalid(
                    "We could not find that web address. Please check it.",
                ));
            }
            if addrs.iter().any(|a| is_private_ip(a.ip())) {
                return Err(refuse());
            }
        }
    }
    Ok(parsed)
}

/// A name lookup that refuses names pointing at this computer or a private network. Because the address is checked
/// when the connection is made, a name cannot pass a check and then switch to an inside address.
struct PublicOnly;

impl reqwest::dns::Resolve for PublicOnly {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let host = name.as_str().to_ascii_lowercase();
            if host == "localhost" || host.ends_with(".localhost") {
                return Err("that address points inside a private network".into());
            }
            let addrs: Vec<std::net::SocketAddr> =
                tokio::net::lookup_host((host.as_str(), 0)).await?.collect();
            if addrs.is_empty() || addrs.iter().any(|a| is_private_ip(a.ip())) {
                return Err("that address points inside a private network".into());
            }
            Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// True when a URL's host is written as an address on this computer or a private network (no lookup).
fn literal_is_private(u: &url::Url) -> bool {
    match u.host() {
        Some(url::Host::Ipv4(ip)) => private_v4(ip),
        Some(url::Host::Ipv6(ip)) => is_private_ip(IpAddr::V6(ip)),
        Some(url::Host::Domain(_)) => false,
        None => true,
    }
}

/// The web client for fetching any address a person typed (a page to preview, a webhook address, a calendar feed).
/// Every name it looks up and every redirect (at most 5) is refused when it points at this computer or a private
/// network. An address written as a number is not looked up, so check the first address with [`check_public_url`]
/// (which also gives the person a plain message), or simply use [`fetch_public`].
/// For the known services (`endpoint(...)`), use `state.http`.
pub fn public_client() -> reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            let policy = reqwest::redirect::Policy::custom(|attempt| {
                let bad_scheme = !matches!(attempt.url().scheme(), "http" | "https");
                if attempt.previous().len() >= 5 {
                    attempt.error("too many redirects")
                } else if bad_scheme || literal_is_private(attempt.url()) {
                    attempt.error("a redirect pointed inside a private network")
                } else {
                    attempt.follow()
                }
            });
            reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .redirect(policy)
                .dns_resolver(std::sync::Arc::new(PublicOnly))
                // A proxy set in the environment would look names up itself, past the private-address guard.
                .no_proxy()
                .user_agent(concat!("CampaignHQ/", env!("CARGO_PKG_VERSION")))
                .build()
                .unwrap_or_default()
        })
        .clone()
}

/// Reads a reply's body, stopping once it passes `max` bytes (after any gzip is undone), so a huge or "zip bomb"
/// reply from an address a person typed cannot fill the memory. `Ok(None)` when it was too big.
pub async fn read_capped(mut res: reqwest::Response, max: usize) -> Result<Option<Vec<u8>>> {
    if res.content_length().is_some_and(|n| n as usize > max) {
        return Ok(None);
    }
    let mut out = Vec::new();
    loop {
        match res.chunk().await {
            Ok(Some(chunk)) => {
                if out.len() + chunk.len() > max {
                    return Ok(None);
                }
                out.extend_from_slice(&chunk);
            }
            Ok(None) => return Ok(Some(out)),
            Err(_) => {
                return Err(crate::error::AppError::Upstream(
                    "The address sent something that could not be read.".into(),
                ))
            }
        }
    }
}

/// Fetches an address a person typed: checks it with [`check_public_url`], then GETs it with [`public_client`].
pub async fn fetch_public(u: &str) -> Result<reqwest::Response> {
    let url = check_public_url(u).await?;
    let lit = literal_is_private(&url);
    if lit {
        return Err(invalid(
            "That address points inside a private network, so we cannot fetch it.",
        ));
    }
    public_client().get(url).send().await.map_err(|e| {
        tracing::info!(error = %e, "fetching an address a person typed failed");
        crate::error::upstream("We could not open that address. Please check it and try again.")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spots_private_addresses() {
        for s in [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.0.10",
            "172.16.5.5",
            "169.254.169.254",
            "100.64.0.1",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "0.0.0.0",
        ] {
            assert!(is_private_ip(s.parse().unwrap()), "{s}");
        }
        for s in [
            "64:ff9b::7f00:1",
            "64:ff9b::a00:1",
            "2002:7f00:1::",
            "2002:c0a8:101::1",
            "::",
        ] {
            assert!(is_private_ip(s.parse().unwrap()), "{s}");
        }
        for s in [
            "8.8.8.8",
            "1.1.1.1",
            "2606:4700:4700::1111",
            "64:ff9b::808:808",
        ] {
            assert!(!is_private_ip(s.parse().unwrap()), "{s}");
        }
    }

    #[tokio::test]
    async fn refuses_inside_addresses() {
        assert!(check_public_url("http://127.0.0.1/x").await.is_err());
        assert!(check_public_url("http://localhost:8080").await.is_err());
        assert!(check_public_url("http://[::1]/").await.is_err());
        assert!(check_public_url("http://169.254.169.254/latest/meta-data")
            .await
            .is_err());
        assert!(check_public_url("ftp://example.org").await.is_err());
        assert!(check_public_url("http://8.8.8.8/").await.is_ok());
        // Other ways of writing this computer's address.
        assert!(check_public_url("http://2130706433/").await.is_err());
        assert!(check_public_url("http://0x7f.1/").await.is_err());
        assert!(check_public_url("http://[::ffff:7f00:1]/").await.is_err());
        assert!(check_public_url("http://user:pw@8.8.8.8/").await.is_err());
    }

    #[tokio::test]
    async fn the_public_client_refuses_inside_addresses() {
        // A stand-in server on this computer: the public client must refuse to reach it, directly or by name.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                if let Ok((mut s, _)) = listener.accept().await {
                    use tokio::io::AsyncWriteExt;
                    let _ = s
                        .write_all(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1/\r\nContent-Length: 0\r\n\r\n")
                        .await;
                }
            }
        });
        assert!(public_client()
            .get(format!("http://localhost:{port}/"))
            .send()
            .await
            .is_err());
        assert!(fetch_public(&format!("http://127.0.0.1:{port}/"))
            .await
            .is_err());
    }

    #[test]
    fn endpoint_override() {
        assert_eq!(
            endpoint("NOPE_NOT_SET", "https://graph.facebook.com/"),
            "https://graph.facebook.com"
        );
    }
}
