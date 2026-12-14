"""Qt host for Linux and Windows. The Rust process owns every shell and tab."""
import json
import sys
from pathlib import Path

from PySide6.QtCore import QObject, QProcess, QTimer, QUrl, Qt, Slot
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


class Bridge(QObject):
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
        self.core.start(str(BINARY), [])
        if not self.core.waitForStarted():
            QMessageBox.critical(None, "Prism", "Build prism-core with cargo build --release first.")
            sys.exit(1)

    def shutdown(self):
        self.core.closeWriteChannel()
        self.core.waitForFinished(2000)

    def send(self, msg):
        self.core.write((json.dumps(msg) + "\n").encode())

    def read(self):
        while self.core.canReadLine():
            msg = json.loads(bytes(self.core.readLine()))
            if msg["event"] == "layout":
                self.layout_windows(msg)
            elif msg["id"] in self.views:
                self.views[msg["id"]].send(msg)

    def layout_windows(self, data):
        for info in data["windows"]:
            key, active = info["id"], info["active"]
            if key not in self.windows:
                self.windows[key] = Window(key)
                if self.drop is not None:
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
            if active == data["focus"]:
                if window.isMinimized():
                    window.showNormal()
                window.show()
                window.raise_()
                window.activateWindow()
                self.views[active].setFocus()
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
