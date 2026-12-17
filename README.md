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
| Copy terminal text, including in tmux | Drag to select, then ⌘C |
| Send clicks or drags to a mouse-enabled terminal app | Hold Option |
| Paste text or a clipboard image | ⌘V |
| Choose the image when the clipboard also has text | ⇧⌘V |
| Change this tab's profile | Click the colored circle on the tab or ⌘P |
| Change every tab in a window | Use the profile menu in the upper right |
| Create or edit shared profiles | ⌘, |
| Find a session by window, tab or profile | ⇧⌘P |
| Name a tab | Double-click its title or ⌘I |
| Close a tab | Middle-click the tab or press ⌘W for the active tab |
| Name a native window for Mission Control | Right-click empty title bar space or press ⇧⌘I |
| Maximise or restore a window | Double-click empty title bar space |
| Move a tab into its own window | Drag outside the window or ⇧⌘D |
| Snap two windows | Drag a tab to a side, top or bottom edge and release when both outlines appear |
| Merge windows | Drop a tab into the middle of another Prism window |
| Reorder tabs | Drag the tab within the strip |
| Move a window without merging | Drag empty title bar space |
| Find text | ⌘F |
| Saved Workspaces | ⇧⌘B |
| Launch a saved workspace by list position | ⇧⌘1 through ⇧⌘9 |
| Share a tab | Chain on the tab or ⇧⌘L |
| Share the entire window | Chain in the upper right |

The window name takes precedence over the active tab title. Live names last until the shell closes. Workspace names, window and tab settings, profiles and the web app address persist across launches. Inactive tabs keep a muted version of their own profile color. The active tab has an accent underline. In Profiles, **Apply** saves changes and updates open tabs using the edited profiles while keeping the editor open. **Cancel** discards only edits since the last save. **Save changes** saves and closes the editor. On macOS preferences live in `~/Library/Application Support/Prism/profiles.json`.

Prism remembers the last ordinary window you moved or resized. Each saved workspace window remembers its own position and size. When the same displays are connected with the same arrangement, resolution and scaling, Prism restores those positions within the current work area. If the setup changes, Prism keeps the saved size where possible and uses normal placement or the workspace’s captured positions. Multi-window **Tile** layouts still divide the screen automatically.

When the terminal is at the bottom, it follows new output. Scroll up to read older lines without typing pulling the view back down. Scroll to the bottom to resume. Full-screen programs and tmux copy mode control their own history.

### Copy from tmux and paste images into Claude Code on macOS

Drag across the visible terminal text and press **⌘C**. Selection stays on the Mac even if tmux or Claude has enabled mouse reporting. Hold **Option** to send a click or drag to the terminal program. The scroll wheel still goes to the program when it requests mouse input. To copy older output, scroll it into view first. Only tmux can access lines held exclusively in its history.

With the remote Claude prompt active, take a screenshot to the clipboard with **⌃⇧⌘4**, then press **⌘V** in Prism. For a clipboard containing both image and text, use **Edit → Paste Image over SSH** (⇧⌘V). Check the preview and SSH destination, then choose **Upload & Paste**. Prism suggests the original host of a saved SSH tab. For a manually opened connection, enter the alias or `user@host` that reaches Claude’s machine. The last successful destination is remembered only in that tab. Check it again after switching hosts or accounts.

Prism uses a separate noninteractive system SSH connection. The host key must already be trusted and authentication must work without a prompt, for example via an SSH agent. Configure ports and jump hosts in your SSH config. On the remote Unix host, Claude must have access to the same `/tmp` directory as the SSH account. No tmux configuration changes are required.

Prism converts the image to PNG (up to 4096 pixels on the longest side and 16 MiB), uploads it into a private `/tmp/prism-<uuid>/` directory, checks the byte count and pastes the absolute path into the active terminal. Add your question and press Enter yourself. Claude may ask permission to read the file. The file remains until you remove it or the host clears temporary files.

### Snap a detached tab

Drag a tab toward the left, right, top or bottom edge of its window or another Prism window. The two outlines preview the final positions. Release to snap, or move farther away until the outlines disappear to detach freely. A detached tab inherits its window’s size and keeps its running terminal. You can also drag the tab of an already separate window alongside another one.

Prism slides the pair into the usable area of the target display. If the pair is too wide, both widths shrink proportionally. Stacked windows follow the same rule for height. A pair that fits keeps its dimensions. The windows remain independently movable and resizable. Native macOS full-screen windows are excluded. Some Linux window managers restrict manual placement, especially under Wayland.

The directory lookup uses the foreground process and checks the matching client on tmux's default socket. Remote SSH directories and custom tmux sockets cannot reliably be inferred. A shell startup script may also change directories.

## Saved Workspaces

Open **Workspaces → Saved Workspaces** on the Mac or use the arrow next to **+** on any platform. On Linux and Windows use Ctrl+Shift+B and Ctrl+Shift+1 through 9. The first three workspaces also appear in the **+** menu.

For two remote tmux sessions on one server, choose **SSH pair**. Enter an SSH config alias or user@host, enter two different tmux session names, and choose a profile. Pick two tiled windows or two tabs. Select **Create missing sessions on the server** only if you want Prism to start new sessions when needed. Choose **Review workspace**, adjust names and profiles, and select **Save & launch**. Prism uses your system SSH client, config and agent. Passwords, host verification and other SSH prompts stay in the terminal.

**New workspace** can mix ordinary shells, local tmux, SSH, and explicit startup commands. Each tab can specify a local folder. A command runs at every launch and is stored as plain text in your preferences. Keep passwords and tokens out of it. **Save current layout** captures local folders, window positions, names, tab groups, active tabs, profiles, and launch instructions from saved tabs. It cannot infer commands typed into interactive shells, restore previous output, or preserve running processes. For that, use named tmux sessions on a host that remains running.

**Open at startup** selects one workspace to open with the app. Hold Shift on launch or set `PRISM_SKIP_STARTUP=1` to bypass it. Launching from the menu adds windows alongside existing terminals. **+** opens an ordinary shell in the same local folder and profile. It never repeats a command or inherits an individual tab pairing. Tabs opened in a shared window are included in window access.

## Linux and Windows

These ports need native testing. Use current stable Rust and a Python version supported by PySide6. The launch scripts build the release core and install Qt into the local .venv.

- Ubuntu, Mint and Debian desktops need Python 3, python3-venv, build-essential, tmux and the Qt platform libraries including libxcb-cursor0. Run `./Scripts/start-linux.sh`. Window placement and cross-window dragging may be constrained by the Wayland compositor. The tab context menu can detach a session.
- Windows 10 1809 or newer needs MSVC build tools, Rust for MSVC and Python with the py launcher. Run `.\Scripts\start-windows.ps1`. ConPTY starts PowerShell 7 from Program Files when available, otherwise Windows PowerShell. The prompt reports filesystem directory changes through OSC 7. For tmux, use a Linux shell in WSL or SSH.

Use the menus next to + for window actions. Ctrl+Shift+T and Ctrl+Shift+N open a tab and a window. Middle-click a tab to close it. Ctrl+Shift+P finds sessions. Ctrl+Shift+C and Ctrl+Shift+V copy and paste on Qt.

Double-click empty space on Prism's tab bar to maximise or restore the window. Drag there to move the window, or right-click to name it.

## Typography

Select a profile and choose **Clone profile** to make an independent copy, including its wallpaper and typography. Rename the copy and choose **Save changes**. To use it, choose the copy from the tab or window profile menu.

With **Match colors to background** on, pick one of 20 swatches or use **Background** to generate matching text, accent, cursor and ANSI colors. Switch matching off to change the background alone. Individual colors remain editable. The contrast calculation uses the solid background, so check the preview if you add a picture.

Use **Choose image…** to add a wallpaper. The image fills the terminal area with a centered crop. New wallpapers start at 35% brightness and, unless already set, 90% background opacity on macOS and Linux. Background opacity lets the desktop show through without fading text or controls. On Linux, transparency depends on the compositor. Windows keeps an opaque window with adjustable image brightness. **Remove** restores the plain background. Prism stores a local JPEG copy up to 2560 pixels on its longest edge in the backgrounds folder beside profiles.json. Shared browser views receive only the solid theme colors.

To distinguish projects with the same wallpaper, clone the profile for each project. Under **Wallpaper**, select an **Overlay color** swatch or use the custom picker. Choosing a color starts the overlay at 35% strength. Adjust **Overlay strength** to show more or less of the image, or set it to 0% to turn the tint off. **Image brightness** dims the image and its overlay together. Save the profiles and assign one to each window using the upper-right profile menu.

Open **Edit profiles** and select **Browse fonts**. On macOS the picker shows installed members of the tested set of Menlo, Monaco, Andale Mono, Courier New and PT Mono. Windows and Linux retain their usual defaults of Consolas and DejaVu Sans Mono. A profile using an unavailable or unsupported font such as Raanana renders with the first available choice. Saving the profile editor records those replacements. Use the arrow keys and Enter to choose a sample. The preview follows the size, weight, line height, letter spacing and smoothing settings. **Off** requests unsmoothed text. The renderer, operating system and display can override smoothing, and available weights vary by font.

Run `swift Tests/FontAudit.swift` on macOS to screen installed families for printable ASCII coverage, equal advances, baseline, numeral size and distinct rasterized glyphs at 1× and 2×. Also verify the regular and bold samples in xterm before adding a family. Some weights use the closest available face or synthetic bold. Other scripts and emoji depend on system fallback.

**Apply to all profiles** opens a confirmation with the fields you edited selected. Check only the settings to copy, such as size. **Apply to all** updates the draft. **Save changes** commits it for open and future terminals. Cancel the editor to discard the draft. Colors, cursors and profile names are independent.

## Remote sessions

Choose the tab chain for an independent link that follows a tab when it moves. The upper-right chain shares **every current and future tab in this window** for one hour, including tabs you drag in. The browser can switch tabs independently of desktop focus, even in view-only mode. Closing the original tab leaves sharing active while the window exists. Moving a tab out ends its window access. Any independent link stays active until separately revoked or expired.

A green chain indicates an approved link at that scope. A green dot indicates a viewer is connected. Hover for the account and status. Use **Disconnect viewer** to keep the approval, or **End tab access** or **End window access** to revoke it.

1. Choose the link icon and select view-only or keyboard control. Keyboard control grants shell access. Set a **Session PIN** once. Use 6–12 case-sensitive letters or digits. Choose a unique, hard-to-guess value.
2. Choose **Enable remotely**. Sign in at https://app.terminalprism.com and accept once within five minutes. The desktop panel closes and the green link shows your account. Verify the email before continuing.
3. Sign in with the same email from a browser or phone. **Sessions** lists the terminals, their status, the desktop's public IP and when access ends. Select **Resume** to open the running shell. Enter the session PIN once per connection. Switching tabs in a shared window keeps the same connection. The emailed login code is separate. Standard access lasts one hour.
4. **Sessions** or **Disconnect** leaves the local shell running. Only one viewer can attach to each approval at once. Use **Details → Disconnect current viewer** to switch devices. **End access** in the browser or **Disable remote access** on the desktop cancels the approval. To change a forgotten PIN, end access and pair again.

With **View and control**, **Browser size** lets the browser set the running terminal’s columns and rows. This requires Prism 0.4.3 or later for whole windows and 0.4.2 or later for individual tabs. While the browser controls sizing, resizing the desktop window changes only the local display. Apps such as Codex can then rewrap their own output. Both screens stay visible. Click or type in the desktop terminal to return to its native size. Click or type in the browser terminal or select **Take control** to switch back. The inactive screen scales down as needed. Disconnecting or changing the selected tab restores the previous tab’s local sizing. This changes the terminal grid only, leaving the desktop window in place.

Prism mirrors the current screen and subsequent changes, including window and tab names, profile colors, font settings and cursor. Install the same font on the viewing device for the closest match. A disconnected viewer can resume the current shell while the desktop is awake. Closing a local shell ends that process.

Both endpoints use the PIN and fresh connection secrets to derive traffic keys before sharing a screen, listing window tabs or accepting input. Five wrong attempts trigger a one-minute cooldown. Signed-in browsers can still see session names, status and source addresses before entering the PIN. Only use a trusted [web deployment](https://github.com/Slingsh0t85/terminalprism-web-platform). A compromised viewer can capture a PIN and terminal contents. Keep private links secret.

**Upgrading to 0.4.0** requires the matching web viewer. Refresh older browser tabs. Existing PIN-protected workspace approvals keep their PIN. Prism removes legacy PIN-free credentials from local storage and leaves those tabs offline. End any obsolete approval in the browser and enable sharing again to set a PIN.

### Reconnect a saved workspace

On each saved tab, select **Reconnect this saved tab for 30 days** when enabling remote access and approve it in the browser. Closing the tab takes it offline and preserves its approval. Relaunching restores the permission level and PIN requirement on the new shell. Use tmux to reattach to a process that survived the previous shell. The first running copy of the saved tab can reconnect, including on automatic startup. Changes to the SSH target, tmux session, command or local directory require another approval. Renaming the saved tab keeps the link.

Prism stores the proof, private link and salted PIN verifier in macOS Keychain, Windows Credential Manager or Linux Secret Service. Linux and Windows require Python keyring and an available secure backend. **Revoke saved access** removes the saved desktop link. **End access** in the browser cancels approval even when a workspace is offline. A running desktop normally observes this within five seconds and stops sharing if it cannot confirm approval for 45 seconds.

## Verification

Run `cargo build --locked`, `python3 Tests/core.py` on macOS or Linux `python3 Tests/workspaces.py` and `node --test Tests/frontend.test.js Tests/editor.test.js Tests/workspace-link.test.js` with Node 20 or newer. The PTY test uses a temporary home. The renderer test uses the real terminal parser with a simulated desktop bridge. Manually verify drag interactions, Mission Control, tmux and actual browser pairing before distribution.

## Third-party components

Bundled xterm.js 6.1.0-beta.337, addon-serialize 0.15.0-beta.331, addon-unicode11 0.10.0-beta.331 and addon-search 0.17.0-beta.331 were sourced from the local VS Code installation. MIT notices are in Resources/Vendor. Rust crates are listed in Cargo.lock. The Qt launchers use PySide6 as a separate installed dependency. Review its redistribution requirements before bundling.
