// ConPTY owns the console. Keep the output pipe draining while the child exits.
use crate::launch::{ssh_args, tmux_args, Launch};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use std::{
    env,
    fs::File,
    io,
    mem::{size_of, zeroed},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    sync::{Arc, Mutex},
    thread,
};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{Console::*, Pipes::CreatePipe, Threading::*},
};

fn pipe() -> io::Result<(File, File)> {
    unsafe {
        let (mut read, mut write) = (null_mut(), null_mut());
        if CreatePipe(&mut read, &mut write, null(), 0) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((File::from_raw_handle(read), File::from_raw_handle(write)))
    }
}
fn dims(cols: u16, rows: u16) -> COORD {
    COORD {
        X: cols as i16,
        Y: rows as i16,
    }
}
fn close(handle: &Mutex<isize>) {
    let h = std::mem::take(&mut *handle.lock().unwrap());
    if h != 0 {
        unsafe { ClosePseudoConsole(h) }
    }
}

pub struct Pty {
    handle: Arc<Mutex<isize>>,
}
fn program(launch: &Launch) -> (PathBuf, String) {
    let system = PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()))
        .join("System32");
    // The SSH and tmux argument lists contain only validated, whitespace-free
    // tokens. Neither path goes through cmd.exe or PowerShell.
    match launch {
        Launch::Ssh { host, tmux } => (
            system.join("OpenSSH/ssh.exe"),
            format!("ssh.exe {}", ssh_args(host, tmux.as_ref()).join(" ")),
        ),
        Launch::Tmux(session) => (
            system.join("wsl.exe"),
            format!(
                "wsl.exe --exec tmux {}",
                tmux_args(session.as_ref()).join(" ")
            ),
        ),
        Launch::Shell | Launch::Command(_) => {
            let exe = env::var_os("ProgramFiles")
                .map(PathBuf::from)
                .map(|p| p.join("PowerShell/7/pwsh.exe"))
                .filter(|p| p.is_file())
                .unwrap_or_else(|| system.join("WindowsPowerShell/v1.0/powershell.exe"));
            // Emit OSC 7 when the prompt is displayed. Retain the user's own prompt.
            let mut script = String::from(
                r#"$global:PrismPreviousPrompt = $function:prompt; function global:prompt { if ($PWD.Provider.Name -eq 'FileSystem') { [Console]::Write([string][char]27 + ']7;' + ([Uri]$PWD.Path).AbsoluteUri + [char]7) }; & $global:PrismPreviousPrompt }"#,
            );
            if let Launch::Command(text) = launch {
                script.push('\n');
                script.push_str(text);
            }
            let bytes: Vec<_> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
            let args = format!(
                "powershell -NoLogo -NoExit -EncodedCommand {}",
                B64.encode(bytes)
            );
            (exe, args)
        }
    }
}

impl Pty {
    pub fn start(
        cwd: &Path,
        launch: &Launch,
        cols: u16,
        rows: u16,
    ) -> io::Result<(Self, File, File)> {
        let (input, writer) = pipe()?;
        let (reader, output) = pipe()?;
        let (exe, args) = program(launch);
        let path: Vec<u16> = exe.as_os_str().encode_wide().chain([0]).collect();
        let dir: Vec<u16> = cwd.as_os_str().encode_wide().chain([0]).collect();
        let mut cmd: Vec<u16> = args.encode_utf16().chain([0]).collect();
        unsafe {
            let mut h = 0;
            let hr = CreatePseudoConsole(
                dims(cols, rows),
                input.as_raw_handle(),
                output.as_raw_handle(),
                0,
                &mut h,
            );
            if hr < 0 {
                return Err(io::Error::from_raw_os_error(hr));
            }
            drop(input);
            drop(output);
            let pty = Self {
                handle: Arc::new(Mutex::new(h)),
            };
            let mut info: STARTUPINFOEXW = zeroed();
            info.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            let mut n = 0;
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut n);
            let mut storage = vec![0usize; n.div_ceil(size_of::<usize>())];
            info.lpAttributeList = storage.as_mut_ptr().cast();
            if InitializeProcThreadAttributeList(info.lpAttributeList, 1, 0, &mut n) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut pi: PROCESS_INFORMATION = zeroed();
            let ok = UpdateProcThreadAttribute(
                info.lpAttributeList,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                h as *const _,
                size_of::<HPCON>(),
                null_mut(),
                null(),
            ) != 0
                && CreateProcessW(
                    path.as_ptr(),
                    cmd.as_mut_ptr(),
                    null(),
                    null(),
                    0,
                    EXTENDED_STARTUPINFO_PRESENT,
                    null(),
                    dir.as_ptr(),
                    &info.StartupInfo,
                    &mut pi,
                ) != 0;
            let err = io::Error::last_os_error();
            DeleteProcThreadAttributeList(info.lpAttributeList);
            if !ok {
                return Err(err);
            }
            CloseHandle(pi.hThread);
            let process = pi.hProcess as usize;
            let handle = pty.handle.clone();
            thread::spawn(move || {
                WaitForSingleObject(process as _, INFINITE);
                CloseHandle(process as _);
                close(&handle);
            });
            Ok((pty, reader, writer))
        }
    }
    pub fn resize(&self, cols: u16, rows: u16) {
        let guard = self.handle.lock().unwrap();
        let h = *guard;
        if h != 0 {
            unsafe {
                ResizePseudoConsole(h, dims(cols, rows));
            }
        }
    }
    pub fn cwd(&self) -> Option<PathBuf> {
        None
    }
}
impl Drop for Pty {
    fn drop(&mut self) {
        let handle = self.handle.clone();
        thread::spawn(move || close(&handle));
    }
}
