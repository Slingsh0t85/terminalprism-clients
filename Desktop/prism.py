"""Qt host for Linux and Windows. The Rust process owns every shell and tab."""
import json
import math
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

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

    @staticmethod
    def backend():
        # Never use auto-discovery, chained backends or plaintext fallbacks.
        if sys.platform == "win32":
            from keyring.backends.Windows import WinVaultKeyring
            store = WinVaultKeyring()
            store.persist = "local machine"
            return store
        if sys.platform == "linux":
            from keyring.backends.SecretService import Keyring
            return Keyring()
        raise RuntimeError("Unsupported secure store")

    @staticmethod
    def perform(action, key, value):
        if not isinstance(key, str) or not re.fullmatch("[0-9a-fA-F]{64}", key):
            raise ValueError
        if action not in ("get", "put", "delete"):
            raise ValueError
        if action == "put" and (not isinstance(value, str) or len(value.encode()) > 4096):
            raise ValueError
        key = key.lower()
        # Windows Credential Manager has one entry per target name.
        service = "app.prismterm.desktop.workspace.v1." + key
        store = WorkspaceVault.backend()
        if action == "put":
            store.set_password(service, key, value)
            return "ok"
        result = store.get_password(service, key)
        if action == "delete":
            if result is not None:
                store.delete_password(service, key)
            return "ok"
        if result is None:
            return ""
        if not isinstance(result, str) or len(result.encode()) > 4096:
            raise ValueError
        return result

    def submit(self, msg):
        view = self.parent()
        request = msg.get("request")
        if not view.loaded or view.url() != INDEX or type(request) is not int or not 0 <= request < 2**53:
            return
        self.executor.submit(self.run, request, msg.get("action"), msg.get("key"), msg.get("value"))

    def run(self, request, action, key, value):
        reply = dict(event="vaultResult", request=request)
        try:
            reply["value"] = self.perform(action, key, value)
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
        self.target = self.drop = None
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
            if key not in self.windows:
                self.windows[key] = Window(key)
                if key in positions:
                    self.place_workspace(self.windows[key], positions[key], placement, bounds)
                elif self.drop is not None:
                    self.windows[key].move(self.drop)
                    self.drop = None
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
        if focus:
            focus[0].raise_()
            focus[0].activateWindow()
            focus[1].setFocus()
        for key in list(self.views):
            if str(key) not in data["tabs"]:
                self.views.pop(key).deleteLater()
            else:
                self.views[key].send(data)
        for key in set(self.windows) - {w["id"] for w in data["windows"]}:
            window = self.windows.pop(key)
            window.retiring = True
            window.close()
            window.deleteLater()
        if not self.windows:
            self.quit()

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
        if (point - self.start).manhattanLength() < 6:
            if self.target:
                self.target.stack.currentWidget().send(dict(event="drop", show=False))
                self.target = None
            return
        target = self.topLevelAt(point)
        if not isinstance(target, Window) or (target is self.source and target.mapFromGlobal(point).y() > 42):
            target = None
        if target is not self.target or done:
            if self.target:
                self.target.stack.currentWidget().send(dict(event="drop", show=False))
            self.target = target if not done else None
            if self.target:
                self.target.stack.currentWidget().send(dict(event="drop", show=True))
        if done:
            if target:
                p = target.mapFromGlobal(point)
                target.stack.currentWidget().send(dict(event="place", tab=self.tab, target=target.key, x=p.x(), y=p.y()))
            elif not self.source.frameGeometry().contains(point):
                if len(self.source.tabs) > 1:
                    self.drop = point
                    self.send(dict(op="place", id=self.tab, target=0))
                else:
                    self.source.move(point)


if __name__ == "__main__":
    app = Prism()
    sys.exit(app.exec())
