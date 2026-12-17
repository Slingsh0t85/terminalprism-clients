'use strict';
// A window owns a dedicated renderer with no PTY. It survives the departure of
// whichever tab started sharing and has one authenticated, encrypted socket.
let windowHost = null;
function createWindowHost(request) {
  let started = false,
    closed = false,
    selected = 0,
    stream = 0,
    lastList = '',
    ready = false;
  let send, publish;
  const label = () => win?.name || 'Window ' + request.window;
  function select(key) {
    if (!remote?.active || !win.tabs.includes(key)) return;
    selected = key;
    ready = false;
    stream++;
    publish();
  }
  function refresh() {
    if (!remote?.active) return;
    const tabs = win.tabs.map((key) => {
      const t = state.tabs[key],
        p = getProfile(t.profile);
      return { id: key, name: title(t), bg: p.bg, fg: p.fg, accent: p.accent };
    });
    const list = JSON.stringify(tabs);
    if (list !== lastList) {
      lastList = list;
      send({ type: 'tabs', tabs });
    }
    if (!win.tabs.includes(selected)) select(win.active);
  }
  const host = {
    label,
    layout(m) {
      state = m;
      win = state.windows.find((w) => w.id === request.window && w.share?.host === id);
      if (!win) return host.end();
      config = m.settings || defaults();
      if (!started) {
        started = true;
        const verifier = request.pinVerifier;
        if (!PrismChannel.validVerifier(verifier))
          return post('shareEnd', { reason: 'A window PIN is required.' });
        startLink(
          PrismChannel.endpoint(request.site, true),
          request.control,
          '',
          null,
          null,
          verifier,
          host,
        ).catch(() => post('shareEnd', { reason: 'Could not start window sharing.' }));
      } else {
        remote?.rename();
        refresh();
      }
    },
    get closed() {
      return closed;
    },
    end() {
      closed = true;
      remote?.stop();
    },
    state(values) {
      if (!values.active) {
        selected = 0;
        lastList = '';
        ready = false;
      }
      post('shareState', { ...values, selected, stream });
    },
    connect(write, notify) {
      send = write;
      publish = notify;
      refresh();
    },
    message(m, control) {
      if (!remote?.active || !win.tabs.includes(m.tab)) return;
      if (m.type === 'select') return select(m.tab);
      if (control && ready && m.type === 'resize' && m.tab === selected && m.stream === stream) {
        // Keep optional, undefined fields out of WebKit's native message.
        const size = m.reset === true ? { reset: true } : { cols: m.cols, rows: m.rows, claim: m.claim === true };
        return post('shareResize', { tab: selected, stream, ...size });
      }
      if (
        control &&
        ready &&
        m.type === 'input' &&
        m.tab === selected &&
        m.stream === stream &&
        typeof m.text === 'string' &&
        m.text.length <= 8192
      ) {
        post('shareInput', { tab: selected, stream, text: m.text });
      }
    },
    frame(m) {
      if (
        !remote?.active ||
        m.tab !== selected ||
        m.stream !== stream ||
        !win.tabs.includes(selected)
      )
        return;
      const f = m.frame;
      if (f.type === 'screen') ready = true;
      if (!ready || !['screen', 'data', 'size', 'appearance', 'ended', 'follow'].includes(f.type)) return;
      send({
        ...f,
        tab: selected,
        stream,
        ...(f.type === 'screen' ? {
          label: label(), control: request.control && !f.readOnly,
          canResize: request.control && !f.readOnly,
        } : {}),
      });
      if (f.type === 'ended' || f.readOnly) ready = false;
    },
  };
  return host;
}

// A terminal publishes only while it is the viewer's selection. A new stream
// always starts with a fresh snapshot, even after a quick switch back to a tab.
let windowFeed = null;
function updateWindowFeed() {
  const share = win.share;
  if (windowFeed && (!share?.active || share.selected !== id ||
      share.host !== windowFeed.host || share.stream !== windowFeed.stream))
    setViewport(windowFeed, { reset: true });
  if (!share?.active || share.selected !== id || !share.stream) {
    windowFeed = null;
    return;
  }
  if (windowFeed?.host === share.host && windowFeed.stream === share.stream) return;
  const feed = (windowFeed = {
    host: share.host,
    window: win.id,
    stream: share.stream,
    follow: () => sendWindowFrame({ type: 'follow' }),
    ready: false,
  });
  term.write('', () => {
    if (windowFeed !== feed) return;
    const screen = serial.serialize({ scrollback: 0 });
    feed.ready = true;
    sendWindowFrame({
      type: 'screen',
      ...size(),
      appearance: remoteAppearance(),
      screen:
        screen.length <= 180000
          ? screen
          : 'Screen too large. Reduce the desktop window size and switch back.',
      readOnly: ended || screen.length > 180000,
    });
  });
}
function sendWindowFrame(frame) {
  if (!windowFeed?.ready) return;
  const { host, window, stream } = windowFeed;
  post('shareFrame', { host, window, stream, frame });
}

function manageWindowLink() {
  const share = win.share;
  if (!share) return linkPanel(true);
  const target = { window: win.id, host: share.host };
  const invoke = (action) => {
    hide();
    post('shareAction', { ...target, action });
  };
  const waiting = !share.linked;
  show(
    '<h2>Window sharing</h2><p>' +
      esc(share.status) +
      (share.email ? ' · ' + esc(share.email) : '') +
      '</p><p>All current and future tabs in this window · ' +
      (share.control ? 'View and control' : 'View only') +
      ' · Session PIN required' +
      (share.expires
        ? '<br>' +
          (waiting ? 'Approve by ' : 'Access ends at ') +
          esc(new Date(share.expires).toLocaleTimeString())
        : '') +
      '</p>' +
      (waiting ? '<button id="again" class="secondary">Open browser again</button>' : '') +
      (share.active || share.status === 'Waiting for viewer PIN'
        ? '<button id="disconnectWindow" class="secondary">Disconnect viewer</button>'
        : '') +
      '<footer><button data-cancel>Hide</button><button class="danger fill" id="stopWindow">' +
      (waiting ? 'Cancel pairing' : 'End window access') +
      '</button></footer>',
    'windowLink',
  );
  if (waiting) $('again').onclick = () => invoke('browser');
  if ($('disconnectWindow')) $('disconnectWindow').onclick = () => invoke('disconnect');
  $('stopWindow').onclick = () => invoke('stop');
}
