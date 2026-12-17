"""Exercise the actual Qt widgets without starting a shell or a browser."""
import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch, Mock
from PySide6.QtCore import QPoint, QSize
from PySide6.QtWidgets import QApplication
from Desktop.prism import Bridge, Prism, Window, wallpaper_jpeg


class ShareBridge(unittest.TestCase):
    def test_only_window_host_can_forward_resize(self):
        view = SimpleNamespace(key=9, is_host=True)
        bridge = SimpleNamespace(parent=lambda: view)
        resize = dict(op="shareResize", id=9, tab=1, stream=2, cols=137, rows=46, claim=True)
        with patch("Desktop.prism.app", create=True) as app:
            Bridge.post(bridge, json.dumps(resize))
            Bridge.post(bridge, json.dumps(dict(resize, id=1)))
            view.is_host = False
            Bridge.post(bridge, json.dumps(resize))
            app.send.assert_called_once_with(resize)


class SnapHost(Prism):
    def __init__(self):
        QApplication.__init__(self, [])
        self.windows = {}
        self.previews = []


class SnapWidgets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = SnapHost()

    def test_saved_window_and_wallpaper(self):
        window = Window(6)
        bounds = self.app.primaryScreen().availableGeometry()
        saved = dict(layout="saved", windows=[dict(frame=dict(x=20, y=30, width=500, height=300))])
        self.app.place_workspace(window, 0, saved, bounds, QSize(570, 345))
        self.assertEqual(window.size(), QSize(570, 345))
        window.show()
        with patch("Desktop.prism.app", create=True) as app:
            window.size_key = "WindowSize/example"
            window.resize(601, 354)
            self.app.processEvents()
            app.sizes.setValue.assert_called_with(window.size_key, QSize(601, 354))
        window.retiring = True
        window.close()
        self.assertTrue(wallpaper_jpeg("Resources/icon.png").startswith("/9j/"))

    def test_restore_position_only_on_matching_desktop(self):
        app = self.app
        key = "WindowSize/example"
        window = Window(8)
        window.resize(510, 320)
        window.show()
        app.processEvents()
        saved = {}
        app.sizes = Mock(setValue=Mock(side_effect=saved.__setitem__), value=Mock(side_effect=saved.get))
        with patch("Desktop.prism.app", app, create=True):
            window.size_key = key
            target = app.primaryScreen().availableGeometry().topLeft() + QPoint(42, 54)
            window.move(target)
            app.processEvents()
            self.assertEqual(app.saved_position(key, window.size())[0], target)
            with patch.object(app, "desktop_layout", return_value="different"):
                self.assertIsNone(app.saved_position(key, window.size()))
            self.assertIsNone(app.saved_position("WindowSize/another", window.size()))
            window.retiring = True
            window.close()

    def test_preview_and_drop(self):
        app = self.app
        app.source = anchor = Window(1)
        incoming = Window(2)
        app.windows = {1: anchor, 2: incoming}
        anchor.tabs = [10, 11]
        bounds = app.primaryScreen().availableGeometry()
        anchor.resize(580, 350)
        anchor.move(bounds.topLeft() + QPoint(20, 20))
        anchor.show()
        app.processEvents()
        original = anchor.frameGeometry()
        pointer = QPoint(original.right() - 5, original.center().y())
        snap = app.snap_at(pointer, anchor)
        self.assertIsNotNone(snap)
        app.preview_snap(snap)
        self.assertEqual(len(app.previews), 2)
        self.assertTrue(all(preview.isVisible() for preview in app.previews))
        self.assertEqual(anchor.frameGeometry(), original)
        app.preview_snap(None)
        self.assertTrue(all(not preview.isVisible() for preview in app.previews))
        incoming.show()
        app.processEvents()
        app.apply_drop(incoming, snap)
        app.processEvents()
        self.assertEqual(anchor.frameGeometry().getRect(), snap[1])
        self.assertEqual(incoming.frameGeometry().getRect(), snap[2])
        self.assertEqual(anchor.frameGeometry().right() + 1, incoming.frameGeometry().left())
        self.assertTrue(bounds.contains(anchor.frameGeometry()))
        self.assertTrue(bounds.contains(incoming.frameGeometry()))
        for window in app.windows.values():
            window.retiring = True
            window.close()
