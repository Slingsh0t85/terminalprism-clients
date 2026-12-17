'use strict';
const $ = (id) => document.getElementById(id);
const paths = {
  copy: 'M9 9h12v12H9z M15 6V3H3v12h3',
  plus: 'M12 5v14M5 12h14',
  down: 'm6 9 6 6 6-6',
  close: 'm6 6 12 12M6 18 18 6',
  link: 'M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2',
  linked: 'M10 7H7a5 5 0 0 0 0 10h3M14 7h3a5 5 0 0 1 0 10h-3M7 12h10',
  sessions: 'M3 7h14v13H3z M7 4h14v12 M3 11h14',
  window: 'M3 5h18v14H3z M3 9h18',
  terminal: 'm4 6 6 6-6 6M13 18h7',
  check: 'm4 12 5 5L20 6',
  tmux: 'M2 4h20v16H2z M12 4v16M12 12h10',
  settings: 'M4 7h5m4 0h7M4 17h10m4 0h2M9 5h4v4H9zM14 15h4v4h-4z',
  edit: 'm4 16 13-13 4 4-13 13-5 1z M14 6l4 4',
  workspace: 'M3 4h18v16H3z M12 4v16M12 12h9',
  split: 'M13 3h8v8M21 3 10 14M10 5H4v15h15v-6',
  up: 'm6 15 6-6 6 6',
  star: 'm12 3 3 6 6 1-4.5 4.5 1 6-5.5-3-5.5 3 1-6L3 10l6-1z',
};
const icon = (k) =>
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[k] + '"/></svg>';
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const dot = (p) => '<i class="dot" style="color:' + esc(p.accent) + '"></i>';
const panel = $('overlay');
let id = 0,
  platform,
  fonts,
  state,
  win,
  tab,
  config,
  profile,
  term,
  search,
  serial,
  nativeSend;
let zoom = 0,
  ended = false,
  firstPaintPending = true,
  toastTimer,
  lastTheme,
  openPanel = '',
  remote = null;
const post = (op, args = {}) => nativeSend({ op, id, ...args });
const getProfile = (key) => config.profiles.find((p) => p.id === key) || config.profiles[0];
const title = (t) => t.name || t.title || 'Shell';
const ctrl = () => (platform === 'mac' ? '⌘' : 'Ctrl ⇧ ');
function toast(s) {
  clearTimeout(toastTimer);
  $('toast').textContent = s;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => ($('toast').hidden = true), 3500);
}
function hide() {
  if (openPanel === 'editor') wallpaperPicked = null;
  panel.hidden = true;
  panel.replaceChildren();
  openPanel = '';
  panel.onkeydown = null;
  if (document.hasFocus?.() !== false) term?.focus();
}
function show(html, kind = '', pop = false) {
  panel.hidden = false;
  panel.className = pop ? 'pop' : '';
  panel.innerHTML = '<section role="dialog" class="card ' + kind + '">' + html + '</section>';
  openPanel = kind;
  panel.onkeydown = null;
  panel.querySelectorAll('[data-cancel]').forEach((b) => (b.onclick = hide));
  panel.querySelector('input:not([type=color]),button')?.focus();
  return panel.firstElementChild;
}
panel.onmousedown = (e) => {
  if (e.target === panel) hide();
};
function menu(rows, anchor) {
  const box = show(
    rows
      .map((r) =>
        typeof r === 'string'
          ? r
          : '<button class="item">' +
            r[0] +
            '<span class="cut">' +
            esc(r[1]) +
            '</span><kbd>' +
            esc(r[3] || '') +
            '</kbd></button>',
      )
      .join(''),
    'menu',
    true,
  );
  if (anchor != null) {
    box.style.left = Math.max(5, Math.min(innerWidth - 275, anchor)) + 'px';
    box.style.right = 'auto';
  }
  const options = rows.filter((r) => typeof r !== 'string');
  const buttons = [...box.querySelectorAll('button')];
  buttons.forEach(
    (b, i) =>
      (b.onclick = () => {
        hide();
        options[i][2]();
      }),
  );
  panel.onkeydown = (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }
  };
}
function ask(label, body, accept, cb, danger = false) {
  show(
    '<h2>' +
      esc(label) +
      '</h2><p>' +
      esc(body) +
      '</p><footer><button data-cancel>Cancel</button><button id="yes" class="' +
      (danger ? 'danger fill' : 'primary') +
      '">' +
      esc(accept) +
      '</button></footer>',
    'ask',
  );
  $('yes').onclick = () => {
    hide();
    cb();
  };
}
function rename(windowName = false, target = id) {
  const t = state.tabs[target];
  show(
    '<h2>' +
      (windowName ? 'Name window' : 'Rename tab') +
      '</h2><p>' +
      (windowName
        ? 'Shown in the window switcher and on the title bar.'
        : 'Leave blank to follow the shell title.') +
      '</p><input maxlength="80" id="name"><footer><button data-cancel>Cancel</button><button id="saveName" class="primary">Save</button></footer>',
    'name',
  );
  $('name').value = windowName ? win.name : t.name;
  $('name').placeholder = windowName ? title(tab) : t.title;
  $('name').select();
  $('saveName').onclick = () => {
    post(windowName ? 'windowName' : 'rename', { id: target, text: $('name').value });
    hide();
  };
  $('name').onkeydown = (e) => {
    if (e.key === 'Enter') $('saveName').click();
  };
}
function picker(target = id, anchor) {
  const whole = target === null;
  const current = whole
    ? win.tabs.every((k) => state.tabs[k].profile === tab.profile)
      ? tab.profile
      : null
    : state.tabs[target].profile;
  const windowId = win.id;
  menu(
    [
      whole
        ? '<h3>Apply to every tab in this window</h3>'
        : '<h3>Apply to ' + esc(title(state.tabs[target])) + '</h3>',
      ...config.profiles.map((p) => [
        dot(p),
        p.name,
        () =>
          whole
            ? post('windowProfile', { window: windowId, text: p.id })
            : post('profile', { id: target, text: p.id }),
        p.id === current ? '✓' : p.id === config.default ? 'Default' : '',
      ]),
      '<hr>',
      [
        icon('settings'),
        'Edit profiles…',
        () => editor(current || tab.profile),
        platform === 'mac' ? '⌘,' : '',
      ],
    ],
    anchor,
  );
}
function sessions() {
  show(
    '<input id="query" placeholder="Find a window, tab or profile…" autocomplete="off"><div id="matches"></div>',
    'sessions',
  );
  let marked = 0;
  function list() {
    const q = $('query').value.toLowerCase();
    const entries = [];
    for (const p of config.profiles) {
      for (const w of state.windows)
        for (const key of w.tabs) {
          const t = state.tabs[key];
          if (
            t.profile === p.id &&
            [p.name, w.name, title(t), t.title].join(' ').toLowerCase().includes(q)
          )
            entries.push({ p, w, t });
        }
    }
    $('matches').innerHTML =
      entries
        .map(
          ({ p, w, t }, i) =>
            (entries[i - 1]?.p !== p ? '<h3>' + esc(p.name) + '</h3>' : '') +
            '<button class="item">' +
            dot(p) +
            '<span class="cut">' +
            esc(title(t)) +
            '</span><em class="cut">' +
            esc(w.name || 'Window ' + (state.windows.indexOf(w) + 1)) +
            '</em>' +
            (t.linked ? icon('link') : '') +
            (t.id === id ? icon('check') : '') +
            '</button>',
        )
        .join('') || '<p>No matching sessions</p>';
    const buttons = [...$('matches').children].filter((b) => b.tagName === 'BUTTON');
    buttons.forEach(
      (b, i) =>
        (b.onclick = () => {
          hide();
          post('select', { id: entries[i].t.id });
        }),
    );
    function mark(i) {
      buttons[marked]?.classList.remove('mark');
      marked = (i + buttons.length) % buttons.length || 0;
      buttons[marked]?.classList.add('mark');
      buttons[marked]?.scrollIntoView({ block: 'nearest' });
    }
    mark(0);
    $('query').onkeydown = (e) => {
      if (e.key === 'Enter') buttons[marked]?.click();
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        mark(marked + (e.key === 'ArrowDown' ? 1 : -1));
      }
    };
  }
  $('query').oninput = list;
  list();
}
function tabConnectionMenu(anchor) {
  const session = remote;
  if (!session?.linked) return linkPanel();
  const current = (callback) => () => {
    if (session === remote) callback();
  };
  menu(
    [
      '<h3>Tab · ' +
        esc(session.status) +
        '</h3><p class="link-owner">' +
        esc(session.email) +
        '</p>',
      ...(win.share
        ? ['<p class="link-owner">Ending this tab link leaves window access in place.</p>']
        : []),
      ...(session.active || session.status === 'Waiting for viewer PIN'
        ? [[icon('link'), 'Disconnect viewer', current(() => session.command('disconnect'))]]
        : []),
      [icon('settings'), 'Link details…', current(() => session.panel())],
      '<hr>',
      [
        icon('close'),
        session.persistent ? 'Revoke saved tab access' : 'End tab access',
        current(() => session.stop()),
      ],
    ],
    anchor,
  );
}
// Progress indicators often update OSC titles for every output burst.
// Send the first title immediately and coalesce intermediate animation frames.
let titleTimer, pendingTitle;
function queueTitle(text) {
  if (titleTimer) {
    pendingTitle = text;
    return;
  }
  post('title', { text });
  titleTimer = setTimeout(() => {
    titleTimer = null;
    if (pendingTitle !== undefined) {
      const latest = pendingTitle;
      pendingTitle = undefined;
      queueTitle(latest);
    }
  }, 180);
}
function buttonContent(button, html) {
  if (button.dataset.html === html) return;
  button.dataset.html = html;
  button.innerHTML = html;
}
function chromeBar() {
  const tabs = $('tabs');
  // Keep buttons mounted across title changes. Replacing a pressed button
  // between pointer-down and pointer-up loses the click in both web views.
  const structure = JSON.stringify(win.tabs.map((key) => {
    const t = state.tabs[key], p = getProfile(t.profile);
    return [key, t.tmux, t.linked, t.viewer, t.email, p.name, p.accent, p.bg, p.fg,
      win.share?.linked, win.share?.email, key === win.share?.selected];
  }));
  const html = win.tabs
    .map((key) => {
      const t = state.tabs[key],
        p = getProfile(t.profile);
      const linked = t.linked;
      const viaWindow = win.share?.linked;
      const details = [
        linked
          ? 'Tab shared · ' +
            (t.email || '') +
            ' · ' +
            (t.viewer ? 'Viewer connected' : 'No viewer')
          : 'Share this tab',
        viaWindow &&
          'Window shared · ' +
            win.share.email +
            (key === win.share.selected ? ' · Viewing this tab' : ''),
      ]
        .filter(Boolean)
        .join(' · ');
      const colors = '--tab-accent:' + p.accent + ';--tab-bg:' + p.bg + ';--tab-fg:' + p.fg;
      return (
        '<div class="tab ' +
        (key === id ? 'current' : '') +
        '" data-tab="' +
        key +
        '" style="' +
        esc(colors) +
        '" title="' +
        esc(title(t) + ' · ' + p.name + ' — Drag to move, double-click to rename, middle-click to close') +
        '">' +
        (t.tmux ? icon('tmux') : '') +
        '<span>' +
        esc(title(t)) +
        '</span>' +
        '<button class="tab-profile" title="' +
        esc('Change tab profile · ' + p.name) +
        '" aria-label="' +
        esc('Change profile for ' + title(t)) +
        '">' +
        dot(p) +
        icon('down') +
        '</button>' +
        '<button class="tab-link' +
        (linked ? ' live' : '') +
        (t.viewer ? ' viewing' : '') +
        '" title="' +
        esc(details) +
        '" aria-label="' +
        esc(title(t) + ' · ' + details) +
        '">' +
        icon(linked ? 'linked' : 'link') +
        '</button>' +
        '<button class="tab-close" title="Close tab" aria-label="' +
        esc('Close ' + title(t)) +
        '">' +
        icon('close') +
        '</button></div>'
      );
    })
    .join('');
  if (tabs.dataset.structure === structure && tabs.dataset.html !== html) {
    for (const el of tabs.children) {
      const t = state.tabs[el.dataset.tab];
      const label = el.querySelector('span');
      if (label.textContent === title(t)) continue;
      const name = title(t);
      label.textContent = name;
      el.title = name + ' · ' + getProfile(t.profile).name + ' — Drag to move, double-click to rename, middle-click to close';
      el.querySelector('.tab-profile').setAttribute('aria-label', 'Change profile for ' + name);
      const link = el.querySelector('.tab-link');
      link.setAttribute('aria-label', name + ' · ' + link.title);
      el.querySelector('.tab-close').setAttribute('aria-label', 'Close ' + name);
    }
    tabs.dataset.html = html;
  } else if (tabs.dataset.structure !== structure) {
    tabs.dataset.structure = structure;
    tabs.dataset.html = html;
    tabs.innerHTML = html;
    for (const el of tabs.children) {
      const key = Number(el.dataset.tab);
      // Pair the press and release on the same tab, including on WebKit without auxclick.
      let middlePressed = false;
      el.onmousedown = (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        middlePressed = true;
      };
      el.onmouseleave = () => {
        middlePressed = false;
      };
      el.onmouseup = (e) => {
        if (e.button !== 1 || !middlePressed) return;
        middlePressed = false;
        closeTab(key);
      };
      el.onclick = (e) => {
        const button = e.target.closest('button');
        if (button?.classList.contains('tab-close')) closeTab(key);
        else if (button?.classList.contains('tab-profile'))
          picker(key, button.getBoundingClientRect().x);
        else if (button?.classList.contains('tab-link')) {
          if (key === id) tabConnectionMenu(button.getBoundingClientRect().x);
          else post('tabLink', { id: key });
        } else if (key !== id) post('select', { id: key });
      };
      el.ondblclick = (e) => {
        if (!e.target.closest('button')) rename(false, key);
      };
      el.oncontextmenu = (e) => {
        e.preventDefault();
        menu(
          [
            [icon('edit'), 'Rename tab…', () => rename(false, key)],
            [icon('window'), 'Name window…', () => rename(true)],
            [dot(getProfile(state.tabs[key].profile)), 'Change profile…', () => picker(key)],
            ...(win.tabs.length > 1
              ? [[icon('split'), 'Move to new window', () => post('place', { id: key, target: 0 })]]
              : []),
            '<hr>',
            [icon('close'), 'Close tab', () => closeTab(key)],
          ],
          e.clientX,
        );
      };
    }
    tabs.querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  $('space').textContent = win.name;
  const matching = win.tabs.every((k) => state.tabs[k].profile === tab.profile);
  buttonContent($('profile'),
    icon('window') + '<span>' + (matching ? esc(profile.name) : 'Mixed') + '</span>' + icon('down'));
  remote?.rename();
  renderLink();
}
function renderLink() {
  const link = $('link');
  const shared = win?.share;
  link.classList.toggle('live', !!shared?.linked);
  link.classList.toggle('viewing', !!shared?.active);
  link.title = shared
    ? ['Window', shared.status, shared.email, win.name].filter(Boolean).join(' · ')
    : 'Share entire window';
  link.setAttribute('aria-label', link.title);
  buttonContent(link,
    icon(shared?.linked ? 'linked' : 'link') +
    (shared ? '<span class="cut">' + esc(shared.email || shared.status) + '</span>' : ''));
}
let titlePress = null;
// Window-relative coordinates stay nearly constant while the window follows the mouse.
function titleMoved(e) {
  return Math.hypot(e.screenX - titlePress.x, e.screenY - titlePress.y) >= 5;
}
$('bar').onmousedown = (e) => {
  titlePress = null;
  if (e.button !== 0 || e.target.closest('button') || (platform === 'mac' && e.ctrlKey)) return;
  const tab = e.target.closest('.tab');
  if (tab) return post('drag', { tab: Number(tab.dataset.tab) });
  titlePress = { x: e.screenX, y: e.screenY };
  // AppKit tracks a drag threshold. Qt's system move takes over the mouse immediately.
  if (platform === 'mac') post('drag', { tab: 0 });
};
document.addEventListener('mousemove', (e) => {
  if (!titlePress || !titleMoved(e)) return;
  titlePress = null;
  if (platform !== 'mac' && (e.buttons & 1)) post('drag', { tab: 0 });
});
document.addEventListener('mouseup', (e) => {
  if (!titlePress || e.button !== 0) return;
  const clicked = !titleMoved(e) && e.target.closest('#bar') && !e.target.closest('.tab, button');
  titlePress = null;
  // Use the system double-click interval and keep the drag guard above.
  if (clicked && e.detail === 2) post('zoom');
});
$('bar').oncontextmenu = (e) => {
  if (e.target.closest('.tab, button')) return;
  e.preventDefault();
  rename(true);
};
$('tabs').onwheel = (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) $('tabs').scrollLeft += e.deltaY;
};
for (const [key, sym] of Object.entries({
  add: 'plus',
  options: 'down',
  sessions: 'sessions',
  link: 'link',
}))
  $(key).innerHTML = icon(sym);
$('add').onclick = (e) => action(e.shiftKey || e.altKey ? 'new' : 'tab');
$('options').onclick = () =>
  menu(
    [
      [icon('plus'), 'New tab', () => action('tab'), ctrl() + 'T'],
      [icon('window'), 'New window', () => action('new'), ctrl() + 'N'],
      ...(platform === 'windows'
        ? []
        : [[icon('tmux'), 'New tmux tab', () => action('tmux'), platform === 'mac' ? '⇧⌘T' : '']]),
      [icon('terminal'), 'New default window', () => action('fresh')],
      '<hr>',
      [icon('workspace'), 'Saved Workspaces…', workspaces, platform === 'mac' ? '⇧⌘B' : 'Ctrl ⇧ B'],
      ...(config.workspaces || [])
        .slice(0, 3)
        .map((ws, i) => [
          icon('up'),
          ws.name,
          () => launchWorkspace(ws.id),
          (platform === 'mac' ? '⇧⌘' : 'Ctrl ⇧ ') + (i + 1),
        ]),
      '<hr>',
      [icon('edit'), 'Rename tab…', () => rename()],
      [icon('window'), 'Name window…', () => rename(true)],
      ...(win.tabs.length > 1
        ? [[icon('split'), 'Move tab to new window', () => action('split')]]
        : []),
      [icon('settings'), 'Edit profiles…', () => action('profiles')],
    ],
    $('add').getBoundingClientRect().x,
  );
$('add').oncontextmenu = (e) => {
  e.preventDefault();
  $('options').click();
};
$('profile').onclick = () => picker(null);
$('sessions').onclick = sessions;
$('link').onclick = () => manageWindowLink();

function closeTab(key) {
  const close = () => {
    if (key === id) remote?.suspend();
    post('close', { id: key });
  };
  if (state.tabs[key].linked)
    ask(
      'Close linked tab?',
      'This disconnects the viewer and ends the local session.',
      'Close tab',
      close,
      true,
    );
  else close();
}
function launchWorkspace(key) {
  hide();
  post('launchWorkspace', { key });
}
function saveWorkspaceSettings(settings, launchKey = '') {
  post('saveWorkspaces', { settings, key: launchKey });
}
function action(a) {
  if (!term) return;
  switch (a) {
    case 'new':
    case 'fresh':
    case 'tmux':
    case 'tab':
      hide();
      post('new', {
        id: a === 'fresh' ? 0 : id,
        window: ['new', 'fresh'].includes(a),
        tmux: a === 'tmux',
      });
      break;
    case 'close':
      if (!panel.hidden) hide();
      else closeTab(id);
      break;
    case 'closeWindow':
      if (win.tabs.length === 1) closeTab(id);
      else
        ask(
          'Close ' + win.tabs.length + ' tabs?',
          'This ends every local shell in this window.',
          'Close window',
          () => post('closeWindow'),
          true,
        );
      break;
    case 'rename':
      rename();
      break;
    case 'windowName':
      rename(true);
      break;
    case 'split':
      post('place', { target: 0 });
      break;
    case 'workspaces':
      workspaces();
      break;
    case 'profiles':
      editor(tab.profile);
      break;
    case 'picker':
      picker();
      break;
    case 'sessions':
      sessions();
      break;
    case 'link':
      tabConnectionMenu($('tabs').querySelector('.current .tab-link')?.getBoundingClientRect().x);
      break;
    case 'next':
    case 'prev':
      post('select', {
        id: win.tabs[
          (win.tabs.indexOf(id) + (a === 'next' ? 1 : -1) + win.tabs.length) % win.tabs.length
        ],
      });
      break;
    case 'clear':
      term.clear();
      break;
    case 'larger':
    case 'smaller':
    case 'reset':
      zoom = a === 'reset' ? 0 : zoom + (a === 'larger' ? 1 : -1);
      applyTheme();
      break;
    case 'find':
      show(
        '<div class="row"><input id="find" placeholder="Find in terminal"><button id="back">' +
          icon('up') +
          '</button><button id="fwd">' +
          icon('down') +
          '</button><button data-cancel>' +
          icon('close') +
          '</button></div>',
        'find',
        true,
      );
      $('fwd').onclick = () => search.findNext($('find').value);
      $('back').onclick = () => search.findPrevious($('find').value);
      $('find').oninput = () => $('fwd').click();
      $('find').onkeydown = (e) => {
        if (e.key === 'Enter') $(e.shiftKey ? 'back' : 'fwd').click();
      };
      break;
  }
}
document.addEventListener(
  'keydown',
  (e) => {
    if (panel.querySelector('dialog[open]')) return;
    if (!panel.hidden && e.key === 'Escape') {
      e.preventDefault();
      hide();
      return;
    }
    const shortcut = platform === 'mac' ? e.metaKey && e.shiftKey : e.ctrlKey && e.shiftKey;
    if (shortcut && !e.altKey && panel.hidden) {
      const number = /^Digit[1-9]$/.test(e.code) && Number(e.code.slice(-1));
      const workspace = number && config.workspaces?.[number - 1];
      if (workspace || e.code === 'KeyB') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) workspace ? launchWorkspace(workspace.id) : workspaces();
        return;
      }
    }
    if (e.ctrlKey && e.key === 'Tab') {
      e.preventDefault();
      action(e.shiftKey ? 'prev' : 'next');
      return;
    }
    if (platform === 'mac' ? e.metaKey : e.ctrlKey && e.shiftKey) {
      const key = e.key.toLowerCase();
      if (/^[1-9]$/.test(key) && win.tabs[key - 1]) {
        e.preventDefault();
        post('select', { id: win.tabs[key - 1] });
        return;
      }
      if (platform !== 'mac' && panel.hidden) {
        const op = {
          t: 'tab',
          n: 'new',
          w: 'close',
          p: 'sessions',
          f: 'find',
          i: 'rename',
          l: 'link',
          ',': 'profiles',
        }[key];
        if (op) {
          e.preventDefault();
          e.stopImmediatePropagation();
          action(op);
        }
        if (key === 'c' || key === 'v') {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (key === 'v') post('paste');
          else if (term.hasSelection()) post('copy', { text: term.getSelection() });
        }
      }
    }
  },
  true,
);
// A PTY has a single grid. Track the last local size for background tabs,
// and keep independent requests on the tab and window link lifetimes.
let localSize;
function fit() {
  if (!term) return;
  const cell = PrismFont.cell(term);
  const screen = $('screen');
  if (win.active === id && cell?.width && cell.height && screen.clientWidth && screen.clientHeight) {
    localSize = {
      cols: Math.max(2, Math.floor((screen.clientWidth - 14) / cell.width)),
      rows: Math.max(1, Math.floor(screen.clientHeight / cell.height)),
    };
  }
  localSize ??= size();
  const requested = viewportOwner?.viewport;
  const { cols, rows } = requested || localSize;
  screen.classList.toggle('remote-size', !!requested);
  screen.title = requested ? 'Following the browser. Click or type to use this window’s size.' : '';
  if (term.element && cell?.width && cell.height) {
    const width = Math.ceil(cols * cell.width + 14);
    const height = Math.ceil(rows * cell.height);
    const scale = Math.min(1, screen.clientWidth / width, screen.clientHeight / height);
    const style = term.element.style;
    style.width = requested ? width + 'px' : '';
    style.height = requested ? height + 'px' : '';
    style.transform = requested && scale > 0 && scale < 1 ? 'scale(' + scale + ')' : '';
  }
  if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
}
const size = () => ({ cols: term.cols, rows: term.rows });
// Native Edit commands must leave WebKit's ordinary text controls alone.
function canPasteImage() {
  return !!term && !ended && panel.hidden && win?.active === id;
}
function copyTerminalSelection() {
  if (!panel.hidden || win?.active !== id || !term?.hasSelection()) return false;
  post('copy', { text: term.getSelection() });
  return true;
}
function input(bytes) {
  if (ended) return;
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  for (let i = 0; i < data.length; i += 16384)
    post('input', { text: btoa(String.fromCharCode(...data.subarray(i, i + 16384))) });
}
// Track the normal buffer independently. tmux and other full-screen apps
// own their alternate screen and copy mode. Never send them navigation keys.
function followOutput(view) {
  const normal = view.buffer.normal;
  let following = normal.viewportY === normal.baseY;
  let base = normal.baseY;
  view.onScroll(() => {
    if (view.buffer.active.type !== 'normal') return;
    // New output can move the base before the display catches up. Only
    // a change of viewport within the existing history pauses following.
    if (normal.baseY === base || normal.viewportY === normal.baseY)
      following = normal.viewportY === normal.baseY;
    base = normal.baseY;
  });
  function sync() {
    if (view.buffer.active.type !== 'normal') return;
    base = normal.baseY;
    if (following && normal.viewportY !== base) view.scrollToBottom();
    if (normal.viewportY === base) following = true;
  }
  view.onWriteParsed(sync);
  view.onResize(sync);
}
function start() {
  const appearance = terminalOptions();
  term = new Terminal({
    allowProposedApi: true,
    scrollback: 12000,
    scrollOnUserInput: false,
    macOptionIsMeta: true,
    // Drag locally even when tmux or Claude enables mouse reporting.
    // Option forwards the gesture. xterm still forwards the wheel normally.
    mouseEventsRequireAlt: platform === 'mac',
    minimumContrastRatio: 1,
    ...appearance,
  });
  term.loadAddon(new Unicode11Addon.Unicode11Addon());
  term.unicode.activeVersion = '11';
  search = new SearchAddon.SearchAddon();
  term.loadAddon(search);
  serial = new SerializeAddon.SerializeAddon();
  term.loadAddon(serial);
  term.open($('screen'));
  followOutput(term);
  // xterm also emits device reports via onData. Only user interaction
  // should reclaim the grid, so listen for physical input separately.
  $('screen').onpointerdown = () => {
    takeLocalControl();
    term.focus();
  };
  $('screen').onpaste = $('screen').onbeforeinput = takeLocalControl;
  term.onKey(takeLocalControl);
  term.onData(input);
  term.onBinary((s) => input(Uint8Array.from(s, (c) => c.charCodeAt(0))));
  term.onTitleChange(queueTitle);
  if (platform === 'windows')
    term.parser.registerOscHandler(7, (s) => {
      try {
        const u = new URL(s);
        if (u.protocol === 'file:' && !u.host)
          post('cwd', { text: decodeURIComponent(u.pathname.slice(1)) });
      } catch {}
      return true;
    });
  fit();
  post('ready', size());
  term.onResize(() => {
    post('size', size());
    remote?.resize();
    sendWindowFrame({ type: 'size', ...size() });
  });
  new ResizeObserver(fit).observe($('screen'));
  document.fonts.ready.then(fit);
  term.focus();
}
function receive(m) {
  switch (m.event) {
    case 'init':
      ({ id, platform } = m);
      fonts = PrismFont.choices(m.fonts, platform);
      document.body.className = platform;
      break;
    case 'shareHost':
      windowHost = createWindowHost(m);
      return;
    case 'shareFrame':
      windowHost?.frame(m);
      return;
    case 'shareResize':
      if (windowFeed?.ready && win.share?.control && m.host === windowFeed.host &&
          m.stream === windowFeed.stream && !ended) {
        setViewport(windowFeed, m);
      }
      return;
    case 'shareAction':
      if (windowHost) {
        if (m.action === 'stop' && !remote) {
          windowHost.end();
          post('shareEnd');
        } else remote?.command(m.action);
      }
      return;
    case 'shareEnd':
      windowHost?.end();
      return;
    case 'layout':
      if (windowHost) return windowHost.layout(m);
      const previous = win;
      state = m;
      tab = m.tabs[id];
      if (!tab) return;
      win = m.windows.find((w) => w.tabs.includes(id));
      if (
        openPanel === 'windowLink' &&
        (previous?.id !== win.id || !win.share || (!previous?.share?.linked && win.share.linked))
      )
        hide();
      if (win.share?.linked && previous?.share?.host !== win.share.host)
        toast('This tab is shared with ' + win.share.email + ' through this window.');
      config = m.settings || defaults();
      profile = getProfile(tab.profile);
      chromeBar();
      if (!term) {
        start();
        if (tab.workspace) restoreWorkspaceLink();
      } else if (tab.workspace) checkWorkspaceIdentity();
      if (lastTheme !== JSON.stringify(profile)) {
        lastTheme = JSON.stringify(profile);
        applyTheme();
      }
      updateWindowFeed();
      if (win.active === id) {
        fit();
        if (m.focus === id && panel.hidden) term.focus();
        if (platform === 'mac' && firstPaintPending) {
          firstPaintPending = false;
          // The first callback runs before paint. Give WebKit a frame to
          // composite the themed window before native code removes the old tab.
          requestAnimationFrame(() => requestAnimationFrame(() => post('firstPaint')));
        }
      }
      break;
    case 'data': {
      const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
      const feed = windowFeed;
      term.write(bytes, () => {
        post('ack');
        if (feed && feed === windowFeed) sendWindowFrame({ type: 'data', data: m.data });
      });
      remote?.output(m.data);
      break;
    }
    case 'exit':
      ended = true;
      remote?.suspend();
      const endingFeed = windowFeed;
      term.write(
        '\r\n\x1b[2m[' + (m.error || 'Session ended') + ' · Press Enter to close]\x1b[0m\r\n',
      );
      term.write('', () => {
        if (endingFeed && endingFeed === windowFeed) sendWindowFrame({ type: 'ended' });
      });
      term.onKey(({ domEvent: e }) => {
        if (e.key === 'Enter') post('close');
      });
      break;
    case 'wallpaperPicked':
      receiveWallpaper(m);
      break;
    case 'background':
      receiveBackground(m);
      break;
    case 'workspaceSnapshot':
      editWorkspace(m.workspace);
      break;
    case 'profilesApplied': {
      const button = $('apply');
      if (button && openPanel === 'editor') {
        button.textContent = 'Applied';
        clearTimeout(button.resetLabel);
        button.resetLabel = setTimeout(() => (button.textContent = 'Apply'), 1200);
      }
      break;
    }
    case 'workspacesSaved':
      hide();
      toast('Workspaces saved');
      break;
    case 'vaultResult':
      handleVaultResult(m);
      break;
    case 'error':
      toast(m.text);
      break;
    case 'imagePath':
      if (!canPasteImage()) return;
      takeLocalControl();
      term.paste(m.path);
      break;
    case 'paste':
      takeLocalControl();
      term.paste(m.text);
      break;
    case 'action':
      action(m.action);
      break;
    case 'focus':
      if (panel.hidden) {
        fit();
        term?.focus();
      }
      break;
    case 'control':
      if (panel.hidden) {
        takeLocalControl();
        input(Uint8Array.of(m.code));
      }
      break;
    case 'drop':
      $('drop').textContent = win.share
        ? 'Move tab here and share it with ' + (win.share.email || 'this window')
        : 'Move tab here';
      document.body.classList.toggle('dropping', m.show);
      break;
    case 'place': {
      const others = [...$('tabs').children].filter((el) => Number(el.dataset.tab) !== m.tab);
      const index = others.filter((el) => {
        const r = el.getBoundingClientRect();
        return m.y > 42 || m.x > r.x + r.width / 2;
      }).length;
      post('place', { id: m.tab, target: m.target, index });
      break;
    }
  }
}
window.receive = receive;
function connect(send) {
  nativeSend = send;
  post('loaded');
}
function boot() {
  if (window.webkit?.messageHandlers?.prism)
    connect((m) => window.webkit.messageHandlers.prism.postMessage(m));
  else if (window.qt) {
    const s = document.createElement('script');
    s.src = 'qrc:///qtwebchannel/qwebchannel.js';
    s.onload = () =>
      new QWebChannel(qt.webChannelTransport, (channel) =>
        connect((m) => channel.objects.prism.post(JSON.stringify(m))),
      );
    document.head.append(s);
  }
}
