#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=13.0
cargo build --release --locked
app=dist/Prism.app/Contents
mkdir -p "$app/MacOS" "$app/Resources" .build
cp Resources/Info.plist "$app/"
cp -R Resources/* "$app/Resources/"
cp target/release/prism-core "$app/MacOS/"
swiftc -module-cache-path .build/cache -O Sources/main.swift -o "$app/MacOS/Prism"
codesign --force --sign - dist/Prism.app
codesign --verify --strict dist/Prism.app
echo "Built $PWD/dist/Prism.app"
