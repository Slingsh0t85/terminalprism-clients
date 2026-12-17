"""Local credential storage for saved terminal links, independent of the Qt UI."""
import json
import re
import sys


def validate(value, key, *, reading=False):
    if not isinstance(value, str) or len(value.encode()) > 4096:
        raise ValueError
    record = json.loads(value)
    if not isinstance(record, dict) or record.get("key") != key or "pin" in record:
        raise ValueError
    # Let the renderer retire legacy records on read. Never write a PIN-free link.
    if not reading or "pinVerifier" in record:
        verifier = record.get("pinVerifier")
        if not isinstance(verifier, str) or not re.fullmatch(r"[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}", verifier):
            raise ValueError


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


def credential(action, key, value):
    if not isinstance(key, str) or not re.fullmatch("[0-9a-fA-F]{64}", key):
        raise ValueError
    if action not in ("get", "put", "delete"):
        raise ValueError
    key = key.lower()
    if action == "put":
        validate(value, key)
    # Windows Credential Manager has one entry per target name.
    service = "app.prismterm.desktop.workspace.v1." + key
    store = backend()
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
    validate(result, key, reading=True)
    return result
