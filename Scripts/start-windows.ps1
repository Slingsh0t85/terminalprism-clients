$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot\.."
cargo build --release --locked
if ($LASTEXITCODE) { throw 'Rust build failed' }
if (!(Test-Path '.venv\Scripts\python.exe')) { py -3 -m venv .venv }
& .venv\Scripts\python.exe -m pip install -r Desktop\requirements.txt
if ($LASTEXITCODE) { throw 'Qt installation failed' }
& .venv\Scripts\python.exe Desktop\prism.py
