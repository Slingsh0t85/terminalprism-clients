"""Start an isolated tmux server through the packaged PTY and test Ctrl-B detach."""
import base64
import json
import os
import pathlib
import selectors
import shutil
import subprocess
import tempfile
import time

binary = os.environ.get("CORE", "target/debug/prism-core")
assert shutil.which("tmux"), "Install tmux first"
with tempfile.TemporaryDirectory(dir="/tmp") as home:
    env = dict(os.environ, HOME=home, TMUX_TMPDIR=home, SHELL="/bin/sh", XDG_CONFIG_HOME=home)
    env.pop("TMUX", None)
    p = subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, bufsize=0)
    sel = selectors.DefaultSelector()
    sel.register(p.stdout,selectors.EVENT_READ)
    def send(op, key, **args):
        p.stdin.write((json.dumps(dict(op=op,id=key,**args))+'\n').encode())
    def read():
        assert sel.select(5), "No PTY output"
        msg=json.loads(p.stdout.readline())
        if msg["event"]=="data":
            send("ack",msg["id"])
        return msg
    out=b""
    try:
        read()
        send("new",1,tmux=True)
        key=read()["focus"]
        send("ready",key,cols=90,rows=28)
        deadline=time.monotonic()+5
        typed=False
        while time.monotonic()<deadline:
            msg=read()
            if msg["event"]=="exit":
                raise RuntimeError(msg.get("error") or out.decode(errors="replace"))
            if msg["event"]!="data":continue
            out+=base64.b64decode(msg["data"])
            if not typed:
                typed=True
                send("input",key,text=base64.b64encode(b"printf 'Prism%s\\n' Attached\r").decode())
            if b"PrismAttached" in out:break
        assert b"PrismAttached" in out
        send("input",key,text=base64.b64encode(b"\x02d").decode())
        while read()["event"]!="exit":pass
        assert b"0:" in subprocess.check_output(["tmux","ls"],env=env)
        print("PASS tmux launch, PTY output, prefix and detach")
    finally:
        p.stdin.close()
        p.wait(timeout=5)
        for socket in pathlib.Path(home).glob('tmux-*/default'):
            subprocess.run(["tmux","-S",str(socket),"kill-server"],env=env,check=False)
