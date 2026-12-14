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
        classList: {
          toggle(key, enabled) {
            this[key] = enabled;
          },
        },
        setAttribute(name, value) {
          this[name] = value;
        },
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
  env.receive({
    event: 'data',
    data: Buffer.from('hello\x1b[32m world\x1b[0m').toString('base64'),
  });
  await new Promise((resolve) => run('term').write('', resolve));
  assert.equal(run('term.buffer.active.getLine(0).translateToString(true)'), 'hello world');
  assert.match(run('serial.serialize({scrollback:0})'), /hello/);
  assert(sent.some((m) => m.op === 'ack'));
  const updates = [];
  env.updates = updates;
  run(
    "remote = {linked: true, active:true, label:'Work · Build', email:'alice@example.com', status:'Device connected', rename(){}, resize(){}, appearance: value => updates.push(remoteAppearance(value))}",
  );
  layout.settings = run('defaults()');
  layout.settings.profiles[1].size = 17;
  layout.settings.profiles[1].font = 'Monaco';
  layout.settings.profiles[1].shape = 'underline';
  Object.assign(layout.settings.profiles[1], { smoothing: 'none', weight: 500, spacing: 2 });
  Object.assign(layout.tabs[1], { linked: true, viewer: true, email: 'alice@example.com' });
  env.receive(layout);
  assert.equal(run('term.options.fontSize'), 17);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].fontSize, 17);
  assert.match(updates[0].fontFamily, /Monaco/);
  assert.equal(updates[0].lineHeight, 1.21);
  assert.equal(updates[0].cursorStyle, 'underline');
  assert.equal(updates[0].cursorBlink, true);
  assert.equal(updates[0].accent, layout.settings.profiles[1].accent);
  assert.equal(updates[0].theme.background, '#0b2021');
  assert.equal(run('term.options.fontWeight'), 500);
  assert.equal(run('term.options.letterSpacing'), 2);
  assert.equal(el('screen').style.webkitFontSmoothing, 'none');
  assert.equal(updates[0].smoothing, 'none');
  assert.equal(el('link').classList.live, false);
  assert.match(el('tabs').innerHTML, /tab-profile.*tab-link live viewing.*alice@example.com/);
  layout.windows[0].share = {
    host: 9,
    linked: true,
    active: true,
    email: 'owner@example.com',
    status: 'Device connected',
    selected: 1,
    stream: 4,
  };
  env.receive(layout);
  await new Promise((resolve) => run('term').write('', resolve));
  const frame = sent.find((m) => m.op === 'shareFrame' && m.frame.type === 'screen');
  assert.equal(frame.host, 9);
  assert.equal(frame.stream, 4);
  assert.match(frame.frame.screen, /hello/);
  assert.equal(frame.frame.appearance.smoothing, 'none');
  assert.equal(el('link').classList.live, true);
  assert.equal(el('link').classList.viewing, true);
  assert.match(el('link').title, /Device connected · owner@example.com · Build/);
  assert.match(el('link').innerHTML, /owner@example.com/);
  run("action('larger')");
  assert.equal(updates.at(-1).fontSize, 18);
  run("action('reset')");
  assert.equal(updates.at(-1).fontSize, 17);
  delete layout.windows[0].share;
  run('remote=null');
  env.receive(layout);
  const framesBefore = sent.filter((m) => m.op === 'shareFrame').length;
  env.receive({ event: 'data', data: btoa('local only') });
  await new Promise((resolve) => run('term').write('', resolve));
  assert.equal(sent.filter((m) => m.op === 'shareFrame').length, framesBefore);
  assert.equal(el('link').classList.live, false);
  assert.doesNotMatch(el('link').innerHTML, /alice@example.com/);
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
  assert.match(el('tabs').innerHTML, /--tab-bg:#0b2021.*--tab-bg:#13151d/);
  assert.match(el('profile').innerHTML, /Mixed/);
  run('term.dispose()');
});

test('pairing survives transient failures, confirms email and synchronizes encrypted renames', async () => {
  const channel = require('../Resources/channel.js');
  const { webcrypto } = require('node:crypto');
  const calls = [],
    posts = [],
    frames = [],
    timeouts = new Map(),
    els = {};
  let host,
    approved = false,
    failures = 6,
    interval,
    now = 1000000;
  const el = (id) => (els[id] ??= {});
  const native = async (m) => {
    calls.push(m);
    if (m.phase === 'connect') {
      if (failures-- > 0) throw Error('Network error -1009');
      if (!approved) return { pending: true };
      return {
        email: 'test@example.com',
        protocol: 'ticket',
        relay: 'wss://relay.example.com',
        expires: now + 3600000,
      };
    }
    return { ok: true };
  };
  const env = vm.createContext({
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: webcrypto,
    win: { name: 'Work' },
    tab: { name: 'A' },
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    title: (t) => t.name,
    remote: null,
    openPanel: 'link',
    ended: false,
    $: el,
    esc: (s) => s,
    boot() {},
    renderLink() {},
    post: (op, data) => posts.push({ op, ...data }),
    show(html, kind) {
      env.openPanel = kind;
      el('panel').html = html;
    },
    hide() {
      env.openPanel = '';
    },
    toast() {},
    setTimeout: (fn, ms) => {
      timeouts.set(fn, ms);
      return fn;
    },
    clearTimeout: (fn) => timeouts.delete(fn),
    setInterval: (fn) => {
      interval = fn;
    },
    clearInterval() {},
    term: { write: (text, fn) => fn() },
    serial: { serialize: () => '' },
    size: () => ({ cols: 80, rows: 25 }),
    profile: { accent: '#ffef77' },
    terminalOptions: () => ({ theme: { background: '#101113' }, fontSize: 14 }),
    window: { webkit: { messageHandlers: { prismPair: { postMessage: native } } } },
    PrismChannel: {
      ...channel,
      connect(options) {
        host = options;
        return { send: (m) => frames.push(m), stop() {} };
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../Resources/link.js'), 'utf8'), env);
  const start = () => env.beginLink(new URL('https://app.terminalprism.com/'), false);
  const tick = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    const [fn, delay] = [...timeouts].sort((a, b) => a[1] - b[1])[0];
    timeouts.delete(fn);
    now += delay;
    await fn();
  };
  await Promise.all([start(), start()]);
  el('share').onclick();
  assert.equal(posts.filter((m) => m.op === 'browser').length, 1);
  const params = new URLSearchParams(new URL(posts[0].url).hash.slice(1));
  assert.equal(+params.get('deadline') - now, 300000);
  assert.equal(params.get('room'), calls[0].room);
  assert.equal(
    params.get('enable'),
    require('node:crypto').createHash('sha256').update(calls[0].proof).digest('base64url'),
  );
  assert(!JSON.stringify(calls).includes(params.get('secret')));
  for (let n = 0; n < 7; n++) await tick();
  assert(!posts.some((m) => m.op === 'linked'));
  assert.equal(env.remote.status, 'Waiting for approval');
  approved = true;
  await tick();
  assert.equal(env.remote.email, 'test@example.com');
  assert.equal(env.openPanel, '');
  assert.equal(env.remote.linked, true);
  assert.equal(calls[0].heartbeat, '1');
  assert(posts.some((m) => m.op === 'linked' && m.value));
  host.onReady();
  assert(calls.some((m) => m.phase === 'ready' && m.heartbeat === '1'));
  host.onVerified();
  assert.equal(env.openPanel, '');
  assert.equal(env.remote.active, true);
  assert.equal(frames[0].label, 'Work · A');
  assert.equal(frames[0].appearance.fontSize, 14);
  assert.equal(frames[0].appearance.accent, '#ffef77');
  assert.equal(frames[0].theme, frames[0].appearance.theme);
  env.remote.appearance({ fontSize: 20, theme: { background: '#222' } });
  assert.equal(frames.at(-1).type, 'appearance');
  assert.equal(frames.at(-1).appearance.fontSize, 20);
  assert.equal(frames.at(-1).appearance.accent, '#ffef77');
  env.linkPanel();
  assert.equal(el('linkAccount').textContent, 'Linked to test@example.com');
  assert.equal(el('viewerControls').hidden, false);
  env.tab.name = 'New name';
  env.remote.rename();
  assert.equal(frames.at(-1).label, 'Work · New name');
  assert.equal(el('linkName').textContent, 'Work · New name');
  assert.equal(env.openPanel, 'link');
  for (let i = 0; i < 50 && !calls.some((m) => m.phase === 'label'); i++)
    await new Promise((resolve) => setTimeout(resolve, 2));
  await tick();
  const packet = calls.filter((m) => m.phase === 'label').at(-1);
  assert.equal(
    await channel.openLabel(params.get('secret'), params.get('room'), packet.sealed),
    'Work · New name',
  );
  assert(!JSON.stringify(calls).includes('New name'));
  assert(calls.every((m) => m.room === params.get('room')));
  env.remote.stop();
  approved = false;
  await start();
  now += 300001;
  interval();
  assert.equal(env.remote, null);
  assert.equal(calls.at(-1).action, 'disable');
});

test('font list renders each installed family, filters and copies only confirmed typography to the draft', () => {
  const fields = new Map(),
    posts = [];
  function node() {
    return {
      value: '',
      style: {},
      children: [],
      lastElementChild: { style: {} },
      setAttribute() {},
      focus() {},
      showModal() {},
      remove() {},
      close() {
        this.onclose?.();
      },
      append(el) {
        this.children.push(el);
      },
      replaceChildren() {
        this.children = [];
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
    };
  }
  const el = (id) => {
    if (!fields.has(id)) fields.set(id, node());
    return fields.get(id);
  };
  const panel = node();
  const env = vm.createContext({
    structuredClone,
    platform: 'mac',
    state: { tabs: {} },
    panel,
    fonts: ['Menlo', 'Monaco', 'Fira Code'],
    document: { createElement: () => ({ ...node(), querySelector: () => node() }) },
    $: el,
    esc: String,
    icon: () => '',
    dot: () => '',
    show() {},
    hide() {},
    toast() {},
    post: (op, data) => posts.push({ op, ...data }),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../Resources/profiles.js'), 'utf8'), env);
  env.config = env.defaults();
  const before = structuredClone(env.config.profiles);
  env.editor('work');
  el('browseFonts').onclick();
  assert.equal(el('fontList').children.length, 3);
  for (const [i, row] of el('fontList').children.entries())
    assert(row.lastElementChild.style.fontFamily.startsWith(JSON.stringify(env.fonts[i])));
  el('filterFonts').value = 'FIRA';
  el('filterFonts').oninput();
  assert.equal(el('fontList').children.length, 1);
  el('fontList').children[0].onclick();
  assert.match(el('preview').style.fontFamily, /Fira Code/);
  el('size').oninput({ target: { type: 'number', min: 8, max: 48, value: '19' } });
  el('smoothing').oninput({ target: { value: 'none' } });
  assert.equal(el('preview').style.webkitFontSmoothing, 'none');
  el('allFonts').onclick();
  assert.match(panel.children.at(-1).innerHTML, /Apply to all 5 profiles/);
  el('typeCancel').onclick();
  assert.equal(posts.length, 0);
  el('allFonts').onclick();
  const dialog = panel.children.at(-1);
  assert.match(dialog.innerHTML, /value="size" checked/);
  assert.doesNotMatch(dialog.innerHTML, /value="weight" checked/);
  dialog.querySelectorAll = () => [{ value: 'size' }, { value: 'smoothing' }];
  el('typeApply').onclick();
  assert.equal(posts.length, 0);
  assert.deepEqual(structuredClone(env.config.profiles), before);
  el('save').onclick();
  const expected = before.map((p) => ({ ...p, size: 19, smoothing: 'none' }));
  expected[1].font = 'Fira Code';
  assert.deepEqual(structuredClone(posts[0].settings.profiles), expected);
});
