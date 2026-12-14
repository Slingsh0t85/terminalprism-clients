#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
dest=.build/Prism.iconset
mkdir -p "$dest"
for size in 16 32 128 256 512; do
  rsvg-convert -w "$size" Resources/Prism.svg > "$dest/icon_${size}x${size}.png"
  rsvg-convert -w "$((size*2))" Resources/Prism.svg > "$dest/icon_${size}x${size}@2x.png"
done
cp "$dest/icon_256x256.png" Resources/icon.png
node <<'JS'
const fs=require('fs');
function record(tag,data){
  const head=Buffer.alloc(8);
  head.write(tag); head.writeUInt32BE(8+data.length,4);
  return Buffer.concat([head,data]);
}
const entries={icp4:'16',icp5:'32',icp6:'64',ic07:'128',ic08:'256',ic09:'512',ic10:'1024',ic11:'32',ic12:'64',ic13:'256',ic14:'512'};
const icons=Object.entries(entries).map(([tag,size])=>{
  const n=size==='64'?32:size==='1024'?512:size;
  return record(tag,fs.readFileSync('.build/Prism.iconset/icon_'+n+'x'+n+(n===size?'':'@2x')+'.png'));
});
fs.writeFileSync('Resources/Prism.icns',record('icns',Buffer.concat(icons)));
JS
