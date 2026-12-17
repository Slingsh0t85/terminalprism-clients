'use strict';

const workspaceTabs = (workspace) => workspace.windows.flatMap((w) => w.tabs);
const workspaceTab = (profileId = profile.id) => ({
  id: crypto.randomUUID(),
  name: '',
  profile: profileId,
  cwd: '',
  kind: 'shell',
  host: '',
  session: '',
  command: '',
  create: false,
});
const workspaceWindow = (tab = workspaceTab()) => ({ id: crypto.randomUUID(), name: '', active: 0, tabs: [tab] });

function workspaces() {
  const list = config.workspaces || [];
  const count = (n, item) => n + ' ' + item + (n === 1 ? '' : 's');
  const rows = list
    .map((ws, i) => {
      const tabs = workspaceTabs(ws);
      const hotkey = (platform === 'mac' ? '⇧⌘' : 'Ctrl ⇧ ') + (i + 1);
      const accents = [...new Set(tabs.map((t) => t.profile))]
        .slice(0, 3)
        .map((p) => dot(getProfile(p)))
        .join('');
      return `<div class="row ws-entry">
      <button class="item grow" data-launch="${i}" title="Launch ${esc(ws.name)}">
        <span class="ws-dots">${accents}</span>
        <span class="grow cut"><strong>${esc(ws.name)}</strong>
        <small>${count(ws.windows.length, 'window')} · ${count(tabs.length, 'tab')}${config.startupWorkspace === ws.id ? ' · Opens at startup' : ''}</small></span>
        ${i < 9 ? '<kbd>' + hotkey + '</kbd>' : ''}<span class="ws-open">Launch</span>
      </button>
      <button data-edit="${i}" title="Edit ${esc(ws.name)}" aria-label="Edit ${esc(ws.name)}">${icon('edit')}</button>
    </div>`;
    })
    .join('');
  const card = show(
    `
    <div class="row ws-head"><h2 class="grow">Saved Workspaces</h2>
      <button data-cancel aria-label="Close">${icon('close')}</button>
    </div>
    ${rows || '<p>Save a group of terminal windows and tabs, then open them together with one shortcut.</p>'}
    <div class="ws-actions">
      <button id="ws-new" class="primary">${icon('plus')} New workspace</button>
      <button id="ws-capture" class="secondary">${icon('window')} Save current layout</button>
      <button id="ws-pair" class="secondary" title="One SSH host, two named tmux sessions">${icon('tmux')} SSH pair</button>
    </div>`,
    'ws-list',
  );
  card.querySelectorAll('[data-launch]').forEach((button) => {
    button.onclick = () => launchWorkspace(list[button.dataset.launch].id);
  });
  card.querySelectorAll('[data-edit]').forEach((button) => {
    button.onclick = () => editWorkspace(list[button.dataset.edit]);
  });
  $('ws-new').onclick = () => editWorkspace();
  $('ws-capture').onclick = () => post('captureWorkspace');
  $('ws-pair').onclick = () => workspacePair();
  (card.querySelector('[data-launch]') || $('ws-new')).focus();
}

// Enter the shared host once. The resulting tabs remain independently editable.
function workspacePair() {
  show(
    `
    <h2>Two tmux sessions over SSH</h2>
    <p>Use an SSH alias or a destination such as andy@server. Prism uses your existing SSH configuration and agent.</p>
    <label>SSH destination<input id="pair-host" placeholder="user@host" maxlength="320" autocomplete="off" spellcheck="false"></label>
    <div class="row ws-pair-row">
      <label class="grow">First session<input id="pair-a" maxlength="128" placeholder="development" spellcheck="false"></label>
      <label class="grow">Second session<input id="pair-b" maxlength="128" placeholder="monitoring" spellcheck="false"></label>
    </div>
    <div class="row ws-pair-row">
      <label class="grow">Profile<select id="pair-profile">${workspaceProfiles(profile.id)}</select></label>
      <label class="grow">Open in<select id="pair-layout"><option value="tile">Two tiled windows</option><option value="tabs">Two tabs</option></select></label>
    </div>
    <label class="ws-check"><input type="checkbox" id="pair-create"> Create missing sessions on the server</label>
    <footer><button id="pair-cancel">Back</button><button class="primary" id="pair-next">Review workspace</button></footer>`,
    'ws-pair',
  );
  $('pair-cancel').onclick = workspaces;
  $('pair-next').onclick = () => {
    const host = $('pair-host').value.trim();
    const sessions = [$('pair-a').value.trim(), $('pair-b').value.trim()];
    if (!workspaceHost(host))
      return workspaceError('pair-host', 'Enter a valid SSH alias or user@host.');
    const invalid = sessions.findIndex((s) => !workspaceSession(s));
    if (invalid !== -1) return workspaceError(invalid ? 'pair-b' : 'pair-a', workspaceSessionHint);
    if (sessions[0] === sessions[1])
      return workspaceError('pair-b', 'Choose two different session names.');
    const tabs = sessions.map((session) => ({
      ...workspaceTab($('pair-profile').value),
      kind: 'ssh',
      host,
      session,
      name: session.slice(0, 80),
      create: $('pair-create').checked,
    }));
    const tile = $('pair-layout').value === 'tile';
    editWorkspace({
      name: 'Morning workspace',
      layout: tile ? 'tile' : 'cascade',
      windows: tile
        ? tabs.map((t) => ({ ...workspaceWindow(t), name: t.name }))
        : [{ name: host.slice(0, 80), active: 0, tabs }],
    });
  };
  workspaceEnter('pair-next');
}

function workspaceProfiles(selected) {
  return config.profiles
    .map(
      (p) =>
        `<option value="${esc(p.id)}"${selected === p.id ? ' selected' : ''}>${esc(p.name)}</option>`,
    )
    .join('');
}

function workspaceHost(host) {
  const parts = host.split('@');
  if (
    host.length > 320 ||
    parts.length > 2 ||
    (parts.length === 2 && !/^[\w][\w.+-]{0,63}$/.test(parts[0]))
  )
    return false;
  const address = parts.at(-1);
  if (/^\w[\w.-]{0,254}$/.test(address)) return true;
  if (!/^[\da-f:.]+$/i.test(address) || !address.includes(':')) return false;
  try {
    return !!new URL('https://[' + address + ']/').hostname;
  } catch {
    return false;
  }
}

const workspaceSession = (name) => /^\w[\w-]{0,127}$/.test(name);
const workspaceSessionHint =
  'Use letters, digits, underscores or hyphens for the tmux name. Start with a letter, digit or underscore.';
function workspaceError(field, message) {
  $(field).focus();
  toast(message);
}
function workspaceEnter(button) {
  panel.onkeydown = (e) => {
    if (
      e.key === 'Enter' &&
      !e.isComposing &&
      e.target.tagName === 'INPUT' &&
      e.target.type !== 'checkbox'
    ) {
      e.preventDefault();
      $(button).click();
    }
  };
}

function editWorkspace(snapshot) {
  const draft = structuredClone(
    snapshot || { name: '', layout: 'cascade', windows: [workspaceWindow()] },
  );
  if (
    !draft.windows?.length ||
    draft.windows.length > 16 ||
    workspaceTabs(draft).length > 32 ||
    draft.windows.some((w) => !w.tabs?.length)
  ) {
    return toast('Save up to 16 windows and 32 tabs in a workspace.');
  }
  for (const w of draft.windows) {
    // Older workspaces used tab IDs only. Pin the original first ID before reordering.
    w.id = (draft.id && (w.id || w.tabs[0].id)) || crypto.randomUUID();
    if (!w.tabs[w.active]) w.active = 0;
    w.tabs = w.tabs.map((t) => ({
      ...workspaceTab(),
      ...t,
      id: draft.id && t.id ? t.id : crypto.randomUUID(),
      profile: config.profiles.some((p) => p.id === t.profile) ? t.profile : config.default,
    }));
  }
  const key = draft.id || crypto.randomUUID();
  const current = (config.workspaces || []).find((w) => w.id === config.startupWorkspace);
  let startup = current?.id === key;
  let wi = 0,
    ti = draft.windows[0].active;
  const tabLabel = (tab, i) => tab.name.trim() || tab.session || tab.host || 'Tab ' + (i + 1);
  const windowLabel = (w, i) => w.name?.trim() || 'Window ' + (i + 1);
  const selected = (a, b) => (a === b ? ' selected' : '');
  const checked = (value) => (value ? ' checked' : '');

  function reorder(field, index, length) {
    if (length < 2) return '';
    return `<div class="row ws-order">
      <button id="ws-${field}-up" aria-label="Move ${field} up" title="Move ${field} up"${index ? '' : ' disabled'}>${icon('up')}</button>
      <button id="ws-${field}-down" aria-label="Move ${field} down" title="Move ${field} down"${index < length - 1 ? '' : ' disabled'}>${icon('down')}</button>
    </div>`;
  }

  function render(focus = 'ws-tab') {
    const w = draft.windows[wi];
    const t = w.tabs[ti];
    const ssh = t.kind === 'ssh';
    const tmux = t.kind === 'tmux';
    const command = t.kind === 'command';
    const canAdd = workspaceTabs(draft).length < 32;
    const card = show(
      `
      <div class="row ws-head"><h2 class="grow">${draft.id ? 'Edit workspace' : 'New workspace'}</h2>
        <small>${draft.windows.length} of 16 windows · ${workspaceTabs(draft).length} of 32 tabs</small>
      </div>
      <div class="ws-body">
        <div class="row ws-general">
          <label class="grow">Workspace name<input id="ws-name" maxlength="80" placeholder="Morning workspace" value="${esc(draft.name)}"></label>
          <label>Window layout<select id="ws-layout">
            <option value="cascade">Cascade</option>
            <option value="tile"${selected(draft.layout, 'tile')}>Tile</option>
            ${draft.layout === 'saved' || draft.windows.some((w) => w.frame) ? '<option value="saved"' + selected(draft.layout, 'saved') + '>Saved positions</option>' : ''}
          </select></label>
          <label class="ws-check"><input id="ws-auto" type="checkbox"${checked(startup)}> Open at startup</label>
        </div>
        <p class="ws-warning" id="ws-warning"${startup ? '' : ' hidden'}>Prism will run these sessions and commands every time it starts.${current && current.id !== key ? ' This replaces “' + esc(current.name) + '” at startup.' : ''}${platform === 'mac' ? ' Hold Shift at launch to skip.' : ''}</p>
        <div class="ws-split">
          <aside aria-label="Windows and tabs">
            ${draft.windows
              .map(
                (entry, i) => `
              <div class="row ws-window">
                <button data-window="${i}" class="grow" title="Edit window">${icon('window')}<span class="cut">${esc(windowLabel(entry, i))}</span></button>
                <button data-add="${i}" title="Add tab" aria-label="Add tab to window ${i + 1}"${canAdd ? '' : ' disabled'}>${icon('plus')}</button>
              </div>
              ${entry.tabs
                .map(
                  (tab, j) => `
                <button class="item${wi === i && ti === j ? ' chosen' : ''}" data-w="${i}" data-t="${j}">
                  ${dot(getProfile(tab.profile))}<span class="grow cut">${esc(tabLabel(tab, j))}</span>
                  ${entry.active === j && entry.tabs.length > 1 ? icon('check') : ''}
                </button>`,
                )
                .join('')}`,
              )
              .join('')}
            <button class="item" id="ws-add-window"${canAdd && draft.windows.length < 16 ? '' : ' disabled'}>${icon('plus')} Add window</button>
          </aside>
          <div class="ws-fields">
            <div class="row">
              <label class="grow">Window name<input id="ws-window" maxlength="80" value="${esc(w.name)}" placeholder="Window ${wi + 1}"></label>
              ${reorder('window', wi, draft.windows.length)}
              ${draft.windows.length > 1 ? '<button class="danger" id="ws-remove-window" aria-label="Remove window" title="Remove window">' + icon('close') + '</button>' : ''}
            </div>
            <div class="row">
              <label class="grow">Tab name<input id="ws-tab" maxlength="80" value="${esc(t.name)}" placeholder="Use shell title"></label>
              <label class="grow">Profile<select id="ws-profile">${workspaceProfiles(t.profile)}</select></label>
            </div>
            <div class="row">
              <label class="grow">Start with<select id="ws-kind">
                <option value="shell">Local shell</option>
                <option value="ssh"${selected(t.kind, 'ssh')}>SSH</option>
                <option value="tmux"${selected(t.kind, 'tmux')}>${platform === 'windows' ? 'tmux via WSL' : 'Local tmux'}</option>
                <option value="command"${selected(t.kind, 'command')}>${platform === 'windows' ? 'PowerShell command' : 'Shell command'}</option>
              </select></label>
              <label class="grow">Local folder<input id="ws-cwd" placeholder="Home folder" value="${esc(t.cwd)}" spellcheck="false"></label>
            </div>
            ${
              ssh || tmux
                ? `
              <div class="row">
                ${ssh ? '<label class="grow">SSH destination<input id="ws-host" placeholder="user@host or alias" value="' + esc(t.host) + '" maxlength="320" spellcheck="false" autocomplete="off"></label>' : ''}
                <label class="grow">tmux session${ssh ? ' (optional)' : ''}<input id="ws-session" placeholder="Session name" maxlength="128" value="${esc(t.session)}" spellcheck="false"></label>
              </div>
              <label class="ws-check"><input type="checkbox" id="ws-create"${checked(t.create)}${ssh && !t.session.trim() ? ' disabled' : ''}> Create session if missing</label>
              ${ssh ? '<p>Use your SSH config or agent for authentication. Leave the session blank for a remote shell.</p>' : ''}`
                : ''
            }
            ${
              command
                ? `
              <label>Command<input id="ws-command" value="${esc(t.command)}" spellcheck="false" maxlength="4096" autocomplete="off"></label>
              <p>Runs each time this workspace opens. Commands are saved as plain text. Keep passwords and tokens out of them.</p>`
                : ''
            }
            <div class="row ws-tools">
              ${w.tabs.length > 1 ? '<label class="ws-check"><input type="checkbox" id="ws-active"' + (w.active === ti ? ' checked disabled' : '') + '> Active tab</label>' : ''}
              ${reorder('tab', ti, w.tabs.length)}
              <span class="grow"></span>
              <button id="ws-duplicate"${canAdd ? '' : ' disabled'}>Duplicate tab</button>
              ${w.tabs.length > 1 ? '<button id="ws-remove-tab" class="danger">Remove tab</button>' : ''}
            </div>
          </div>
        </div>
      </div>
      <footer>
        ${draft.id ? '<button id="ws-delete" class="danger">Delete</button>' : ''}
        <span class="grow"></span>
        <button id="ws-cancel">Cancel</button>
        <button id="ws-save" class="secondary">Save</button>
        <button id="ws-launch" class="primary">Save &amp; launch</button>
      </footer>`,
      'ws-editor',
    );

    const choice = card.querySelector('.chosen');
    const activeWindow = card.querySelector('[data-window="' + wi + '"]');
    $('ws-name').oninput = (e) => (draft.name = e.target.value);
    $('ws-auto').onchange = (e) => {
      startup = e.target.checked;
      $('ws-warning').hidden = !startup;
    };
    $('ws-layout').onchange = (e) => (draft.layout = e.target.value);
    $('ws-window').oninput = (e) => {
      w.name = e.target.value;
      activeWindow.querySelector('span').textContent = windowLabel(w, wi);
    };
    for (const [field, property] of Object.entries({
      tab: 'name',
      host: 'host',
      session: 'session',
      cwd: 'cwd',
      command: 'command',
    })) {
      const fieldEl = $('ws-' + field);
      if (fieldEl)
        fieldEl.oninput = (e) => {
          t[property] = e.target.value;
          choice.querySelector('span').textContent = tabLabel(t, ti);
          if (field === 'session' && ssh) $('ws-create').disabled = !t.session.trim();
        };
    }
    $('ws-profile').onchange = (e) => {
      t.profile = e.target.value;
      choice.querySelector('i').style.color = getProfile(t.profile).accent;
    };
    if ($('ws-active'))
      $('ws-active').onchange = () => {
        w.active = ti;
        render('ws-tab');
      };
    if ($('ws-create')) $('ws-create').onchange = (e) => (t.create = e.target.checked);
    $('ws-kind').onchange = (e) => {
      t.kind = e.target.value;
      render({ ssh: 'ws-host', tmux: 'ws-session', command: 'ws-command' }[t.kind] || 'ws-cwd');
    };
    card.querySelectorAll('[data-window]').forEach(
      (button) =>
        (button.onclick = () => {
          wi = +button.dataset.window;
          ti = draft.windows[wi].active;
          render('ws-window');
        }),
    );
    card.querySelectorAll('[data-t]').forEach(
      (button) =>
        (button.onclick = () => {
          wi = +button.dataset.w;
          ti = +button.dataset.t;
          render();
        }),
    );
    card.querySelectorAll('[data-add]').forEach(
      (button) =>
        (button.onclick = () => {
          wi = +button.dataset.add;
          const target = draft.windows[wi];
          ti = target.tabs.push(workspaceTab(target.tabs[target.active].profile)) - 1;
          render();
        }),
    );
    $('ws-add-window').onclick = () => {
      wi = draft.windows.push(workspaceWindow(workspaceTab(t.profile))) - 1;
      ti = 0;
      render('ws-window');
    };
    $('ws-duplicate').onclick = () => {
      ti = w.tabs.push({ ...structuredClone(t), id: crypto.randomUUID() }) - 1;
      render();
    };
    for (const [direction, delta] of [
      ['up', -1],
      ['down', 1],
    ]) {
      const moveWindow = $('ws-window-' + direction);
      const moveTab = $('ws-tab-' + direction);
      if (moveWindow)
        moveWindow.onclick = () => {
          draft.windows.splice(wi, 1);
          wi += delta;
          draft.windows.splice(wi, 0, w);
          render('ws-window');
        };
      if (moveTab)
        moveTab.onclick = () => {
          const activeTab = w.tabs[w.active];
          w.tabs.splice(ti, 1);
          ti += delta;
          w.tabs.splice(ti, 0, t);
          w.active = w.tabs.indexOf(activeTab);
          render();
        };
    }
    if ($('ws-remove-window'))
      $('ws-remove-window').onclick = () => {
        draft.windows.splice(wi, 1);
        wi = Math.min(wi, draft.windows.length - 1);
        ti = draft.windows[wi].active;
        render();
      };
    if ($('ws-remove-tab'))
      $('ws-remove-tab').onclick = () => {
        w.tabs.splice(ti, 1);
        ti = Math.min(ti, w.tabs.length - 1);
        if (w.active > ti) w.active--;
        render();
      };
    if ($('ws-delete'))
      $('ws-delete').onclick = () =>
        ask(
          'Delete ' + draft.name + '?',
          'This removes the saved workspace. Running terminals stay open.',
          'Delete',
          () =>
            saveWorkspaceSettings({
              ...config,
              workspaces: config.workspaces.filter((x) => x.id !== key),
              startupWorkspace: config.startupWorkspace === key ? '' : config.startupWorkspace,
            }),
          true,
        );
    $('ws-cancel').onclick = workspaces;
    $('ws-save').onclick = () => save(false);
    $('ws-launch').onclick = () => save(true);
    workspaceEnter('ws-save');
    choice.scrollIntoView({ block: 'nearest' });
    $(focus).focus();
    $(focus).select();
  }

  function save(andLaunch) {
    const list = [...(config.workspaces || [])];
    const data = structuredClone(draft);
    data.id = key;
    data.name = (data.name || '').trim();
    if (
      !data.name ||
      list.some((x) => x.id !== key && x.name.toLowerCase() === data.name.toLowerCase())
    )
      return workspaceError('ws-name', 'Give the workspace a unique name.');
    for (const [i, window] of data.windows.entries()) {
      window.name = (window.name || '').trim();
      for (const [j, tab] of window.tabs.entries()) {
        function invalid(field, message) {
          wi = i;
          ti = j;
          render(field);
          toast(message);
        }
        tab.name = tab.name.trim();
        tab.host = tab.kind === 'ssh' ? tab.host.trim() : '';
        tab.session = ['tmux', 'ssh'].includes(tab.kind) ? tab.session.trim() : '';
        tab.create = !!tab.session && tab.create;
        if (tab.kind !== 'command') tab.command = '';
        if (tab.kind === 'ssh' && !workspaceHost(tab.host))
          return invalid('ws-host', 'Enter a valid SSH alias or user@host.');
        if ((tab.kind === 'tmux' || tab.session) && !workspaceSession(tab.session))
          return invalid('ws-session', workspaceSessionHint);
        if (
          tab.kind === 'command' &&
          (!tab.command.trim() ||
            /[\r\n\0]/.test(tab.command) ||
            new TextEncoder().encode(tab.command).length > 4096)
        )
          return invalid('ws-command', 'Enter a single-line command up to 4096 bytes.');
      }
    }
    const index = list.findIndex((x) => x.id === key);
    if (draft.id && index === -1) return toast('This workspace was removed in another tab.');
    if (index !== -1 && JSON.stringify(list[index]) !== JSON.stringify(snapshot))
      return toast('This workspace changed in another tab. Reopen it to edit the latest version.');
    if (index === -1) list.push(data);
    else list[index] = data;
    const active = config.startupWorkspace;
    const startupWorkspace = startup ? key : active && active !== key ? active : '';
    saveWorkspaceSettings({ ...config, workspaces: list, startupWorkspace }, andLaunch ? key : '');
  }
  render('ws-name');
}
