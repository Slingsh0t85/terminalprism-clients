"""Test the Qt host credential path without access to the real OS store."""
import json
import unittest
from unittest.mock import patch
from Desktop.workspace_store import credential


class WorkspaceCredentials(unittest.TestCase):
    key = "a" * 64
    verifier = "_" * 22 + "." + "-" * 43

    @patch("Desktop.workspace_store.backend")
    def test_verifier_required_for_new_writes(self, backend):
        store = backend.return_value
        legacy = json.dumps({"key": self.key})
        with self.assertRaises(ValueError):
            credential("put", self.key, legacy)
        store.get_password.return_value = legacy
        self.assertEqual(credential("get", self.key, None), legacy)
        value = json.dumps({"key": self.key, "pinVerifier": self.verifier})
        self.assertEqual(credential("put", self.key, value), "ok")
        store.set_password.assert_called_with(
            "app.prismterm.desktop.workspace.v1." + self.key, self.key, value)
        store.get_password.return_value = value
        self.assertEqual(credential("get", self.key, None), value)
        store.get_password.return_value = None
        self.assertEqual(credential("get", self.key, None), "")

    @patch("Desktop.workspace_store.backend")
    def test_invalid_verifier_never_stored_or_restored(self, backend):
        store = backend.return_value
        bad = [None, False, 123456, "", [self.verifier], self.verifier + "\n",
               self.verifier.replace(".", "/"), self.verifier[:-1], "é" * 22 + "." + "-" * 43]
        records = [json.dumps({"key": self.key, "pinVerifier": pin}) for pin in bad]
        records += ["invalid", "{}", json.dumps({"key": self.key, "pin": "123456"}),
                    json.dumps({"key": "b" * 64, "pinVerifier": self.verifier})]
        for raw in records:
            with self.assertRaises(ValueError):
                credential("put", self.key, raw)
            store.get_password.return_value = raw
            with self.assertRaises(ValueError):
                credential("get", self.key, None)
        store.set_password.assert_not_called()
        # Even a corrupt record can still be revoked.
        self.assertEqual(credential("delete", self.key, None), "ok")
        store.delete_password.assert_called_once()


if __name__ == "__main__":
    unittest.main()
