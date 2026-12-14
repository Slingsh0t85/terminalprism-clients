"""Shared geometry cases for both AppKit and Qt."""
import json
from pathlib import Path
import unittest

from Desktop.window_snap import frames, near

CASES = json.loads(Path(__file__).with_name('window-snap.json').read_text())


class WindowSnap(unittest.TestCase):
    def test_layouts(self):
        for case in CASES["layouts"]:
            with self.subTest(case["name"]):
                pair = frames(case["edge"], case["anchor"], case["incoming"], case["bounds"], (480, 280))
                self.assertEqual([list(rect) for rect in pair], case["expected"])

    def test_targets(self):
        for case in CASES["hits"]:
            with self.subTest(point=case["point"]):
                edge = near(case["point"], (100, 100, 600, 400), case.get("moving"))
                self.assertEqual(edge, case.get("edge"))
