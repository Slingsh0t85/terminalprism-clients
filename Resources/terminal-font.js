'use strict';
// Shared with the web viewer. Only use tested names, even for old profiles
// and older hosts that accept arbitrary font stacks.
const PrismFont = (() => {
  const tested = ['Menlo', 'Monaco', 'Andale Mono', 'Courier New', 'PT Mono'];
  const defaults = ['Menlo', 'Consolas', 'DejaVu Sans Mono'];
  function choices(installed, platform) {
    const preferred = platform === 'mac' ? 'Menlo' : platform === 'windows' ? 'Consolas' : 'DejaVu Sans Mono';
    const available = new Set(installed);
    const list = [...new Set([preferred, ...tested])].filter((name) => available.has(name));
    return list.length ? list : ['monospace'];
  }
  function family(name) {
    const stack = tested.includes(name) || defaults.includes(name) ? [name, ...defaults] : defaults;
    return [...new Set(stack)].map((font) => JSON.stringify(font)).join(', ') + ', monospace';
  }
  // xterm rounds the entire CSS canvas before dividing by the previous
  // column count. Use its unrounded advance to prevent one-column drift.
  function cell(view) {
    const dimensions = view.dimensions;
    const device = dimensions?.device?.cell;
    if (!device) return dimensions?.css.cell;
    const ratio = window.devicePixelRatio || 1;
    return { width: device.width / ratio, height: device.height / ratio };
  }
  return { choices, family, cell };
})();
