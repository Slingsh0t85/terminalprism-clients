'use strict';
let pairingInProgress = false;
const validLinkCode = (code) => typeof code === 'string' && /^[A-Za-z0-9]{6,12}$/.test(code);
async function derivePinVerifier(code, salt = crypto.getRandomValues(new Uint8Array(16))) {
  if (!validLinkCode(code)) throw Error('Invalid access code');
  const bytes = new TextEncoder().encode(code);
  const key = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
  bytes.fill(0);
  const digest = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    key,
    256,
  );
  return PrismChannel.encode(salt) + '.' + PrismChannel.encode(new Uint8Array(digest));
}
async function checkLinkCode(code, verifier) {
  if (!validLinkCode(code)) return false;
  const salt = atob(verifier.slice(0, 22).replaceAll('-', '+').replaceAll('_', '/'));
  const actual = await derivePinVerifier(
    code,
    Uint8Array.from(salt, (c) => c.charCodeAt(0)),
  );
  let difference = 0;
  for (let i = 0; i < actual.length; i++)
    difference |= actual.charCodeAt(i) ^ verifier.charCodeAt(i);
  return difference === 0;
}
function remoteAppearance(options = terminalOptions()) {
  const accent = typeof profile !== 'undefined' && profile?.accent;
  return accent ? { ...options, accent, smoothing: profile.smoothing || 'auto' } : options;
}

function linkPanel(whole = false) {
  if (whole && win.share) return manageWindowLink();
  if (!whole && remote) return remote.panel();
  const parent = win.id;
  if (pairingInProgress) return;
  if (typeof restoringLink !== 'undefined' && restoringLink)
    return toast('Checking saved remote access…');
  if (!whole && ended) return toast('This session has ended.');
  if (!crypto.subtle) return toast('Encryption is unavailable in this web view.');
  show(
    (whole
      ? '<h2>Share entire window</h2><p>All tabs in <strong>' +
        esc(win.name || 'this window') +
        '</strong> will be shared, including any you open or drag in later. Dragging a tab out removes its window access.</p>'
      : '<h2>Share this tab</h2>' +
        (win.share
          ? '<p>This tab also belongs to a shared window. Its separate link follows it if moved.</p>'
          : '')) +
      '<p>Any browser signed in to the approving account can connect. Access lasts one hour by default.</p>' +
      '<label>Permissions<select id="mode"><option value="read">View only</option><option value="control">View and control</option></select></label><br>' +
      '<label><input type="checkbox" id="requireCode"> Require an access code on every connection</label>' +
      '<div id="linkCodeFields" hidden><p>Choose 6–12 letters or digits. Uppercase and lowercase matter. Enter the same code each time you connect from a browser or phone.</p>' +
      '<div class="code-fields"><label>Access code<input id="linkCode" type="password" autocomplete="new-password" autocapitalize="none" spellcheck="false"></label>' +
      '<label>Confirm code<input id="confirmCode" type="password" autocomplete="new-password" autocapitalize="none" spellcheck="false"></label></div></div>' +
      (whole
        ? ''
        : workspaceKey
          ? '<label><input type="checkbox" id="rememberTab"> Reconnect this saved tab for 30 days</label><p>Each launch shares the new shell with the same permission. Revoke access here or in your browser.</p>'
          : tab.workspace
            ? '<p>Reconnect is unavailable. Check your system keychain or relaunch the saved workspace.</p>'
            : '') +
      '<details><summary>Web app address</summary><label>Trusted HTTPS site<input id="site"></label><p>Only use a site you trust. Its code can read your session.</p></details>' +
      '<footer><button data-cancel>Cancel</button><button class="primary" id="make">Enable remotely</button></footer>',
    whole ? 'windowSetup' : 'link',
  );
  $('site').value = config.site || 'https://app.terminalprism.com/';
  $('requireCode').onchange = () => {
    const enabled = $('requireCode').checked;
    $('linkCodeFields').hidden = !enabled;
    if (enabled) $('linkCode').focus();
    else $('linkCode').value = $('confirmCode').value = '';
  };
  const make = $('make');
  make.onclick = async () => {
    if (make.disabled || pairingInProgress || (whole ? win.share : remote)) return;
    try {
      const site = PrismChannel.endpoint($('site').value, true);
      if (site.protocol !== 'https:') throw Error();
      const control = $('mode').value === 'control';
      const key = !whole && $('rememberTab')?.checked ? workspaceKey : '';
      if (key && site.origin !== 'https://app.terminalprism.com') {
        return toast('Remembered links require app.terminalprism.com.');
      }
      let code = '';
      if ($('requireCode').checked) {
        code = $('linkCode').value;
        if (!validLinkCode(code)) return toast('Use 6–12 characters from A–Z, a–z or 0–9.');
        if (code !== $('confirmCode').value) return toast('The access codes do not match.');
        $('linkCode').value = $('confirmCode').value = '';
      }
      make.disabled = true;
      if (config.site !== site.href) post('save', { settings: { ...config, site: site.href } });
      if (whole) {
        const pinVerifier = code ? await derivePinVerifier(code) : null;
        if (win.id !== parent || win.share || openPanel !== 'windowSetup' || $('make') !== make)
          return;
        hide();
        post('shareStart', { window: parent, site: site.href, control, pinVerifier });
        toast('Approve window sharing in your browser.');
      } else await beginLink(site, control, key, null, make, code);
    } catch {
      toast('Could not start pairing. Check the HTTPS web app address.');
      make.disabled = false;
    }
  };
}
async function beginLink(site, control, key = '', saved = null, source = null, code = '') {
  if (pairingInProgress || remote || ended) return;
  pairingInProgress = true;
  try {
    const pinVerifier = saved
      ? saved.pinVerifier
      : code
        ? await derivePinVerifier(code)
        : undefined;
    await startLink(site, control, key, saved, source, pinVerifier);
  } finally {
    pairingInProgress = false;
  }
}
async function startLink(site, control, key, saved, source, pinVerifier, scope = null) {
  const persistent = !!key;
  const room = saved?.room || PrismChannel.roomId(),
    secret = saved?.secret || PrismChannel.random(32),
    proof = saved?.proof || PrismChannel.random(32);
  const challenge = PrismChannel.encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(proof))),
  );
  const currentLabel = () =>
    scope
      ? scope.label()
      : Array.from([win.name, title(tab)].filter(Boolean).join(' · '))
          .slice(0, 200)
          .join('');
  if (scope?.closed || ended || remote || (persistent && workspaceKey !== key)) return;
  if (source && (openPanel !== 'link' || $('make') !== source)) return;
  let label = currentLabel();
  const deadline = Date.now() + 5 * 60000;
  const accept = new URL(site);
  accept.hash = new URLSearchParams({
    enable: challenge,
    ...(scope ? { windowShare: '1' } : {}),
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
    pinTimer,
    checkingPin = false,
    failedPins = 0,
    lockedUntil = 0,
    labelTimer,
    syncing = false,
    savedLabel = '',
    lastBrowserOpen = -Infinity,
    leaseUntil = 0,
    until = saved?.expires || deadline;
  async function api(action, extras = {}) {
    const native = window.webkit?.messageHandlers?.prismPair;
    const payload = { room, proof, ...extras };
    if (extras.phase === 'connect' || extras.phase === 'ready') payload.heartbeat = '1';
    if (extras.phase === 'ready') payload.accountAccess = '1';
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
    clearTimeout(pinTimer);
    clearTimeout(labelTimer);
    clearInterval(expiration);
    channel?.stop();
    if (suspend && persistent && (saved || linked)) {
      api('check', { phase: 'offline' }).catch(() => {});
    } else {
      api('disable').catch(() => {
        if (linked && !suspend)
          toast('Sharing stopped here. Check the web app to confirm revocation.');
      });
      if (persistent)
        workspaceVault('delete', key).catch(() =>
          toast('Check your system keychain and revoke this link in the browser.'),
        );
    }
    remote = null;
    if (scope) {
      post('shareEnd', { reason });
      return;
    }
    post('linked', { value: false });
    renderLink();
    if (openPanel === 'link') hide();
    toast(reason);
  }
  const expiration = setInterval(() => {
    if (channel && !approved(channel)) return;
    if (Date.now() >= until)
      stop(linked ? 'Remote access expired' : 'Pairing expired. Enable remotely to try again.');
    else if (stage === 'pending' && openPanel === 'link' && $('countdown'))
      $('countdown').textContent = remaining();
  }, 1000);
  // Timer delivery may lag when the desktop sleeps. Gate both directions and
  // the initial screen synchronously, even before the next timer callback.
  function approved(session) {
    if (stopped || !session || session !== channel) return false;
    if (Date.now() >= until) {
      stop('Remote access expired');
      return false;
    }
    if (Date.now() >= leaseUntil) {
      stop('Remote access stopped. Approval check timed out.', true);
      return false;
    }
    return true;
  }
  function send(frame) {
    if (active && approved(channel)) channel.send(frame);
  }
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
    send({ type: 'label', label });
    refreshPanel();
    clearTimeout(labelTimer);
    labelTimer = setTimeout(syncLabel, 300);
  }
  // The account service authenticates the browser. Only its in-memory private
  // key can unwrap this response. Never send the invitation itself over HTTP.
  const unlocking = new Set();
  async function unlock(session, request) {
    const { requestId, publicKey } = request || {};
    if (!approved(session) || !requestId || !publicKey || unlocking.has(requestId)) return;
    unlocking.add(requestId);
    try {
      const envelope = await PrismChannel.wrapLink(secret, room, requestId, publicKey);
      if (!approved(session)) return;
      const result = await api('check', { phase: 'unlock', requestId, publicKey, envelope });
      if (approved(session) && result.pending) stop('Remote access revoked or expired');
    } catch {
      // Expired and invalid requests cannot interrupt an active viewer.
      // A still-pending request can be retried on the next heartbeat.
    } finally {
      unlocking.delete(requestId);
    }
  }
  async function announce(session) {
    if (!approved(session)) return;
    const started = Date.now();
    try {
      const result = await api('check', { phase: 'ready' });
      if (!approved(session)) return;
      if (result.pending) return stop('Remote access revoked or expired');
      if (result.ok !== true) throw Error('Missing approval');
      leaseUntil = Date.now() + 45000;
      if (result.disconnectViewer === true && disconnectViewer()) return;
      if (Array.isArray(result.unlocks)) {
        for (const request of result.unlocks) void unlock(session, request);
      }
      const delay = Math.max(0, 5000 - (Date.now() - started));
      readyTimer = setTimeout(() => announce(session), delay);
    } catch {
      if (approved(session)) readyTimer = setTimeout(() => announce(session), 2500);
    }
  }
  function notify() {
    if (scope) {
      scope.state({ linked, active, email, status: problem || remote.status, expires: until });
    } else if (linked) post('linked', { value: true, active, email });
  }
  function update(next) {
    stage = next;
    notify();
    if (scope) return;
    renderLink();
    refreshPanel();
  }
  function disconnectViewer() {
    // A browser handoff must also release a viewer stalled in the handshake.
    if (!approved(channel)) return false;
    active = false;
    channel.stop('Viewer disconnected');
    toast('Viewer disconnected. Remote access stays enabled.');
    return true;
  }
  function connect(auth) {
    until = auth.expires;
    leaseUntil = Date.now() + 45000;
    // Only attempt limits survive a reconnect. Verification is per socket.
    let verified = false,
      pinDeadline = 0;
    function sendScreen() {
      clearTimeout(pinTimer);
      pinDeadline = 0;
      if (scope) {
        if (!approved(session)) return;
        active = true;
        update('live');
        scope.connect(send, notify);
        return;
      }
      term.write('', () => {
        if (!approved(session)) return;
        const screen = serial.serialize({ scrollback: 0 });
        if (screen.length > 180000) return stop('Reduce the window size and try again');
        const appearance = remoteAppearance();
        session.send({
          type: 'screen',
          ...size(),
          control,
          screen,
          label,
          theme: appearance.theme,
          appearance,
        });
        if (!approved(session)) return;
        active = true;
        update('live');
        toast(control ? 'Remote control connected' : 'Viewer connected');
      });
    }
    function awaitingCode() {
      if (!pinDeadline || !approved(session)) return false;
      if (Date.now() < pinDeadline) return true;
      session.stop('Access code timed out');
      return false;
    }
    function prompt(error) {
      if (!awaitingCode()) return;
      const seconds = Math.ceil((lockedUntil - Date.now()) / 1000);
      if (seconds > 0) error = 'Too many attempts. Try again in ' + seconds + ' seconds.';
      session.send(error ? { type: 'pin', error } : { type: 'pin' });
    }
    async function verifyCode(code) {
      if (!awaitingCode()) return;
      if (Date.now() < lockedUntil) return prompt();
      if (checkingPin) return prompt('Another attempt is in progress. Try again shortly.');
      checkingPin = true;
      try {
        const matches = await checkLinkCode(code, pinVerifier);
        if (!matches) {
          // Count guesses even if the viewer disconnected during derivation.
          if (++failedPins >= 5) {
            lockedUntil = Date.now() + 60000;
            failedPins = 0;
          }
          return prompt('Incorrect access code. Try again.');
        }
        if (!awaitingCode()) return;
        failedPins = 0;
        sendScreen();
      } catch {
        if (approved(session)) session.stop('Could not verify access code');
      } finally {
        checkingPin = false;
      }
    }
    const session = PrismChannel.connect({
      role: 'host',
      room,
      secret,
      relay: auth.relay,
      protocol: auth.protocol,
      onReady() {
        if (!approved(session)) return;
        update('waiting');
        announce(session);
      },
      onVerified() {
        if (verified || !approved(session)) return;
        verified = true;
        if (!pinVerifier) return sendScreen();
        update('pin');
        pinDeadline = Date.now() + 120000;
        pinTimer = setTimeout(() => {
          if (pinDeadline && approved(session)) session.stop('Access code timed out');
        }, 120000);
        prompt();
      },
      onMessage(m) {
        if (m?.type === 'pin') return verifyCode(m.pin);
        if (scope) {
          if (active && approved(session) && m) scope.message(m, control);
          return;
        }
        if (
          active &&
          control &&
          approved(session) &&
          m?.type === 'input' &&
          typeof m.text === 'string' &&
          m.text.length <= 32768
        )
          input(m.text);
      },
      onClose() {
        if (stopped || session !== channel) return;
        clearTimeout(readyTimer);
        clearTimeout(pinTimer);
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
      if (Boolean(scope) !== Boolean(auth.windowShare))
        return stop('Window approval could not be confirmed. Update Prism and pair again.');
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
                // Older builds must not resume a protected tab without checking its code.
                ...(pinVerifier ? { protectedSecret: secret, pinVerifier } : { secret }),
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
        if (stage === 'pending' && openPanel === 'link') hide();
        if (!scope) toast(email ? 'Linked to ' + email : 'Terminal linked');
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
  function openBrowser() {
    if (stopped || stage !== 'pending' || Date.now() - lastBrowserOpen < 1200) return;
    lastBrowserOpen = Date.now();
    post('browser', { url: accept.href });
  }
  // Never rebuild an open management panel on network callbacks. In particular,
  // changing the status or title must not reset keyboard focus or reopen a modal.
  function refreshPanel() {
    if (openPanel !== 'link') return;
    $('linkHeading').textContent = {
      pending: 'Waiting for approval',
      connecting: 'Linked · Connecting to relay…',
      waiting: 'Linked · Ready to connect',
      pin: 'Waiting for viewer access code',
      live: 'Device connected',
      reconnecting: 'Reconnecting…',
    }[stage];
    $('linkName').textContent = label;
    $('linkAccount').textContent = email ? 'Linked to ' + email : '';
    $('linkAccount').hidden = !email;
    $('linkProblem').textContent = problem;
    $('linkProblem').hidden = !problem;
    $('viewerControls').hidden = !active && stage !== 'pin';
  }
  function display() {
    const waiting = stage === 'pending';
    show(
      '<h2 id="linkHeading" aria-live="polite"></h2><p><strong id="linkName"></strong> · ' +
        (control ? 'View and control' : 'View only') +
        (pinVerifier ? ' · Access code required' : '') +
        '</p>' +
        (win.share ? '<p>Window access remains active if you end this tab link.</p>' : '') +
        '<p id="linkAccount" hidden></p><p id="linkProblem" role="alert" hidden></p>' +
        (waiting
          ? '<p>Sign in and choose Accept terminal in your browser. Checking automatically for <strong id="countdown">' +
            remaining() +
            '</strong>.</p>'
          : '<p>' +
            (persistent ? 'Reconnects on launch until ' : 'Access ends at ') +
            (persistent ? new Date(until).toLocaleString() : new Date(until).toLocaleTimeString()) +
            '. You can open this terminal in any browser signed in to the same account. Keep the private link secret.</p>') +
        '<div class="row link-actions"><button class="primary" id="share">' +
        (waiting ? 'Open browser again' : 'Copy private link') +
        '</button></div><div id="viewerControls" hidden><p>Disconnecting keeps your shell running and allows the viewer to reconnect.</p>' +
        '<button class="secondary" id="disconnectViewer">Disconnect viewer</button></div>' +
        '<footer><button data-cancel>Hide</button><button id="stop" class="danger fill">' +
        (waiting
          ? 'Cancel pairing'
          : persistent
            ? 'Revoke saved access'
            : 'Disable remote access') +
        '</button></footer>',
      'link',
    );
    refreshPanel();
    $('stop').onclick = () =>
      stop(persistent && !waiting ? 'Saved remote access revoked' : undefined);
    $('disconnectViewer').onclick = () => {
      if ((active || stage === 'pin') && disconnectViewer() && openPanel === 'link') hide();
    };
    $('share').onclick = () => {
      if (waiting) openBrowser();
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
    get linked() {
      return linked;
    },
    get active() {
      return active;
    },
    get label() {
      return label;
    },
    get email() {
      return email;
    },
    get status() {
      if (stage === 'reconnecting') return 'Reconnecting';
      if (stage === 'pin') return 'Waiting for viewer access code';
      return linked ? (active ? 'Device connected' : 'Linked') : 'Waiting for approval';
    },
    command(action) {
      if (action === 'browser') openBrowser();
      if (action === 'disconnect') disconnectViewer();
      if (action === 'stop') stop('Window sharing ended');
    },
    panel: display,
    output: (data) => send({ type: 'data', data }),
    resize: () => send({ type: 'size', ...size() }),
    appearance: (options) => send({ type: 'appearance', appearance: remoteAppearance(options) }),
  };
  if (scope) notify();
  else renderLink();
  if (!saved) {
    if (!scope) display();
    openBrowser();
  }
  void check();
}
boot();
