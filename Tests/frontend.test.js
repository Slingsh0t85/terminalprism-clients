// Run the browser scripts with the actual xterm parser. Replace the layout and
// native bridge only, so these tests work on build machines without a display.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  vm = require('node:vm'),
  path = require('node:path');
test('desktop boot, xterm parsing, shared profile changes, inherited launches, hidden tabs', async () => {
  const elements = new Map(),
    sent = [];
  function el(id) {
    if (!elements.has(id))
      elements.set(id, {
        style: { setProperty() {} },
        classList: { toggle() {} },
        hidden: true,
        querySelector() {
          return null;
        },
        children: [],
        dataset: {},
        replaceChildren() {},
        clientWidth: 800,
        clientHeight: 500,
      });
    return elements.get(id);
  }
  const env = vm.createContext({
    console,
    performance,
    setTimeout,
    clearTimeout,
    TextDecoder,
    TextEncoder,
    atob,
    btoa,
    setInterval,
    clearInterval,
    crypto: require('node:crypto').webcrypto,
    structuredClone,
    navigator: { platform: 'MacIntel', userAgent: 'WebKit' },
    requestAnimationFrame: (cb) => cb(),
    ResizeObserver: class {
      observe() {}
    },
    document: {
      getElementById: el,
      addEventListener() {},
      documentElement: el('html'),
      body: el('body'),
      fonts: { ready: Promise.resolve() },
    },
    webkit: { messageHandlers: { prism: { postMessage: (m) => sent.push(m) } } },
  });
  env.window = env;
  env.self = env;
  const run = (src) => vm.runInContext(src, env);
  const dir = path.join(__dirname, '..', 'Resources');
  for (const [, file] of fs
    .readFileSync(path.join(dir, 'index.html'), 'utf8')
    .matchAll(/<script src="([^"]+)"/g)) {
    vm.runInContext(fs.readFileSync(path.join(dir, file), 'utf8'), env, { filename: file });
  }
  run('Terminal.prototype.open=function(){};Terminal.prototype.focus=function(){}');
  env.receive({ event: 'init', id: 1, platform: 'mac', fonts: ['Menlo'] });
  const layout = {
    event: 'layout',
    tabs: { 1: { id: 1, title: 'zsh', name: '', profile: 'work' } },
    windows: [{ id: 2, active: 1, name: 'Build', tabs: [1] }],
    focus: 1,
  };
  env.receive(layout);
  assert(sent.some((m) => m.op === 'ready'));
  assert.equal(el('space').textContent, 'Build');
  assert.equal(run('term.options.theme.background'), '#0b2021');
  env.receive({ event: 'data', data: Buffer.from('hello\x1b[32m world\x1b[0m').toString('base64') });
  await new Promise((resolve) => run('term').write('', resolve));
  assert.equal(run('term.buffer.active.getLine(0).translateToString(true)'), 'hello world');
  assert.match(run('serial.serialize({scrollback:0})'), /hello/);
  assert(sent.some((m) => m.op === 'ack'));
  layout.settings = run('defaults()');
  layout.settings.profiles[1].size = 17;
  env.receive(layout);
  assert.equal(run('term.options.fontSize'), 17);
  el('add').onclick({});
  assert.equal(sent.at(-1).op, 'new');
  assert.equal(sent.at(-1).id, 1);
  el('add').onclick({ shiftKey: true });
  assert(sent.at(-1).window);
  layout.windows[0].tabs.push(3);
  layout.windows[0].active = 3;
  layout.tabs[3] = { id: 3, title: 'other', name: '', profile: 'slate' };
  env.receive(layout);
  assert.equal(run('term.options.fontSize'), 17);
  run('term.dispose()');
});
