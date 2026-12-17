// Window links have their own renderer and live only as long as the window.
// The core checks membership again at delivery time, including for queued input.
use super::*;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

fn valid_verifier(value: &Value) -> bool {
    let Some((salt, digest)) = value.as_str().and_then(|s| s.split_once('.')) else {
        return false;
    };
    salt.len() == 22
        && digest.len() == 43
        && URL_SAFE_NO_PAD.decode(salt).is_ok()
        && URL_SAFE_NO_PAD.decode(digest).is_ok()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Share {
    host: Id,
    control: bool,
    protected: bool,
    linked: bool,
    email: String,
    status: String,
    active: bool,
    selected: Id,
    stream: u64,
    expires: u64,
}

impl Share {
    // Returning a detached tab to this window must require a new stream.
    pub(super) fn detach(&mut self, tab: Id) {
        if self.selected == tab {
            self.selected = 0;
        }
    }

    fn matches(&self, tab: Id, m: &Value) -> bool {
        self.active && self.selected == tab && self.stream > 0 && m["stream"] == self.stream
    }
}

impl App {
    pub(super) fn share_message(&mut self, op: &str, id: Id, m: &Value) {
        let Some(w) = self.windows.iter_mut().find(|w| {
            if matches!(op, "shareStart" | "shareAction" | "shareFrame") {
                w.tabs.contains(&id) && m["window"] == w.id
            } else {
                w.share.as_ref().is_some_and(|s| s.host == id)
            }
        }) else {
            return;
        };
        if op == "shareStart" {
            if w.share.is_some() || !valid_verifier(&m["pinVerifier"]) {
                return;
            }
            let host = self.next;
            self.next += 1;
            let control = m["control"] == true;
            w.share = Some(Share {
                host,
                control,
                protected: true,
                linked: false,
                email: String::new(),
                status: "Waiting for approval".into(),
                active: false,
                selected: 0,
                stream: 0,
                expires: 0,
            });
            // Only the new host renderer receives the verifier. Never include it in a layout.
            emit(
                json!({"event":"shareHost","id":host,"window":w.id,"site":m["site"],
                "control":control,"pinVerifier":m["pinVerifier"]}),
            );
            self.layout(0);
            return;
        }
        let Some(s) = &mut w.share else { return };
        match op {
            "shareState" => {
                let selected = m["selected"].as_u64().unwrap_or(0);
                let stream = m["stream"].as_u64().unwrap_or(0);
                if stream < s.stream {
                    return;
                }
                s.linked = m["linked"] == true;
                s.active = s.linked && m["active"] == true;
                s.selected = if s.active
                    && w.tabs.contains(&selected)
                    && (stream > s.stream || s.selected == selected)
                {
                    selected
                } else {
                    0
                };
                s.stream = stream;
                s.email = m["email"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(254)
                    .collect();
                s.status = m["status"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(128)
                    .collect();
                s.expires = m["expires"].as_u64().unwrap_or(0);
                self.layout(0);
            }
            "shareEnd" => {
                let active = w.active;
                w.share = None;
                self.layout(0);
                if let Some(text) = m["reason"].as_str() {
                    emit(json!({"event":"error","id":active,"text":text}));
                }
            }
            "shareAction" if m["host"] == s.host => {
                if m["action"] == "stop" || m["action"] == "disconnect" {
                    s.active = false;
                    s.selected = 0;
                }
                emit(json!({"event":"shareAction","id":s.host,"action":m["action"]}));
            }
            "shareFrame" if m["host"] == s.host && s.matches(id, m) => {
                emit(
                    json!({"event":"shareFrame","id":s.host,"tab":id,"stream":s.stream,"frame":m["frame"]}),
                );
            }
            "shareResize" | "shareInput"
                if s.control
                    && s.matches(m["tab"].as_u64().unwrap_or(0), m)
                    && w.tabs.contains(&s.selected) =>
            {
                if op == "shareResize" {
                    // The tab renderer must resize xterm together with its PTY.
                    emit(json!({"event":"shareResize","id":s.selected,"host":id,
                        "stream":s.stream,"cols":m["cols"],"rows":m["rows"],
                        "reset":m["reset"],"claim":m["claim"]}));
                } else if let (Some(text), Some(process)) = (
                    m["text"].as_str(),
                    self.tabs.get(&s.selected).and_then(|t| t.process.as_ref()),
                ) {
                    if text.len() <= 32768 {
                        let _ = process.input.send(text.as_bytes().to_vec());
                    }
                }
            }
            _ => {}
        }
    }
}
