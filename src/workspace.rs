use super::*;
use std::collections::HashSet;

// The PTY process broadcasts settings to every view and saves them as JSON.
// Remote credentials belong exclusively in the per-tab OS credential store.
pub(super) fn has_credentials(data: &Value) -> bool {
    match data {
        Value::Object(fields) => fields.iter().any(|(key, value)| {
            matches!(
                key.as_str(),
                "pin" | "pinVerifier" | "protectedSecret" | "secret" | "proof"
            ) || has_credentials(value)
        }),
        Value::Array(items) => items.iter().any(has_credentials),
        _ => false,
    }
}

struct Plan {
    windows: Vec<PlannedWindow>,
    layout: String,
    key: String,
}
struct PlannedWindow {
    size_key: String,
    name: String,
    frame: Value,
    active: usize,
    tabs: Vec<(Value, PathBuf, Launch)>,
}

fn name(v: &Value) -> String {
    v.as_str()
        .unwrap_or("")
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect()
}

fn plan(
    settings: &Value,
    key: &str,
    home: &std::path::Path,
    check_dirs: bool,
) -> Result<Plan, String> {
    let workspace = settings["workspaces"]
        .as_array()
        .and_then(|items| items.iter().find(|ws| ws["id"] == key))
        .ok_or("Workspace not found.")?;
    let layout = workspace["layout"].as_str().unwrap_or("cascade");
    if !matches!(layout, "cascade" | "tile" | "saved") {
        return Err("Choose a workspace layout.".into());
    }
    let windows = workspace["windows"]
        .as_array()
        .filter(|w| (1..=16).contains(&w.len()))
        .ok_or("Use 1–16 windows per workspace.")?;
    let mut result = Plan {
        windows: Vec::new(),
        layout: layout.into(),
        key: key.into(),
    };
    let mut count = 0;
    let mut ids = HashSet::new();
    let mut window_ids = HashSet::new();
    for (index, window) in windows.iter().enumerate() {
        let tabs = window["tabs"]
            .as_array()
            .filter(|v| !v.is_empty())
            .ok_or("Each window needs a tab.")?;
        count += tabs.len();
        if count > 32 {
            return Err("Use up to 32 tabs per workspace.".into());
        }
        let active = (window["active"].as_u64().unwrap_or(0) as usize).min(tabs.len() - 1);
        // Existing workspaces have persistent tab IDs but no window IDs.
        let identity = window["id"].as_str().or_else(|| tabs[0]["id"].as_str());
        if let Some(id) = identity {
            if id.is_empty() || id.len() > 128 || !window_ids.insert(id) {
                return Err("Window identifiers must be unique.".into());
            }
        }
        let identity = identity.map_or_else(|| json!(index), |id| json!(id));
        let mut w = PlannedWindow {
            size_key: base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(json!([key, identity]).to_string()),
            name: name(&window["name"]),
            active,
            frame: window["frame"].clone(),
            tabs: Vec::new(),
        };
        for tab in tabs {
            if let Some(id) = tab["id"].as_str() {
                if id.is_empty() || id.len() > 128 || !ids.insert(id) {
                    return Err("Tab identifiers must be unique.".into());
                }
            }
            let launch = Launch::from_tab(tab)?;
            let path = tab["cwd"].as_str().unwrap_or("");
            let dir = match path {
                "" | "~" => home.to_owned(),
                _ if path.starts_with("~/") => home.join(&path[2..]),
                _ => PathBuf::from(path),
            };
            if !dir.is_absolute() || path.contains(['\r', '\n', '\0']) {
                return Err("Use an absolute directory or a path starting with ~/.".into());
            }
            if check_dirs && !dir.is_dir() {
                return Err(format!("Folder unavailable: {}", dir.display()));
            }
            w.tabs.push((tab.clone(), dir, launch));
        }
        result.windows.push(w);
    }
    Ok(result)
}

impl App {
    fn apply_plan(&mut self, plan: Plan) {
        let mut focus = 0;
        let mut placement = Vec::new();
        for w in plan.windows {
            let mut parent = 0;
            for (spec, dir, launch) in w.tabs {
                let id = self.create(parent, parent == 0, false);
                let duplicate = self
                    .tabs
                    .values()
                    .any(|t| t.workspace["id"] == plan.key && t.workspace["tab"] == spec["id"]);
                let t = self.tabs.get_mut(&id).unwrap();
                t.name = name(&spec["name"]);
                t.profile = self.settings["profiles"]
                    .as_array()
                    .and_then(|profiles| profiles.iter().find(|p| p["id"] == spec["profile"]))
                    .and_then(|p| p["id"].as_str())
                    .unwrap_or_else(|| self.settings["default"].as_str().unwrap_or("slate"))
                    .into();
                t.cwd = dir;
                t.tmux = matches!(launch, Launch::Tmux(_))
                    || matches!(launch, Launch::Ssh { tmux: Some(_), .. });
                t.title = match &launch {
                    Launch::Ssh { host, .. } => host.clone(),
                    Launch::Tmux(_) => "tmux".into(),
                    _ => t.title.clone(),
                };
                if !duplicate && spec["id"].is_string() {
                    t.workspace = json!({"id":plan.key, "tab":spec["id"]});
                }
                t.spec = spec;
                t.launch = launch;
                parent = id;
            }
            let window = self.windows.last_mut().unwrap();
            window.name = w.name;
            window.active = window.tabs[w.active];
            if focus == 0 {
                focus = window.active;
            }
            placement.push(json!({"id":window.id, "frame":w.frame, "sizeKey":w.size_key}));
        }
        emit(
            json!({"event":"layout","windows":self.windows,"tabs":self.tabs,"settings":self.settings,"focus":focus,
            "placement":{"layout":plan.layout,"windows":placement}}),
        );
    }

    pub(super) fn launch_workspace(&mut self, key: &str) -> Result<(), String> {
        let plan = plan(&self.settings, key, &self.home, true)?;
        self.apply_plan(plan);
        Ok(())
    }

    pub(super) fn snapshot(&self, id: Id, frames: &Value) {
        let mut windows = Vec::new();
        for w in &self.windows {
            let mut tabs = Vec::new();
            for tid in &w.tabs {
                let t = &self.tabs[tid];
                let mut spec = t.spec.clone();
                spec.as_object_mut().unwrap().remove("id");
                spec["name"] = json!(t.name);
                spec["profile"] = json!(t.profile);
                spec["cwd"] = json!(t.directory());
                tabs.push(spec);
            }
            let active = w.tabs.iter().position(|tid| *tid == w.active).unwrap_or(0);
            windows.push(
                json!({"name":w.name,"active":active,"tabs":tabs,"frame":frames[w.id.to_string()]}),
            );
        }
        let layout = if frames.is_object() {
            "saved"
        } else {
            "cascade"
        };
        emit(
            json!({"event":"workspaceSnapshot","id":id,"workspace":{"name":"","layout":layout,"windows":windows}}),
        );
    }

    pub(super) fn save_settings(&mut self, m: &Value) -> Result<(), String> {
        let id = m["id"].as_u64().unwrap_or(0);
        let workspaces = m["op"] == "saveWorkspaces";
        let mut data = m["settings"].clone();
        if workspaces && self.settings.is_object() {
            let mut current = self.settings.clone();
            for field in ["workspaces", "startupWorkspace"] {
                current[field] = data[field].clone();
            }
            data = current;
        }
        if has_credentials(&data) {
            return Err("Remote access credentials cannot be saved in preferences.".into());
        }
        let profiles = data["profiles"].as_array().ok_or("Missing profiles.")?;
        let default = data["default"]
            .as_str()
            .ok_or("Missing default profile.")?
            .to_owned();
        let profile_ids: HashSet<String> = profiles
            .iter()
            .filter_map(|p| p["id"].as_str().map(String::from))
            .collect();
        if !profile_ids.contains(&default) {
            return Err("Choose a default profile.".into());
        }
        if let Some(items) = data.get_mut("workspaces").and_then(Value::as_array_mut) {
            for ws in items {
                if let Some(windows) = ws.get_mut("windows").and_then(Value::as_array_mut) {
                    for window in windows {
                        if let Some(tabs) = window.get_mut("tabs").and_then(Value::as_array_mut) {
                            for tab in tabs.iter_mut().filter(|t| t.is_object()) {
                                if !profile_ids.contains(tab["profile"].as_str().unwrap_or("")) {
                                    tab["profile"] = json!(default);
                                }
                            }
                        }
                    }
                }
            }
        }
        let mut keys = HashSet::new();
        if let Some(items) = data.get("workspaces") {
            for ws in items.as_array().ok_or("Invalid workspaces.")? {
                let key = ws["id"].as_str().ok_or("Missing workspace identifier.")?;
                if key.is_empty()
                    || key.len() > 128
                    || !keys.insert(key)
                    || name(&ws["name"]).is_empty()
                {
                    return Err("Check workspace names and identifiers.".into());
                }
                plan(&data, key, &self.home, false)?;
            }
        }
        let startup = data["startupWorkspace"].as_str().unwrap_or("");
        if !startup.is_empty() && !keys.contains(startup) {
            return Err("Choose a valid startup workspace.".into());
        }
        let launch = match m["key"].as_str() {
            Some(key) if workspaces && !key.is_empty() => Some(plan(&data, key, &self.home, true)?),
            _ => None,
        };
        let imports = self.save_images(&data, &m["images"])?;
        let tmp = self.path.with_extension("tmp");
        let store = || -> io::Result<()> {
            fs::create_dir_all(self.path.parent().unwrap())?;
            let mut options = fs::OpenOptions::new();
            options.create(true).truncate(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&tmp)?;
            file.write_all(&serde_json::to_vec_pretty(&data)?)?;
            drop(file);
            fs::rename(tmp, &self.path)
        };
        store().map_err(|e| format!("Could not save settings: {e}"))?;
        imports.commit();
        self.remove_unused_images(&data);
        self.settings = data;
        for tab in self.tabs.values_mut() {
            if !profile_ids.contains(&tab.profile) {
                tab.profile = default.clone();
            }
        }
        if let Some(plan) = launch {
            self.apply_plan(plan)
        } else {
            self.layout(0);
        }
        if workspaces {
            emit(json!({"event":"workspacesSaved","id":id}));
        } else if m["keepOpen"] == true {
            emit(json!({"event":"profilesApplied","id":id}));
        }
        Ok(())
    }
}

#[cfg(test)]
mod credential_tests {
    use super::*;

    #[test]
    fn credentials_never_belong_in_workspace_or_profile_settings() {
        for key in ["pin", "pinVerifier", "protectedSecret", "secret", "proof"] {
            let data = json!({"workspaces":[{"windows":[{"tabs":[{key: "sensitive"}]}]}]});
            assert!(has_credentials(&data));
            assert!(has_credentials(&json!({"profiles":[{key: null}]})));
        }
        assert!(!has_credentials(
            &json!({"workspaces":[{"name":"secret","id":"proof"}]})
        ));
    }
}
