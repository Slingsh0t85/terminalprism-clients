use crate::launch::{ssh_args, tmux_args, Launch};
use std::os::unix::process::CommandExt;
use std::{
    env,
    fs::File,
    io,
    os::fd::{AsRawFd, FromRawFd},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

pub struct Pty {
    master: File,
    child: Child,
    tty: String,
}

fn dimensions(cols: u16, rows: u16) -> libc::winsize {
    libc::winsize {
        ws_row: rows,
        ws_col: cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    }
}

impl Pty {
    pub fn start(
        cwd: &Path,
        launch: &Launch,
        cols: u16,
        rows: u16,
    ) -> io::Result<(Self, File, File)> {
        let (mut m, mut s) = (-1, -1);
        let mut size = dimensions(cols, rows);
        let mut name = [0; 1024];
        if unsafe {
            libc::openpty(
                &mut m,
                &mut s,
                name.as_mut_ptr(),
                std::ptr::null_mut(),
                &mut size,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        let master = unsafe { File::from_raw_fd(m) };
        let slave = unsafe { File::from_raw_fd(s) };
        for fd in [m, s] {
            if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
                return Err(io::Error::last_os_error());
            }
        }
        let tty = unsafe { std::ffi::CStr::from_ptr(name.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        let mut cmd = match launch {
            Launch::Ssh { host, tmux } => {
                let mut cmd = Command::new("ssh");
                cmd.args(ssh_args(host, tmux.as_ref()));
                cmd
            }
            Launch::Tmux(session) => {
                let mut cmd = Command::new("tmux");
                let args = tmux_args(session.as_ref());
                cmd.args(&args);
                if args[0] == "new-session" {
                    cmd.arg("-c").arg(cwd);
                }
                cmd
            }
            Launch::Shell | Launch::Command(_) => {
                let shell = env::var_os("SHELL").unwrap_or_else(|| "/bin/sh".into());
                let mut cmd = Command::new(&shell);
                cmd.env("SHELL", &shell);
                match launch {
                    Launch::Command(text)
                        if Path::new(&shell).file_name().is_some_and(|f| f == "fish") =>
                    {
                        cmd.args(["-l", "-C", text]);
                    }
                    Launch::Command(text) => {
                        // Run once, then leave an interactive prompt in this PTY.
                        cmd.arg("-lic").arg(format!("{text}\n\nexec \"$SHELL\" -i"));
                    }
                    _ => {
                        cmd.arg("-l");
                    }
                }
                cmd
            }
        };
        cmd.current_dir(cwd)
            .env("PWD", cwd)
            .env("TERM", "xterm-256color")
            .env("COLORTERM", "truecolor")
            .env("TERM_PROGRAM", "Prism")
            .env_remove("TMUX")
            .env_remove("TMUX_PANE")
            .env_remove("COLUMNS")
            .env_remove("LINES")
            .stdin(slave.try_clone()?)
            .stdout(slave.try_clone()?)
            .stderr(Stdio::from(slave));
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let read = master.try_clone()?;
        let write = master.try_clone()?;
        let child = cmd.spawn()?;
        Ok((Self { master, child, tty }, read, write))
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        unsafe {
            libc::ioctl(
                self.master.as_raw_fd(),
                libc::TIOCSWINSZ,
                &dimensions(cols, rows),
            );
        }
    }

    pub fn cwd(&self) -> Option<PathBuf> {
        let fg = unsafe { libc::tcgetpgrp(self.master.as_raw_fd()) };
        // An attached tmux client's own cwd is stale when its active pane changes.
        if let Ok(result) = Command::new("tmux")
            .args(["list-clients", "-F", "#{client_tty}\t#{pane_current_path}"])
            .output()
        {
            for line in String::from_utf8_lossy(&result.stdout).lines() {
                if let Some((name, path)) = line.split_once('\t') {
                    if name == self.tty && Path::new(path).is_dir() {
                        return Some(path.into());
                    }
                }
            }
        }
        process_cwd(fg).or_else(|| process_cwd(self.child.id() as i32))
    }
}

#[cfg(target_os = "macos")]
fn process_cwd(pid: i32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    if pid <= 0 {
        return None;
    }
    unsafe {
        let mut info: libc::proc_vnodepathinfo = std::mem::zeroed();
        let n = std::mem::size_of_val(&info) as i32;
        if libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            &mut info as *mut _ as *mut libc::c_void,
            n,
        ) != n
        {
            return None;
        }
        let path = std::ffi::CStr::from_ptr(info.pvi_cdir.vip_path.as_ptr().cast());
        Some(std::ffi::OsStr::from_bytes(path.to_bytes()).into())
    }
}
#[cfg(target_os = "linux")]
fn process_cwd(pid: i32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

impl Drop for Pty {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            let pid = self.child.id() as i32;
            unsafe {
                libc::kill(pid, libc::SIGHUP);
            }
            std::thread::spawn(move || unsafe {
                libc::waitpid(pid, std::ptr::null_mut(), 0);
            });
        }
    }
}
