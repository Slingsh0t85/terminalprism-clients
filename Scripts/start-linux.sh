#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo build --release --locked
if [ ! -x .venv/bin/python ]; then python3 -m venv .venv; fi
if ! .venv/bin/python -c 'import PySide6.QtWebEngineWidgets' 2>/dev/null; then
  .venv/bin/python -m pip install -r Desktop/requirements.txt
fi
if ! .venv/bin/python -c 'import keyring.backends.SecretService' 2>/dev/null; then
  .venv/bin/python -m pip install --disable-pip-version-check --retries 0 --timeout 5 'keyring>=25,<26' ||
    echo 'Optional system keyring unavailable. Starting Prism without saved remote access.' >&2
fi
exec .venv/bin/python Desktop/prism.py
