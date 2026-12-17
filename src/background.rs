//! A profile stores only a local image ID. Never include image data in layout
//! broadcasts, PTY output or browser appearance updates.
use super::*;
use std::collections::HashSet;

fn images(settings: &Value) -> HashSet<&str> {
    settings["profiles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["image"].as_str())
        .collect()
}

fn valid(key: &str) -> bool {
    key.len() == 36 && key.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

// Keep imports provisional until profiles.json has been atomically replaced.
#[derive(Default)]
pub(super) struct Imports(Vec<PathBuf>);

impl Imports {
    pub(super) fn commit(mut self) {
        self.0.clear();
    }
}

impl Drop for Imports {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

impl App {
    fn image_path(&self, key: &str) -> PathBuf {
        self.path
            .with_file_name("backgrounds")
            .join(format!("{key}.jpg"))
    }

    pub(super) fn load_image(&self, id: Id, key: &str) {
        let bytes = (valid(key) && images(&self.settings).contains(key))
            .then(|| fs::read(self.image_path(key)).ok())
            .flatten();
        emit(json!({"event":"background","id":id,"key":key,"data":bytes.map(|v| B64.encode(v))}));
    }

    pub(super) fn save_images(&self, settings: &Value, uploads: &Value) -> Result<Imports, String> {
        let mut imports = Imports::default();
        let previous = images(&self.settings);
        for key in images(settings) {
            if !valid(key) {
                return Err("Invalid background image ID.".into());
            }
            if previous.contains(key) {
                continue;
            }
            let bytes = uploads[key]
                .as_str()
                .filter(|s| s.len() <= 8 * 1024 * 1024)
                .and_then(|s| B64.decode(s).ok())
                .filter(|v| v.starts_with(&[0xff, 0xd8, 0xff]) && v.ends_with(&[0xff, 0xd9]))
                .ok_or("Choose the background image again.")?;
            let path = self.image_path(key);
            let mut store = || -> io::Result<()> {
                fs::create_dir_all(path.parent().unwrap())?;
                let mut options = fs::OpenOptions::new();
                options.create_new(true).write(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                let mut file = options.open(&path)?;
                imports.0.push(path.clone());
                file.write_all(&bytes)
            };
            store().map_err(|e| format!("Could not save background image: {e}"))?;
        }
        Ok(imports)
    }

    pub(super) fn remove_unused_images(&self, settings: &Value) {
        let keep = images(settings);
        for key in images(&self.settings).difference(&keep) {
            if valid(key) {
                let _ = fs::remove_file(self.image_path(key));
            }
        }
    }
}
