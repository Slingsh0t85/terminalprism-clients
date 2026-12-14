"""Qt host for Linux and Windows. The Rust process owns every shell and tab."""
import json
import math
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

if __package__:
    from .workspace_store import credential
    from . import window_snap
else:
    from workspace_store import credential
    import window_snap

from PySide6.QtCore import QObject, QProcess, QProcessEnvironment, QPoint, QTimer, QUrl, Qt, Signal, Slot
from PySide6.QtGui import QCursor, QFontDatabase, QColor, QIcon, QDesktopServices
from PySide6.QtWebChannel import QWebChannel
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineSettings, QWebEngineProfile
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication, QWidget, QStackedLayout, QMessageBox

ROOT = Path(__file__).resolve().parents[1]
PLATFORM = "windows" if sys.platform == "win32" else "linux"
INDEX = QUrl.fromLocalFile(str(ROOT / "Resources" / "index.html"))
BINARY = ROOT / "target" / "release" / ("prism-core.exe" if PLATFORM == "windows" else "prism-core")


class Page(QWebEnginePage):
    def acceptNavigationRequest(self, url, kind, main):
        return main and url == INDEX


class WorkspaceVault(QObject):
    # Serialize OS prompts off the UI thread. This QObject stays private to the
    # requesting view and is never registered as a WebChannel object.
    executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="prism-vault")
    completed = Signal(object)

    def __init__(self, view):
        super().__init__(view)
        self.completed.connect(self.deliver, Qt.ConnectionType.QueuedConnection)

    def submit(self, msg):
        view = self.parent()
        request = msg.get("request")
        if not view.loaded or view.url() != INDEX or type(request) is not int or not 0 <= request < 2**53:
            return
        self.executor.submit(self.run, request, msg.get("action"), msg.get("key"), msg.get("value"))

    def run(self, request, action, key, value):
        reply = dict(event="vaultResult", request=request)
        try:
            reply["value"] = credential(action, key, value)
        except Exception:
            # Provider messages can contain sensitive data.
            reply["error"] = "Could not access the system keyring. Check that it is installed and unlocked."
        try:
            self.completed.emit(reply)
        except RuntimeError:
            pass  # The tab was closed while the system prompt was open.

    @Slot(object)
    def deliver(self, reply):
        view = self.parent()
        if view.loaded and view.url() == INDEX:
            view.send(reply)


class Bridge(QObject):
    def __init__(self, view):
        super().__init__(view)
        self.vault = WorkspaceVault(view)

    @Slot(str)
    def post(self, payload):
        view = self.parent()
        msg = json.loads(payload)
        op = msg["op"]
        if op.startswith("share") and (msg.get("id") != view.key or
                view.is_host != (op in ("shareState", "shareInput", "shareEnd"))):
            return
        if op == "loaded":
            view.loaded = True
            for item in view.pending:
                view.send(item)
            view.pending.clear()
        elif op == "vault":
            self.vault.submit(msg)
        elif op == "drag":
            app.begin_drag(view.window(), msg["tab"])
        elif op == "browser":
            url=QUrl(msg["url"])
            if url.scheme()=="https" and url.fragment().startswith("enable="):
                QDesktopServices.openUrl(url)
        elif op == "copy":
            app.clipboard().setText(msg["text"])
        elif op == "paste":
            view.send(dict(event="paste", text=app.clipboard().text()))
        else:
            app.send(msg)


class Session(QWebEngineView):
    def __init__(self, key, parent):
        super().__init__(parent)
        self.key = key
        self.is_host = False
        self.pending = []
        self.loaded = False
        self.setContextMenuPolicy(Qt.ContextMenuPolicy.NoContextMenu)
        page = Page(app.profile, self)
        self.setPage(page)
        page.setBackgroundColor(QColor("#13151d"))
        page.settings().setAttribute(QWebEngineSettings.WebAttribute.LocalContentCanAccessRemoteUrls, True)
        page.settings().setAttribute(QWebEngineSettings.WebAttribute.JavascriptCanOpenWindows, False)
        self.channel = QWebChannel(page)
        self.bridge = Bridge(self)
        self.channel.registerObject("prism", self.bridge)
        page.setWebChannel(self.channel)
        self.send(dict(event="init", id=key, platform=PLATFORM, fonts=app.fonts))
        self.load(INDEX)

    def send(self, msg):
        if self.loaded:
            self.page().runJavaScript("window.receive(" + json.dumps(msg) + ")")
        else:
            self.pending.append(msg)


class Window(QWidget):
    def __init__(self, key):
        super().__init__()
        self.key = key
        self.stack = QStackedLayout(self)
        self.stack.setContentsMargins(0, 0, 0, 0)
        self.setMinimumSize(480, 280)
        self.resize(950, 590)
        self.retiring = False
        self.tabs = []

    def closeEvent(self, event):
        if self.retiring:
            event.accept()
        else:
            event.ignore()
            self.stack.currentWidget().send(dict(event="action", action="closeWindow"))


class Prism(QApplication):
    def __init__(self):
        super().__init__(sys.argv)
        self.setApplicationName("Prism")
        self.setWindowIcon(QIcon(str(ROOT / "Resources" / "icon.png")))
        self.fonts = QFontDatabase.families()
        self.profile = QWebEngineProfile(self)
        self.windows = {}
        self.views = {}
        self.timer = QTimer(self)
        self.timer.timeout.connect(self.track)
        self.target = None
        self.drops = {}
        self.previews = []
        self.core = QProcess(self)
        self.core.setProcessChannelMode(QProcess.ProcessChannelMode.ForwardedErrorChannel)
        self.core.readyReadStandardOutput.connect(self.read)
        self.core.finished.connect(self.quit)
        self.aboutToQuit.connect(self.shutdown)
        if self.keyboardModifiers() & Qt.KeyboardModifier.ShiftModifier:
            environment = QProcessEnvironment.systemEnvironment()
            environment.insert("PRISM_SKIP_STARTUP", "1")
            self.core.setProcessEnvironment(environment)
        self.core.start(str(BINARY), [])
        if not self.core.waitForStarted():
            QMessageBox.critical(None, "Prism", "Build prism-core with cargo build --release first.")
            sys.exit(1)

    def shutdown(self):
        self.core.closeWriteChannel()
        self.core.waitForFinished(2000)

    def send(self, msg):
        if msg.get("op") == "captureWorkspace":
            msg["frames"] = {str(k): dict(x=w.x(), y=w.y(), width=w.width(), height=w.height())
                             for k, w in self.windows.items()}
        self.core.write((json.dumps(msg) + "\n").encode())

    def read(self):
        while self.core.canReadLine():
            msg = json.loads(bytes(self.core.readLine()))
            if msg["event"] == "layout":
                self.layout_windows(msg)
            elif msg["event"] == "shareHost":
                key = msg["id"]
                host = self.views[key] = Session(key, None)
                host.is_host = True
                host.page().renderProcessTerminated.connect(
                    lambda *_, k=key: self.send(dict(op="shareEnd", id=k, reason="Window sharing stopped.")))
                host.send(msg)
            elif msg["id"] in self.views:
                self.views[msg["id"]].send(msg)

    def place_workspace(self, window, position, placement, bounds):
        item = placement["windows"][position]
        x, y = bounds.x(), bounds.y()
        width, height = window.width(), window.height()
        if placement["layout"] == "tile":
            count = len(placement["windows"])
            cols = math.ceil(math.sqrt(count))
            rows = math.ceil(count / cols)
            dx, dy = bounds.width() // cols, bounds.height() // rows
            x += (position % cols) * dx + 3
            y += (position // cols) * dy + 3
            width, height = dx - 8, dy - 38
        elif placement["layout"] == "saved" and isinstance(item.get("frame"), dict):
            f = item["frame"]
            if not all(isinstance(f.get(k), (int,float)) and abs(f[k]) < 1000000
                       for k in ("x", "y", "width", "height")):
                return
            x, y, width, height = [int(f[k]) for k in ("x", "y", "width", "height")]
            screen = self.screenAt(QPoint(x + width//2, y + height//2))
            if screen:
                bounds = screen.availableGeometry()
        else:
            x += 30 * (position % 9)
            y += 30 * (position % 9)
        width = min(bounds.width(), max(width, window.minimumWidth()))
        height = min(bounds.height() - 32, max(height, window.minimumHeight()))
        window.resize(width, height)
        window.move(max(bounds.x(), min(x, bounds.right() - width + 1)),
                    max(bounds.y(), min(y, bounds.bottom() - height - 31)))

    def layout_windows(self, data):
        placement = data.get("placement", {})
        positions = {w["id"]:i for i,w in enumerate(placement.get("windows", []))}
        bounds = (self.screenAt(QCursor.pos()) or self.primaryScreen()).availableGeometry()
        focus = None
        for info in data["windows"]:
            key, active = info["id"], info["active"]
            drop = None
            if key not in self.windows:
                self.windows[key] = Window(key)
                if key in positions:
                    self.place_workspace(self.windows[key], positions[key], placement, bounds)
                elif active in self.drops:
                    drop = self.drops.pop(active)
            window = self.windows[key]
            window.tabs = info["tabs"]
            tab = data["tabs"][str(active)]
            window.setWindowTitle(info["name"] or tab["name"] or tab["title"] or "Prism")
            for k in window.tabs:
                if k not in self.views:
                    self.views[k] = Session(k, window)
                view = self.views[k]
                if window.stack.indexOf(view) == -1:
                    window.stack.addWidget(view)
            window.stack.setCurrentWidget(self.views[active])
            if key in positions:
                window.show()
            if active == data["focus"]:
                if window.isMinimized():
                    window.showNormal()
                window.show()
                focus = (window, self.views[active])
            if drop:
                # Measure native borders after show(), including the Windows title bar.
                self.apply_drop(window, drop)
        self.drops = {k: v for k, v in self.drops.items() if str(k) in data["tabs"]}
        if focus:
            focus[0].raise_()
            focus[0].activateWindow()
            focus[1].setFocus()
        hosts = {w["share"]["host"] for w in data["windows"] if w.get("share")}
        for key in list(self.views):
            if str(key) not in data["tabs"] and key not in hosts:
                old = self.views.pop(key)
                if old.is_host:
                    old.send(dict(event="shareEnd"))
                    QTimer.singleShot(3000, old.deleteLater)
                else:
                    old.deleteLater()
            else:
                self.views[key].send(data)
        for key in set(self.windows) - {w["id"] for w in data["windows"]}:
            window = self.windows.pop(key)
            window.retiring = True
            window.close()
            window.deleteLater()
        if not self.windows:
            self.quit()

    def preview_snap(self, snap):
        if not snap:
            for preview in self.previews:
                preview.hide()
            return
        for i, rect in enumerate(snap[1:]):
            if len(self.previews) <= i:
                flags = (Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint |
                         Qt.WindowType.WindowTransparentForInput | Qt.WindowType.WindowDoesNotAcceptFocus |
                         Qt.WindowType.WindowStaysOnTopHint | Qt.WindowType.NoDropShadowWindowHint)
                preview = QWidget(None, flags)
                preview.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating)
                preview.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
                preview.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
                preview.setAttribute(Qt.WidgetAttribute.WA_StyledBackground)
                opacity = 22 if i == 0 else 56
                preview.setStyleSheet(f"background: rgba(112, 152, 255, {opacity});"
                                      "border: 2px solid #7098ff; border-radius: 10px;")
                self.previews.append(preview)
            x, y, width, height = rect
            self.previews[i].setGeometry(x + 2, y + 2, width - 4, height - 4)
            self.previews[i].show()

    def snap_at(self, point, under):
        source = self.source
        if source.isFullScreen():
            return
        moving = len(source.tabs) == 1
        frame = source.frameGeometry()
        translated = frame.translated(point - self.start).getRect() if moving else None
        candidates = [under] if under else [source, *(w for w in self.windows.values() if w is not source)]
        for anchor in candidates:
            if ((anchor is source and moving) or not anchor.isVisible() or anchor.isMinimized()
                    or anchor.isFullScreen() or not anchor.screen().geometry().contains(point)):
                continue
            rect = anchor.frameGeometry().getRect()
            edge = window_snap.near((point.x(), point.y()), rect, translated)
            if not edge:
                continue
            bounds = anchor.screen().availableGeometry().getRect()
            minimum = (480 + rect[2] - anchor.width(), 280 + rect[3] - anchor.height())
            pair = window_snap.frames(edge, rect, (frame.width(), frame.height()), bounds, minimum)
            return (anchor.key, *pair)

    @staticmethod
    def fit_window(window, rect):
        if window.isMaximized():
            window.showNormal()
        x, y, width, height = rect
        outer = window.frameGeometry()
        width -= outer.width() - window.width()
        height -= outer.height() - window.height()
        window.setMinimumSize(min(480, width), min(280, height))
        window.resize(width, height)
        window.move(x, y)

    def apply_drop(self, window, drop):
        key, neighbor, frame = drop
        if key in self.windows:
            self.fit_window(self.windows[key], neighbor)
        self.fit_window(window, frame)

    def begin_drag(self, source, tab):
        if not tab:
            source.windowHandle().startSystemMove()
            return
        self.source, self.tab = source, tab
        self.start = QCursor.pos()
        self.timer.start(16)

    def track(self):
        point = QCursor.pos()
        done = not self.mouseButtons() & Qt.MouseButton.LeftButton
        if done:
            self.timer.stop()
        if self.source not in self.windows.values() or self.tab not in self.source.tabs:
            self.timer.stop()
            self.preview_snap(None)
            self.clear_target()
            return
        if (point - self.start).manhattanLength() < 6:
            self.preview_snap(None)
            self.clear_target()
            return
        under = self.topLevelAt(point)
        if not isinstance(under, Window):
            under = None
        in_strip = under is not None and 0 <= under.mapFromGlobal(point).y() <= 42
        snap = None if in_strip else self.snap_at(point, under)
        target = under if not snap and (under is not self.source or in_strip) else None
        self.preview_snap(None if done else snap)
        if target is not self.target or done:
            self.clear_target()
            if target and not done:
                self.target = target
                target.stack.currentWidget().send(dict(event="drop", show=True))
        if not done:
            return
        if target:
            p = target.mapFromGlobal(point)
            target.stack.currentWidget().send(dict(event="place", tab=self.tab, target=target.key, x=p.x(), y=p.y()))
        elif snap or not self.source.frameGeometry().contains(point):
            if len(self.source.tabs) > 1:
                if not snap:
                    bounds = (self.screenAt(point) or self.primaryScreen()).availableGeometry()
                    frame = self.source.frameGeometry()
                    width = min(frame.width(), bounds.width())
                    height = min(frame.height(), bounds.height())
                    x = max(bounds.x(), min(point.x() - 120, bounds.right() + 1 - width))
                    y = max(bounds.y(), min(point.y() - 20, bounds.bottom() + 1 - height))
                    snap = (None, None, (x, y, width, height))
                self.drops[self.tab] = snap
                self.send(dict(op="place", id=self.tab, target=0))
            elif snap:
                self.apply_drop(self.source, snap)
            else:
                self.source.move(self.source.pos() + (point - self.start))

    def clear_target(self):
        if self.target in self.windows.values():
            self.target.stack.currentWidget().send(dict(event="drop", show=False))
        self.target = None


if __name__ == "__main__":
    app = Prism()
    sys.exit(app.exec())
