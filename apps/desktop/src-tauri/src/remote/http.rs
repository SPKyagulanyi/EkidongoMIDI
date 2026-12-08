//! The phone remote's tiny HTTP: reading a request, the routes, the PIN gate. No sockets here, so
//! all of it is tested directly.
//!
//! Routes: `GET /` the phone page; `GET /state` the band's state (JSON, as the window last gave
//! it); `POST /action` with `{"action":"mainB"}` or `{"action":"reg","n":3}`. Both API routes need
//! the PIN in an `X-Pin` header: a custom header means another website open on the phone cannot
//! send actions (its browser would have to ask first, and this server never says yes).

use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

pub(crate) const PHONE_PAGE: &str = include_str!("phone.html");
/// Requests bigger than this are refused (an action is a few dozen bytes).
pub(crate) const MAX_REQUEST: usize = 8 * 1024;
/// After this many wrong PINs in a row, every PIN is refused for `LOCKOUT`.
const MAX_FAILS: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(30);

#[derive(Debug, PartialEq)]
pub(crate) struct Request {
    pub method: String,
    pub path: String,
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
    let mut length = 0usize;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { continue };
        let value = value.trim();
        match name.trim().to_ascii_lowercase().as_str() {
            "x-pin" => pin = Some(value.to_string()),
            "content-length" => length = value.parse().ok()?,
            _ => {}
        }
    }
    let body = buf.get(end + 4..end + 4 + length)?.to_vec();
    Some(Request { method, path, pin, body })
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

/// Wrong-PIN counting: after `MAX_FAILS` in a row, nobody gets in for `LOCKOUT`.
#[derive(Default)]
pub(crate) struct Gate {
    fails: u32,
    locked_until: Option<Instant>,
}

impl Gate {
    /// Whether this PIN opens the gate now (None: locked out for a while).
    fn check(&mut self, given: Option<&str>, pin: &str, now: Instant) -> Option<bool> {
        if self.locked_until.is_some_and(|t| now < t) {
            return None;
        }
        // Compare without stopping at the first different digit.
        let ok = given.is_some_and(|g| g.len() == pin.len() && g.bytes().zip(pin.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0);
        if ok {
            self.fails = 0;
        } else {
            self.fails += 1;
            if self.fails >= MAX_FAILS {
                self.fails = 0;
                self.locked_until = Some(now + LOCKOUT);
            }
        }
        Some(ok)
    }
}

/// Answer one request. Returns the response and, for a good action, the action to run.
pub(crate) fn route(req: &Request, gate: &mut Gate, pin: &str, state: &str, now: Instant) -> (Response, Option<RemoteAction>) {
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/") | ("GET", "/index.html") => (Response::new(200, "text/html; charset=utf-8", PHONE_PAGE), None),
        ("GET", "/favicon.ico") => (Response::text(404, ""), None),
        (_, "/state") | (_, "/action") => {
            match gate.check(req.pin.as_deref(), pin, now) {
                None => return (Response::text(429, "Too many wrong PINs: wait half a minute."), None),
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

    fn req(method: &str, path: &str, pin: Option<&str>, body: &str) -> Request {
        Request { method: method.into(), path: path.into(), pin: pin.map(Into::into), body: body.as_bytes().to_vec() }
    }

    #[test]
    fn reads_a_request_once_it_is_whole() {
        let raw = b"POST /action?x=1 HTTP/1.1\r\nHost: a\r\nX-Pin: 1234\r\nContent-Length: 19\r\n\r\n{\"action\":\"mainB\"}x";
        assert_eq!(parse_request(&raw[..30]), None);
        assert_eq!(parse_request(&raw[..raw.len() - 2]), None); // body not all here yet
        let r = parse_request(raw).unwrap();
        assert_eq!((r.method.as_str(), r.path.as_str(), r.pin.as_deref()), ("POST", "/action", Some("1234")));
        assert_eq!(r.body, b"{\"action\":\"mainB\"}x");
    }

    #[test]
    fn the_page_is_open_but_state_and_actions_need_the_pin() {
        let mut g = Gate::default();
        let now = Instant::now();
        assert_eq!(route(&req("GET", "/", None, ""), &mut g, "1234", "{}", now).0.status, 200);
        assert_eq!(route(&req("GET", "/state", None, ""), &mut g, "1234", "{}", now).0.status, 403);
        assert_eq!(route(&req("GET", "/state", Some("1234"), ""), &mut g, "1234", "{\"a\":1}", now).0.body, b"{\"a\":1}");
        let (r, a) = route(&req("POST", "/action", Some("1234"), r#"{"action":"reg","n":2}"#), &mut g, "1234", "", now);
        assert_eq!(r.status, 204);
        assert_eq!(a, Some(RemoteAction { action: "reg".into(), n: Some(2) }));
        let (r, a) = route(&req("POST", "/action", Some("1234"), r#"{"action":"../x"}"#), &mut g, "1234", "", now);
        assert_eq!((r.status, a), (400, None));
    }

    #[test]
    fn five_wrong_pins_lock_everyone_out_for_a_while() {
        let mut g = Gate::default();
        let now = Instant::now();
        for _ in 0..5 {
            assert_eq!(route(&req("GET", "/state", Some("0000"), ""), &mut g, "1234", "", now).0.status, 403);
        }
        assert_eq!(route(&req("GET", "/state", Some("1234"), ""), &mut g, "1234", "", now).0.status, 429);
        let later = now + LOCKOUT + Duration::from_secs(1);
        assert_eq!(route(&req("GET", "/state", Some("1234"), ""), &mut g, "1234", "", later).0.status, 200);
    }
}
