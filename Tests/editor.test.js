// Exercise the actual editor in an isolated script context, with a small
// form-only DOM and a simulated native bridge. Never start an SSH process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '..', 'Resources', 'workspaces.js'), 'utf8');

function editor() {
  const calls = [],
    errors = [];
  let fields, buttons;
  const find = (selector) =>
    buttons.filter((b) => {
      if (selector === '.chosen') return b.chosen;
      const [, key, value] = selector.match(/^\[data-(\w+)(?:="(\d+)")?\]$/);
      return key in b.dataset && (value === undefined || b.dataset[key] === value);
    });
  function show(html) {
    fields = {};
    buttons = [];
    for (const [, attributes] of html.matchAll(/<(?:button|input|select|p)\b([^>]*)>/g)) {
      const attr = (name) => attributes.match(new RegExp(name + '="([^"]*)"'))?.[1];
      const element = {
        value: attr('value') || '',
        checked: /\bchecked\b/.test(attributes),
        disabled: /\bdisabled\b/.test(attributes),
        chosen: /\bchosen\b/.test(attributes),
        dataset: Object.fromEntries(
          [...attributes.matchAll(/data-(\w+)="(\d+)"/g)].map((m) => [m[1], m[2]]),
        ),
        focus() {},
        select() {},
        scrollIntoView() {},
        querySelector() {
          return { style: {} };
        },
        click() {
          assert(!this.disabled);
          this.onclick();
        },
      };
      if (attr('id')) fields[attr('id')] = element;
      if (Object.keys(element.dataset).length) buttons.push(element);
    }
    return { querySelectorAll: find, querySelector: (sel) => find(sel)[0] };
  }
  const env = vm.createContext({
    URL,
    TextEncoder,
    structuredClone,
    crypto: require('node:crypto').webcrypto,
    panel: {},
    platform: 'mac',
    config: {
      default: 'slate',
      profiles: [
        { id: 'slate', name: 'Default' },
        { id: 'work', name: 'Work' },
      ],
    },
    profile: { id: 'slate' },
    getProfile: (key) => ({ id: key }),
    esc: (s) => String(s ?? ''),
    icon: () => '',
    dot: () => '',
    $: (key) => fields[key],
    show,
    ask: (title, body, verb, accept) => accept(),
    toast: (msg) => errors.push(msg),
    saveWorkspaceSettings: (settings, launch = '') => {
      env.config = structuredClone(settings);
      calls.push(['save', launch]);
    },
    post: (op) => calls.push([op]),
    launchWorkspace: (key) => calls.push(['launch', key]),
  });
  vm.runInContext(source, env);
  const click = (key) => fields[key].click();
  const set = (key, value) => {
    const input = fields[key];
    if (typeof value === 'boolean') input.checked = value;
    else input.value = value;
    (input.oninput || input.onchange)?.({ target: input });
  };
  const choose = (key, index) => find('[data-' + key + ']')[index].click();
  return { env, calls, errors, click, set, choose };
}

test('SSH pair prepares two windows or tabs with a shared destination and explicit startup', () => {
  for (const layout of ['tile', 'tabs']) {
    const { env, calls, click, set, choose } = editor();
    env.workspaces();
    click('ws-pair');
    set('pair-host', 'dev@work-server');
    set('pair-a', 'development');
    set('pair-b', 'monitoring');
    set('pair-create', true);
    set('pair-layout', layout);
    set('pair-profile', 'work');
    click('pair-next');
    assert.equal(calls.length, 0);
    assert.equal(env.$('ws-auto').checked, false);
    set('ws-auto', true);
    click('ws-launch');
    const [ws] = env.config.workspaces;
    assert.equal(ws.windows.length, layout === 'tile' ? 2 : 1);
    const tabs = ws.windows.flatMap((w) => w.tabs);
    assert.deepEqual(
      tabs.map((t) => t.session),
      ['development', 'monitoring'],
    );
    assert(
      tabs.every(
        (t) => t.kind === 'ssh' && t.profile === 'work' && t.create && t.host === 'dev@work-server',
      ),
    );
    assert(tabs[0].id && tabs[1].id && tabs[0].id !== tabs[1].id);
    assert.equal(env.config.startupWorkspace, ws.id);
    assert.deepEqual(calls, [['save', ws.id]]);
    env.workspaces();
    choose('launch', 0);
    assert.deepEqual(calls.at(-1), ['launch', ws.id]);
    choose('edit', 0);
    click('ws-delete');
    assert.equal(env.config.startupWorkspace, '');
    assert.equal(env.config.workspaces.length, 0);
  }
});

test('capture assigns fresh IDs, editing and reordering preserve tab identity and frames', () => {
  const { env, calls, click, set, choose } = editor();
  env.workspaces();
  click('ws-capture');
  assert.deepEqual(calls, [['captureWorkspace']]);
  const frame = { x: 8, y: 19, width: 820, height: 500 };
  env.editWorkspace({
    name: 'Snapshot',
    layout: 'saved',
    windows: [
      {
        name: 'Work',
        frame,
        active: 0,
        tabs: [{ id: 'previous', name: 'Terminal', kind: 'shell', profile: 'deleted' }],
      },
    ],
  });
  click('ws-save');
  const [first] = env.config.workspaces;
  const [original] = first.windows[0].tabs;
  assert(original.id && original.id !== 'previous');
  assert.equal(original.profile, 'slate');
  env.workspaces();
  choose('edit', 0);
  set('ws-tab', 'Renamed');
  click('ws-duplicate');
  set('ws-tab', 'Copy');
  click('ws-tab-up');
  click('ws-add-window');
  click('ws-window-up');
  click('ws-save');
  const [edited] = env.config.workspaces;
  assert.equal(edited.id, first.id);
  const w = edited.windows[1];
  assert.equal(w.active, 1);
  assert(w.id && w.id === first.windows[0].id && w.id !== edited.windows[0].id);
  assert.deepEqual(w.frame, frame);
  assert.equal(w.tabs[1].id, original.id);
  assert.equal(w.tabs[1].name, 'Renamed');
  assert.equal(w.tabs[0].name, 'Copy');
  assert.equal(new Set(edited.windows.flatMap((w) => w.tabs.map((t) => t.id))).size, 3);
  assert.equal(first.windows[0].tabs[0].name, 'Terminal');
});

test('invalid SSH settings and duplicate tmux names are rejected, commands require explicit selection', () => {
  const { env, calls, errors, click, set, choose } = editor();
  env.workspacePair();
  set('pair-a', 'a');
  set('pair-b', 'b');
  for (const bad of ['-oProxyCommand=oops', 'user@', 'host;cmd', '-host', 'a@b@c']) {
    set('pair-host', bad);
    click('pair-next');
    assert.match(errors.at(-1), /SSH/);
  }
  set('pair-host', 'dev@2001:db8::1');
  set('pair-b', 'bad;name');
  click('pair-next');
  assert.match(errors.at(-1), /tmux/);
  set('pair-b', 'a');
  click('pair-next');
  assert.match(errors.at(-1), /different/);
  assert.equal(calls.length, 0);
  click('pair-cancel');
  click('ws-new');
  set('ws-name', 'Tools');
  set('ws-kind', 'command');
  set('ws-command', 'first\nsecond');
  click('ws-save');
  assert.match(errors.at(-1), /single-line/);
  set('ws-command', 'echo hello');
  set('ws-kind', 'shell');
  choose('add', 0);
  set('ws-kind', 'tmux');
  set('ws-session', 'server');
  set('ws-active', true);
  click('ws-save');
  const [win] = env.config.workspaces[0].windows;
  assert.equal(win.active, 1);
  assert.equal(win.tabs[0].command, '');
  assert.equal(win.tabs[1].session, 'server');
  assert.equal(env.config.startupWorkspace, '');
  assert.deepEqual(calls, [['save', '']]);
});
