//! Validate workspace launch fields before opening any PTYs. Only an explicit
//! command tab is shell code. SSH and tmux settings remain structured data.
use serde_json::Value;

#[derive(Clone, Default)]
pub enum Launch {
    #[default]
    Shell,
    Command(String),
    Ssh {
        host: String,
        tmux: Option<Session>,
    },
    Tmux(Option<Session>),
}

#[derive(Clone)]
pub struct Session {
    name: String,
    create: bool,
}

fn valid_name(value: &str, limit: usize, punctuation: &str) -> bool {
    let mut bytes = value.bytes();
    value.len() <= limit
        && bytes
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || punctuation.contains(b as char))
}

fn valid_host(value: &str) -> bool {
    let host = if let Some((user, host)) = value.split_once('@') {
        if !valid_name(user, 64, "_.+-") {
            return false;
        }
        host
    } else {
        value
    };
    valid_name(host, 255, "_.-") || host.parse::<std::net::Ipv6Addr>().is_ok()
}

impl Launch {
    pub fn tmux() -> Self {
        Self::Tmux(None)
    }

    pub fn from_tab(tab: &Value) -> Result<Self, String> {
        match tab["kind"].as_str() {
            Some("shell") => Ok(Self::Shell),
            Some("command") => {
                let text = tab["command"].as_str().unwrap_or_default();
                if text.trim().is_empty() || text.len() > 4096 || text.contains(['\r', '\n', '\0'])
                {
                    return Err("Enter a single-line command up to 4096 bytes.".into());
                }
                Ok(Self::Command(text.to_owned()))
            }
            Some(kind @ ("ssh" | "tmux")) => {
                let name = match tab.get("session") {
                    Some(value) => value.as_str().ok_or("Invalid tmux session name.")?,
                    None => "",
                };
                let tmux = if name.is_empty() && kind == "ssh" {
                    None
                } else {
                    if !valid_name(name, 128, "_-") {
                        return Err("Use a tmux name of 1–128 letters, digits, underscores or hyphens, without a leading hyphen.".into());
                    }
                    let create = match tab.get("create") {
                        Some(value) => value.as_bool().ok_or("Invalid tmux creation setting.")?,
                        None => false,
                    };
                    Some(Session {
                        name: name.into(),
                        create,
                    })
                };
                if kind == "tmux" {
                    return Ok(Self::Tmux(tmux));
                }
                let host = tab["host"].as_str().unwrap_or_default();
                if !valid_host(host) {
                    return Err("Enter an SSH host or user@host. Use an SSH config alias for ports and other options.".into());
                }
                Ok(Self::Ssh {
                    host: host.into(),
                    tmux,
                })
            }
            _ => Err("Choose a valid tab launch type.".into()),
        }
    }
}

pub fn tmux_args(session: Option<&Session>) -> Vec<String> {
    match session {
        None => vec!["new-session".into()],
        Some(s) if s.create => vec![
            "new-session".into(),
            "-A".into(),
            "-s".into(),
            s.name.clone(),
        ],
        Some(s) => vec!["attach-session".into(), "-t".into(), format!("={}", s.name)],
    }
}

pub fn ssh_args(host: &str, session: Option<&Session>) -> Vec<String> {
    let mut args = vec!["--".into(), host.into()];
    if let Some(s) = session {
        args.insert(0, "-t".into());
        args.push("tmux".into());
        // SSH joins the command arguments for the remote shell. Quote the
        // exact-match target so zsh won't expand =name as an executable path.
        args.extend(tmux_args(Some(s)).into_iter().map(|arg| {
            if arg.starts_with('=') {
                format!("'{arg}'")
            } else {
                arg
            }
        }));
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ssh_uses_exact_sessions_and_separate_arguments() {
        let args = |session: &str, create| {
            let tab = json!({"kind":"ssh","host":"dev@work","session":session,"create":create});
            let Launch::Ssh { host, tmux } = Launch::from_tab(&tab).unwrap() else {
                panic!("Expected an SSH launch");
            };
            ssh_args(&host, tmux.as_ref())
        };
        assert_eq!(args("", false), ["--", "dev@work"]);
        assert_eq!(
            args("dev", false),
            [
                "-t",
                "--",
                "dev@work",
                "tmux",
                "attach-session",
                "-t",
                "'=dev'"
            ]
        );
        assert_eq!(
            args("logs", true),
            [
                "-t",
                "--",
                "dev@work",
                "tmux",
                "new-session",
                "-A",
                "-s",
                "logs"
            ]
        );
    }

    #[test]
    fn tmux_defaults_to_attach_only() {
        let Launch::Tmux(session) =
            Launch::from_tab(&json!({"kind":"tmux","session":"build_02"})).unwrap()
        else {
            panic!("Expected a tmux launch");
        };
        assert_eq!(
            tmux_args(session.as_ref()),
            ["attach-session", "-t", "=build_02"]
        );
        assert_eq!(tmux_args(None), ["new-session"]);
        assert!(Launch::from_tab(&json!({"kind":"tmux","session":"x","create":"false"})).is_err());
    }

    #[test]
    fn structured_destinations_reject_shell_and_option_syntax() {
        for host in [
            "build",
            "a-b.domain",
            "jen+dev@build_2",
            "192.0.2.1",
            "dev@2001:db8::a",
        ] {
            assert!(Launch::from_tab(&json!({"kind":"ssh","host":host})).is_ok());
        }
        for host in [
            "",
            "@example",
            "-v",
            "--",
            "dev@-V",
            "dev@a@b",
            "user@host:22",
            "server arg",
            "a\n",
            "host;echo hi",
            "$(pwd)",
            &"a".repeat(256),
        ] {
            assert!(Launch::from_tab(&json!({"kind":"ssh","host":host})).is_err());
        }
        for session in [
            "-v",
            "with spaces",
            "a.b",
            "name:1",
            "'quoted'",
            "a;b",
            "a\n",
            "$(pwd)",
            "#(pwd)",
            &"t".repeat(129),
        ] {
            for kind in ["ssh", "tmux"] {
                assert!(
                    Launch::from_tab(&json!({"kind":kind,"host":"box","session":session})).is_err()
                );
            }
        }
    }

    #[test]
    fn command_tabs_are_explicit_and_single_line() {
        assert!(matches!(
            Launch::from_tab(&json!({"kind":"shell","command":"ignored"})),
            Ok(Launch::Shell)
        ));
        assert!(
            matches!(Launch::from_tab(&json!({"kind":"command","command":"echo hi"})), Ok(Launch::Command(s)) if s == "echo hi")
        );
        for command in [
            "",
            " ",
            "one\ntwo",
            "one\rtwo",
            "one\0two",
            &"a".repeat(4097),
        ] {
            assert!(Launch::from_tab(&json!({"kind":"command","command":command})).is_err());
        }
        for invalid in [
            json!(null),
            json!({}),
            json!({"kind":"unsupported"}),
            json!({"kind":"tmux","session":""}),
        ] {
            assert!(Launch::from_tab(&invalid).is_err());
        }
    }
}
