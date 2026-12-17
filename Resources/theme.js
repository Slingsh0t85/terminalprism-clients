'use strict';
// Background choices are starting points, so using them never adds profiles.
const themeSeeds = {
  Graphite: '#191b21', Midnight: '#101933', Ocean: '#092741', Lagoon: '#073237',
  Pine: '#0c2f26', Moss: '#22311e', Olive: '#30321a', Bronze: '#39291a',
  Ember: '#3c2118', Merlot: '#391620', Rose: '#37192e', Plum: '#301838',
  Violet: '#251b40', Indigo: '#1b2041', Slate: '#233143', Ink: '#08090e',
  Mist: '#e5f2f4', Sage: '#e6efe2', Sand: '#f6eedf', Pearl: '#f3eff8',
};

function channels(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}
function luminance(hex) {
  const [r, g, b] = channels(hex).map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function hslHex(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  return '#' + [0, 8, 4].map((n) => {
    const k = (n + (h + 360) / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  }).join('');
}

function matchedColors(bg) {
  const [r, g, b] = channels(bg);
  const hi = Math.max(r, g, b), range = hi - Math.min(r, g, b);
  const hue = range < 0.02 ? 220 : (360 + 60 * (hi === r ? (g - b) / range
    : hi === g ? (b - r) / range + 2 : (r - g) / range + 4)) % 360;
  const base = luminance(bg);
  const dark = base < 0.179;
  // Check actual rounded sRGB values. For mid-tones use whichever of black
  // and white offers more contrast if even the lightness limit is reached.
  function ink(h, saturation, lightness, target = 4.5) {
    let l = dark ? lightness : 1 - lightness;
    for (;;) {
      const hex = hslHex(h, saturation, l);
      const y = luminance(hex);
      if (l === 0 || l === 1 || (Math.max(base, y) + 0.05) / (Math.min(base, y) + 0.05) >= target)
        return hex;
      l = dark ? Math.min(1, l + 0.01) : Math.max(0, l - 0.01);
    }
  }
  // Keep ANSI names recognisable while nudging each hue toward the base
  // hue or one of its two triadic partners. Preserve black and white roles.
  const hues = [355, 139, 46, 218, 285, 184].map((h) =>
    h + 0.22 * (((hue - h + 420) % 120) - 60));
  const colors = [];
  for (const bright of [false, true]) {
    colors.push(dark && !bright ? hslHex(hue, 0.15, 0.22) : ink(hue, 0.18, bright ? 0.6 : 0.84));
    colors.push(...hues.map((h) => ink(h, bright ? 0.96 : 0.78, bright ? 0.8 : 0.68)));
    colors.push(dark ? ink(hue, 0.29, bright ? 0.97 : 0.84) : hslHex(hue, 0.2, bright ? 0.94 : 0.82));
  }
  return {
    fg: ink(hue, 0.38, 0.92, 9),
    accent: ink(hue + 18, 0.92, 0.72),
    cursor: ink(hue + 165, 0.93, 0.76),
    colors,
  };
}

// Only the local background layer is translucent. xterm and the browser
// viewer keep solid theme colors for cursor ink, reverse video and ANSI cells.
const imageRequests = new Map();
const overlaySwatches = {
  Red: '#ff394d', Orange: '#ff8526', Gold: '#ffcb29', Green: '#20da73',
  Teal: '#00d4cf', Blue: '#2684ff', Violet: '#984dff', Pink: '#ff49b8',
};

function overlayColor(p) {
  return p.overlayColor ?? p.accent;
}

function receiveBackground({ key, data }) {
  const listeners = imageRequests.get(key);
  if (!listeners) return;
  imageRequests.delete(key);
  for (const display of listeners) display(data);
  if (!data) toast('Background image unavailable. Choose the image again in Profiles.');
}
function paintBackground(el, p, uploads = {}) {
  el.style.backgroundColor = p.bg;
  el.style.opacity = platform === 'windows' ? 1 : (p.opacity ?? 100) / 100;
  el.style.setProperty('--brightness', (p.brightness ?? 35) + '%');
  // A profile can change tint without changing the shared wallpaper ID.
  const strength = Math.min(100, Math.max(0, p.overlayStrength ?? 0));
  const alpha = Math.round(255 * strength / 100).toString(16).padStart(2, '0');
  el.style.setProperty('--wallpaper-tint', overlayColor(p) + alpha);
  const key = p.image || '';
  if (el.dataset.image === key) return;
  el.dataset.image = key;
  delete el.dataset.wallpaperReady;
  el.style.removeProperty('--wallpaper');
  if (!key) return;
  function display(data) {
    if (el.dataset.image !== key) return;
    if (data) {
      el.style.setProperty('--wallpaper', 'url("data:image/jpeg;base64,' + data + '")');
      el.dataset.wallpaperReady = '';
    } else delete el.dataset.image;
  }
  if (uploads[key]) return display(uploads[key]);
  const listeners = imageRequests.get(key);
  if (listeners) listeners.push(display);
  else {
    imageRequests.set(key, [display]);
    post('background', { key });
  }
}

let wallpaperRequest = 0;
let wallpaperPicked;
function receiveWallpaper(m) {
  if (m.request !== wallpaperRequest) return;
  const callback = wallpaperPicked;
  wallpaperPicked = null;
  callback?.(m.data);
}
