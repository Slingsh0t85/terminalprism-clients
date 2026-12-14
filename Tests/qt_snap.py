"""Exercise the actual Qt widgets without starting a shell or a browser."""
import unittest
from PySide6.QtCore import QPoint
from PySide6.QtWidgets import QApplication
from Desktop.prism import Prism, Window


class SnapHost(Prism):
    def __init__(self):
        QApplication.__init__(self, [])
        self.windows = {}
        self.previews = []


class SnapWidgets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = SnapHost()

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
