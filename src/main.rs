mod background;
mod launch;
mod share;
mod workspace;
use launch::Launch;
#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix::Pty;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::Pty;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env, fs,
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    sync::mpsc::{self, Sender, SyncSender},
    thread,
};

type Id = u64;
#[derive(Serialize)]
struct Window {
    name: String,
    id: Id,
    tabs: Vec<Id>,
    active: Id,
    #[serde(skip_serializing_if = "Option::is_none")]
    share: Option<share::Share>,
}

#[derive(Serialize)]
struct Tab {
    id: Id,
    profile: String,
    title: String,
    name: String,
    tmux: bool,
    linked: bool,
    viewer: bool,
    email: String,
    workspace: Value,
    #[serde(skip)]
    spec: Value,
    #[serde(rename = "sshHost", serialize_with = "serialize_ssh_host")]
    launch: Launch,
    #[serde(skip)]
    cwd: PathBuf,
    #[serde(skip)]
    process: Option<Process>,
}

// Suggest the original SSH destination even after a title change or workspace edit.
// Never send a command launch to the renderer as a paste destination.
fn serialize_ssh_host<S: serde::Serializer>(
    launch: &Launch,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    match launch {
        Launch::Ssh { host, .. } => serializer.serialize_str(host),
        _ => serializer.serialize_none(),
    }
}

struct Process {
    pty: Pty,
    input: Sender<Vec<u8>>,
    credit: SyncSender<()>,
}

fn emit(message: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{message}");
    let _ = out.flush();
}

impl Tab {
    fn start(&mut self, cols: u16, rows: u16) -> io::Result<()> {
        let (pty, mut reader, mut writer) = Pty::start(&self.cwd, &self.launch, cols, rows)?;
        let id = self.id;
        let (input, rx) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            for bytes in rx {
                if writer.write_all(&bytes).is_err() {
                    break;
                }
            }
        });
        // Bound in-flight output per terminal. A busy background job must not flood the UI.
        let (credit, wait) = mpsc::sync_channel(16);
        for _ in 0..16 {
            credit.send(()).unwrap();
        }
        thread::spawn(move || {
            let mut buf = [0; 16384];
            while wait.recv().is_ok() {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => emit(json!({"event":"data","id":id,"data":B64.encode(&buf[..n])})),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            emit(json!({"event":"exit","id":id}));
        });
        self.process = Some(Process { pty, input, credit });
        Ok(())
    }
    fn directory(&self) -> PathBuf {
        self.process
            .as_ref()
            .and_then(|p| p.pty.cwd())
            .filter(|p| p.is_dir())
            .unwrap_or_else(|| self.cwd.clone())
    }
}

struct App {
    windows: Vec<Window>,
    tabs: BTreeMap<Id, Tab>,
    next: Id,
    settings: Value,
    path: PathBuf,
    home: PathBuf,
}
impl App {
    fn init() -> Self {
        let home = PathBuf::from(
            env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .unwrap_or_else(|| ".".into()),
        );
        let folder = if cfg!(target_os = "macos") {
            home.join("Library/Application Support/Prism")
        } else if cfg!(windows) {
            home.join("AppData/Roaming/Prism")
        } else {
            env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".config"))
                .join("prism")
        };
        let path = folder.join("profiles.json");
        let settings = fs::read(&path)
            .ok()
            .and_then(|v| serde_json::from_slice(&v).ok())
            .filter(|data| !workspace::has_credentials(data))
            .unwrap_or(Value::Null);
        Self {
            windows: vec![],
            tabs: BTreeMap::new(),
            next: 1,
            settings,
            path,
            home,
        }
    }
    fn default_profile(&self) -> String {
        self.settings["default"].as_str().unwrap_or("slate").into()
    }
    fn layout(&self, focus: Id) {
        emit(
            json!({"event":"layout","windows":self.windows,"tabs":self.tabs,"settings":self.settings,"focus":focus}),
        );
    }
    fn create(&mut self, parent: Id, separate: bool, tmux: bool) -> Id {
        let id = self.next;
        self.next += 1;
        let (profile, cwd) = self
            .tabs
            .get(&parent)
            .map(|t| (t.profile.clone(), t.directory()))
            .unwrap_or_else(|| (self.default_profile(), self.home.clone()));
        let cwd = if cwd.is_dir() { cwd } else { self.home.clone() };
        let title = if tmux {
            "tmux".into()
        } else if cwd == self.home {
            if cfg!(windows) {
                "PowerShell".into()
            } else {
                env::var("SHELL")
                    .unwrap_or_default()
                    .split('/')
                    .next_back()
                    .unwrap_or("shell")
                    .to_string()
            }
        } else {
            cwd.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        };
        self.tabs.insert(
            id,
            Tab {
                id,
                profile,
                cwd,
                title,
                tmux,
                linked: false,
                viewer: false,
                email: String::new(),
                workspace: Value::Null,
                spec: json!({"kind":"shell"}),
                launch: if tmux {
                    Launch::tmux()
                } else {
                    Launch::default()
                },
                name: String::new(),
                process: None,
            },
        );
        let target = if separate {
            None
        } else {
            self.windows
                .iter()
                .find(|w| w.tabs.contains(&parent))
                .map(|w| w.id)
        };
        self.place(id, target.unwrap_or(0), None);
        id
    }
    fn remove(&mut self, id: Id, destination: Id) {
        for w in &mut self.windows {
            if let Some(i) = w.tabs.iter().position(|&v| v == id) {
                w.tabs.remove(i);
                if w.id != destination {
                    if let Some(share) = &mut w.share {
                        share.detach(id);
                    }
                }
                if w.active == id && !w.tabs.is_empty() {
                    w.active = w.tabs[i.min(w.tabs.len() - 1)]
                }
            }
        }
        self.windows.retain(|w| !w.tabs.is_empty());
    }
    fn place(&mut self, id: Id, target: Id, index: Option<usize>) {
        if self
            .windows
            .iter()
            .any(|w| w.tabs == [id] && (target == w.id || target == 0))
        {
            return;
        }
        self.remove(id, target);
        if let Some(w) = self.windows.iter_mut().find(|w| w.id == target) {
            w.tabs
                .insert(index.unwrap_or(w.tabs.len()).min(w.tabs.len()), id);
            w.active = id;
        } else {
            let wid = self.next;
            self.next += 1;
            self.windows.push(Window {
                name: String::new(),
                id: wid,
                tabs: vec![id],
                active: id,
                share: None,
            });
        }
    }
    fn handle(&mut self, m: Value) {
        let id = m["id"].as_u64().unwrap_or(0);
        let op = m["op"].as_str().unwrap_or("");
        if op.starts_with("share") {
            self.share_message(op, id, &m);
            return;
        }
        if op == "windowProfile" {
            if let Some(w) = self
                .windows
                .iter()
                .find(|w| w.tabs.contains(&id) && m["window"] == w.id)
            {
                if let Some(profile) = m["text"].as_str() {
                    for key in &w.tabs {
                        if let Some(t) = self.tabs.get_mut(key) {
                            t.profile = profile.into();
                        }
                    }
                    self.layout(0);
                }
            }
            return;
        }
        if op == "new" {
            let new = self.create(id, m["window"] == true, m["tmux"] == true);
            self.layout(new);
            return;
        }
        if self.tabs.contains_key(&id) || (id == 0 && op == "launchWorkspace") {
            let result = match op {
                "save" | "saveWorkspaces" => Some(self.save_settings(&m)),
                "launchWorkspace" => Some(self.launch_workspace(m["key"].as_str().unwrap_or(""))),
                "background" => {
                    self.load_image(id, m["key"].as_str().unwrap_or(""));
                    return;
                }
                "captureWorkspace" => {
                    self.snapshot(id, &m["frames"]);
                    return;
                }
                _ => None,
            };
            if let Some(result) = result {
                if let Err(text) = result {
                    emit(json!({"event":"error","id":id,"text":text}));
                }
                return;
            }
        }
        let Some(t) = self.tabs.get_mut(&id) else {
            return;
        };
        let text = m["text"].as_str().unwrap_or("");
        let cols = m["cols"].as_u64().unwrap_or(80).clamp(2, 1000) as u16;
        let rows = m["rows"].as_u64().unwrap_or(24).clamp(1, 500) as u16;
        let mut focus = 0;
        match op {
            "ready" => {
                if t.process.is_none() {
                    if let Err(err) = t.start(cols, rows) {
                        emit(
                            json!({"event":"exit","id":id,"error":format!("Unable to launch {}: {err}",match &t.launch {Launch::Ssh{..}=>"SSH",Launch::Tmux(_)=>"tmux",_=>"shell"})}),
                        )
                    }
                }
                return;
            }
            "size" | "ack" | "input" => {
                if let Some(p) = &t.process {
                    match op {
                        "size" => p.pty.resize(cols, rows),
                        "ack" => {
                            let _ = p.credit.try_send(());
                        }
                        _ => {
                            if let Ok(data) = B64.decode(text) {
                                let _ = p.input.send(data);
                            }
                        }
                    }
                }
                return;
            }
            "cwd" => {
                if cfg!(windows)
                    && !text.starts_with("\\\\")
                    && std::path::Path::new(text).is_absolute()
                {
                    t.cwd = text.into();
                }
                return;
            }
            "close" => {
                self.tabs.remove(&id);
                self.remove(id, 0);
            }
            "closeWindow" => {
                if let Some(i) = self.windows.iter().position(|w| w.tabs.contains(&id)) {
                    for k in self.windows.remove(i).tabs {
                        self.tabs.remove(&k);
                    }
                }
            }
            "select" | "tabLink" => {
                for w in &mut self.windows {
                    if w.tabs.contains(&id) {
                        w.active = id;
                        focus = id;
                    }
                }
            }
            "place" => {
                self.place(
                    id,
                    m["target"].as_u64().unwrap_or(0),
                    m["index"].as_u64().map(|n| n as usize),
                );
                focus = id;
            }
            "title" => {
                let v: String = text.chars().filter(|c| !c.is_control()).take(128).collect();
                if t.title == v || v.is_empty() {
                    return;
                }
                t.title = v;
            }
            "rename" => t.name = text.trim().chars().take(80).collect(),
            "windowName" => {
                if let Some(w) = self.windows.iter_mut().find(|w| w.tabs.contains(&id)) {
                    w.name = text.trim().chars().take(80).collect();
                }
            }
            "linked" => {
                t.linked = m["value"] == true;
                t.viewer = t.linked && m["active"] == true;
                t.email = m["email"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(254)
                    .collect();
            }
            "profile" => t.profile = text.into(),
            _ => return,
        }
        self.layout(focus);
        if op == "tabLink" {
            emit(json!({"event":"action","id":id,"action":"link"}));
        }
    }
}

fn main() {
    #[cfg(unix)]
    {
        if env::var_os("SHELL").is_none() {
            let mut shell = if cfg!(target_os = "macos") {
                "/bin/zsh".to_string()
            } else {
                "/bin/sh".to_string()
            };
            // Query the login shell before any worker threads are started.
            unsafe {
                let account = libc::getpwuid(libc::getuid());
                if !account.is_null() && !(*account).pw_shell.is_null() {
                    let value = std::ffi::CStr::from_ptr((*account).pw_shell).to_string_lossy();
                    if value.starts_with('/') {
                        shell = value.into_owned();
                    }
                }
            }
            env::set_var("SHELL", shell);
        }
        let old = env::var("PATH").unwrap_or_default();
        env::set_var(
            "PATH",
            format!("{old}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"),
        );
    }
    let mut app = App::init();
    let startup = app.settings["startupWorkspace"]
        .as_str()
        .unwrap_or("")
        .to_owned();
    if startup.is_empty() || env::var("PRISM_SKIP_STARTUP").as_deref() == Ok("1") {
        let id = app.create(0, true, false);
        app.layout(id);
    } else if let Err(text) = app.launch_workspace(&startup) {
        let id = app.create(0, true, false);
        app.layout(id);
        emit(
            json!({"event":"error","id":id,"text":format!("Could not open startup workspace. {text}")}),
        );
    }
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        if let Ok(m) = serde_json::from_str(&line) {
            app.handle(m);
        }
    }
}
