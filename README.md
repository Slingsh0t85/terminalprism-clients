# Terminal Prism clients

A native macOS shell host with a Rust terminal process manager. Linux and Windows share the core, xterm.js renderer, profile editor and browser pairing protocol through a Qt host. Each tab owns its terminal state and its own pseudoterminal. Moving a tab preserves the running shell.

## macOS

Build with Rust, Cargo and Apple's Command Line Tools. Run `./Scripts/build-mac.sh` and open `dist/Prism.app`. The script targets macOS 13 or newer on the build machine's architecture. It creates a locally ad-hoc-signed bundle. Public distribution needs a Developer ID build and notarization.

Install tmux separately if needed. A regular tab opens the login shell and supports running `tmux` directly. **New tmux Tab** starts a new session using the normal tmux server. Detach with the usual tmux shortcut, then use `tmux ls` and `tmux attach` from any terminal. Closing a shell can end local processes. Keep persistent work in tmux.

| Action | macOS |
|---|---|
| Inherit the active profile and local working directory | + or ⌘T |
| Open an independent window with the same context | Shift-click + or ⌘N |
| Open at home with the default profile | ⇧⌘N |
| Start tmux | ⇧⌘T |
| Change this tab's profile | Click the profile or ⌘P |
| Create or edit shared profiles | ⌘, |
| Find a session by window, tab or profile | ⇧⌘P |
| Name a tab | Double-click its title or ⌘I |
| Name a native window for Mission Control | ⇧⌘I |
| Move a tab into its own window | Drag outside the window or ⇧⌘D |
| Merge windows | Drag the session tab onto another Prism window |
| Reorder tabs | Drag the tab within the strip |
| Move a window without merging | Drag empty title bar space |
| Find text | ⌘F |
| Saved Workspaces | ⇧⌘B |
| Launch a saved workspace by list position | ⇧⌘1 through ⇧⌘9 |
| Enable remote access | Link button or ⇧⌘L |

The window name takes precedence over the active tab title. Live names last until the shell closes. Workspace names, window and tab settings, profiles and the web app address persist across launches. Profiles include installed font families, size, line height, background, text, accent, cursor and ANSI palette. Use a monospaced font for predictable spacing. Saving a profile updates its open tabs. On macOS preferences live in `~/Library/Application Support/Prism/profiles.json`.

The directory lookup uses the foreground process and checks the matching client on tmux's default socket. Remote SSH directories and custom tmux sockets cannot reliably be inferred. A shell startup script may also change directories.

## Saved Workspaces

Open **Workspaces → Saved Workspaces** on the Mac or use the arrow next to **+** on any platform. On Linux and Windows use Ctrl+Shift+B and Ctrl+Shift+1 through 9. The first three workspaces also appear in the **+** menu.

For two remote tmux sessions on one server, choose **SSH pair**. Enter an SSH config alias or user@host, enter two different tmux session names, and choose a profile. Pick two tiled windows or two tabs. Select **Create missing sessions on the server** only if you want Prism to start new sessions when needed. Choose **Review workspace**, adjust names and profiles, and select **Save & launch**. Prism uses your system SSH client, config and agent. Passwords, host verification and other SSH prompts stay in the terminal.

**New workspace** can mix ordinary shells, local tmux, SSH, and explicit startup commands. Each tab can specify a local folder. A command runs at every launch and is stored as plain text in your preferences. Keep passwords and tokens out of it. **Save current layout** captures local folders, window positions, names, tab groups, active tabs, profiles, and launch instructions from saved tabs. It cannot infer commands typed into interactive shells, restore previous output, or preserve running processes. For that, use named tmux sessions on a host that remains running.

**Open at startup** selects one workspace to open with the app. Hold Shift on launch or set `PRISM_SKIP_STARTUP=1` to bypass it. Launching from the menu adds windows alongside existing terminals. **+** opens an ordinary shell in the same local folder and profile. It never repeats a command or inherits a remote pairing.

## Linux and Windows

These ports need native testing. Use current stable Rust and a Python version supported by PySide6. The launch scripts build the release core and install Qt into the local .venv.

- Ubuntu, Mint and Debian desktops need Python 3, python3-venv, build-essential, tmux and the Qt platform libraries including libxcb-cursor0. Run `./Scripts/start-linux.sh`. Window placement and cross-window dragging may be constrained by the Wayland compositor. The tab context menu can detach a session.
- Windows 10 1809 or newer needs MSVC build tools, Rust for MSVC and Python with the py launcher. Run `.\Scripts\start-windows.ps1`. ConPTY starts PowerShell 7 from Program Files when available, otherwise Windows PowerShell. The prompt reports filesystem directory changes through OSC 7. For tmux, use a Linux shell in WSL or SSH.

Use the menus next to + for window actions. Ctrl+Shift+T and Ctrl+Shift+N open a tab and a window. Ctrl+Shift+P finds sessions. Ctrl+Shift+C and Ctrl+Shift+V copy and paste on Qt.

## Remote sessions

Use the link icon, choose permissions, then **Enable remotely**. The default address is https://app.terminalprism.com. Only use a trusted deployment. The default browser signs in by email code if necessary. Accept the session there within five minutes. Prism keeps checking while you sign in, then shows the accepting email in the tab toolbar and remote access panel. Check that it matches your account. **Linked** means approval succeeded. **Device connected** means a viewer completed the encrypted handshake. Renaming a window or tab updates the live viewer and the session list on devices with the private link. On another device open the private link from the accepted page or the desktop app and sign into the same account. Private links contain a secret. Never post one publicly. Remote control grants shell access. Disable it on the desktop to end remote access. The independent web project is https://github.com/Slingsh0t85/terminalprism-web-platform.

### Reconnect a saved workspace

Launch the workspace first. On each tab you want to remember, use the link button, select the permission level, enable **Reconnect this saved tab for 30 days**, then approve it in the web app. Use **Remember this private link on this browser** only on a trusted device. Both the desktop and web service must support remembered links. The standard one-hour pairing remains the default.

Prism stores the proof and private link in macOS Keychain, Windows Credential Manager or Linux Secret Service. Linux and Windows require Python keyring and an available secure backend. The first running copy of each saved tab can reconnect, including on automatic startup. Changing the SSH target, tmux session, command or local directory requires another approval. Renaming the saved tab keeps the link. Closing a remembered tab takes it offline and preserves its approval. **Disable remote access** ends the approval and deletes the saved desktop link. **Revoke** in the web app also cancels access, including for a workspace you deleted. Allow one heartbeat for a running desktop to notice revocation.

## Verification

Run `cargo build --locked`, `python3 Tests/core.py` on macOS or Linux `python3 Tests/workspaces.py` and `node --test Tests/frontend.test.js Tests/editor.test.js Tests/workspace-link.test.js` with Node 20 or newer. The PTY test uses a temporary home. The renderer test uses the real terminal parser with a simulated desktop bridge. Manually verify drag interactions, Mission Control, tmux and actual browser pairing before distribution.

## Third-party components

Bundled xterm.js 6.1.0-beta.337, addon-serialize 0.15.0-beta.331, addon-unicode11 0.10.0-beta.331 and addon-search 0.17.0-beta.331 were sourced from the local VS Code installation. MIT notices are in Resources/Vendor. Rust crates are listed in Cargo.lock. The Qt launchers use PySide6 as a separate installed dependency. Review its redistribution requirements before bundling.
