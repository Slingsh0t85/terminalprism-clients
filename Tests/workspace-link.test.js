const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const cryptoChannel = require('../Resources/channel.js');

function harness(persistent = true) {
  const secrets = new Map(),
    posts = [],
    calls = [],
    sessions = [],
    timers = new Map();
  const spec = { id: 'tab-a', name: 'Build', kind: 'ssh', host: 'user@server', session: 'dev' };
  const tab = { name: 'Build', workspace: { id: 'work', tab: 'tab-a' } };
  const config = { workspaces: [{ id: 'work', windows: [{ tabs: [spec] }] }] };
  let now = Date.now(),
    interval;
  const frames = [],
    input = [],
    elements = {},
    dialogs = [];
  const el = (id) => (elements[id] ??= {});
  const auth = {
    persistent,
    email: 'alice@example.com',
    expires: now + (persistent ? 30 * 86400000 : 3600000),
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
    if (auth.disableFails && m.action === 'disable') throw Error('Unreachable');
    if (auth.offline && m.phase === 'ready') throw Error('Network unreachable');
    if (m.phase === 'connect') return auth;
    if (m.phase === 'ready')
      return { ok: true, unlocks: auth.unlocks, disconnectViewer: auth.disconnectViewer };
    if (m.phase === 'unlock' && auth.rejectUnlock) return { pending: true };
    return { ok: true };
  };
  const alerts = [];
  const context = vm.createContext({
    URL,
    URLSearchParams,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    TextEncoder,
    atob,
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
        return {
          stop: () => opts.onClose(),
          // The transport tests exercise real transcript-bound proofs. Here the
          // mock accepts a test token only for the configured PIN.
          async acceptPin(token) {
            const salt = opts.pinVerifier.slice(0, 22);
            if (!cryptoChannel.validPin(token)) return false;
            return opts.pinVerifier === await cryptoChannel.derivePinVerifier(token, salt);
          },
          send(frame) {
            frames.push(frame);
          },
        };
      },
    },
    openPanel: '',
    remote: null,
    ended: false,
    win: { name: 'Ops' },
    title: (t) => t.name,
    hide() {
      context.openPanel = '';
    },
    show(html, kind) {
      dialogs.push(html);
      context.openPanel = kind;
    },
    term: { write: (text, callback) => callback() },
    serial: { serialize: () => '' },
    input: (text) => input.push(text),
    size: () => ({ cols: 80, rows: 24 }),
    fit() {},
    terminalOptions: () => ({ theme: {} }),
    boot() {},
    renderLink() {},
    toast: (m) => alerts.push(m),
    esc: (s) => s,
    $: el,
    post: (op, payload) => posts.push({ op, ...payload }),
    setTimeout(fn, ms) {
      timers.set(fn, ms);
      return fn;
    },
    clearTimeout(fn) {
      timers.delete(fn);
    },
    setInterval(fn) {
      interval = fn;
    },
    clearInterval() {},
  });
  const run = (s) => vm.runInContext(s, context);
  for (const file of ['workspace-link.js', 'window-link.js', 'link.js'])
    run(fs.readFileSync(path.join(__dirname, '..', 'Resources', file), 'utf8'));
  const wait = async (check) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 2));
    assert(check(), alerts.join(' '));
  };
  const pair = async (code = 'Test99') => {
    await context.restoreWorkspaceLink();
    await context.beginLink(
      new URL('https://app.terminalprism.com/'),
      true,
      persistent ? run('workspaceKey') : '',
      null,
      null,
      code,
    );
  };
  const tick = async (ms) => {
    const fn = [...timers.keys()].find((f) => timers.get(f) === ms);
    assert(fn, 'Missing timer ' + ms);
    timers.delete(fn);
    now += ms;
    await fn();
  };
  return {
    secrets,
    posts,
    calls,
    sessions,
    context,
    auth,
    spec,
    wait,
    pair,
    timers,
    alerts,
    frames,
    input,
    el,
    dialogs,
    tick,
    advance: (ms) => {
      now += ms;
    },
    expire: () => interval(),
  };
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
  const heartbeat = () => [...timers.keys()].find((f) => timers.get(f) === 5000);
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

for (const persistent of [false, true]) {
  const kind = persistent ? 'workspace' : 'one-hour';
  test(kind + ' disconnect keeps permission and a manual revoke keeps the shell', async () => {
    const { pair, wait, context, sessions, calls, dialogs, el, tick, posts, secrets, input } =
      harness(persistent);
    await pair();
    await wait(() => sessions.length === 1);
    assert.equal(context.openPanel, '');
    const host = sessions[0];
    host.onReady();
    host.onVerified();
    await host.onMessage({ type: 'pin', proof: 'Test99' });
    host.onMessage({ type: 'input', text: 'first' });
    assert.deepEqual(input, ['first']);
    assert.equal(context.openPanel, '');
    assert.equal(dialogs.length, 1);
    context.linkPanel();
    assert.equal(el('viewerControls').hidden, false);
    assert.match(el('linkAccount').textContent, /alice@example.com/);
    el('disconnectViewer').onclick();
    host.onMessage({ type: 'input', text: 'stale' });
    assert.deepEqual(input, ['first']);
    assert.equal(context.openPanel, '');
    assert.equal(context.remote.active, false);
    assert.equal(context.remote.linked, true);
    assert.equal(secrets.size, Number(persistent));
    assert(!calls.some((m) => m.action === 'disable'));
    await tick(1500);
    assert.equal(sessions.length, 2);
    const current = sessions[1];
    current.onReady();
    context.linkPanel();
    assert.equal(el('viewerControls').hidden, true);
    const previous = dialogs.length;
    current.onVerified();
    await current.onMessage({ type: 'pin', proof: 'Test99' });
    assert.equal(dialogs.length, previous);
    assert.equal(el('viewerControls').hidden, false);
    assert.equal(context.openPanel, 'link');
    host.onMessage({ type: 'input', text: 'stale' });
    assert.deepEqual(input, ['first']);
    el('stop').onclick();
    assert.equal(context.remote, null);
    assert.equal(secrets.size, 0);
    assert.equal(calls.at(-1).action, 'disable');
    assert(!posts.some((m) => m.op === 'close'));
    assert.equal(posts.filter((m) => m.op === 'browser').length, 1);
  });
  test(
    kind + ' readiness expires after 45 seconds offline, even with throttled timers',
    async () => {
      const { pair, wait, sessions, timers, context, auth, tick, advance, calls, input, frames } =
        harness(persistent);
      await pair();
      await wait(() => sessions.length);
      const host = sessions[0];
      host.onReady();
      host.onVerified();
      await host.onMessage({ type: 'pin', proof: 'Test99' });
      await wait(() => [...timers.values()].includes(5000));
      await tick(5000);
      assert.equal(calls.filter((m) => m.phase === 'ready' && m.heartbeat === '1').length, 2);
      auth.offline = true;
      await tick(5000);
      assert([...timers.values()].includes(2500));
      const link = context.remote;
      advance(40000);
      const length = frames.length;
      link.output('must not send');
      host.onMessage({ type: 'input', text: 'must not run' });
      assert.equal(frames.length, length);
      assert.deepEqual(input, []);
      assert.equal(context.remote, null);
    },
  );
  test(kind + ' heartbeat revocation closes the viewer and forgets permission', async () => {
    const { pair, wait, sessions, timers, context, auth, tick, secrets, input } =
      harness(persistent);
    await pair();
    await wait(() => sessions.length);
    const host = sessions[0];
    host.onReady();
    host.onVerified();
    await host.onMessage({ type: 'pin', proof: 'Test99' });
    await wait(() => [...timers.values()].includes(5000));
    auth.revoked = true;
    await tick(5000);
    assert.equal(context.remote, null);
    assert.equal(secrets.size, 0);
    host.onMessage({ type: 'input', text: 'must not run' });
    assert.deepEqual(input, []);
  });
}

test('signed-in browsers get individual encrypted invitations, never the raw secret', async () => {
  const { pair, wait, sessions, timers, auth, calls, posts, tick } = harness(false);
  await pair();
  await wait(() => sessions.length);
  const host = sessions[0];
  const a = await cryptoChannel.newUnlock(host.room);
  const b = await cryptoChannel.newUnlock(host.room);
  const request = ({ requestId, publicKey }) => ({ requestId, publicKey });
  auth.unlocks = [null, { requestId: 'bad', publicKey: 'bad' }, request(a), request(a), request(b)];
  host.onReady();
  await wait(() => calls.filter((m) => m.phase === 'unlock').length === 2);
  assert(calls.some((m) => m.phase === 'ready' && m.accountAccess === '1' && m.heartbeat === '1'));
  const envelope = (viewer) =>
    calls.find(
      (m) =>
        m.phase === 'unlock' &&
        m.requestId === viewer.requestId &&
        m.publicKey === viewer.publicKey,
    ).envelope;
  assert.equal(await a.unwrap(envelope(a)), host.secret);
  assert.equal(await b.unwrap(envelope(b)), host.secret);
  assert(!JSON.stringify(calls).includes(host.secret));
  assert(!JSON.stringify(calls).includes('privateKey'));
  assert([...timers.values()].includes(5000));
  auth.unlocks = [];
  await tick(5000);
  assert.equal(posts.filter((m) => m.op === 'browser').length, 1);
});
test('a pending response to an unlock revokes a saved desktop link', async () => {
  const { pair, wait, sessions, auth, context, secrets } = harness();
  await pair();
  await wait(() => sessions.length);
  const host = sessions[0];
  const { requestId, publicKey } = await cryptoChannel.newUnlock(host.room);
  auth.unlocks = [{ requestId, publicKey }];
  auth.rejectUnlock = true;
  host.onReady();
  await wait(() => context.remote === null);
  assert.equal(secrets.size, 0);
});
test('a late key-wrapping callback cannot unlock after the desktop stops access', async () => {
  const { pair, wait, sessions, auth, context, calls } = harness(false);
  let finish;
  context.PrismChannel.wrapLink = () => new Promise((resolve) => (finish = resolve));
  await pair();
  await wait(() => sessions.length);
  const host = sessions[0];
  const { requestId, publicKey } = await cryptoChannel.newUnlock(host.room);
  auth.unlocks = [{ requestId, publicKey }];
  host.onReady();
  await wait(() => finish);
  context.remote.stop();
  finish('stale');
  await new Promise((resolve) => setImmediate(resolve));
  assert(!calls.some((m) => m.phase === 'unlock'));
});
test('a failed server revoke still stops local sharing and reports incomplete confirmation', async () => {
  const { pair, wait, sessions, auth, context, alerts, el, secrets, posts, input } = harness();
  await pair();
  await wait(() => sessions.length);
  const host = sessions[0];
  host.onReady();
  host.onVerified();
  await host.onMessage({ type: 'pin', proof: 'Test99' });
  auth.disableFails = true;
  context.linkPanel();
  el('stop').onclick();
  await wait(() => alerts.some((text) => text.includes('confirm revocation')));
  host.onMessage({ type: 'input', text: 'no' });
  assert.deepEqual(input, []);
  assert.equal(context.remote, null);
  assert.equal(secrets.size, 0);
  assert(!posts.some((m) => m.op === 'close'));
});

test('a code set in the link panel protects each connection and survives workspace restore', async () => {
  const {
    secrets,
    posts,
    calls,
    sessions,
    context,
    wait,
    frames,
    input,
    el,
    alerts,
    tick,
    auth,
    dialogs,
    timers,
  } = harness();
  const pin = 'Build09z';
  await context.restoreWorkspaceLink();
  context.linkPanel();
  el('mode').value = 'control';
  el('rememberTab').checked = true;
  assert.doesNotMatch(dialogs.at(-1), /requireCode|confirmCode/);
  assert.match(dialogs.at(-1), /id="linkCode"[^>]*required/);
  for (const bad of ['', 'abcde', '1234567890123', 'abcdef!', ' 123456']) {
    el('linkCode').value = bad;
    await el('make').onclick();
    assert.match(alerts.at(-1), /6–12/);
  }
  el('linkCode').value = pin;
  assert.equal(posts.length, 0);
  await Promise.all([el('make').onclick(), el('make').onclick()]);
  assert.equal(el('linkCode').value, '');
  await wait(() => sessions.length === 1);
  assert.equal(posts.filter((m) => m.op === 'browser').length, 1);
  const raw = [...secrets.values()][0];
  assert(!raw.includes(pin));
  const { pinVerifier, secret, protectedSecret } = JSON.parse(raw);
  assert.equal(secret, undefined); // old clients cannot bypass the verifier on downgrade
  assert.equal(protectedSecret.length, 43);
  assert.match(pinVerifier, /^[\w-]{22}\.[\w-]{43}$/);
  const [salt, hash] = pinVerifier.split('.');
  assert.equal(
    hash,
    require('node:crypto')
      .pbkdf2Sync(pin, Buffer.from(salt, 'base64url'), 600000, 32, 'sha256')
      .toString('base64url'),
  );
  const host = sessions[0];
  host.onReady();
  const answer = { type: 'pin', proof: pin };
  await host.onMessage(answer);
  assert.equal(frames.length, 0);
  host.onVerified();
  assert.equal(frames[0].type, 'pin');
  context.linkPanel();
  assert.equal(el('viewerControls').hidden, false);
  el('share').onclick();
  await host.onMessage({ type: 'pin', proof: pin.toLowerCase() });
  assert.match(frames.at(-1).error, /Incorrect/);
  const verifying = host.onMessage(answer);
  await host.onMessage(answer);
  assert.match(frames.at(-1).error, /progress/);
  host.onMessage({ type: 'input', text: 'denied' });
  host.onMessage({ type: 'resize', claim: true, cols: 71, rows: 15 });
  assert(!context.remote.viewport);
  context.remote.output('hidden');
  context.remote.resize();
  context.remote.appearance({ fontSize: 19 });
  context.tab.name = 'Compile';
  context.remote.rename();
  assert.equal(context.remote.active, false);
  assert.deepEqual(input, []);
  assert(frames.every((frame) => frame.type === 'pin'));
  await verifying;
  assert.equal(frames.at(-1).type, 'screen');
  assert.equal(frames.at(-1).label, 'Ops · Compile');
  assert.equal(context.remote.active, true);
  assert.equal(frames.at(-1).canResize, true);
  host.onMessage({ type: 'resize', claim: true, cols: 71, rows: 15 });
  assert.deepEqual({ ...context.remote.viewport }, { cols: 71, rows: 15 });
  for (const cols of [0, 1, 2.3, NaN, '87', 1001]) host.onMessage({ type: 'resize', cols, rows: 10 });
  assert.equal(context.remote.viewport.cols, 71);
  context.takeLocalControl();
  assert.equal(frames.at(-1).type, 'follow');
  host.onMessage({ type: 'resize', cols: 96, rows: 28 });
  assert(!context.remote.viewport);
  host.onMessage({ type: 'resize', claim: true, cols: 81, rows: 21 });
  assert.equal(context.remote.viewport.cols, 81);
  host.onMessage({ type: 'input', text: 'ok' });
  assert.deepEqual(input, ['ok']);
  const messages = JSON.stringify([posts, calls, context.config, alerts, frames]);
  assert(!messages.includes(pin));
  assert(!messages.includes(pinVerifier));
  auth.disconnectViewer = true;
  await wait(() => [...timers.values()].includes(5000));
  await tick(5000);
  assert.equal(context.remote.active, false);
  assert.equal(context.remote.linked, true);
  assert(!context.remote.viewport);
  host.onMessage({ type: 'input', text: 'after disconnect' });
  assert.deepEqual(input, ['ok']);
  auth.disconnectViewer = false;
  await tick(1500);
  sessions[1].onReady();
  sessions[1].onVerified();
  assert.equal(frames.at(-1).type, 'pin');
  context.remote.suspend();
  await context.restoreWorkspaceLink();
  await wait(() => sessions.length === 3);
  sessions[2].onReady();
  sessions[2].onVerified();
  assert.equal(frames.at(-1).type, 'pin');
  assert.equal(context.remote.active, false);
  await sessions[2].onMessage(answer);
  assert.equal(context.remote.active, true);
  assert.equal(frames.filter((frame) => frame.type === 'screen').length, 2);
});

test('five guesses across reconnects lock verification for one minute, including concurrent reconnects', async () => {
  const { pair, wait, sessions, context, frames, tick, advance, timers } = harness(false);
  const pin = '012345';
  await pair(pin);
  await wait(() => sessions.length);
  const first = sessions[0];
  first.onReady();
  first.onVerified();
  for (let i = 0; i < 4; i++) await first.onMessage({ type: 'pin', proof: '654321' });
  const last = first.onMessage({ type: 'pin', proof: '654321' });
  first.onClose();
  await tick(1500);
  const second = sessions[1];
  second.onReady();
  second.onVerified();
  await last;
  await second.onMessage({ type: 'pin', proof: pin });
  assert.match(frames.at(-1).error, /Too many attempts/);
  second.onClose();
  await tick(1500);
  const third = sessions[2];
  third.onReady();
  third.onVerified();
  assert.match(frames.at(-1).error, /Too many attempts/);
  assert.equal(context.remote.active, false);
  assert(frames.every((frame) => frame.type === 'pin'));
  await wait(() => [...timers.values()].includes(5000));
  advance(25000);
  await tick(5000);
  advance(30000);
  await third.onMessage({ type: 'pin', proof: pin });
  assert.equal(context.remote.active, true);
});

test('disconnect, idle timeout and revoke prevent late verification from sharing a screen', async () => {
  const { pair, wait, sessions, context, frames, el, tick, timers, advance } = harness(false);
  const pin = 'A1234567890z';
  await pair(pin);
  await wait(() => sessions.length);
  const first = sessions[0];
  first.onReady();
  first.onVerified();
  const check = first.onMessage({ type: 'pin', proof: pin });
  context.linkPanel();
  el('disconnectViewer').onclick();
  await tick(1500);
  const second = sessions[1];
  second.onReady();
  second.onVerified();
  await check;
  assert.equal(context.remote.active, false);
  await wait(() => [...timers.values()].includes(5000));
  for (let i = 0; i < 3; i++) {
    advance(30000);
    await tick(5000);
  }
  advance(15000);
  await second.onMessage({ type: 'pin', proof: pin });
  assert.equal(context.remote.status, 'Reconnecting');
  await tick(1500);
  const third = sessions[2];
  third.onReady();
  third.onVerified();
  const pending = third.onMessage({ type: 'pin', proof: pin });
  context.remote.stop();
  await pending;
  assert.equal(context.remote, null);
  assert(frames.every((frame) => frame.type === 'pin'));
});
test('malformed saved verifier cannot downgrade a protected link to an unprotected one', async () => {
  const { pair, wait, sessions, context, secrets } = harness();
  await pair();
  await wait(() => sessions.length);
  context.remote.suspend();
  const [key, raw] = [...secrets][0];
  const { pinVerifier: oldPin, protectedSecret, ...fields } = JSON.parse(raw);
  assert(oldPin);
  secrets.set(key, JSON.stringify({ ...fields, secret: protectedSecret }));
  await context.restoreWorkspaceLink();
  assert.equal(context.remote, null);
  assert.equal(sessions.length, 1);
  assert.equal(secrets.size, 0);
  for (const pinVerifier of [null, false, '', 1, 'malformed', 'a'.repeat(66)]) {
    secrets.set(key, JSON.stringify({ ...JSON.parse(raw), pinVerifier }));
    await context.restoreWorkspaceLink();
    assert.equal(context.remote, null);
    assert.equal(secrets.size, 0);
  }
});

test('browser handoff releases a stalled channel and preserves view-only code protection', async () => {
  const { context, auth, sessions, input, frames, wait, timers, tick } = harness(false);
  const pin = 'LookOnly';
  await context.beginLink(new URL('https://app.terminalprism.com/'), false, '', null, null, pin);
  await wait(() => sessions.length);
  sessions[0].onReady();
  await wait(() => [...timers.values()].includes(5000));
  auth.disconnectViewer = true;
  await tick(5000);
  auth.disconnectViewer = false;
  await tick(1500);
  sessions[0].onVerified();
  assert.equal(frames.length, 0);
  const host = sessions[1];
  host.onReady();
  host.onVerified();
  await host.onMessage({ type: 'pin', proof: pin });
  assert.equal(frames.at(-1).type, 'screen');
  assert.equal(frames.at(-1).control, false);
  host.onMessage({ type: 'input', text: 'not allowed' });
  assert.deepEqual(input, []);
});

test('a window authorizes once, gates membership on the code and routes only the selected stream', async () => {
  const { context, auth, wait, posts, frames, sessions, secrets } = harness(false);
  auth.windowShare = true;
  Object.assign(context, { id: 30, state: null, getProfile: () => ({ accent: '#ffff00' }) });
  const host = context.createWindowHost({
    window: 15,
    site: 'https://app.terminalprism.com/',
    control: true,
    pinVerifier: await cryptoChannel.derivePinVerifier('ABC123'),
  });
  const win = { id: 15, share: { host: 30 }, name: 'Ops', active: 1, tabs: [1, 2] };
  const layout = {
    windows: [win],
    tabs: { 1: { name: 'First' }, 2: { name: 'Second' } },
    settings: {},
  };
  host.layout(layout);
  await wait(() => sessions.length === 1);
  const invite = new URLSearchParams(
    new URL(posts.find((m) => m.op === 'browser').url).hash.slice(1),
  );
  assert.equal(invite.get('windowShare'), '1');
  assert.equal(secrets.size, 0);
  const session = sessions[0];
  session.onReady();
  session.onVerified();
  host.layout(layout);
  assert.deepEqual(
    frames.map((f) => f.type),
    ['pin'],
  );
  await session.onMessage({ type: 'pin', proof: 'ABC123' });
  assert.equal(frames.at(-1).type, 'tabs');
  assert.equal(posts.at(-1).selected, 1);
  session.onMessage({ type: 'select', tab: 2 });
  const stream = posts.at(-1).stream;
  assert.equal(posts.at(-1).selected, 2);
  assert.equal(win.active, 1);
  host.frame({ tab: 1, stream: stream - 1, frame: { type: 'screen' } });
  session.onMessage({ type: 'input', tab: 2, stream, text: 'too soon' });
  assert.equal(frames.at(-1).type, 'tabs');
  host.frame({ tab: 2, stream, frame: { type: 'screen', screen: 'Second' } });
  assert.equal(frames.at(-1).screen, 'Second');
  assert.equal(frames.at(-1).canResize, true);
  session.onMessage({ type: 'resize', tab: 2, stream, cols: 90, rows: 23, claim: true });
  session.onMessage({ type: 'resize', tab: 2, stream, cols: 120, rows: 40 });
  session.onMessage({ type: 'resize', tab: 2, stream: stream - 1, cols: 123, rows: 20 });
  session.onMessage({ type: 'resize', tab: 2, stream, reset: true });
  assert.deepEqual(posts.filter(m => m.op === 'shareResize'), [
    { op: 'shareResize', tab: 2, stream, cols: 90, rows: 23, claim: true },
    { op: 'shareResize', tab: 2, stream, cols: 120, rows: 40, claim: false },
    { op: 'shareResize', tab: 2, stream, reset: true },
  ]);
  session.onMessage({ type: 'input', tab: 2, stream, text: 'accepted' });
  session.onMessage({ type: 'input', tab: 2, stream: stream - 1, text: 'late' });
  win.tabs = [3, 2];
  win.active = 3;
  layout.tabs[3] = { name: 'New' };
  layout.tabs[2].name = 'Renamed';
  host.layout(layout);
  assert.deepEqual(
    Array.from(frames.at(-1).tabs, (t) => t.name),
    ['New', 'Renamed'],
  );
  win.tabs = [3];
  host.layout(layout);
  assert.equal(posts.at(-1).selected, 3);
  session.onMessage({ type: 'input', tab: 2, stream, text: 'moved' });
  assert.deepEqual(
    posts.filter((p) => p.op === 'shareInput').map((p) => p.text),
    ['accepted'],
  );
  assert.equal(sessions.length, 1);
  host.end();
  assert.equal(posts.at(-1).op, 'shareEnd');
});

test('a tab approval cannot activate a window, and view-only window selection grants no keyboard input', async () => {
  for (const whole of [false, true]) {
    const { context, auth, wait, posts, frames, sessions } = harness(false);
    auth.windowShare = whole;
    Object.assign(context, { id: 20, state: null, getProfile: () => ({ accent: '#000000' }) });
    const host = context.createWindowHost({
      window: 15,
      site: 'https://app.terminalprism.com/',
      control: false,
      pinVerifier: await cryptoChannel.derivePinVerifier('Look99'),
    });
    host.layout({
      windows: [{ id: 15, share: { host: 20 }, active: 1, tabs: [1, 2] }],
      tabs: { 1: { name: 'A' }, 2: { name: 'B' } },
      settings: {},
    });
    if (!whole) {
      await wait(() => posts.some((p) => p.op === 'shareEnd'));
      assert.equal(sessions.length, 0);
      continue;
    }
    await wait(() => sessions.length === 1);
    const session = sessions[0];
    session.onReady();
    session.onVerified();
    await session.onMessage({ type: 'pin', proof: 'Look99' });
    session.onMessage({ type: 'select', tab: 2 });
    const stream = posts.at(-1).stream;
    host.frame({ tab: 2, stream, frame: { type: 'screen', screen: 'B' } });
    assert.equal(frames.at(-1).control, false);
    session.onMessage({ type: 'input', tab: 2, stream, text: 'ignored' });
    session.onMessage({ type: 'resize', tab: 2, stream, cols: 100, rows: 30 });
    assert(!posts.some((m) => m.op === 'shareInput' || m.op === 'shareResize'));
    host.end();
  }
});

test('blank PIN blocks both sharing modes and a missing window verifier cannot start pairing', async () => {
  const { context, el, posts, sessions, alerts } = harness(false);
  for (const whole of [false, true]) {
    context.linkPanel(whole);
    el('linkCode').value = '';
    await el('make').onclick();
    assert.match(alerts.at(-1), /6–12/);
    assert.equal(posts.length, 0);
  }
  Object.assign(context, { id: 20, state: null });
  const host = context.createWindowHost({ window: 15, site: 'https://app.terminalprism.com/' });
  host.layout({ windows: [{ id: 15, share: { host: 20 } }], settings: {} });
  assert.equal(posts.at(-1).op, 'shareEnd');
  assert.equal(sessions.length, 0);
});

test('a pending credential lookup keeps window sharing available and resumes requested tab setup', async () => {
  const { context } = harness();
  const restoring = context.restoreWorkspaceLink();
  context.linkPanel();
  assert.equal(context.openPanel, 'checkingLink');
  context.manageWindowLink();
  assert.equal(context.openPanel, 'windowSetup');
  await restoring;
  assert.equal(context.openPanel, 'windowSetup');
  const again = context.restoreWorkspaceLink();
  context.linkPanel();
  assert.equal(context.openPanel, 'checkingLink');
  await again;
  assert.equal(context.openPanel, 'link');
});
