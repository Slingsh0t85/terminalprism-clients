const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const cryptoChannel = require('../Resources/channel.js');

function harness() {
  const secrets = new Map(),
    posts = [],
    calls = [],
    sessions = [],
    timers = new Map();
  const spec = { id: 'tab-a', name: 'Build', kind: 'ssh', host: 'user@server', session: 'dev' };
  const tab = { name: 'Build', workspace: { id: 'work', tab: 'tab-a' } };
  const config = { workspaces: [{ id: 'work', windows: [{ tabs: [spec] }] }] };
  const now = Date.now();
  const auth = {
    persistent: true,
    email: 'alice@example.com',
    expires: now + 30 * 86400000,
    relay: 'wss://relay.example.com',
    protocol: 'test',
  };
  const vault = async ({ action, key, value }) => {
    assert.match(key, /^[a-f0-9]{64}$/);
    if (action === 'get') return secrets.get(key) || '';
    if (action === 'put') secrets.set(key, value);
    else if (action === 'delete') secrets.delete(key);
    else assert.fail();
    return 'ok';
  };
  const api = async (m) => {
    calls.push(m);
    if (auth.revoked) return { pending: true };
    if (m.phase === 'connect') return auth;
    return { ok: true };
  };
  const alerts = [];
  const context = vm.createContext({
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: webcrypto,
    tab,
    config,
    window: {
      webkit: {
        messageHandlers: { prismVault: { postMessage: vault }, prismPair: { postMessage: api } },
      },
    },
    PrismChannel: {
      ...cryptoChannel,
      connect(opts) {
        sessions.push(opts);
        return { stop: () => opts.onClose(), send() {} };
      },
    },
    openPanel: '',
    remote: null,
    ended: false,
    win: { name: 'Ops' },
    title: (t) => t.name,
    hide() {},
    show() {},
    boot() {},
    renderLink() {},
    toast: (m) => alerts.push(m),
    esc: (s) => s,
    $: () => ({}),
    post: (op, payload) => posts.push({ op, ...payload }),
    setTimeout(fn, ms) {
      timers.set(fn, ms);
      return fn;
    },
    clearTimeout(fn) {
      timers.delete(fn);
    },
    setInterval() {},
    clearInterval() {},
  });
  const run = (s) => vm.runInContext(s, context);
  for (const file of ['workspace-link.js', 'link.js'])
    run(fs.readFileSync(path.join(__dirname, '..', 'Resources', file), 'utf8'));
  const wait = async (check) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 2));
    assert(check(), alerts.join(' '));
  };
  const pair = async () => {
    await context.restoreWorkspaceLink();
    await run("beginLink(new URL('https://app.terminalprism.com/'),false,workspaceKey)");
  };
  return { secrets, posts, calls, sessions, context, auth, spec, wait, pair, timers, alerts };
}
test('workspace reconnects after restart without opening a browser, then forgets a revoked link', async () => {
  const { secrets, posts, calls, sessions, context, auth, spec, wait, pair, timers } = harness();
  await pair();
  await wait(() => sessions.length === 1);
  const invite = new URLSearchParams(
    new URL(posts.find((m) => m.op === 'browser').url).hash.slice(1),
  );
  assert.equal(invite.get('persistent'), '1');
  assert.equal(secrets.size, 1);
  const privateKey = invite.get('secret');
  assert(!JSON.stringify(context.config).includes(privateKey));
  assert(!JSON.stringify(calls).includes(privateKey));
  context.remote.suspend();
  assert(calls.some((m) => m.phase === 'offline'));
  assert(!calls.some((m) => m.action === 'disable'));
  assert.equal(secrets.size, 1);
  spec.name = context.tab.name = 'Renamed';
  await context.restoreWorkspaceLink();
  await wait(() => sessions.length === 2);
  assert.equal(posts.filter((m) => m.op === 'browser').length, 1);
  assert.equal(sessions[1].room, invite.get('room'));
  assert.equal(sessions[1].secret, privateKey);
  assert.equal(context.remote.email, auth.email);
  sessions[1].onReady();
  const heartbeat = () => [...timers.keys()].find((f) => timers.get(f) === 20000);
  await wait(heartbeat);
  auth.revoked = true;
  await heartbeat()();
  await wait(() => context.remote === null);
  assert.equal(secrets.size, 0);
});
test('different destination, command or stable ID cannot reuse an approved workspace link', async () => {
  const { spec, context, pair, wait, sessions } = harness();
  await pair();
  await wait(() => sessions.length);
  context.remote.suspend();
  for (const [field, value] of [
    ['id', 'tab-b'],
    ['host', 'bob@other'],
    ['session', 'prod'],
    ['kind', 'command'],
    ['command', 'date'],
    ['cwd', '/tmp'],
  ]) {
    const old = spec[field];
    spec[field] = value;
    await context.restoreWorkspaceLink();
    assert.equal(context.remote, null);
    spec[field] = old;
  }
  assert.equal(sessions.length, 1);
});
test('no persistent connection to an older server or after the account changes', async () => {
  for (const changed of [false, true]) {
    const { auth, context, pair, wait, secrets, sessions, calls } = harness();
    if (!changed) delete auth.persistent;
    await pair();
    if (changed) {
      await wait(() => sessions.length);
      context.remote.suspend();
      auth.email = 'different@example.com';
      await context.restoreWorkspaceLink();
    }
    await wait(() => context.remote === null);
    assert.equal(secrets.size, 0);
    assert(calls.some((m) => m.action === 'disable'));
    assert.equal(sessions.length, Number(changed));
  }
});
