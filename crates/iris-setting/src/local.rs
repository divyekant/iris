//! The URL of a local model server. Its host must be this machine.

use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

/// The parts of a local model URL: the host (`localhost` or a loopback IP
/// literal, IPv6 in brackets), the port and the path with the query.
struct LocalUrl {
    host: String,
    port: u16,
    path: String,
}

/// Parses a local model URL with `http::Uri`. Only `http` is accepted: TLS
/// on loopback adds nothing, and the run connects to an IP literal (see
/// `pin_local_url`), which a certificate for `localhost` does not match.
fn parse_local(url: &str) -> Result<LocalUrl, String> {
    // No error holds the URL text: a user part, a query or a fragment can
    // hold a secret, and the command prints the error.
    let refuse = || {
        "the model URL is not on this machine: use http:// with localhost, 127.0.0.1 or [::1]"
            .to_string()
    };
    // The model client adds `/chat/completions` to the URL text, so a query
    // or a fragment would change the request path (#135).
    if url.contains(['?', '#']) {
        return Err(
            "the model URL has a query or a fragment: give the base URL only, \
             for example http://localhost:8080/v1"
                .to_string(),
        );
    }
    let uri: http::Uri = url.parse().map_err(|_| refuse())?;
    if uri.scheme_str() != Some("http") {
        return Err(refuse());
    }
    let authority = uri.authority().ok_or_else(refuse)?;
    if authority.as_str().contains('@') {
        return Err(refuse());
    }
    let host = authority.host().to_ascii_lowercase();
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let loopback = host == "localhost" || bare.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
    if !loopback {
        return Err(refuse());
    }
    // `Authority::port` gives `None` for a port that is not a u16, so read
    // the port text after the host.
    let port_text = &authority.as_str()[authority.host().len()..];
    let port = match port_text.strip_prefix(':') {
        None if port_text.is_empty() => 80,
        Some(p) if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) => {
            p.parse::<u16>().map_err(|_| refuse())?
        }
        _ => return Err(refuse()),
    };
    let path = uri.path_and_query().map_or("", |p| p.as_str()).to_string();
    Ok(LocalUrl { host, port, path })
}

/// The host of a local model URL, if it is `localhost` or a loopback IP
/// literal (`127.0.0.0/8`, `::1`). Any other host gives an error, so the
/// mail text stays on the machine.
pub fn local_host(url: &str) -> Result<String, String> {
    parse_local(url).map(|u| u.host)
}

/// The local URL with its host replaced by a loopback IP literal. Each
/// address of the host must be a loopback address, also after the name
/// lookup of `localhost`. The client connects to the checked address only,
/// so a later lookup cannot give another address.
pub fn pin_local_url(url: &str) -> Result<String, String> {
    let u = parse_local(url)?;
    let bare = u.host.trim_start_matches('[').trim_end_matches(']');
    let addrs: Vec<_> = (bare, u.port)
        .to_socket_addrs()
        .map_err(|e| format!("cannot find {}: {e}", u.host))?
        .collect();
    if addrs.is_empty() || addrs.iter().any(|a| !a.ip().is_loopback()) {
        return Err(format!(
            "{} has an address that is not on this machine",
            u.host
        ));
    }
    let ip = match reachable(&addrs).ip() {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => format!("[{v6}]"),
    };
    Ok(format!("http://{ip}:{}{}", u.port, u.path))
}

/// The first address of the checked loopback set that accepts a TCP
/// connection, else the first address. `localhost` can give `::1` and
/// `127.0.0.1`, and a server can listen on one of them only.
fn reachable(addrs: &[SocketAddr]) -> SocketAddr {
    if addrs.len() == 1 {
        return addrs[0]; // An IP literal: no probe connection.
    }
    addrs
        .iter()
        .find(|a| TcpStream::connect_timeout(a, Duration::from_secs(1)).is_ok())
        .unwrap_or(&addrs[0])
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_loopback_host_is_local() {
        for ok in [
            "http://localhost:8080/v1",
            "http://127.0.0.1:1234/v1",
            "http://127.9.9.9/v1",
            "http://[::1]:8443/v1",
            "http://LOCALHOST/v1",
        ] {
            assert!(local_host(ok).is_ok(), "{ok}");
        }
        for bad in [
            "https://remote.example/v1",
            "http://10.0.0.1/v1",
            "http://127.0.0.1@remote.example/v1",
            "http://localhost.remote.example/v1",
            "ftp://127.0.0.1/v1",
            "127.0.0.1:8080",
            "http://[::2]/v1",
            "http://0.0.0.0/v1",
            "https://localhost/v1",
            "https://[::1]:8443/v1",
            "http://[::1/v1",
            "http://[::1",
            "http://localhost:/v1",
            "http://localhost:99999/v1",
            "http://[::ffff:10.0.0.1]/v1",
            "http://localhost:8080/v1?token=x",
            "http://localhost:8080/v1?",
            "http://localhost:8080/v1#x",
        ] {
            assert!(local_host(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_local_url_is_pinned_to_a_loopback_literal() {
        assert_eq!(
            pin_local_url("http://127.0.0.1:9/v1").unwrap(),
            "http://127.0.0.1:9/v1"
        );
        assert_eq!(
            pin_local_url("http://[::1]:9/v1").unwrap(),
            "http://[::1]:9/v1"
        );
        // `localhost` can give `::1` first (as on CI runners), and an IPv6
        // host comes in `[]`, as in a URL.
        for url in ["http://[::1]:9/v1", "http://LocalHost:9/v1"] {
            let pinned = pin_local_url(url).unwrap();
            let host = local_host(&pinned).unwrap();
            let bare = host.trim_start_matches('[').trim_end_matches(']');
            assert!(bare.parse::<IpAddr>().unwrap().is_loopback(), "{pinned}");
            assert!(pinned.ends_with(":9/v1"), "{pinned}");
        }
    }

    /// A small xorshift generator with a fixed seed, so a failure repeats.
    struct Rng(u64);

    impl Rng {
        fn below(&mut self, n: u64) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0 % n.max(1)
        }
        fn pick<'a>(&mut self, items: &[&'a str]) -> &'a str {
            items[self.below(items.len() as u64) as usize]
        }
    }

    /// Property: a URL is local if and only if its scheme is `http`, it has
    /// no user part, no query and no fragment, and its host is `localhost`
    /// or a loopback literal. A
    /// pinned URL keeps the port and the path and has a loopback IP host.
    #[test]
    fn property_local_urls() {
        // (host text, true if the host is loopback)
        const HOSTS: &[(&str, bool)] = &[
            ("localhost", true),
            ("LocalHost", true),
            ("127.0.0.1", true),
            ("127.200.0.9", true),
            ("[::1]", true),
            ("[0:0:0:0:0:0:0:1]", true),
            ("localhost.evil.example", false),
            ("127.0.0.1.evil.example", false),
            ("evil.example", false),
            ("10.0.0.1", false),
            ("0.0.0.0", false),
            ("[::]", false),
            ("[::ffff:127.0.0.1]", false),
            ("[::1", false),
            ("", false),
        ];
        const SCHEMES: &[&str] = &["http://", "https://", "ftp://", "", "HTTP://"];
        const USERS: &[&str] = &["", "", "", "user@", "127.0.0.1@", "a:b@"];
        const PORTS: &[&str] = &["", ":1", ":8080", ":65535", ":", ":65536", ":x"];
        const PATHS: &[&str] = &["", "/", "/v1", "/v1?x=1", "/a/b#f", "/@evil.example"];
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        for _ in 0..20_000 {
            let (host, loopback) = HOSTS[rng.below(HOSTS.len() as u64) as usize];
            let scheme = rng.pick(SCHEMES);
            let user = rng.pick(USERS);
            let port = rng.pick(PORTS);
            let path = rng.pick(PATHS);
            let url = format!("{scheme}{user}{host}{port}{path}");
            let port_ok = !matches!(port, ":" | ":65536" | ":x");
            let scheme_ok = scheme.eq_ignore_ascii_case("http://");
            let plain = !path.contains(['?', '#']);
            let expect = loopback && scheme_ok && user.is_empty() && port_ok && plain;
            let got = parse_local(&url);
            assert_eq!(got.is_ok(), expect, "{url}");
            if let Err(e) = &got {
                // No secret of the URL goes to the error text.
                for part in ["x=1", "#f", "a:b", "127.0.0.1@", "user@", "evil"] {
                    assert!(!e.contains(part), "{url}: {e}");
                }
            }
            if let Ok(u) = got {
                let bare = u.host.trim_start_matches('[').trim_end_matches(']');
                assert!(u.host == "localhost" || bare.parse::<IpAddr>().unwrap().is_loopback());
                if u.host != "localhost" {
                    let pinned = pin_local_url(&url).unwrap();
                    let p = parse_local(&pinned).unwrap();
                    let ip = |h: &str| {
                        h.trim_start_matches('[')
                            .trim_end_matches(']')
                            .parse::<IpAddr>()
                            .unwrap()
                    };
                    assert_eq!(ip(&p.host), ip(&u.host), "{url}");
                    assert_eq!((p.port, p.path), (u.port, u.path), "{url}");
                }
            }
        }
        // Random bytes never panic, and each accepted URL has a loopback host.
        let bytes = b"htp:/[]@.:1lochst?#%0";
        for _ in 0..20_000 {
            let n = rng.below(24) as usize;
            let s: String = (0..n)
                .map(|_| bytes[rng.below(bytes.len() as u64) as usize] as char)
                .collect();
            if let Ok(h) = local_host(&s) {
                let bare = h.trim_start_matches('[').trim_end_matches(']');
                assert!(
                    h == "localhost" || bare.parse::<IpAddr>().unwrap().is_loopback(),
                    "{s}"
                );
            }
        }
    }

    #[test]
    fn the_pinned_address_is_one_that_listens() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        // 127.0.0.2 is loopback too, and nothing listens there on this port.
        let dead: SocketAddr = format!("127.0.0.2:{port}").parse().unwrap();
        let live: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
        assert_eq!(reachable(&[dead, live]), live);
        assert_eq!(reachable(&[live, dead]), live);
        // Another test can bind the freed port on 127.0.0.1 (#325), so the
        // case "none listens" uses two addresses where no test binds.
        let other: SocketAddr = format!("127.0.0.3:{port}").parse().unwrap();
        assert_eq!(reachable(&[dead, other]), dead, "none listens: the first");
        drop(l);
    }
}
