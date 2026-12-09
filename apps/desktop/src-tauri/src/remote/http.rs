//! The phone remote's tiny HTTP: reading a request and the routes (the PIN gate is in `gate.rs`). No
//! sockets here, so all of it is tested directly.
//!
//! Routes: `GET /` the phone page; `GET /state` the band's state (JSON, as the window last gave
//! it); `POST /action` with `{"action":"mainB"}` or `{"action":"reg","n":3}`. Both API routes need
//! the PIN in an `X-Pin` header: a custom header means another website open on the phone cannot
//! send actions (its browser would have to ask first, and this server never says yes).
//!
//! Every request must name the server by its IP address in `Host` (as the QR code's address does).
//! A web page can point a name it owns at this computer ("DNS rebinding") and then talk to the
//! server as if it were its own site; refusing names in `Host` stops that.

use super::gate::Gate;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::time::Instant;

pub(crate) const PHONE_PAGE: &str = include_str!("phone.html");
/// Requests bigger than this are refused (an action is a few dozen bytes).
pub(crate) const MAX_REQUEST: usize = 8 * 1024;

#[derive(Debug, PartialEq)]
pub(crate) struct Request {
    pub method: String,
    pub path: String,
    pub host: Option<String>,
    pub pin: Option<String>,
    pub body: Vec<u8>,
}

/// A whole request from the bytes read so far: None while more is needed (or it is malformed).
pub(crate) fn parse_request(buf: &[u8]) -> Option<Request> {
    let end = buf.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&buf[..end]).ok()?;
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let method = first.next()?.to_string();
    let target = first.next()?;
    let path = target.split(['?', '#']).next().unwrap_or("/").to_string();
    let mut pin = None;
    let mut host = None;
    let mut length = 0usize;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { continue };
        let value = value.trim();
        match name.trim().to_ascii_lowercase().as_str() {
            "x-pin" => pin = Some(value.to_string()),
            "host" => host = Some(value.to_string()),
            "content-length" => length = value.parse().ok()?,
            _ => {}
        }
    }
    let body = buf.get(end + 4..end + 4 + length)?.to_vec();
    Some(Request { method, path, host, pin, body })
}

pub(crate) struct Response {
    pub status: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
}

impl Response {
    fn new(status: u16, content_type: &'static str, body: impl Into<Vec<u8>>) -> Self {
        Self { status, content_type, body: body.into() }
    }

    fn text(status: u16, body: &str) -> Self {
        Self::new(status, "text/plain; charset=utf-8", body)
    }

    pub(crate) fn to_bytes(&self) -> Vec<u8> {
        let reason = match self.status {
            200 => "OK",
            204 => "No Content",
            400 => "Bad Request",
            403 => "Forbidden",
            404 => "Not Found",
            405 => "Method Not Allowed",
            413 => "Payload Too Large",
            421 => "Misdirected Request",
            429 => "Too Many Requests",
            _ => "Error",
        };
        let mut out = format!(
            "HTTP/1.1 {} {reason}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
            self.status,
            self.content_type,
            self.body.len()
        )
        .into_bytes();
        out.extend_from_slice(&self.body);
        out
    }
}

/// An action the phone asked for, passed to the window (which checks the name against its list).
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub(crate) struct RemoteAction {
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub n: Option<u32>,
}

impl RemoteAction {
    fn valid(&self) -> bool {
        (1..=24).contains(&self.action.len()) && self.action.bytes().all(|b| b.is_ascii_alphanumeric()) && self.n.is_none_or(|n| n < 1000)
    }
}

/// Whether `Host` is an IP address (with or without a port), not a name.
fn host_is_ip(host: &str) -> bool {
    host.parse::<SocketAddr>().is_ok()
        || host.parse::<IpAddr>().is_ok()
        || host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).is_some_and(|h| h.parse::<Ipv6Addr>().is_ok())
}

/// Answer one request. Returns the response and, for a good action, the action to run.
pub(crate) fn route(req: &Request, from: IpAddr, gate: &mut Gate, pin: &str, state: &str, now: Instant) -> (Response, Option<RemoteAction>) {
    if !req.host.as_deref().is_some_and(host_is_ip) {
        return (Response::text(421, "Open the phone remote by its address (scan the QR code)."), None);
    }
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/") | ("GET", "/index.html") => (Response::new(200, "text/html; charset=utf-8", PHONE_PAGE), None),
        ("GET", "/favicon.ico") => (Response::text(404, ""), None),
        (_, "/state") | (_, "/action") => {
            match gate.check(from, req.pin.as_deref(), pin, now) {
                None => return (Response::text(429, "Too many wrong PINs from this phone: wait a few minutes."), None),
                Some(false) => return (Response::text(403, "Wrong PIN"), None),
                Some(true) => {}
            }
            match (req.method.as_str(), req.path.as_str()) {
                ("GET", "/state") => (Response::new(200, "application/json", state), None),
                ("POST", "/action") => match serde_json::from_slice::<RemoteAction>(&req.body) {
                    Ok(a) if a.valid() => (Response::text(204, ""), Some(a)),
                    _ => (Response::text(400, "Unknown action"), None),
                },
                _ => (Response::text(405, ""), None),
            }
        }
        _ => (Response::text(404, "Not found"), None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PHONE: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(192, 168, 1, 20));

    fn req(method: &str, path: &str, pin: Option<&str>, body: &str) -> Request {
        Request { method: method.into(), path: path.into(), host: Some("192.168.1.10:8765".into()), pin: pin.map(Into::into), body: body.as_bytes().to_vec() }
    }

    #[test]
    fn reads_a_request_once_it_is_whole() {
        let raw = b"POST /action?x=1 HTTP/1.1\r\nHost: a\r\nX-Pin: 1234\r\nContent-Length: 19\r\n\r\n{\"action\":\"mainB\"}x";
        assert_eq!(parse_request(&raw[..30]), None);
        assert_eq!(parse_request(&raw[..raw.len() - 2]), None); // body not all here yet
        let r = parse_request(raw).unwrap();
        assert_eq!((r.method.as_str(), r.path.as_str(), r.pin.as_deref()), ("POST", "/action", Some("1234")));
        assert_eq!(r.host.as_deref(), Some("a"));
        assert_eq!(r.body, b"{\"action\":\"mainB\"}x");
    }

    #[test]
    fn the_page_is_open_but_state_and_actions_need_the_pin() {
        let mut g = Gate::default();
        let now = Instant::now();
        assert_eq!(route(&req("GET", "/", None, ""), PHONE, &mut g, "1234", "{}", now).0.status, 200);
        assert_eq!(route(&req("GET", "/state", None, ""), PHONE, &mut g, "1234", "{}", now).0.status, 403);
        assert_eq!(route(&req("GET", "/state", Some("1234"), ""), PHONE, &mut g, "1234", "{\"a\":1}", now).0.body, b"{\"a\":1}");
        let (r, a) = route(&req("POST", "/action", Some("1234"), r#"{"action":"reg","n":2}"#), PHONE, &mut g, "1234", "", now);
        assert_eq!(r.status, 204);
        assert_eq!(a, Some(RemoteAction { action: "reg".into(), n: Some(2) }));
        let (r, a) = route(&req("POST", "/action", Some("1234"), r#"{"action":"../x"}"#), PHONE, &mut g, "1234", "", now);
        assert_eq!((r.status, a), (400, None));
    }

    #[test]
    fn only_an_ip_address_is_accepted_as_the_host() {
        for ok in ["192.168.1.10:8765", "192.168.1.10", "[fe80::1]:8765", "[fe80::1]"] {
            assert!(host_is_ip(ok), "{ok}");
        }
        for bad in ["evil.example:8765", "evil.example", "localhost:8765", "192.168.1.10.evil.example", ""] {
            assert!(!host_is_ip(bad), "{bad}");
        }
    }

    #[test]
    fn a_name_in_host_is_refused_before_the_pin_is_even_checked() {
        let mut g = Gate::default();
        let now = Instant::now();
        for host in [Some("rebind.example:8765"), None] {
            let r = Request { method: "GET".into(), path: "/state".into(), host: host.map(Into::into), pin: Some("1234".into()), body: vec![] };
            assert_eq!(route(&r, PHONE, &mut g, "1234", "{}", now).0.status, 421);
        }
        // Refused requests do not count as wrong PINs.
        for _ in 0..10 {
            let r = Request { method: "GET".into(), path: "/state".into(), host: Some("rebind.example".into()), pin: Some("0000".into()), body: vec![] };
            route(&r, PHONE, &mut g, "1234", "{}", now);
        }
        assert_eq!(route(&req("GET", "/state", Some("1234"), ""), PHONE, &mut g, "1234", "{}", now).0.status, 200);
    }
}
