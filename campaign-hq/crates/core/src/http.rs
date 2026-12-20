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
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local
                || (s[0] & 0xffc0) == 0xfe80 // link-local
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
                || v6 == Ipv6Addr::new(0, 0, 0, 0, 0, 0xffff, 0, 0)
                || (s[0] == 0 && s[1] == 0 && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0) // ipv4-compatible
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
        return Err(invalid("Only web addresses starting with https:// or http:// can be used."));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(invalid("Please remove the user name and password from the address."));
    }
    let host = match parsed.host() {
        Some(h) => h,
        None => return Err(invalid("Please paste a full web address, starting with https://.")),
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
                return Err(invalid("We could not find that web address. Please check it."));
            }
            if addrs.iter().any(|a| is_private_ip(a.ip())) {
                return Err(refuse());
            }
        }
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spots_private_addresses() {
        for s in ["127.0.0.1", "10.1.2.3", "192.168.0.10", "172.16.5.5", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "0.0.0.0"] {
            assert!(is_private_ip(s.parse().unwrap()), "{s}");
        }
        for s in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
            assert!(!is_private_ip(s.parse().unwrap()), "{s}");
        }
    }

    #[tokio::test]
    async fn refuses_inside_addresses() {
        assert!(check_public_url("http://127.0.0.1/x").await.is_err());
        assert!(check_public_url("http://localhost:8080").await.is_err());
        assert!(check_public_url("http://[::1]/").await.is_err());
        assert!(check_public_url("http://169.254.169.254/latest/meta-data").await.is_err());
        assert!(check_public_url("ftp://example.org").await.is_err());
        assert!(check_public_url("http://8.8.8.8/").await.is_ok());
    }

    #[test]
    fn endpoint_override() {
        assert_eq!(endpoint("NOPE_NOT_SET", "https://graph.facebook.com/"), "https://graph.facebook.com");
    }
}
