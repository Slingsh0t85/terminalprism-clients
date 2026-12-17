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
        style: { setProperty() {}, removeProperty() {} },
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
        querySelectorAll() {
          return [];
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
  run('Terminal.prototype.open=function(){this._core.textarea={}};Terminal.prototype.focus=function(){}');
  env.receive({ event: 'init', id: 1, platform: 'mac', fonts: ['Raanana', 'Menlo', 'Monaco'] });
  const layout = {
    event: 'layout',
    tabs: { 1: { id: 1, title: 'zsh', name: '', profile: 'work' } },
    windows: [{ id: 2, active: 1, name: 'Build', tabs: [1] }],
    focus: 1,
  };
  const frames = [];
  const immediateFrame = env.requestAnimationFrame;
  env.requestAnimationFrame = (cb) => frames.push(cb);
  const paintCount = () => sent.filter((m) => m.op === 'firstPaint').length;
  env.receive(layout);
  assert(sent.some((m) => m.op === 'ready'));
  assert.equal(paintCount(), 0);
  frames.splice(0).forEach((cb) => cb());
  assert.equal(paintCount(), 0);
  frames.splice(0).forEach((cb) => cb());
  assert.equal(paintCount(), 1);
  env.requestAnimationFrame = immediateFrame;
  env.receive(layout);
  assert.equal(paintCount(), 1);
  assert.equal(run('term.options.mouseEventsRequireAlt'), true);
  assert.equal(run('canPasteImage()'), true);
  // tmux mouse reporting and bracketed paste in an alternate-screen app.
  const write = (s) => new Promise((resolve) => run('term').write(s, resolve));
  await write('\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2004h');
  const image = { event: 'imagePath', path: '/tmp/prism-123/image.png' };
  env.receive(image);
  assert.equal(sent.at(-1).op, 'input');
  assert.equal(atob(sent.at(-1).text), '\x1b[200~' + image.path + '\x1b[201~');
  // This harness has no DOM selection service. Simulate a selection from xterm.
  run("Object.assign(term, {hasSelection: () => true, getSelection: () => 'Claude response'})");
  assert.equal(run('copyTerminalSelection()'), true);
  assert.deepEqual({ ...sent.at(-1) }, { op: 'copy', id: 1, text: 'Claude response' });
  const count = sent.length;
  el('overlay').hidden = false;
  assert.equal(run('copyTerminalSelection()'), false);
  env.receive(image);
  el('overlay').hidden = true;
  layout.windows[0].active = 3;
  assert.equal(run('copyTerminalSelection()'), false);
  env.receive(image);
  assert.equal(sent.length, count);
  layout.windows[0].active = 1;
  run('delete term.hasSelection; delete term.getSelection');
  await write('\x1b[?2004l\x1b[?1006l\x1b[?1002l\x1b[?1049l');
  assert.equal(el('space').textContent, 'Build');
  assert.equal(run('term.options.theme.background'), '#0b2021');
  const saved = run('defaults()');
  saved.profiles[1].font = 'Raanana';
  env.receive({ ...layout, settings: saved });
  assert.match(run('term.options.fontFamily'), /^"Menlo"/);
  assert.equal(saved.profiles[1].font, 'Raanana');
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
    control: true,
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
  const original = run('size()');
  const resize = { event: 'shareResize', stream: 4, host: 9, cols: 57, rows: 12, claim: true };
  env.receive({ ...resize, stream: 3 });
  assert.deepEqual(run('size()'), original);
  env.receive(resize);
  assert.equal(run('term.cols'), 57);
  assert.equal(sent.at(-1).frame.type, 'size');
  // Shrinking the desktop must not resize a browser-owned PTY. A local
  // takeover should use the new desktop dimensions immediately.
  run("Object.defineProperty(term, 'dimensions', {configurable:true, value:{css:{cell:{width:10,height:20}}}})");
  Object.assign(el('screen'), { clientWidth: 494, clientHeight: 200 });
  const beforeShrink = sent.length;
  run('fit()');
  assert.deepEqual({ ...run('size()') }, { cols: 57, rows: 12 });
  assert.equal(sent.length, beforeShrink);
  el('screen').onpointerdown();
  assert.deepEqual({ ...run('size()') }, { cols: 48, rows: 10 });
  Object.assign(el('screen'), { clientWidth: 14 + original.cols * 10, clientHeight: original.rows * 20 });
  run('fit(); delete term.dimensions');
  assert.deepEqual(run('size()'), original);
  assert(sent.some((m) => m.op === 'shareFrame' && m.frame.type === 'follow'));
  env.receive({ ...resize, claim: false });
  assert.deepEqual(run('size()'), original);
  env.receive(resize);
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
  assert.deepEqual(run('size()'), original);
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
  layout.tabs[3] = { id: 3, title: 'other', name: '', profile: 'slate' };
  const current = { dataset: { tab: '1' } };
  const background = { dataset: { tab: '3' } };
  el('tabs').children = [current, background];
  env.receive(layout);
  const middle = { button: 1, preventDefault() { this.prevented = true; } };
  const before = sent.length;
  for (const button of [0, 2]) {
    background.onmousedown({ button });
    background.onmouseup({ button });
  }
  background.onmousedown(middle);
  assert.equal(middle.prevented, true);
  background.onmouseleave();
  current.onmouseup(middle);
  background.onmouseup(middle);
  assert.equal(el('overlay').hidden, true);
  assert.equal(sent.length, before);

  background.onmousedown(middle);
  background.onmouseup(middle);
  assert.deepEqual(sent.slice(before).map((m) => [m.op, m.id]), [['close', 3]]);
  current.onmousedown(middle);
  current.onmouseup(middle);
  assert.match(el('overlay').innerHTML, /Close linked tab\?/);
  assert.equal(sent.length, before + 1);
  el('yes').onclick();
  assert.equal(sent.at(-1).op, 'close');
  assert.equal(sent.at(-1).id, 1);

  layout.windows[0].active = 3;
  env.receive(layout);
  assert.equal(run('term.options.fontSize'), 17);
  assert.match(el('tabs').innerHTML, /--tab-bg:#0b2021.*--tab-bg:#13151d/);
  assert.match(el('profile').innerHTML, /Mixed/);
  // Output and typing should only follow when already at the bottom.
  const term = run('term');
  const output = async (text) => {
    env.receive({ event: 'data', data: btoa(text) });
    await new Promise((resolve) => term.write('', resolve));
  };
  await output(Array.from({ length: 100 }, (_, i) => 'item ' + i + '\r\n').join(''));
  const normal = term.buffer.normal;
  assert(normal.baseY > 0);
  assert.equal(normal.viewportY, normal.baseY);
  term.scrollLines(-14);
  const position = normal.viewportY;
  const line = normal.getLine(position).translateToString();
  term.input('typing', true);
  await output('response\r\n'.repeat(60));
  assert.equal(normal.viewportY, position);
  assert.equal(normal.getLine(normal.viewportY).translateToString(), line);
  await output('\x1b[?1049hfull screen\r\n');
  assert.equal(term.buffer.active.type, 'alternate');
  await output('\x1b[?1049l');
  assert.equal(normal.viewportY, position);
  term.scrollToBottom();
  await output('response\r\n'.repeat(100));
  assert.equal(normal.viewportY, normal.baseY);
  term.resize(54, 14);
  await output('response\r\n'.repeat(20));
  assert.equal(normal.viewportY, normal.baseY);
  // A scroll between enqueuing a write and parsing it wins.
  const writing = output('response\r\n'.repeat(40));
  term.scrollLines(-9);
  const paused = normal.viewportY;
  await writing;
  assert.equal(normal.viewportY, paused);
  run('term.dispose()');
});

test('only a double-click on empty title bar space toggles window size', () => {
  const elements = {}, listeners = {}, sent = [];
  const el = (id) => (elements[id] ??= {});
  const env = vm.createContext({
    document: {
      getElementById: el,
      addEventListener(type, fn) { listeners[type] = fn; },
    },
    window: {},
    send: (msg) => sent.push(msg.op),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../Resources/app.js'), 'utf8'), env);
  vm.runInContext('connect(send)', env);
  const mouse = (screenX, kind = '#space', button = 0, detail = 1) => ({
    screenX, screenY: 20, button, buttons: 1, detail,
    target: {
      closest(selector) {
        if (selector === '#bar') return el('bar');
        return selector.split(', ').includes(kind) ? { dataset: { tab: '1' } } : null;
      },
    },
  });
  for (const platform of ['mac', 'linux', 'windows']) {
    vm.runInContext(`platform = '${platform}'`, env);
    const down = el('bar').onmousedown;
    sent.length = 0;
    down(mouse(100));
    listeners.mouseup(mouse(102));
    assert.deepEqual(sent, platform === 'mac' ? ['drag'] : []);
    sent.length = 0;
    const second = mouse(102, '#space', 0, 2);
    down(second);
    listeners.mouseup(second);
    assert.deepEqual(sent, platform === 'mac' ? ['drag', 'zoom'] : ['zoom']);
    sent.length = 0;
    down(second);
    listeners.mousemove(mouse(125));
    listeners.mouseup(second);
    assert.deepEqual(sent, ['drag']);
    for (const event of [mouse(100, '.tab', 0, 2), mouse(100, 'button', 0, 2),
      mouse(100, '#space', 2, 2), mouse(100, '#space', 0, 3)]) {
      down(event);
      listeners.mouseup(event);
      down(mouse(100));
      listeners.mouseup(event);
    }
    assert(!sent.includes('zoom'));
  }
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
        return { send: (m) => frames.push(m), acceptPin: async (p) => p === 'valid', stop() {} };
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../Resources/link.js'), 'utf8'), env);
  const start = () => env.beginLink(new URL('https://app.terminalprism.com/'), false, '', null, null, 'Test09');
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
  assert.equal(env.remote.active, false);
  assert.equal(frames.shift().type, 'pin');
  await host.onMessage({ type: 'pin', proof: 'valid' });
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

test('font list previews installed terminal fonts, filters and copies only confirmed typography to the draft', () => {
  const fields = new Map(),
    posts = [];
  function node() {
    return {
      value: '',
      style: { setProperty() {}, removeProperty() {} }, dataset: {},
      children: [],
      lastElementChild: { style: {} },
      setAttribute() {},
      focus() {},
      select() {},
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
    crypto: require('node:crypto').webcrypto,
    state: { tabs: {} },
    panel,
    fonts: ['Menlo', 'Monaco', 'PT Mono'],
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
  env.window = env;
  for (const file of ['terminal-font.js', 'theme.js', 'profiles.js'])
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../Resources', file), 'utf8'), env);
  env.config = env.defaults();
  env.config.profiles[0].font = 'Raanana';
  const before = structuredClone(env.config.profiles);
  env.editor('work');
  assert.match(el('preview').innerHTML, /0123456789/);
  el('browseFonts').onclick();
  assert.equal(el('fontList').children.length, 3);
  for (const [i, row] of el('fontList').children.entries())
    assert(row.lastElementChild.style.fontFamily.startsWith(JSON.stringify(env.fonts[i])));
  el('filterFonts').value = 'PT MO';
  el('filterFonts').oninput();
  assert.equal(el('fontList').children.length, 1);
  el('fontList').children[0].onclick();
  assert.match(el('preview').style.fontFamily, /PT Mono/);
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
  expected[0].font = 'Menlo';
  expected[1].font = 'PT Mono';
  assert.deepEqual(structuredClone(posts[0].settings.profiles), expected);
  let closed = 0;
  env.hide = () => closed++;
  env.editor('work');
  el('clone').onclick();
  el('chooseImage').onclick();
  const request = posts.at(-1).request;
  assert.equal(el('apply').disabled, true);
  env.receiveWallpaper({ request, data: 'localJPEG' });
  assert.equal(el('apply').disabled, false);
  assert.equal(el('overlayValue').textContent, '0%');
  el('overlayColor').oninput({ target: { value: '#2684ff' } });
  assert.equal(el('overlayValue').textContent, '35%');
  el('overlayStrength').oninput({ target: { value: '45' } });
  el('brightness').oninput({ target: { value: '28' } });
  el('opacity').oninput({ target: { value: '90' } });
  el('clone').onclick();
  el('overlayColor').oninput({ target: { value: '#00d4cf' } });
  el('apply').onclick();
  const saved = structuredClone(posts.at(-1));
  assert.equal(saved.op, 'save');
  assert.equal(saved.keepOpen, true);
  assert.equal(closed, 0);
  const [copy, teal] = saved.settings.profiles.slice(-2);
  assert.equal(copy.overlayColor, '#2684ff');
  assert.equal(teal.overlayColor, '#00d4cf');
  assert.equal(teal.image, copy.image);
  assert.equal(teal.overlayStrength, 45);
  assert.equal(teal.brightness, 28);
  assert.equal(teal.opacity, 90);
  assert.equal(Object.keys(saved.images).length, 1);
  assert.equal(copy.name, 'Work copy');
  assert.notEqual(copy.id, before[1].id);
  assert.equal(saved.settings.default, 'slate');
  assert.equal(copy.brightness, 28);
  assert.equal(copy.opacity, 90);
  assert.equal(saved.images[copy.image], 'localJPEG');
  assert(!JSON.stringify(saved.settings).includes('localJPEG'));
  assert.deepEqual(structuredClone(saved.settings.profiles[1]), before[1]);
  assert.deepEqual(structuredClone(copy.colors), before[1].colors);
  assert.equal(copy.font, before[1].font);
  env.config = saved.settings;
  el('brightness').oninput({ target: { value: '51' } });
  assert.equal(teal.brightness, 28);
  el('apply').onclick();
  assert.equal(posts.at(-1).settings.profiles.at(-1).brightness, 51);
  assert.equal(Object.keys(posts.at(-1).images).length, 0);
  assert.equal(closed, 0);
  el('save').onclick();
  assert.equal(posts.at(-1).keepOpen, false);
  assert.equal(closed, 1);
});

test('wallpaper tint switches on the same image and never covers the fallback background', () => {
  const requests = [];
  const env = vm.createContext({ platform: 'mac', post: (op) => requests.push(op), toast() {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../Resources/theme.js'), 'utf8'), env);
  const el = {
    dataset: {},
    style: {
      setProperty(key, value) { this[key] = value; },
      removeProperty(key) { delete this[key]; },
    },
  };
  const p = { bg: '#112233', accent: '#bbffaa', image: 'logo', brightness: 35, opacity: 90 };
  env.paintBackground(el, p);
  assert.equal(el.style['--wallpaper-tint'], '#bbffaa00');
  assert.equal(el.dataset.wallpaperReady, undefined);
  env.receiveBackground({ key: 'logo', data: 'localJPEG' });
  assert.equal(el.dataset.wallpaperReady, '');
  for (const overlayColor of ['#2684ff', '#00d4cf']) {
    env.paintBackground(el, { ...p, overlayColor, overlayStrength: 40 });
    assert.equal(el.style['--wallpaper-tint'], overlayColor + '66');
    assert.equal(el.style['--brightness'], '35%');
    assert.equal(el.style.opacity, 0.9);
  }
  assert.deepEqual(requests, ['background']);
  env.paintBackground(el, { ...p, image: '', overlayColor: '#2684ff', overlayStrength: 40 });
  assert.equal(el.dataset.wallpaperReady, undefined);
  assert.equal(el.style['--wallpaper'], undefined);
  assert.equal(el.style.backgroundColor, p.bg);
});

test('generated palettes keep readable primary and ANSI colors across background hues', () => {
  const { themeSeeds, luminance, matchedColors } = vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../Resources/theme.js'), 'utf8') +
      '\n({themeSeeds, luminance, matchedColors})',
  );
  assert.equal(Object.keys(themeSeeds).length, 20);
  for (const bg of [...Object.values(themeSeeds), '#000000', '#ffffff', '#787878', '#673ada', '#cc00ee']) {
    const p = matchedColors(bg);
    assert.equal(p.colors.length, 16);
    const l = luminance(bg);
    for (const c of [p.fg, p.accent, p.cursor, ...p.colors.slice(1, 7), ...p.colors.slice(9, 15)]) {
      assert.match(c, /^#[0-9a-f]{6}$/);
      const y = luminance(c);
      assert((Math.max(y, l) + 0.05) / (Math.min(y, l) + 0.05) >= 4.5, bg + ' ' + c);
    }
  }
});

test('terminal families must be installed and vetted, including legacy and missing font fallback', () => {
  const font = vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../Resources/terminal-font.js'), 'utf8') + '\nPrismFont',
  );
  const vetted = ['Menlo', 'Monaco', 'Andale Mono', 'Courier New', 'PT Mono'];
  const installed = ['Arial', 'Raanana', 'Courier', 'Verdana', ...vetted, 'Other Mono'];
  assert.deepEqual([...font.choices(installed, 'mac')], vetted);
  assert.deepEqual([...font.choices(['Raanana', 'Monaco'], 'mac')], ['Monaco']);
  assert.deepEqual([...font.choices([], 'mac')], ['monospace']);
  assert.equal(font.choices(['Courier New', 'Consolas'], 'windows')[0], 'Consolas');
  assert.equal(font.choices(['DejaVu Sans Mono'], 'linux')[0], 'DejaVu Sans Mono');
  for (const name of vetted) assert.ok(font.family(name).startsWith(JSON.stringify(name)));
  for (const invalid of [null, 'Raanana', 'Arial', 'Menlo, serif', 'Unknown Mono'])
    assert.equal(font.family(invalid), font.family('Menlo'));
});
