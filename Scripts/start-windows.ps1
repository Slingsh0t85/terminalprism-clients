$ErrorActionPreference = 'Stop'
# Check native exit codes below so a missing optional package is recoverable.
$PSNativeCommandUseErrorActionPreference = $false
Set-Location "$PSScriptRoot\.."
cargo build --release --locked
if ($LASTEXITCODE) { throw 'Rust build failed' }
if (!(Test-Path '.venv\Scripts\python.exe')) { py -3 -m venv .venv }
& .venv\Scripts\python.exe -c "import importlib.util as u, sys; sys.exit(int(u.find_spec('PySide6') is None))"
if ($LASTEXITCODE) {
    & .venv\Scripts\python.exe -m pip install -r Desktop\requirements.txt
    if ($LASTEXITCODE) { throw 'Qt installation failed' }
}
& .venv\Scripts\python.exe -c "import importlib.util as u, sys; sys.exit(int(u.find_spec('keyring') is None))"
if ($LASTEXITCODE) {
    & .venv\Scripts\python.exe -m pip install --disable-pip-version-check --retries 0 --timeout 5 'keyring>=25,<26'
    if ($LASTEXITCODE) { Write-Warning 'Optional system keyring unavailable. Starting Prism without saved remote access.' }
}
& .venv\Scripts\python.exe Desktop\prism.py
