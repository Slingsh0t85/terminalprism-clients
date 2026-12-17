"""Exercise saved workspaces through the core protocol and real Unix PTYs."""
import base64
import json
import os
from pathlib import Path
import selectors
import subprocess
import tempfile
import time


class Core:
    def __init__(self, home, skip=False):
        # Never use the user's profiles, SSH config, credentials or tmux server.
        env = dict(HOME=str(home), XDG_CONFIG_HOME=str(home), TMUX_TMPDIR=str(home),
                   PATH=f"{home}/bin:/usr/bin:/bin", SHELL="/bin/sh")
        if skip:
            env["PRISM_SKIP_STARTUP"] = "1"
        self.proc = subprocess.Popen(
            [os.environ.get("CORE", "target/debug/prism-core")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, bufsize=0,
        )
        self.events = selectors.DefaultSelector()
        self.events.register(self.proc.stdout, selectors.EVENT_READ)
        self.output = {}

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.events.close()
        self.proc.stdin.close()
        try:
            assert self.proc.wait(timeout=5) == 0
        finally:
            self.proc.stdout.close()
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait()

    def send(self, op, tab, **args):
        self.proc.stdin.write((json.dumps(dict(op=op, id=tab, **args)) + "\n").encode())

    def expect(self, event, tab=None, marker=None):
        deadline = time.monotonic() + 8
        while self.events.select(max(0, deadline - time.monotonic())):
            line = self.proc.stdout.readline()
            assert line, "Unexpected EOF from prism-core"
            msg = json.loads(line)
            if msg["event"] == "data":
                key = msg["id"]
                self.send("ack", key)
                self.output[key] = self.output.get(key, b"") + base64.b64decode(msg["data"])
                if key == tab and marker is not None and marker.encode() in self.output[key]:
                    return
                continue
            assert msg["event"] == event and (tab is None or msg["id"] == tab), msg
            return msg
        raise AssertionError((event, tab, marker, self.output))

    def run(self, tab, command, marker):
        self.send("input", tab, text=base64.b64encode((command + "\r").encode()).decode())
        self.expect("data", tab, marker)


def ordinary(layout):
    assert len(layout["windows"]) == len(layout["tabs"]) == 1, layout
    tab = layout["focus"]
    assert layout["windows"][0]["tabs"] == [tab]
    assert not layout["tabs"][str(tab)]["name"]
    return tab


def launched(layout, original=None):
    windows = layout["windows"]
    if original is not None:
        assert windows[0]["tabs"] == [original]
        windows = windows[1:]
    assert [w["name"] for w in windows] == ["Development", "Monitoring"]
    assert layout["placement"]["layout"] == "tile"
    assert len({w["sizeKey"] for w in layout["placement"]["windows"]}) == 2
    assert [w["id"] for w in layout["placement"]["windows"]] == [w["id"] for w in windows]
    build, = windows[0]["tabs"]
    notes, metrics = windows[1]["tabs"]
    assert windows[0]["active"] == build and windows[1]["active"] == metrics
    assert layout["focus"] in (build, metrics)
    tabs = [layout["tabs"][str(key)] for key in (build, notes, metrics)]
    assert [t["name"] for t in tabs] == ["Build", "Notes", "Metrics"]
    assert [t["profile"] for t in tabs] == ["work", "slate", "work"]
    assert [t["workspace"]["tab"] for t in tabs] == ["build", "notes", "metrics"]
    assert [t["sshHost"] for t in tabs] == [host, None, host]
    assert all(not t["linked"] for t in tabs)
    return build, notes, metrics


with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp).resolve()
    folder = home / "project with spaces"
    folder.mkdir()
    (home / "bin").mkdir()
    for program in ("ssh", "tmux"):
        stub = home / "bin" / program
        # Capture the actual argument boundaries, then stay attached to the PTY.
        # CWD discovery also calls tmux list-clients and requires a prompt exit.
        stub.write_text("""#!/bin/sh
[ "$1" = list-clients ] && exit 0
printf '%s|' "${0##*/}" "$PWD" "$@"
printf 'END\\n'
while read -r line; do :; done
""")
        stub.chmod(0o700)

    host = "dev@prism-fixture.invalid"
    ssh = dict(kind="ssh", profile="work", host=host)
    morning = dict(id="morning", name="Morning ops", layout="tile", windows=[
        dict(name="Development", active=0, tabs=[
            dict(ssh, id="build", name="Build", cwd="~/project with spaces", session="build", create=False),
        ]),
        dict(name="Monitoring", active=1, tabs=[
            dict(id="notes", kind="tmux", name="Notes", profile="slate", cwd="", session="notes", create=False),
            dict(ssh, id="metrics", name="Metrics", cwd=str(folder), session="metrics", create=True),
        ]),
    ])
    local = dict(id="local", name="Local", layout="cascade", windows=[
        dict(name="Run", active=0, tabs=[
            dict(kind="command", name="Report", profile="work", command="printf 'command-ran\\n'"),
        ]),
    ])
    settings = dict(default="slate", profiles=[{"id": "slate"}, {"id": "work"}],
                    workspaces=[morning, local], startupWorkspace="")
    with Core(home) as core:
        source = ordinary(core.expect("layout"))
        core.send("ready", source)
        core.run(source, "export SOURCE=alive; printf 'orig%s\\n' inal", "original")
        core.send("saveWorkspaces", source, settings=settings, key="morning")
        started = core.expect("layout")
        build, notes, metrics = launched(started, source)
        core.expect("workspacesSaved", source)
        for tab, expected in (
            (build, f"ssh|{folder}|-t|--|{host}|tmux|attach-session|-t|'=build'|END"),
            (notes, f"tmux|{home}|attach-session|-t|=notes|END"),
            (metrics, f"ssh|{folder}|-t|--|{host}|tmux|new-session|-A|-s|metrics|END"),
        ):
            core.send("ready", tab)
            core.expect("data", tab, expected)

        frame = dict(x=100, y=25, width=800, height=640)
        core.send("captureWorkspace", source, frames={str(started["windows"][1]["id"]): frame})
        snapshot = core.expect("workspaceSnapshot", source)["workspace"]
        windows = snapshot["windows"]
        assert snapshot["layout"] == "saved" and windows[1]["frame"] == frame
        assert len(windows) == 3 and windows[2]["active"] == 1
        assert windows[1]["name"] == "Development"
        assert windows[1]["tabs"][0]["name"] == "Build"
        assert windows[1]["tabs"][0]["profile"] == "work"
        assert [t["name"] for t in windows[2]["tabs"]] == ["Notes", "Metrics"]
        assert windows[2]["tabs"][1]["session"] == "metrics"
        assert "id" not in windows[2]["tabs"][1]

        # A normal + inherits directory and profile but never replays the SSH launch.
        core.send("new", build)
        layout = core.expect("layout")
        child = layout["focus"]
        assert layout["tabs"][str(child)]["profile"] == "work"
        assert not layout["tabs"][str(child)].get("workspace")
        core.send("ready", child)
        core.run(child, 'printf "cwd=%s\\n" "$PWD"', f"cwd={folder}")
        core.run(source, 'printf "source=%s\\n" "$SOURCE"', "source=alive")

    with Core(home) as core:
        source = ordinary(core.expect("layout"))
        core.send("launchWorkspace", source, key="morning")
        launched(core.expect("layout"), source)
        # The second instance must not reconnect the original instance's private link.
        core.send("launchWorkspace", source, key="morning")
        repeat = core.expect("layout")
        assert len(repeat["windows"]) == 5
        assert [w["sizeKey"] for w in repeat["placement"]["windows"]] == [
            w["sizeKey"] for w in started["placement"]["windows"]]
        for window in repeat["windows"][-2:]:
            for tab in window["tabs"]:
                assert not repeat["tabs"][str(tab)].get("workspace")
        core.send("launchWorkspace", source, key="local")
        report = core.expect("layout")["focus"]
        core.send("ready", report)
        core.expect("data", report, "command-ran")
        core.run(report, "printf 'prompt-%s\\n' ready", "prompt-ready")
        settings["startupWorkspace"] = "morning"
        core.send("save", source, settings=settings)
        core.expect("layout")

    with Core(home) as core:
        launched(core.expect("layout"))
    with Core(home, skip=True) as core:
        source = ordinary(core.expect("layout"))
        # Validate the whole launch before creating any windows, even when
        # the missing path belongs to the last tab of the last window.
        missing = home / "removed"
        missing.mkdir()
        morning["windows"][1]["tabs"][1]["cwd"] = str(missing)
        core.send("save", source, settings=settings)
        core.expect("layout")
        missing.rmdir()
        for key in ("missing-workspace", "morning"):
            core.send("launchWorkspace", source, key=key)
            assert core.expect("error", source)["text"]
        core.send("captureWorkspace", source)
        assert len(core.expect("workspaceSnapshot", source)["workspace"]["windows"]) == 1
    with Core(home) as core:
        source = ordinary(core.expect("layout"))
        assert "startup" in core.expect("error", source)["text"].lower()
    print("PASS workspace SSH, tmux, commands, profiles, capture, plain +, startup and atomic launch")

# Clones share the local file until the last reference is removed. Neither
# the image bytes nor a path should be broadcast as part of settings.
with tempfile.TemporaryDirectory() as tmp:
    key = "12e45678-1234-1234-1234-1234567890ab"
    jpeg = base64.b64encode(b"\xff\xd8\xfftest\xff\xd9").decode()
    prefs = dict(default="one", profiles=[dict(id="one", image=key), dict(id="two", image=key)])
    with Core(tmp) as core:
        tab = ordinary(core.expect("layout"))
        core.send("save", tab, settings=prefs, images={key: jpeg})
        result = core.expect("layout")
        assert result["settings"] == prefs and jpeg not in json.dumps(result)
    with Core(tmp) as core:
        tab = ordinary(core.expect("layout"))
        prefs["profiles"][0].pop("image")
        core.send("save", tab, settings=prefs)
        core.expect("layout")
        core.send("background", tab, key=key)
        assert core.expect("background", tab)["data"] == jpeg
        core.send("background", tab, key="../profiles.json")
        assert core.expect("background", tab)["data"] is None
        prefs["profiles"][1].pop("image")
        core.send("save", tab, settings=prefs)
        core.expect("layout")
        assert not list(Path(tmp).rglob("*.jpg"))
        # A partial settings save must never leave an unreferenced image.
        settings_path = next(Path(tmp).rglob("profiles.json"))
        settings_path.with_suffix(".tmp").mkdir()
        prefs["profiles"][0]["image"] = key
        core.send("save", tab, settings=prefs, images={key: jpeg})
        assert "Could not save settings" in core.expect("error", tab)["text"]
        assert not list(Path(tmp).rglob("*.jpg"))
    print("PASS local wallpaper persistence, clone, isolation, rollback and removal")
