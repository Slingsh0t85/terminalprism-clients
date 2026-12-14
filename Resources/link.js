'use strict';
function linkPanel() {
  if (remote) return remote.panel();
  if (ended) return toast('This session has ended.');
  if (!crypto.subtle) return toast('Encryption is unavailable in this web view.');
  show(
    '<h2>Remote access</h2><p>Accept this terminal in your browser. You can connect from another device signed into the same account with the private link. Access lasts up to one hour.</p>' +
      '<label>Permissions<select id="mode"><option value="read">View only</option><option value="control">View and control this shell</option></select></label><br>' +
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
      await beginLink(site, control);
    } catch {
      toast('Could not start pairing. Check the HTTPS web app address.');
      if ($('make')) $('make').disabled = false;
    }
  };
}
async function beginLink(site, control) {
  const room = PrismChannel.random(16),
    secret = PrismChannel.random(32),
    proof = PrismChannel.random(32);
  const challenge = PrismChannel.encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(proof))),
  );
  const label = [win.name, title(tab)].filter(Boolean).join(' · ');
  const accept = new URL(site),
    invite = new URL(site);
  accept.hash = new URLSearchParams({
    enable: challenge,
    room,
    secret,
    label,
    mode: control ? 'control' : 'view',
  });
  invite.hash = new URLSearchParams({ room, secret, label });
  let stage = 'pending',
    channel,
    active = false,
    stopped = false,
    tries = 0,
    timeout,
    until = Date.now() + 10 * 60000;
  async function api(action) {
    const res = await fetch(new URL('/api/' + action, site), {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ room, proof }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw Error('Unavailable');
    return res.json();
  }
  function stop(reason = 'Remote access disabled') {
    if (stopped) return;
    stopped = true;
    active = false;
    clearTimeout(timeout);
    clearInterval(expiration);
    channel?.stop();
    api('disable').catch(() => {});
    remote = null;
    post('linked', { value: false });
    if (openPanel === 'link') hide();
    toast(reason);
  }
  const expiration = setInterval(() => {
    if (Date.now() >= until) stop('Remote access expired');
  }, 2000);
  function update(next) {
    stage = next;
    if (openPanel === 'link') display();
  }
  function connect(auth) {
    until = auth.expires;
    const session = PrismChannel.connect({
      role: 'host',
      room,
      secret,
      relay: auth.relay,
      protocol: auth.protocol,
      onReady() {
        tries = 0;
        update('waiting');
      },
      onVerified() {
        if (stopped || Date.now() >= until) return stop();
        term.write('', () => {
          if (stopped || session !== channel || Date.now() >= until) return;
          const screen = serial.serialize({ scrollback: 0 });
          if (screen.length > 180000) return stop('Reduce the window size and try again');
          session.send({ type: 'screen', ...size(), control, screen, theme: terminalOptions().theme });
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
          m.type === 'input' &&
          typeof m.text === 'string' &&
          m.text.length <= 32768
        )
          input(m.text);
      },
      onClose() {
        if (stopped) return;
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
    try {
      const auth = await api('check');
      if (stopped) return;
      if (auth.pending) {
        if (stage !== 'pending') return stop('Session expired');
        timeout = setTimeout(check, 1800);
        return;
      }
      connect(auth);
    } catch {
      if (stopped) return;
      if (++tries >= 5) return stop('Web app unavailable. Check the site and try again.');
      timeout = setTimeout(check, 2500);
    }
  }
  function display() {
    const waiting = stage === 'pending';
    const heading = {
      pending: 'Accept in your browser',
      waiting: 'Ready to connect',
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
        (waiting
          ? '<p>Sign in and choose Accept terminal within ten minutes. This tab stays local until you accept.</p>'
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
        post('copy', { text: invite.href });
        toast('Private link copied');
      }
    };
  }
  remote = {
    stop,
    panel: display,
    output: (data) => {
      if (active) channel.send({ type: 'data', data });
    },
    resize: () => {
      if (active) channel.send({ type: 'size', ...size() });
    },
  };
  post('linked', { value: true });
  display();
  post('browser', { url: accept.href });
  timeout = setTimeout(check, 1500);
}
boot();
