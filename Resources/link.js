'use strict';
function linkPanel() {
  if (remote) return remote.panel();
  if (typeof restoringLink !== 'undefined' && restoringLink)
    return toast('Checking saved remote access…');
  if (ended) return toast('This session has ended.');
  if (!crypto.subtle) return toast('Encryption is unavailable in this web view.');
  show(
    '<h2>Remote access</h2><p>Accept this terminal in your browser. You can connect from another device signed into the same account with the private link. Access lasts up to one hour.</p>' +
      '<label>Permissions<select id="mode"><option value="read">View only</option><option value="control">View and control this shell</option></select></label><br>' +
      (workspaceKey
        ? '<label><input type="checkbox" id="rememberTab"> Reconnect this saved tab for 30 days</label><p>Each launch shares the new shell with the same permission. Revoke access here or in your browser.</p>'
        : tab.workspace
          ? '<p>Reconnect is unavailable. Check your system keychain or relaunch the saved workspace.</p>'
          : '') +
      '<details><summary>Web app address</summary><label>Trusted HTTPS site<input id="site"></label><p>Only use a site you trust. Its code can read your session.</p></details>' +
      '<footer><button data-cancel>Cancel</button><button class="primary" id="make">Enable remotely</button></footer>',
    'link',
  );
  $('site').value = config.site || 'https://app.terminalprism.com/';
  $('make').onclick = async () => {
    try {
      const site = PrismChannel.endpoint($('site').value, true);
      if (site.protocol !== 'https:') throw Error();
      const control = $('mode').value === 'control';
      $('make').disabled = true;
      if (config.site !== site.href) post('save', { settings: { ...config, site: site.href } });
      const key = $('rememberTab')?.checked ? workspaceKey : '';
      if (key && site.origin !== 'https://app.terminalprism.com') {
        $('make').disabled = false;
        return toast('Remembered links require app.terminalprism.com.');
      }
      await beginLink(site, control, key);
    } catch {
      toast('Could not start pairing. Check the HTTPS web app address.');
      if ($('make')) $('make').disabled = false;
    }
  };
}
async function beginLink(site, control, key = '', saved = null) {
  const persistent = !!key;
  const room = saved?.room || PrismChannel.roomId(),
    secret = saved?.secret || PrismChannel.random(32),
    proof = saved?.proof || PrismChannel.random(32);
  const challenge = PrismChannel.encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(proof))),
  );
  const currentLabel = () =>
    Array.from([win.name, title(tab)].filter(Boolean).join(' · '))
      .slice(0, 200)
      .join('');
  if (persistent && (workspaceKey !== key || ended || remote)) return;
  let label = currentLabel();
  const deadline = Date.now() + 5 * 60000;
  const accept = new URL(site);
  accept.hash = new URLSearchParams({
    enable: challenge,
    ...(persistent ? { persistent: '1' } : {}),
    deadline: String(deadline),
    room,
    secret,
    label,
    mode: control ? 'control' : 'view',
  });
  let stage = saved ? 'reconnecting' : 'pending',
    channel,
    active = false,
    stopped = false,
    linked = false,
    email = saved?.email || '',
    problem = '',
    timeout,
    readyTimer,
    labelTimer,
    syncing = false,
    savedLabel = '',
    leaseUntil = 0,
    until = saved?.expires || deadline;
  async function api(action, extras = {}) {
    const native = window.webkit?.messageHandlers?.prismPair;
    const payload = { room, proof, ...extras };
    if (native && site.origin === 'https://app.terminalprism.com')
      return native.postMessage({ action, ...payload });
    const res = await fetch(new URL('/api/' + action, site), {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'text/plain' },
      redirect: 'error',
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw Error('HTTP ' + res.status);
    return res.json();
  }
  function stop(reason = 'Remote access disabled', suspend = false) {
    if (stopped) return;
    stopped = true;
    active = false;
    clearTimeout(timeout);
    clearTimeout(readyTimer);
    clearTimeout(labelTimer);
    clearInterval(expiration);
    channel?.stop();
    if (suspend && persistent && (saved || linked)) {
      api('check', { phase: 'offline' }).catch(() => {});
    } else {
      api('disable').catch(() => {});
      if (persistent)
        workspaceVault('delete', key).catch(() =>
          toast('Check your system keychain and revoke this link in the browser.'),
        );
    }
    remote = null;
    post('linked', { value: false });
    renderLink();
    if (openPanel === 'link') hide();
    toast(reason);
  }
  const expiration = setInterval(() => {
    if (persistent && linked && leaseUntil && Date.now() >= leaseUntil && channel) {
      channel.stop('Approval check timed out');
    }
    if (Date.now() >= until)
      stop(linked ? 'Remote access expired' : 'Pairing expired. Enable remotely to try again.');
    else if (stage === 'pending' && openPanel === 'link' && $('countdown'))
      $('countdown').textContent = remaining();
  }, 2000);
  function remaining() {
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    return Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
  }
  async function syncLabel() {
    if (syncing || !linked || stopped || label === savedLabel) return;
    syncing = true;
    const current = label;
    try {
      const sealed = await PrismChannel.sealLabel(secret, room, current);
      if (stopped) return;
      const result = await api('check', { phase: 'label', sealed });
      if (result.pending) return stop('Session expired');
      savedLabel = current;
    } catch {
      // A transient failure must not close the encrypted terminal.
    } finally {
      syncing = false;
      if (!stopped && savedLabel !== label)
        labelTimer = setTimeout(syncLabel, current === label ? 5000 : 100);
    }
  }
  function rename() {
    const next = currentLabel();
    if (label === next || stopped) return;
    label = next;
    if (active) channel.send({ type: 'label', label });
    if (openPanel === 'link') display();
    clearTimeout(labelTimer);
    labelTimer = setTimeout(syncLabel, 300);
  }
  async function announce(session) {
    if (stopped || session !== channel) return;
    try {
      const result = await api('check', { phase: 'ready' });
      if (stopped || session !== channel) return;
      if (result.pending) return stop('Remote access revoked or expired');
      if (persistent && result.ok) {
        leaseUntil = Date.now() + 70000;
        readyTimer = setTimeout(() => announce(session), 20000);
      }
    } catch {
      if (!stopped && session === channel) readyTimer = setTimeout(() => announce(session), 2500);
    }
  }
  function update(next) {
    stage = next;
    renderLink();
    if (openPanel === 'link') display();
  }
  function connect(auth) {
    until = auth.expires;
    leaseUntil = Date.now() + 70000;
    const session = PrismChannel.connect({
      role: 'host',
      room,
      secret,
      relay: auth.relay,
      protocol: auth.protocol,
      onReady() {
        if (stopped || channel !== session) return;
        update('waiting');
        announce(session);
      },
      onVerified() {
        if (stopped || Date.now() >= until) return stop();
        term.write('', () => {
          if (stopped || session !== channel || Date.now() >= until) return;
          const screen = serial.serialize({ scrollback: 0 });
          if (screen.length > 180000) return stop('Reduce the window size and try again');
          session.send({
            type: 'screen',
            ...size(),
            control,
            screen,
            label,
            theme: terminalOptions().theme,
          });
          active = true;
          update('live');
          toast(control ? 'Remote control connected' : 'Viewer connected');
        });
      },
      onMessage(m) {
        if (
          active &&
          control &&
          Date.now() < until &&
          (!persistent || Date.now() < leaseUntil) &&
          m.type === 'input' &&
          typeof m.text === 'string' &&
          m.text.length <= 32768
        )
          input(m.text);
      },
      onClose() {
        if (stopped || session !== channel) return;
        clearTimeout(readyTimer);
        active = false;
        channel = null;
        update('reconnecting');
        timeout = setTimeout(check, 1500);
      },
    });
    channel = session;
  }
  async function check() {
    if (stopped) return;
    if (Date.now() >= until) return stop(linked ? 'Remote access expired' : 'Pairing expired');
    try {
      const auth = await api('check', { phase: 'connect' });
      if (stopped) return;
      if (Date.now() >= until) return stop(linked ? 'Remote access expired' : 'Pairing expired');
      if (auth.pending) {
        if (linked || saved) return stop('Remote access revoked or expired');
        if (problem) {
          problem = '';
          update('pending');
        }
        timeout = setTimeout(check, 2000);
        return;
      }
      if (!auth.protocol || !auth.relay || !(auth.expires > Date.now()))
        throw Error('Invalid response');
      if (persistent !== Boolean(auth.persistent))
        return stop('The web app did not confirm the requested link duration. Pair again.');
      if (
        persistent &&
        (!auth.email ||
          auth.expires > Date.now() + 31 * 86400000 ||
          (saved && (saved.email !== auth.email || saved.expires !== auth.expires)))
      )
        return stop('The saved account or expiration changed. Pair again.');
      problem = '';
      if (!linked) {
        if (persistent && !saved) {
          try {
            await workspaceVault(
              'put',
              key,
              JSON.stringify({
                key,
                room,
                secret,
                proof,
                control,
                email: auth.email,
                expires: auth.expires,
              }),
            );
          } catch {
            return stop('Cannot save remote access. Check your system keychain.');
          }
          if (stopped || ended || workspaceKey !== key) return;
        }
        linked = true;
        email = auth.email || '';
        post('linked', { value: true });
        toast(email ? 'Linked to ' + email : 'Terminal linked');
        update('connecting');
        syncLabel();
      }
      connect(auth);
    } catch (err) {
      if (stopped) return;
      const detail = String(err?.message || '').match(
        /HTTP \d{3}|Network error -?\d+|Invalid desktop pairing request|Invalid response/,
      );
      problem = (detail ? detail[0] + '. ' : '') + 'Cannot reach the web app. Retrying…';
      update(linked || saved ? 'reconnecting' : 'pending');
      timeout = setTimeout(check, 3000);
    }
  }
  function display() {
    const waiting = stage === 'pending';
    const heading = {
      pending: 'Waiting for approval',
      connecting: 'Linked · Connecting to relay…',
      waiting: 'Linked · Ready to connect',
      live: 'Device connected',
      reconnecting: 'Reconnecting…',
    }[stage];
    show(
      '<h2>' +
        heading +
        '</h2><p>' +
        esc(label) +
        ' · ' +
        (control ? 'View and control' : 'View only') +
        '</p>' +
        (email ? '<p>Linked to <strong>' + esc(email) + '</strong></p>' : '') +
        (persistent
          ? '<p>Reconnects on launch' +
            (linked || saved
              ? ' until ' + new Date(until).toLocaleString()
              : ' for 30 days after approval') +
            '.</p>'
          : '') +
        (problem ? '<p role="alert">' + esc(problem) + '</p>' : '') +
        (waiting
          ? '<p>Sign in and choose Accept terminal in your browser. Checking automatically for <strong id="countdown">' +
            remaining() +
            '</strong>.</p>'
          : '<p>Open the private link on another device signed into your account. Keep the link private. Access ends at ' +
            new Date(until).toLocaleTimeString() +
            '.</p>') +
        '<button class="primary" id="share">' +
        (waiting ? 'Open browser again' : 'Copy private link') +
        '</button>' +
        '<footer><button data-cancel>Hide</button><button id="stop" class="danger fill">Disable remote access</button></footer>',
      'link',
    );
    $('stop').onclick = () => stop();
    $('share').onclick = () => {
      if (waiting) post('browser', { url: accept.href });
      else {
        const invite = new URL(site);
        invite.hash = new URLSearchParams({ room, secret, label });
        post('copy', { text: invite.href });
        toast('Private link copied');
      }
    };
  }
  remote = {
    stop,
    persistent,
    suspend: () => stop('Session closed', true),
    rename,
    get email() {
      return email;
    },
    get status() {
      return linked
        ? active
          ? 'Device connected'
          : 'Linked'
        : saved
          ? 'Reconnecting'
          : 'Waiting for approval';
    },
    panel: display,
    output: (data) => {
      if (active) channel.send({ type: 'data', data });
    },
    resize: () => {
      if (active) channel.send({ type: 'size', ...size() });
    },
  };
  renderLink();
  if (!saved) {
    display();
    post('browser', { url: accept.href });
  }
  void check();
}
boot();
