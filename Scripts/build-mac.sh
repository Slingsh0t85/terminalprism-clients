#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=13.0
cargo build --release --locked
bundle="${PRISM_OUTPUT:-dist/Prism.app}"
app="$bundle/Contents"
mkdir -p "$app/MacOS" "$app/Resources" .build
cp Resources/Info.plist "$app/"
cp -R Resources/* "$app/Resources/"
cp target/release/prism-core "$app/MacOS/"
swiftc -module-cache-path .build/cache -O Sources/main.swift Sources/TabPresentation.swift Sources/ImagePaste.swift Sources/Wallpaper.swift Sources/ShareBridge.swift Sources/WindowSnap.swift Sources/WindowPlacement.swift Sources/WorkspaceVault.swift -o "$app/MacOS/Prism"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
echo "Built $bundle"
